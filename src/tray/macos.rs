//! Native macOS `NSStatusItem` menu bar tray implementation using `tray-icon`, `muda`, and `tao`.

use crate::daemon::DaemonRunOptions;
use crate::quota::QuotaRefreshPolicy;
use crate::storage::StorageManager;
use crate::storage::models::AccountProfile;
use crate::tray::applet::{TrayCommand, TrayState, format_pool_summary_label, switchable_accounts};
use crate::tray::icon::{
    QuotaIndicator, default_icon_cache_dir, ensure_cached_icon_png, render_tray_icon,
};
use crate::tray::lock::{TrayError, TrayLock, TrayLockError};
use crate::tray::{
    build_tray_state_from_quotas_and_geo, build_tray_state_from_snapshot,
    toggle_balancer_and_broadcast, toggle_shield_and_broadcast,
};
use muda::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem, Submenu};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tao::event::{Event, StartCause};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
use tao::platform::run_return::EventLoopExtRunReturn;
use tokio::sync::mpsc::UnboundedSender;
use tray_icon::{Icon as TrayIconImage, TrayIcon, TrayIconBuilder};

#[derive(Debug)]
enum MacTrayEvent {
    UpdateState(Box<TrayState>),
    Shutdown,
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

fn build_macos_menu(state: &TrayState) -> Result<(Menu, HashMap<MenuId, TrayCommand>), TrayError> {
    let menu = Menu::new();
    let mut actions = HashMap::new();

    let add_item = |target_menu: &Menu,
                    actions: &mut HashMap<MenuId, TrayCommand>,
                    label: String,
                    enabled: bool,
                    cmd: Option<TrayCommand>|
     -> Result<(), TrayError> {
        let item = MenuItem::new(label, enabled, None);
        if let Some(c) = cmd {
            actions.insert(item.id().clone(), c);
        }
        target_menu
            .append(&item)
            .map_err(|e| TrayError::Tray(format!("menu append failed: {e}")))
    };

    // 1. Open Web Dashboard
    add_item(
        &menu,
        &mut actions,
        "🌐 Open Web Dashboard".into(),
        true,
        Some(TrayCommand::OpenDashboard),
    )?;
    menu.append(&PredefinedMenuItem::separator())
        .map_err(|e| TrayError::Tray(format!("menu separator failed: {e}")))?;

    // 2. Active Session summary
    let summary_label = if state.active_summary.is_empty() {
        "● No active session detected".to_string()
    } else {
        format!("● {}", state.active_summary)
    };
    add_item(
        &menu,
        &mut actions,
        summary_label,
        true,
        Some(TrayCommand::OpenDashboard),
    )?;
    add_item(
        &menu,
        &mut actions,
        format_pool_summary_label(&state.pool_summary),
        false,
        None,
    )?;

    // 3. Switch Account Submenu
    let switch_sub = Submenu::new("🔄 Switch Account", true);
    let candidates = switchable_accounts(&state.accounts, state.active_email.as_deref());
    if candidates.is_empty() {
        let empty_item = MenuItem::new("No other accounts registered", false, None);
        switch_sub
            .append(&empty_item)
            .map_err(|e| TrayError::Tray(format!("submenu append failed: {e}")))?;
    } else {
        for acc in candidates {
            let email = acc.email.clone();
            let label = match state.account_quotas.get(&email.trim().to_lowercase()) {
                Some(pct) => format!("⚡ Switch to {email} ({pct:.1}%)"),
                None => format!("⚡ Switch to {email}"),
            };
            let item = MenuItem::new(label, true, None);
            actions.insert(item.id().clone(), TrayCommand::SwitchAccount(email));
            switch_sub
                .append(&item)
                .map_err(|e| TrayError::Tray(format!("submenu append failed: {e}")))?;
        }
    }
    menu.append(&switch_sub)
        .map_err(|e| TrayError::Tray(format!("menu append submenu failed: {e}")))?;

    menu.append(&PredefinedMenuItem::separator())
        .map_err(|e| TrayError::Tray(format!("menu separator failed: {e}")))?;

    // 4. IP Geolocation & Killswitch Shield
    let shield_icon = if state.is_shield_enabled {
        "🛡️"
    } else {
        "⚪"
    };
    let shield_state = if state.is_shield_enabled { "ON" } else { "OFF" };
    let shield_label = if state.is_restricted {
        format!("⚠️ RESTRICTED: {} (VPN Required!)", state.geo_summary)
    } else if !state.geo_summary.is_empty() {
        format!(
            "{shield_icon} IP: {} [Shield: {shield_state}]",
            state.geo_summary
        )
    } else {
        format!("{shield_icon} IP Killswitch Shield: [{shield_state}]")
    };
    add_item(
        &menu,
        &mut actions,
        shield_label,
        true,
        Some(TrayCommand::ToggleShield),
    )?;

    // 5. Failover Candidate / Auto-Balancer
    if let Some((ref cand_email, cand_pct)) = state.backup_candidate {
        let cand = cand_email.clone();
        add_item(
            &menu,
            &mut actions,
            format!("⚡ Failover: Auto-Switch ({cand} {cand_pct:.1}%)"),
            true,
            Some(TrayCommand::SwitchAccount(cand)),
        )?;
    } else {
        add_item(
            &menu,
            &mut actions,
            "🛡️ Failover: Standby None available".into(),
            false,
            None,
        )?;
    }

    let bal_icon = if state.is_balancer_enabled {
        "🔄"
    } else {
        "⚪"
    };
    let bal_state = if state.is_balancer_enabled {
        "ON"
    } else {
        "OFF"
    };
    let bal_strat = &state.balancer_strategy;
    add_item(
        &menu,
        &mut actions,
        format!("{bal_icon} Auto-Balancer: [{bal_state} - {bal_strat}]"),
        true,
        Some(TrayCommand::ToggleBalancer),
    )?;

    menu.append(&PredefinedMenuItem::separator())
        .map_err(|e| TrayError::Tray(format!("menu separator failed: {e}")))?;

    // 6. Refresh Quotas & Quit
    add_item(
        &menu,
        &mut actions,
        "↻ Refresh Quotas".into(),
        true,
        Some(TrayCommand::RefreshQuotas),
    )?;
    add_item(
        &menu,
        &mut actions,
        "❌ Quit Applet".into(),
        true,
        Some(TrayCommand::Quit),
    )?;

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

    let new_state =
        build_tray_state_from_quotas_and_geo(&q_map, &geo_info, storage, &default_icon_cache_dir());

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
                        let new_state = build_tray_state_from_snapshot(&snapshot, &storage, &default_icon_cache_dir());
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
    let mut pending_state = Some(initial_state);

    event_loop.run_return(|event, _, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::NewEvents(StartCause::Init) => {
                if let Some(st) = pending_state.take() {
                    match (build_tray_icon_image(&st), build_macos_menu(&st)) {
                        (Ok(img), Ok((menu, actions))) => {
                            *menu_actions
                                .lock()
                                .expect("macOS menu actions lock poisoned") = actions;
                            match TrayIconBuilder::new()
                                .with_menu(Box::new(menu))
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
                    let _ = ti.set_tooltip(Some(&st.active_summary));
                    if let Ok((menu, actions)) = build_macos_menu(&st) {
                        *menu_actions
                            .lock()
                            .expect("macOS menu actions lock poisoned") = actions;
                        ti.set_menu(Some(Box::new(menu)));
                    }
                }
            }
            Event::UserEvent(MacTrayEvent::Shutdown) => {
                tray_icon.take();
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });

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
}
