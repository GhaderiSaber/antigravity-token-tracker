//! Linux `tao` + `wry` Obsidian Telemetry popover host paired with a Tokio `ksni` worker.

use crate::daemon::DaemonRunOptions;
use crate::quota::QuotaRefreshPolicy;
use crate::storage::StorageManager;
use crate::storage::models::AccountProfile;
use crate::tray::applet::{AntigravityTray, TrayCommand, TrayState};
use crate::tray::icon::{
    QuotaIndicator, default_icon_cache_dir, ensure_cached_icon_png, render_tray_icon,
};
use crate::tray::lock::{TrayError, TrayLock, TrayLockError};
use crate::tray::popover::{
    POPOVER_HEIGHT, POPOVER_URL, POPOVER_WIDTH, PopoverIpcCommand, PopoverRect,
    compute_popover_position, is_allowed_popover_url, parse_popover_ipc_message,
};
use crate::tray::{
    build_tray_state_from_quotas_and_geo, build_tray_state_from_snapshot, run_tray_with_feed,
    toggle_balancer_and_broadcast, toggle_shield_and_broadcast,
};
use ksni::TrayMethods;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tao::dpi::{LogicalPosition, LogicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopWindowTarget};
use tao::monitor::MonitorHandle;
use tao::platform::run_return::EventLoopExtRunReturn;
use tao::platform::unix::{WindowBuilderExtUnix, WindowExtUnix};
use tao::window::{Window, WindowBuilder};
use tokio::sync::mpsc::UnboundedSender;
use wry::{WebView, WebViewBuilder, WebViewBuilderExtUnix};

const POPOVER_BLUR_DEBOUNCE: Duration = Duration::from_millis(150);

#[derive(Debug)]
enum LinuxTrayEvent {
    TogglePopover(Option<(i32, i32)>),
    HidePopover,
    Shutdown,
}

fn should_debounce_popover_toggle(
    last_hidden_at: Option<Instant>,
    now: Instant,
    debounce: Duration,
) -> bool {
    last_hidden_at.is_some_and(|hidden| now.saturating_duration_since(hidden) < debounce)
}

fn is_wayland_session() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some()
}

fn has_graphical_display() -> bool {
    std::env::var_os("DISPLAY").is_some() || is_wayland_session()
}

fn open_external_url_if_http(url: String) {
    if url.starts_with("https://") || url.starts_with("http://") {
        std::thread::spawn(move || {
            if let Err(err) = open::that(&url) {
                eprintln!("[Tray] Failed to open external URL: {err}");
            }
        });
    }
}

fn find_monitor_for_point<T>(
    event_loop: &EventLoopWindowTarget<T>,
    phys_x: f64,
    phys_y: f64,
) -> Option<MonitorHandle> {
    for monitor in event_loop.available_monitors() {
        let pos = monitor.position();
        let size = monitor.size();
        let left = f64::from(pos.x);
        let top = f64::from(pos.y);
        let right = left + f64::from(size.width);
        let bottom = top + f64::from(size.height);
        if phys_x >= left && phys_x <= right && phys_y >= top && phys_y <= bottom {
            return Some(monitor);
        }
    }
    event_loop.primary_monitor()
}

