# macOS Support & Native Menu Bar Tray Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `antigravity-token-tracker` (`agy-token`) fully functional on macOS, including a native macOS menu bar tray icon (`NSStatusItem`), `launchd` background service installation, macOS Antigravity paths & process discovery, macOS Keychain & `doctor` support, and macOS desktop notifications, without breaking Linux.

**Architecture:** Isolate Linux-only D-Bus/SNI/procfs code behind `#[cfg(target_os = "linux")]` and add `#[cfg(target_os = "macos")]` implementations using `tray-icon` + `muda` + `tao` (main-thread `Accessory` event loop) for the menu bar tray, `sysinfo` + `lsof` + `nix::sys::signal::kill` for process discovery and lifecycle, `security` CLI for macOS Keychain, `osascript` for notifications, and `launchd` LaunchAgent in `install.sh` / `uninstall.sh`.

**Tech Stack:** Rust (edition 2024), `tray-icon`, `muda`, `tao`, `sysinfo`, `nix`, `tokio`, `osascript`, `launchctl`, `bash`.

## Global Constraints

- Preserve 100% of existing Linux behavior (`ksni`, `zbus`, `systemd`, `/proc`, `ss`) under `#[cfg(target_os = "linux")]`.
- All existing unit tests (`cargo test --lib`) must continue to pass on both macOS and Linux.
- On macOS, the tray process must run with `ActivationPolicy::Accessory` so it appears only in the menu bar and never shows a Dock icon.
- Never shell out with unescaped user/API strings in `osascript` or `launchctl` commands.

## Review Focus

1. **Main-thread AppKit requirement on macOS:** Calling `tray-icon` / `tao` from a background Tokio worker thread panics on macOS; `EventLoop` must be created and run on the OS main thread while Tokio runs on a worker thread.
2. **Duplicate tray instance / LaunchAgent restart:** Re-running `install.sh` on macOS while `com.antigravity.token-tracker.plist` is already loaded must cleanly `bootout` before `bootstrap` and not fail on `TrayLock::AlreadyRunning`.
3. **Antigravity IDE / Desktop App not running:** `discover_antigravity_desktop_app`, `discover_antigravity_ide`, and `agy-token doctor` must return clean `None` / `Info` states on macOS without `/proc` or `ss` errors.
4. **Special characters in notification text:** Quotes or backslashes in account emails or error messages passed to `osascript` must be escaped so notifications never fail to display or inject AppleScript.
5. **macOS Keychain item missing:** When no `"gemini"` / `"antigravity"` Keychain item exists, `doctor` and `sync` must warn cleanly and fall back to SQLite without failing the command.

---

### Task 1: Cross-Platform Antigravity Paths & Process Liveness Helpers

**Files:**
- Modify: `src/auth/sqlite.rs:28-34`
- Modify: `src/balancer/switcher.rs:19-34,634-662`
- Modify: `src/shield/shield.rs:135-155`
- Test: `src/auth/sqlite.rs`, `src/shield/shield.rs`

**Interfaces:**
- Produces:
  - `pub fn default_ide_state_db() -> PathBuf` (returns `~/Library/Application Support/Antigravity IDE/User/globalStorage/state.vscdb` on macOS, `~/.config/Antigravity IDE/User/globalStorage/state.vscdb` on Linux)
  - `pub fn default_desktop_config_dir() -> PathBuf` (returns `~/Library/Application Support/Antigravity` on macOS, `~/.config/Antigravity` on Linux)
  - `pub fn is_pid_alive(pid: i32) -> bool` (cross-platform via `nix::sys::signal::kill(Pid::from_raw(pid), None)`)

- [ ] **Step 1: Write failing unit tests for macOS/Linux path helpers and `is_pid_alive`**

