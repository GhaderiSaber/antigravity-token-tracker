//! Native macOS `NSStatusItem` menu bar tray implementation using `tray-icon`, `muda`, and `tao`.

use crate::daemon::DaemonRunOptions;
use crate::quota::QuotaRefreshPolicy;
use crate::storage::StorageManager;
use crate::storage::models::AccountProfile;
use crate::tray::applet::{TrayCommand, TrayState};
use crate::tray::icon::{
    QuotaIndicator, default_icon_cache_dir, ensure_cached_icon_png, render_tray_icon,
};
use crate::tray::lock::{TrayError, TrayLock, TrayLockError};
use crate::tray::popover::{
    POPOVER_HEIGHT, POPOVER_URL, POPOVER_WIDTH, PopoverIpcCommand, PopoverRect,
    compute_popover_position, is_allowed_popover_url, parse_popover_ipc_message,
};
use crate::tray::{
    build_tray_state_from_quotas_and_geo, build_tray_state_from_snapshot,
    toggle_balancer_and_broadcast, toggle_shield_and_broadcast,
};
use muda::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tao::dpi::{LogicalPosition, LogicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopWindowTarget};
use tao::monitor::MonitorHandle;
use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
use tao::platform::run_return::EventLoopExtRunReturn;
use tao::window::{Window, WindowBuilder};
use tokio::sync::mpsc::UnboundedSender;
use tray_icon::{
    Icon as TrayIconImage, MouseButton, MouseButtonState, Rect as TrayRect, TrayIcon,
    TrayIconBuilder, TrayIconEvent,
};
use wry::{WebView, WebViewBuilder};

const POPOVER_BLUR_DEBOUNCE: Duration = Duration::from_millis(150);