fn build_popover_window_and_webview<T>(
    event_loop: &EventLoopWindowTarget<T>,
    cmd_tx: UnboundedSender<TrayCommand>,
    proxy: tao::event_loop::EventLoopProxy<LinuxTrayEvent>,
) -> Result<(Window, WebView), TrayError> {
    let window = WindowBuilder::new()
        .with_title("Antigravity Telemetry")
        .with_inner_size(LogicalSize::new(POPOVER_WIDTH, POPOVER_HEIGHT))
        .with_decorations(false)
        .with_transparent(true)
        .with_skip_taskbar(true)
        .with_always_on_top(true)
        .with_resizable(false)
        .with_visible(false)
        .build(event_loop)
        .map_err(|err| TrayError::Tray(format!("failed to create Linux popover window: {err}")))?;

    let vbox = window.default_vbox().ok_or_else(|| {
        TrayError::Tray("Linux popover window did not expose a GTK default vbox".into())
    })?;

    let webview = WebViewBuilder::new()
        .with_url(POPOVER_URL)
        .with_transparent(true)
        .with_ipc_handler(move |req| match parse_popover_ipc_message(req.body()) {
            Some(PopoverIpcCommand::OpenDashboard) => {
                let _ = cmd_tx.send(TrayCommand::OpenDashboard);
                let _ = proxy.send_event(LinuxTrayEvent::HidePopover);
            }
            Some(PopoverIpcCommand::HidePopover) => {
                let _ = proxy.send_event(LinuxTrayEvent::HidePopover);
            }
            Some(PopoverIpcCommand::Quit) => {
                let _ = cmd_tx.send(TrayCommand::Quit);
            }
            None => {}
        })
        .with_navigation_handler(|url| {
            if is_allowed_popover_url(&url) {
                true
            } else {
                open_external_url_if_http(url);
                false
            }
        })
        .with_new_window_req_handler(|url| {
            open_external_url_if_http(url);
            false
        })
        .build_gtk(vbox)
        .map_err(|err| TrayError::Tray(format!("failed to create Linux popover WebView: {err}")))?;

    Ok((window, webview))
}

async fn refresh_linux_state(
    storage: &StorageManager,
    shared_state: &Arc<Mutex<TrayState>>,
    popover_active: &AtomicBool,
    service: &ksni::Handle<AntigravityTray>,
    policy: QuotaRefreshPolicy,
) {
    let _ = crate::auth::sync::sync_from_antigravity(storage).await;
    let q_map = crate::quota::quota::fetch_all_accounts_quota(policy).await;
    let geo_info = crate::shield::geo::get_ip_geo(false).await;
    let _ = crate::shield::shield::evaluate_and_enforce_shield(
        storage.config_dir(),
        Some(geo_info.clone()),
    )
    .await;

    let mut new_state =
        build_tray_state_from_quotas_and_geo(&q_map, &geo_info, storage, &default_icon_cache_dir());
    new_state.popover_enabled = popover_active.load(Ordering::Acquire);

    crate::web::server::broadcast_event(
        "quota_updated",
        serde_json::json!({
            "accounts": &q_map,
            "geo": &geo_info,
        }),
    );

    {
        let mut st = shared_state
            .lock()
            .expect("tray shared state lock poisoned");
        *st = new_state;
    }

    let _ = service.update(|_tray: &mut AntigravityTray| {}).await;
}