Add tests in `src/auth/sqlite.rs` and `src/shield/shield.rs`:
```rust
#[test]
fn test_default_ide_state_db_platform_suffix() {
    let p = default_ide_state_db();
    let s = p.to_string_lossy();
    assert!(s.ends_with("Antigravity IDE/User/globalStorage/state.vscdb"));
    #[cfg(target_os = "macos")]
    assert!(s.contains("Library/Application Support"));
}
```
And in `src/shield/shield.rs`:
```rust
#[test]
fn test_is_pid_alive_current_process() {
    let pid = std::process::id() as i32;
    assert!(is_pid_alive(pid));
    assert!(!is_pid_alive(999_999));
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --lib test_default_ide_state_db_platform_suffix test_is_pid_alive_current_process`
Expected: FAIL (missing `Library/Application Support` on macOS / `is_pid_alive` not defined).

- [ ] **Step 3: Implement platform-gated `default_ide_state_db`, `default_desktop_config_dir`, and `is_pid_alive`**

Update `src/auth/sqlite.rs` to use `dirs::config_dir()` (which resolves to `~/Library/Application Support` on macOS and `~/.config` on Linux) or explicit `#[cfg(target_os = "macos")]` / `#[cfg(target_os = "linux")]` paths. Update `src/balancer/switcher.rs` to reuse `default_desktop_config_dir()` and `default_ide_state_db()`, and replace `/proc/{pid}` existence checks in `src/balancer/switcher.rs` and `src/shield/shield.rs` with `is_pid_alive(pid)` using `nix::sys::signal::kill`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --lib test_default_ide_state_db_platform_suffix test_is_pid_alive_current_process`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/auth/sqlite.rs src/balancer/switcher.rs src/shield/shield.rs
git commit -m "fix(macos): use platform config paths and nix-based PID liveness checks"
```

---

### Task 2: macOS Process Discovery & Listening Port Mapping

**Files:**
- Modify: `src/auth/process_discovery.rs:20-45,188-401`
- Test: `src/auth/process_discovery.rs`

**Interfaces:**
- Consumes: `default_desktop_config_dir()` from `src/auth/sqlite.rs`
- Produces:
  - `pub fn parse_lsof_listening_ports(stdout: &str) -> HashMap<i32, Vec<u16>>`
  - Cross-platform `listening_ports_by_pid()`, `discover_antigravity_desktop_app()`, `discover_antigravity_ide()`

- [ ] **Step 1: Write failing unit test for `parse_lsof_listening_ports`**

```rust
#[test]
fn test_parse_lsof_listening_ports() {
    let sample = "p1234\nn127.0.0.1:42100\nn[::1]:42101\np5678\nn*:8080\n";
    let map = parse_lsof_listening_ports(sample);
    assert_eq!(map.get(&1234), Some(&vec![42100]));
    assert!(!map.contains_key(&5678));
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --lib test_parse_lsof_listening_ports`
Expected: FAIL with `cannot find function parse_lsof_listening_ports`.

- [ ] **Step 3: Implement `parse_lsof_listening_ports` and `sysinfo` cmdline enumeration**

- In `listening_ports_by_pid()`: keep `ss -tulpn` under `#[cfg(target_os = "linux")]`, and under `#[cfg(target_os = "macos")]` run `lsof -iTCP -sTCP:LISTEN -n -P -F pn` and pass stdout to `parse_lsof_listening_ports`.
- Replace direct `/proc` directory iteration in `discover_antigravity_desktop_app()` and `discover_antigravity_ide()` with a helper `iter_process_cmdlines() -> Vec<(i32, String)>` that reads `/proc` on Linux and uses `sysinfo::System::new_with_specifics(...)` on macOS.
- Use `default_desktop_config_dir()` for `app_storage.json` and `logs/main.log`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --lib auth::process_discovery`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/auth/process_discovery.rs
git commit -m "feat(macos): support process discovery via sysinfo and lsof on macOS"
```

---

### Task 3: macOS Keychain, Doctor Diagnostic & Desktop Notifications

**Files:**
- Modify: `Cargo.toml` (gate `zbus` and `ksni` behind `[target.'cfg(target_os = "linux")'.dependencies]`)
- Modify: `src/auth/keyring.rs`
- Modify: `src/auth/mod.rs`
- Modify: `src/daemon/doctor.rs:48-68`
- Modify: `src/daemon/notifier.rs`
- Test: `src/daemon/notifier.rs`, `src/daemon/doctor.rs`