#[derive(Debug)]
enum MacTrayEvent {
    UpdateState(Box<TrayState>),
    TogglePopover(TrayRect),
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

fn rect_to_logical(rect: TrayRect, scale_factor: f64) -> PopoverRect {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    PopoverRect {
        x: rect.position.x / scale,
        y: rect.position.y / scale,
        width: f64::from(rect.size.width) / scale,
        height: f64::from(rect.size.height) / scale,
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

fn open_external_url_if_http(url: String) {
    if url.starts_with("https://") || url.starts_with("http://") {
        std::thread::spawn(move || {
            if let Err(err) = open::that(&url) {
                eprintln!("[Tray] Failed to open external URL: {err}");
            }
        });
    }
}

fn build_popover_window_and_webview<T>(
    event_loop: &EventLoopWindowTarget<T>,
    cmd_tx: UnboundedSender<TrayCommand>,
    proxy: tao::event_loop::EventLoopProxy<MacTrayEvent>,
) -> Result<(Window, WebView), TrayError> {
    let window = WindowBuilder::new()
        .with_title("Antigravity Telemetry")
        .with_inner_size(LogicalSize::new(POPOVER_WIDTH, POPOVER_HEIGHT))
        .with_decorations(false)
        .with_transparent(true)
        .with_always_on_top(true)
        .with_resizable(false)
        .with_visible(false)
        .build(event_loop)
        .map_err(|err| TrayError::Tray(format!("failed to create popover window: {err}")))?;

    let webview = WebViewBuilder::new()
        .with_url(POPOVER_URL)
        .with_transparent(true)
        .with_ipc_handler(move |req| match parse_popover_ipc_message(req.body()) {
            Some(PopoverIpcCommand::OpenDashboard) => {
                let _ = cmd_tx.send(TrayCommand::OpenDashboard);
                let _ = proxy.send_event(MacTrayEvent::HidePopover);
            }
            Some(PopoverIpcCommand::HidePopover) => {
                let _ = proxy.send_event(MacTrayEvent::HidePopover);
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
        .build(&window)
        .map_err(|err| TrayError::Tray(format!("failed to create popover WebView: {err}")))?;

    Ok((window, webview))
}

/// Converts ARGB32 pixel bytes (`[A, R, G, B, ...]`) into RGBA32 (`[R, G, B, A, ...]`).
#[must_use]
pub fn argb_to_rgba(argb: &[u8]) -> Vec<u8> {
    let mut rgba = Vec::with_capacity(argb.len());
    for chunk in argb.chunks_exact(4) {
        rgba.push(chunk[1]);
        rgba.push(chunk[2]);
        rgba.push(chunk[3]);
        rgba.push(chunk[0]);
    }
    rgba
}

fn build_tray_icon_image(state: &TrayState) -> Result<TrayIconImage, TrayError> {
    let rgba = argb_to_rgba(&state.icon_data);
    let width = u32::try_from(state.icon_width)
        .map_err(|_| TrayError::Tray("invalid negative icon width".into()))?;
    let height = u32::try_from(state.icon_height)
        .map_err(|_| TrayError::Tray("invalid negative icon height".into()))?;
    TrayIconImage::from_rgba(rgba, width, height)
        .map_err(|err| TrayError::Tray(format!("failed to create macOS tray icon: {err}")))
}

fn build_macos_menu() -> Result<(Menu, HashMap<MenuId, TrayCommand>), TrayError> {
    let menu = Menu::new();
    let mut actions = HashMap::new();

    let open_item = MenuItem::new("Open Web Dashboard", true, None);
    actions.insert(open_item.id().clone(), TrayCommand::OpenDashboard);
    menu.append(&open_item)
        .map_err(|e| TrayError::Tray(format!("menu append failed: {e}")))?;

    let refresh_item = MenuItem::new("Refresh Quotas", true, None);
    actions.insert(refresh_item.id().clone(), TrayCommand::RefreshQuotas);
    menu.append(&refresh_item)
        .map_err(|e| TrayError::Tray(format!("menu append failed: {e}")))?;

    menu.append(&PredefinedMenuItem::separator())
        .map_err(|e| TrayError::Tray(format!("menu separator failed: {e}")))?;

    let quit_item = MenuItem::new("Quit", true, None);
    actions.insert(quit_item.id().clone(), TrayCommand::Quit);
    menu.append(&quit_item)
        .map_err(|e| TrayError::Tray(format!("menu append failed: {e}")))?;

    Ok((menu, actions))
}

async fn refresh_macos_state(
    storage: &StorageManager,
    shared_state: &Arc<Mutex<TrayState>>,
    policy: QuotaRefreshPolicy,
) -> TrayState {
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
    new_state.popover_enabled = true;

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
        *st = new_state.clone();
    }

    new_state
}

async fn handle_macos_tray_command(
    cmd: TrayCommand,
    storage: &StorageManager,
    shared_state: &Arc<Mutex<TrayState>>,
    cmd_tx: &UnboundedSender<TrayCommand>,
    proxy: &tao::event_loop::EventLoopProxy<MacTrayEvent>,
) {
    match cmd {
        TrayCommand::TogglePopover(_) => {}
        TrayCommand::OpenDashboard => {
            tokio::task::spawn_blocking(|| {
                if let Err(err) = open::that("http://localhost:8765") {
                    eprintln!("[Tray] Failed to open browser: {err}");
                }
            });
        }
        TrayCommand::ToggleShield => {
            let enabled = toggle_shield_and_broadcast(storage, shared_state);
            let snapshot = shared_state
                .lock()
                .expect("tray shared state lock poisoned")
                .clone();
            let _ = proxy.send_event(MacTrayEvent::UpdateState(Box::new(snapshot)));
            let desc = if enabled {
                "ACTIVATED (Auto-terminates Antigravity if VPN drops)"
            } else {
                "DISABLED"
            };
            tokio::spawn(async move {
                let _ = crate::daemon::notifier::send_desktop_notification(
                    "🛡️ IP Shield Protection",
                    &format!("IP Killswitch Shield is now {desc}."),
                    "normal",
                )
                .await;
            });
        }
        TrayCommand::ToggleBalancer => {
            let enabled = toggle_balancer_and_broadcast(shared_state);
            let snapshot = shared_state
                .lock()
                .expect("tray shared state lock poisoned")
                .clone();
            let _ = proxy.send_event(MacTrayEvent::UpdateState(Box::new(snapshot)));
            let desc = if enabled { "ENABLED" } else { "DISABLED" };
            tokio::spawn(async move {
                let _ = crate::daemon::notifier::send_desktop_notification(
                    "🔄 Auto-Balancer",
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
                    "✓ Account Switched"
                } else {
                    "❌ Switch Failed"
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
            let new_state =
                refresh_macos_state(storage, shared_state, QuotaRefreshPolicy::ForceRefresh).await;
            let _ = proxy.send_event(MacTrayEvent::UpdateState(Box::new(new_state)));
        }
        TrayCommand::Quit => {}
    }
}

/// Starts the native macOS menu bar tray (`NSStatusItem`) on the main thread and runs the
/// Tokio background worker (and optional daemon loop) on a worker thread.
///
/// # Errors
///
/// Returns [`TrayError::Lock`] if acquiring the tray lockfile fails, or [`TrayError::Tray`]
/// if initializing the macOS menu bar icon fails.
pub fn run_macos_tray_with_daemon(
    interval_secs: u64,
    daemon_options: Option<DaemonRunOptions>,
) -> Result<(), TrayError> {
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

    let mut event_loop = EventLoopBuilder::<MacTrayEvent>::with_user_event().build();
    event_loop.set_activation_policy(ActivationPolicy::Accessory);
    let proxy = event_loop.create_proxy();

    let (cmd_tx, mut cmd_rx) = tokio::sync::mpsc::unbounded_channel::<TrayCommand>();
    let menu_actions: Arc<Mutex<HashMap<MenuId, TrayCommand>>> =
        Arc::new(Mutex::new(HashMap::new()));

    {
        let actions_ref = Arc::clone(&menu_actions);
        let tx = cmd_tx.clone();
        MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
            let maybe_cmd = actions_ref
                .lock()
                .expect("macOS menu actions lock poisoned")
                .get(event.id())
                .cloned();
            if let Some(cmd) = maybe_cmd {
                let _ = tx.send(cmd);
            }
        }));
    }

    {
        let tray_proxy = proxy.clone();
        TrayIconEvent::set_event_handler(Some(move |event: TrayIconEvent| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                let _ = tray_proxy.send_event(MacTrayEvent::TogglePopover(rect));
            }
        }));
    }

    let shared_state = Arc::new(Mutex::new(initial_state.clone()));
    let worker_state = Arc::clone(&shared_state);
    let worker_proxy = proxy.clone();
    let worker_cmd_tx = cmd_tx.clone();

    let worker_handle = std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("tokio runtime for macOS tray worker");

        rt.block_on(async move {
            tokio::spawn(async move {
                if let Err(err) = crate::web::server::start_web_server(8765).await {
                    eprintln!("[Tray] Web server failed on port 8765: {err}");
                }
            });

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
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                    .expect("install SIGTERM handler");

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
                                handle_macos_tray_command(
                                    other_cmd,
                                    &storage,
                                    &worker_state,
                                    &worker_cmd_tx,
                                    &worker_proxy,
                                ).await;
                            }
                        }
                    }
                    snapshot = crate::tray::wait_for_feed_snapshot(&mut feed) => {
                        let mut new_state = build_tray_state_from_snapshot(&snapshot, &storage, &default_icon_cache_dir());
                        new_state.popover_enabled = true;
                        {
                            let mut st = worker_state.lock().expect("tray shared state lock poisoned");
                            *st = new_state.clone();
                        }
                        let _ = worker_proxy.send_event(MacTrayEvent::UpdateState(Box::new(new_state)));
                    }
                    () = crate::tray::wait_for_interval_tick(&mut interval) => {
                        let new_state = refresh_macos_state(&storage, &worker_state, QuotaRefreshPolicy::ForceRefresh).await;
                        let _ = worker_proxy.send_event(MacTrayEvent::UpdateState(Box::new(new_state)));
                    }
                }
            }