async fn handle_linux_tray_command(
    cmd: TrayCommand,
    storage: &StorageManager,
    shared_state: &Arc<Mutex<TrayState>>,
    popover_active: &AtomicBool,
    service: &ksni::Handle<AntigravityTray>,
    cmd_tx: &UnboundedSender<TrayCommand>,
    proxy: &tao::event_loop::EventLoopProxy<LinuxTrayEvent>,
) {
    match cmd {
        TrayCommand::TogglePopover(pos) => {
            let _ = proxy.send_event(LinuxTrayEvent::TogglePopover(pos));
        }
        TrayCommand::OpenDashboard => {
            tokio::task::spawn_blocking(|| {
                if let Err(err) = open::that("http://localhost:8765") {
                    eprintln!("[Tray] Failed to open browser: {err}");
                }
            });
        }
        TrayCommand::ToggleShield => {
            let enabled = toggle_shield_and_broadcast(storage, shared_state);
            let _ = service.update(|_tray: &mut AntigravityTray| {}).await;
            let desc = if enabled {
                "ACTIVATED (Auto-terminates Antigravity if VPN drops)"
            } else {
                "DISABLED"
            };
            tokio::spawn(async move {
                let _ = crate::daemon::notifier::send_desktop_notification(
                    "IP Shield Protection",
                    &format!("IP Killswitch Shield is now {desc}."),
                    "normal",
                )
                .await;
            });
        }
        TrayCommand::ToggleBalancer => {
            let enabled = toggle_balancer_and_broadcast(shared_state);
            let _ = service.update(|_tray: &mut AntigravityTray| {}).await;
            let desc = if enabled { "ENABLED" } else { "DISABLED" };
            tokio::spawn(async move {
                let _ = crate::daemon::notifier::send_desktop_notification(
                    "Auto-Balancer",
                    &format!("Multi-account pool rotation is now {desc}."),
                    "normal",
                )
                .await;
            });
        }
        TrayCommand::SwitchAccount(target) => {
            let tx = cmd_tx.clone();
            tokio::spawn(async move {
                let (ok, msg) = match crate::balancer::switcher::switch_to_account(
                    &target,
                    true,
                    crate::balancer::switcher::SwitchSurface::Both,
                )
                .await
                {
                    Ok(m) => {
                        crate::web::server::broadcast_event(
                            "account_switched",
                            serde_json::json!({ "target": target, "surface": "both" }),
                        );
                        (true, m.to_string())
                    }
                    Err(e) => (false, e.to_string()),
                };
                let title = if ok {
                    "Account Switched"
                } else {
                    "Switch Failed"
                };
                let _ = crate::daemon::notifier::send_desktop_notification(
                    title,
                    &msg,
                    if ok { "normal" } else { "critical" },
                )
                .await;
                let _ = tx.send(TrayCommand::RefreshQuotas);
            });
        }
        TrayCommand::RefreshQuotas => {
            refresh_linux_state(
                storage,
                shared_state,
                popover_active,
                service,
                QuotaRefreshPolicy::ForceRefresh,
            )
            .await;
        }
        TrayCommand::Quit => {}
    }
}

fn fallback_ksni_only(
    interval_secs: u64,
    daemon_options: Option<DaemonRunOptions>,
) -> Result<(), TrayError> {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(TrayError::Io)?;

    rt.block_on(async move {
        if let Some(opts) = daemon_options {
            let (shut_tx, shut_rx) = tokio::sync::watch::channel(false);
            let (snap_tx, snap_rx) = tokio::sync::watch::channel(None);
            let daemon_tx = shut_tx.clone();
            let daemon_rx = shut_rx.clone();
            let (daemon_res, tray_res) = tokio::join!(
                async move {
                    let res = crate::daemon::run_daemon_with_snapshot(
                        opts,
                        Some(daemon_rx),
                        Some(snap_tx),
                    )
                    .await;
                    let _ = daemon_tx.send(true);
                    res
                },
                async move {
                    let res =
                        run_tray_with_feed(interval_secs, None, Some(shut_rx), Some(snap_rx)).await;
                    let _ = shut_tx.send(true);
                    res
                }
            );
            if let Err(err) = daemon_res {
                eprintln!("[Daemon] Error: {err}");
            }
            tray_res
        } else {
            run_tray_with_feed(interval_secs, None, None, None).await
        }
    })
}