**Interfaces:**
- Produces:
  - `#[cfg(target_os = "macos")]` implementations of `probe_keyring_session()`, `get_desktop_keyring_token()`, `get_all_desktop_keyring_tokens()`, `write_desktop_keyring_token()` using `/usr/bin/security`
  - `pub(crate) fn escape_applescript_string(input: &str) -> String` in `src/daemon/notifier.rs`

- [ ] **Step 1: Write failing unit test for AppleScript string escaping**

```rust
#[test]
fn test_escape_applescript_string() {
    assert_eq!(
        escape_applescript_string(r#"Alert: "quota" \ low"#),
        r#"Alert: \"quota\" \\ low"#
    );
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --lib test_escape_applescript_string`
Expected: FAIL with `cannot find function escape_applescript_string`.

- [ ] **Step 3: Implement macOS Keychain, `doctor` label, and `osascript` notifications**

- Move `zbus` and `ksni` in `Cargo.toml` under `[target.'cfg(target_os = "linux")'.dependencies]`.
- In `src/auth/keyring.rs` and `src/auth/mod.rs`, gate `zbus` functions with `#[cfg(target_os = "linux")]` and add `#[cfg(target_os = "macos")]` implementations using `std::process::Command::new("security")` (`find-generic-password -s gemini -a antigravity -w` / `add-generic-password -U`).
- In `src/daemon/doctor.rs`, use `"macOS Keychain"` on `#[cfg(target_os = "macos")]` and `"Linux Secret Service"` on `#[cfg(target_os = "linux")]`.
- In `src/daemon/notifier.rs`, gate D-Bus notification calls behind `#[cfg(target_os = "linux")]`, implement `escape_applescript_string`, and on `#[cfg(target_os = "macos")]` dispatch notifications via `tokio::process::Command::new("osascript")`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --lib`
Expected: PASS (all lib tests pass).

- [ ] **Step 5: Commit**

```bash
git add Cargo.toml src/auth/keyring.rs src/auth/mod.rs src/daemon/doctor.rs src/daemon/notifier.rs
git commit -m "feat(macos): add macOS Keychain, doctor label, and osascript notifications"
```

---

### Task 4: Native macOS Menu Bar Tray (`tray-icon` + `muda` + `tao`)

**Files:**
- Modify: `Cargo.toml` (add `[target.'cfg(target_os = "macos")'.dependencies]` for `tray-icon`, `muda`, `tao`)
- Modify: `src/tray/lock.rs` (gate `Dbus(#[from] ksni::Error)` behind `#[cfg(target_os = "linux")]`, add `Tray(String)` variant for macOS)
- Modify: `src/tray/icon.rs` (gate `ksni::Icon` behind `#[cfg(target_os = "linux")]`, keep raw RGBA/ARGB pixel rendering cross-platform)
- Modify: `src/tray/applet.rs` (gate `ksni::Tray` impl behind `#[cfg(target_os = "linux")]`)
- Create: `src/tray/macos.rs` (`#[cfg(target_os = "macos")]` `TrayIcon` + `muda::Menu` + `tao` `Accessory` event loop)
- Modify: `src/tray/mod.rs` (gate `ksni` runner behind `#[cfg(target_os = "linux")]`, expose `run_macos_tray_app` on macOS)
- Modify: `src/main.rs:1185-1230,1389-1403` (run `tao` event loop on main thread on macOS for `tray` and `daemon` with tray)
- Test: `src/tray/macos.rs`, `src/tray/mod.rs`

**Interfaces:**
- Consumes: `TrayState`, `TrayCommand`, `switchable_accounts`, `build_tray_state_from_data`, `refresh_tray_state`, `handle_tray_command`
- Produces:
  - `#[cfg(target_os = "macos")] pub fn run_macos_tray_with_daemon(interval_secs: u64, daemon_options: Option<DaemonRunOptions>) -> Result<(), TrayError>`

- [ ] **Step 1: Write failing unit test for macOS RGBA icon conversion & menu model construction**

In `src/tray/macos.rs` (compiled on macOS):
```rust
#[test]
fn test_argb_to_rgba_conversion() {
    // ARGB [A=255, R=10, G=20, B=30] -> RGBA [10, 20, 30, 255]
    let argb = vec![255u8, 10, 20, 30];
    assert_eq!(argb_to_rgba(&argb), vec![10, 20, 30, 255]);
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --lib test_argb_to_rgba_conversion`
Expected: FAIL (module `tray::macos` not created yet).

- [ ] **Step 3: Implement `src/tray/macos.rs` and wire main-thread `tao` event loop in `src/main.rs`**

- Add `tray-icon = "0.21"`, `muda = "0.17"`, `tao = "0.33"` under `[target.'cfg(target_os = "macos")'.dependencies]` in `Cargo.toml`.
- In `src/tray/macos.rs`:
  - Build `tao::event_loop::EventLoopBuilder::<MacTrayEvent>::with_user_event().build()` and call `event_loop.set_activation_policy(ActivationPolicy::Accessory)`.
  - Spawn a `std::thread` running a Tokio `Runtime` that executes the tray refresh loop (and optional `run_daemon_with_snapshot`), sends `MacTrayEvent::UpdateState(TrayState)` via `EventLoopProxy`, and receives `TrayCommand` from `muda::MenuEvent::set_event_handler`.
  - On `MacTrayEvent::UpdateState(state)`, update `TrayIcon` (`set_icon`, `set_tooltip`, `set_menu`) with `MenuItem`s matching Linux: Active status header, Switch Account submenu (`switchable_accounts`), Refresh Quotas, Shield toggle, Auto-Balancer toggle, Open Web Dashboard, Quit.
  - On `TrayCommand::Quit` or `SIGINT`/`SIGTERM`, exit the `tao` event loop cleanly and drop `TrayLock`.
- In `src/main.rs`, update `run_tray` and `run_daemon` (when `!args.no_tray`) under `#[cfg(target_os = "macos")]` to call `run_macos_tray_with_daemon`.

- [ ] **Step 4: Run tests and build release binary**

Run: `cargo test --lib && cargo build --release`
Expected: PASS and clean release build.

- [ ] **Step 5: Commit**

```bash
git add Cargo.toml src/tray/ src/main.rs
git commit -m "feat(macos): add native NSStatusItem menu bar tray using tray-icon, muda, and tao"
```

---

### Task 5: macOS `launchd` Installer & Uninstaller (`install.sh`, `uninstall.sh`)

**Files:**
- Modify: `install.sh`
- Modify: `uninstall.sh`

**Interfaces:**
- Produces:
  - macOS LaunchAgent at `~/Library/LaunchAgents/com.antigravity.token-tracker.plist` running `~/.local/bin/agy-token tray --interval 60`

- [ ] **Step 1: Verify current `install.sh` and `uninstall.sh` syntax**

Run: `bash -n install.sh && bash -n uninstall.sh`
Expected: Exit 0.

- [ ] **Step 2: Add `Darwin` branch in `install.sh` and `uninstall.sh`**

- In `install.sh`: detect `OS="$(uname -s)"`. When `OS = "Darwin"`:
  - Skip Linux `systemd` / `.desktop` / `gnome-shell` blocks.
  - Create `~/Library/LaunchAgents/com.antigravity.token-tracker.plist` with `Label = com.antigravity.token-tracker`, `ProgramArguments = [$TARGET_BIN, tray, --interval, 60]`, `RunAtLoad = true`, `KeepAlive = true`, `StandardOutPath` / `StandardErrorPath` in `~/Library/Logs/antigravity-token-tracker.log`.
  - Run `launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true` and `launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"`.
- In `uninstall.sh`: when `OS = "Darwin"`, run `launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true` and remove `$PLIST_PATH`.

- [ ] **Step 3: Validate shell scripts and test `install.sh` on macOS**

Run: `bash -n install.sh && bash -n uninstall.sh`
Expected: Exit 0.
(During execution, also run `./install.sh` and verify `launchctl print gui/$(id -u)/com.antigravity.token-tracker` and `agy-token doctor`.)

- [ ] **Step 4: Commit**

```bash
git add install.sh uninstall.sh
git commit -m "feat(macos): add launchd LaunchAgent support to install.sh and uninstall.sh"
```