            let _ = worker_proxy.send_event(MacTrayEvent::Shutdown);
        });
    });

    let mut tray_icon: Option<TrayIcon> = None;
    let mut popover: Option<(Window, WebView)> = None;
    let mut popover_visible = false;
    let mut last_hidden_at: Option<Instant> = None;
    let mut pending_state = Some(initial_state);

    event_loop.run_return(|event, event_loop_target, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::NewEvents(StartCause::Init) => {
                if let Some(st) = pending_state.take() {
                    match (build_tray_icon_image(&st), build_macos_menu()) {
                        (Ok(img), Ok((menu, actions))) => {
                            *menu_actions
                                .lock()
                                .expect("macOS menu actions lock poisoned") = actions;
                            match TrayIconBuilder::new()
                                .with_menu(Box::new(menu))
                                .with_menu_on_left_click(false)
                                .with_title(
                                    st.indicator
                                        .menu_bar_title_with_five_hour(st.active_five_hour_pct),
                                )
                                .with_tooltip(&st.active_summary)
                                .with_icon(img)
                                .build()
                            {
                                Ok(ti) => tray_icon = Some(ti),
                                Err(err) => {
                                    eprintln!("[Tray] Failed to create macOS status item: {err}");
                                    let _ = cmd_tx.send(TrayCommand::Quit);
                                    *control_flow = ControlFlow::Exit;
                                }
                            }
                        }
                        (Err(err), _) | (_, Err(err)) => {
                            eprintln!("[Tray] Failed to initialize macOS tray: {err}");
                            let _ = cmd_tx.send(TrayCommand::Quit);
                            *control_flow = ControlFlow::Exit;
                        }
                    }
                }
            }
            Event::UserEvent(MacTrayEvent::UpdateState(st)) => {
                if let Some(ti) = tray_icon.as_mut() {
                    if let Ok(img) = build_tray_icon_image(&st) {
                        let _ = ti.set_icon(Some(img));
                    }
                    ti.set_title(Some(
                        st.indicator
                            .menu_bar_title_with_five_hour(st.active_five_hour_pct),
                    ));
                    let _ = ti.set_tooltip(Some(&st.active_summary));
                }
            }
            Event::UserEvent(MacTrayEvent::TogglePopover(rect)) => {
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

                if popover.is_none() {
                    match build_popover_window_and_webview(
                        event_loop_target,
                        cmd_tx.clone(),
                        proxy.clone(),
                    ) {
                        Ok(created) => popover = Some(created),
                        Err(err) => {
                            eprintln!("[Tray] Popover init failed ({err}); opening dashboard.");
                            let _ = cmd_tx.send(TrayCommand::OpenDashboard);
                            return;
                        }
                    }
                }

                if let Some((win, _)) = popover.as_ref() {
                    let monitor =
                        find_monitor_for_point(event_loop_target, rect.position.x, rect.position.y);
                    let scale = monitor
                        .as_ref()
                        .map_or_else(|| win.scale_factor(), MonitorHandle::scale_factor);
                    let screen = monitor.map_or(
                        PopoverRect {
                            x: 0.0,
                            y: 0.0,
                            width: 1440.0,
                            height: 900.0,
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
                    let anchor = rect_to_logical(rect, scale);
                    let (x, y) =
                        compute_popover_position(anchor, (POPOVER_WIDTH, POPOVER_HEIGHT), screen);
                    win.set_outer_position(LogicalPosition::new(x, y));
                    win.set_visible(true);
                    win.set_focus();
                    popover_visible = true;
                }
            }
            Event::UserEvent(MacTrayEvent::HidePopover) => {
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
            Event::UserEvent(MacTrayEvent::Shutdown) => {
                popover.take();
                tray_icon.take();
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });

    // Ensure the Tokio worker exits even if run_return terminates on display disconnect.
    let _ = cmd_tx.send(TrayCommand::Quit);
    let _ = worker_handle.join();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_argb_to_rgba_conversion() {
        let argb = vec![255u8, 10, 20, 30];
        assert_eq!(argb_to_rgba(&argb), vec![10, 20, 30, 255]);
    }

    #[test]
    fn test_rect_to_logical_scales_retina_coordinates() {
        let rect = TrayRect {
            position: tray_icon::dpi::PhysicalPosition::new(1600.0, 0.0),
            size: tray_icon::dpi::PhysicalSize::new(80, 48),
        };
        let logical = rect_to_logical(rect, 2.0);
        assert_eq!(logical.x, 800.0);
        assert_eq!(logical.y, 0.0);
        assert_eq!(logical.width, 40.0);
        assert_eq!(logical.height, 24.0);
    }

    #[test]
    fn test_should_debounce_popover_toggle() {
        let t0 = Instant::now();
        assert!(!should_debounce_popover_toggle(
            None,
            t0,
            POPOVER_BLUR_DEBOUNCE
        ));
        assert!(should_debounce_popover_toggle(
            Some(t0),
            t0 + Duration::from_millis(80),
            POPOVER_BLUR_DEBOUNCE
        ));
        assert!(!should_debounce_popover_toggle(
            Some(t0),
            t0 + Duration::from_millis(200),
            POPOVER_BLUR_DEBOUNCE
        ));
    }
}