/// Starts the Linux `tao` + `wry` Obsidian Telemetry popover host on the main thread and runs
/// `ksni`, the embedded web server, and optional daemon loop on a Tokio worker thread.
///
/// Falls back cleanly to the `ksni`-only runner when no `DISPLAY` or `WAYLAND_DISPLAY` is set.
///
/// # Errors
///
/// Returns [`TrayError::Lock`] if acquiring the tray lockfile fails, [`TrayError::Dbus`] if
/// registering the `ksni` service fails, or [`TrayError::Tray`] on GUI initialization errors.
pub fn run_linux_tray_with_daemon(
    interval_secs: u64,
    daemon_options: Option<DaemonRunOptions>,
) -> Result<(), TrayError> {
    if !has_graphical_display() {
        eprintln!(
            "[Tray] Warning: No DISPLAY or WAYLAND_DISPLAY found; falling back to ksni-only tray."
        );
        return fallback_ksni_only(interval_secs, daemon_options);
    }

    let _lock = match TrayLock::acquire(None) {
        Ok(l) => l,
        Err(TrayLockError::AlreadyRunning(existing_pid)) => {
            let pid_str = existing_pid
                .map(|p| format!(" (PID {p})"))
                .unwrap_or_default();
            println!(
                "[Tray] Another tray indicator instance is already active{pid_str}. Exiting duplicate."
            );
            return Ok(());
        }
        Err(TrayLockError::Io(e)) => return Err(TrayLockError::Io(e).into()),
    };

    let storage = StorageManager::default();
    let registered = storage.load_accounts().unwrap_or_default();
    let mut accounts_list: Vec<AccountProfile> = registered.accounts.into_values().collect();
    accounts_list.sort_by(|a, b| a.email.cmp(&b.email));

    let active_email = registered.active_email.clone().or_else(|| {
        accounts_list
            .iter()
            .find(|acc| {
                acc.is_current_desktop_session == Some(true)
                    || acc.is_current_ide_session == Some(true)
            })
            .map(|acc| acc.email.clone())
    });

    let shield_cfg = crate::shield::shield::load_shield_config(storage.config_dir());
    let bal_cfg = crate::balancer::balancer::load_balancer_config();
    let initial_indicator = QuotaIndicator::Available(100.0);
    let (icon, icon_name) = render_tray_icon(initial_indicator);
    if let Err(err) = ensure_cached_icon_png(initial_indicator, &default_icon_cache_dir()) {
        eprintln!("[Tray] Warning: failed to cache initial tray icon PNG: {err}");
    }

    let initial_state = TrayState {
        indicator: initial_indicator,
        active_five_hour_pct: None,
        active_email,
        active_summary: "Initializing quota monitor...".to_string(),
        icon_name,
        icon_data: Arc::new(icon.data),
        icon_width: icon.width,
        icon_height: icon.height,
        accounts: accounts_list,
        geo_summary: String::new(),
        is_restricted: false,
        is_shield_enabled: shield_cfg.enabled,
        is_balancer_enabled: bal_cfg.enabled,
        balancer_strategy: bal_cfg.strategy,
        backup_candidate: None,
        account_quotas: HashMap::new(),
        pool_summary: crate::quota::GeminiPoolSummary::default(),
        popover_enabled: true,
    };

    let mut event_loop = EventLoopBuilder::<LinuxTrayEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let (cmd_tx, mut cmd_rx) = tokio::sync::mpsc::unbounded_channel::<TrayCommand>();
    let shared_state = Arc::new(Mutex::new(initial_state));
    let popover_active = Arc::new(AtomicBool::new(true));

    let worker_state = Arc::clone(&shared_state);
    let worker_popover_active = Arc::clone(&popover_active);
    let worker_proxy = proxy.clone();
    let worker_cmd_tx = cmd_tx.clone();

    let worker_handle = std::thread::spawn(move || -> Result<(), TrayError> {
        let shutdown_proxy = worker_proxy.clone();
        struct ShutdownGuard(tao::event_loop::EventLoopProxy<LinuxTrayEvent>);
        impl Drop for ShutdownGuard {
            fn drop(&mut self) {
                let _ = self.0.send_event(LinuxTrayEvent::Shutdown);
            }
        }
        let _shutdown_guard = ShutdownGuard(shutdown_proxy);

        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .map_err(TrayError::Io)?;

        rt.block_on(async move {
            tokio::spawn(async move {
                if let Err(err) = crate::web::server::start_web_server(8765).await {
                    eprintln!("[Tray] Web server failed on port 8765: {err}");
                }
            });

            let tray = AntigravityTray {
                state: Arc::clone(&worker_state),
                cmd_tx: worker_cmd_tx.clone(),
            };
            let service = tray.assume_sni_available(true).spawn().await?;

            let (shut_tx, mut shut_rx) = tokio::sync::watch::channel(false);
            let mut feed = if let Some(opts) = daemon_options {
                let (snap_tx, snap_rx) = tokio::sync::watch::channel(None);
                let daemon_shut_rx = shut_rx.clone();
                let daemon_shut_tx = shut_tx.clone();
                tokio::spawn(async move {
                    if let Err(err) = crate::daemon::run_daemon_with_snapshot(
                        opts,
                        Some(daemon_shut_rx),
                        Some(snap_tx),
                    )
                    .await
                    {
                        eprintln!("[Daemon] Error: {err}");
                    }
                    let _ = daemon_shut_tx.send(true);
                });
                Some(snap_rx)
            } else {
                None
            };

            let mut interval = feed
                .is_none()
                .then(|| tokio::time::interval(Duration::from_secs(interval_secs.max(1))));
            let mut sigterm =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;

            let action_listener_handle = {
                let action_cmd_tx = worker_cmd_tx.clone();
                let action_state = Arc::clone(&worker_state);
                crate::daemon::notifier::spawn_notification_action_listener(move |action| {
                    match action.as_str() {
                        "switch_best" => {
                            let target = action_state
                                .lock()
                                .expect("tray shared state lock poisoned")
                                .backup_candidate
                                .as_ref()
                                .map(|(email, _)| email.clone());
                            if let Some(email) = target {
                                let _ = action_cmd_tx.send(TrayCommand::SwitchAccount(email));
                            }
                        }
                        "open_dashboard" => {
                            let _ = action_cmd_tx.send(TrayCommand::OpenDashboard);
                        }
                        _ => {}
                    }
                })
            };

            loop {
                tokio::select! {
                    _ = tokio::signal::ctrl_c() => {
                        let _ = shut_tx.send(true);
                        break;
                    }
                    _ = sigterm.recv() => {
                        let _ = shut_tx.send(true);
                        break;
                    }
                    _ = shut_rx.changed() => {
                        if *shut_rx.borrow() {
                            break;
                        }
                    }
                    cmd = cmd_rx.recv() => {
                        match cmd {
                            Some(TrayCommand::Quit) | None => {
                                let _ = shut_tx.send(true);
                                break;
                            }
                            Some(other_cmd) => {
                                handle_linux_tray_command(
                                    other_cmd,
                                    &storage,
                                    &worker_state,
                                    &worker_popover_active,
                                    &service,
                                    &worker_cmd_tx,
                                    &worker_proxy,
                                )
                                .await;
                            }
                        }
                    }
                    snapshot = crate::tray::wait_for_feed_snapshot(&mut feed) => {
                        let mut new_state = build_tray_state_from_snapshot(
                            &snapshot,
                            &storage,
                            &default_icon_cache_dir(),
                        );
                        new_state.popover_enabled = worker_popover_active.load(Ordering::Acquire);
                        {
                            let mut st = worker_state.lock().expect("tray shared state lock poisoned");
                            *st = new_state;
                        }
                        let _ = service.update(|_tray: &mut AntigravityTray| {}).await;
                    }
                    () = crate::tray::wait_for_interval_tick(&mut interval) => {
                        refresh_linux_state(
                            &storage,
                            &worker_state,
                            &worker_popover_active,
                            &service,
                            QuotaRefreshPolicy::ForceRefresh,
                        )
                        .await;
                    }
                }
            }

            action_listener_handle.abort();
            service.shutdown().await;
            Ok(())
        })
    });

    let mut popover: Option<(Window, WebView)> = None;
    let mut popover_visible = false;
    let mut last_hidden_at: Option<Instant> = None;

    event_loop.run_return(|event, event_loop_target, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::UserEvent(LinuxTrayEvent::TogglePopover(maybe_pos)) => {
                if popover_visible {
                    if let Some((win, _)) = popover.as_ref() {
                        win.set_visible(false);
                    }
                    popover_visible = false;
                    last_hidden_at = Some(Instant::now());
                    return;
                }

                if should_debounce_popover_toggle(
                    last_hidden_at,
                    Instant::now(),
                    POPOVER_BLUR_DEBOUNCE,
                ) {
                    return;
                }

                if !popover_active.load(Ordering::Acquire) {
                    return;
                }

                if popover.is_none() {
                    match build_popover_window_and_webview(
                        event_loop_target,
                        cmd_tx.clone(),
                        proxy.clone(),
                    ) {
                        Ok(created) => popover = Some(created),
                        Err(err) => {
                            eprintln!(
                                "[Tray] Popover init failed ({err}); falling back to ksni menu."
                            );
                            popover_active.store(false, Ordering::Release);
                            shared_state
                                .lock()
                                .expect("tray shared state lock poisoned")
                                .popover_enabled = false;
                            let _ = cmd_tx.send(TrayCommand::RefreshQuotas);
                            let _ = cmd_tx.send(TrayCommand::OpenDashboard);
                            return;
                        }
                    }
                }

                if let Some((win, _)) = popover.as_ref() {
                    // On X11, pin the popover near the tray icon; on Wayland let the compositor place it.
                    if let Some((px, py)) = maybe_pos {
                        if !is_wayland_session() {
                            let fx = f64::from(px);
                            let fy = f64::from(py);
                            let monitor = find_monitor_for_point(event_loop_target, fx, fy);
                            let scale = monitor
                                .as_ref()
                                .map_or_else(|| win.scale_factor(), MonitorHandle::scale_factor);
                            let screen = monitor.map_or(
                                PopoverRect {
                                    x: 0.0,
                                    y: 0.0,
                                    width: 1920.0,
                                    height: 1080.0,
                                },
                                |m| {
                                    let pos = m.position();
                                    let size = m.size();
                                    PopoverRect {
                                        x: f64::from(pos.x) / scale,
                                        y: f64::from(pos.y) / scale,
                                        width: f64::from(size.width) / scale,
                                        height: f64::from(size.height) / scale,
                                    }
                                },
                            );
                            let anchor = PopoverRect {
                                x: fx / scale,
                                y: fy / scale,
                                width: 1.0,
                                height: 1.0,
                            };
                            let (x, y) = compute_popover_position(
                                anchor,
                                (POPOVER_WIDTH, POPOVER_HEIGHT),
                                screen,
                            );
                            win.set_outer_position(LogicalPosition::new(x, y));
                        }
                    }

                    win.set_visible(true);
                    win.set_focus();
                    popover_visible = true;
                }
            }
            Event::UserEvent(LinuxTrayEvent::HidePopover) => {
                if popover_visible {
                    if let Some((win, _)) = popover.as_ref() {
                        win.set_visible(false);
                    }
                    popover_visible = false;
                    last_hidden_at = Some(Instant::now());
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::Focused(false),
                ..
            } => {
                if popover_visible
                    && popover
                        .as_ref()
                        .is_some_and(|(win, _)| win.id() == window_id)
                {
                    if let Some((win, _)) = popover.as_ref() {
                        win.set_visible(false);
                    }
                    popover_visible = false;
                    last_hidden_at = Some(Instant::now());
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if popover
                    .as_ref()
                    .is_some_and(|(win, _)| win.id() == window_id)
                {
                    if let Some((win, _)) = popover.as_ref() {
                        win.set_visible(false);
                    }
                    popover_visible = false;
                    last_hidden_at = Some(Instant::now());
                }
            }
            Event::UserEvent(LinuxTrayEvent::Shutdown) => {
                popover.take();
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });

    // Ensure the Tokio worker exits even if run_return terminates on display disconnect.
    let _ = cmd_tx.send(TrayCommand::Quit);
    match worker_handle.join() {
        Ok(res) => res,
        Err(_) => Err(TrayError::Tray("Linux tray worker thread panicked".into())),
    }
}
