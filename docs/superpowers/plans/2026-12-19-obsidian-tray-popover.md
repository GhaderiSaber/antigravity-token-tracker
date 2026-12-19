# Obsidian Telemetry Tray Popover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the legacy emoji-cluttered tray menu on macOS and Linux with a frameless, dark **Obsidian Telemetry** `wry` WebView popover (`360×540`) loading `http://localhost:8765/?view=tray`, paired with a Retina-sharp `64×64` anti-aliased tray icon and live macOS menu bar percentage title.

**Architecture:** Extract shared pure popover geometry and IPC parsing into `src/tray/popover.rs`, upgrade `src/tray/icon.rs` to `64×64` anti-aliased Obsidian palette with `menu_bar_title()`, add a compact React view `frontend/src/components/TrayPopover.jsx` routed via `?view=tray` (built & synced into `src/web/dist/`), attach the frameless `wry = "0.51"` WebView popover in `src/tray/macos.rs` (unconditional on macOS), and mirror the same main-thread `tao`+`wry` pattern in `src/tray/linux_popover.rs` behind an additive `linux-popover` Cargo feature (auto-enabled by `install.sh` when `webkit2gtk-4.1` is present).

**Tech Stack:** Rust (`tao = "0.33"`, `wry = "0.51"`, `tray-icon = "0.21"`, `muda = "0.17"`, `ksni = "0.3.7"`, `serde_json`), React 18, Tailwind CSS 3, Vite 6, `lucide-react`.

**Spec:** `docs/superpowers/specs/2026-12-19-obsidian-tray-popover-design.md`

## Global Constraints
- Popover logical dimensions: `POPOVER_WIDTH = 360.0`, `POPOVER_HEIGHT = 540.0`, `POPOVER_GAP = 6.0`, screen margin `8.0`.
- Popover background: `#07090f` (no white flash on open); frameless, always-on-top, non-resizable, no Dock/taskbar icon (`ActivationPolicy::Accessory` on macOS).
- WebView IPC allowlist: only `{"cmd":"open_dashboard"}`, `{"cmd":"hide_popover"}`, and `{"cmd":"quit"}`; external links open via `open::that` instead of navigating the popover WebView.
- Zero new npm runtime dependencies; zero new HTTP lifecycle routes on `127.0.0.1:8765`.
- On macOS, `wry = "0.51"` is always enabled and right-click shows the minimal 3-item menu (`Open Web Dashboard`, `Refresh Quotas`, `Quit`).
- On Linux, `tao` + `wry` live behind additive Cargo feature `linux-popover = ["dep:tao", "dep:wry"]`; `ksni` keeps the polished full menu plus `"Open Telemetry Popover"` when the popover host is active; `install.sh` auto-passes `--features linux-popover` when `pkg-config --exists webkit2gtk-4.1` succeeds.
- Sync `frontend/dist/` → `src/web/dist/` after building `frontend/` and verify `cargo test --lib` passes.

## Review Focus
- Popover anchor near right/bottom screen edges or bottom Linux panels: `compute_popover_position` clamps within monitor bounds (`screen_x + 8.0 ..= screen_x + screen_w - popover_w - 8.0`) and flips above the anchor when there isn't room below — tested in Task 1.
- Malformed, unknown, or non-JSON `window.ipc.postMessage` payloads: `parse_popover_ipc_message` returns `None` without panicking — tested in Task 1.
- Non-finite / negative / `>100%` quota values in `QuotaIndicator::menu_bar_title` and `render_tray_icon`: clamps cleanly to `0%..=100%` and renders `64×64` ARGB32 without panic — tested in Task 2.
- Clicking the tray icon while the popover is already open on macOS triggers `Focused(false)` right before `TrayIconEvent::Click`: debounce (`last_hidden_at` within ~150ms) prevents immediate reopen — implemented in Task 5.
- Viewing `http://localhost:8765/?view=tray` in a regular browser (no `window.ipc`) or while `/api/quota` returns `null`/empty: `TrayPopover.jsx` handles missing `window.ipc` gracefully and renders clean empty states — implemented in Task 4.

---

### Task 1: Shared Popover Geometry & IPC Parser (`src/tray/popover.rs`)

**Files:**
- Create: `src/tray/popover.rs`
- Modify: `src/tray/mod.rs` (declare `pub mod popover;` and re-export key items)

**Interfaces:**
- Produces:
  - `pub const POPOVER_WIDTH: f64 = 360.0;`
  - `pub const POPOVER_HEIGHT: f64 = 540.0;`
  - `pub const POPOVER_GAP: f64 = 6.0;`
  - `pub const SCREEN_MARGIN: f64 = 8.0;`
  - `pub const POPOVER_URL: &str = "http://localhost:8765/?view=tray";`
  - `pub const POPOVER_BG_RGBA: (u8, u8, u8, u8) = (7, 9, 15, 255);`
  - `pub enum PopoverIpcCommand { OpenDashboard, HidePopover, Quit }`
  - `pub fn parse_popover_ipc_message(raw: &str) -> Option<PopoverIpcCommand>`
  - `pub fn compute_popover_position(anchor: PopoverRect, popover_size: (f64, f64), screen: PopoverRect) -> (f64, f64)`
  - `pub struct PopoverRect { pub x: f64, pub y: f64, pub width: f64, pub height: f64 }`

- [ ] **Step 1: Write `src/tray/popover.rs` with failing unit tests (or add tests first)**

Define `PopoverRect`, `PopoverIpcCommand`, constants, `parse_popover_ipc_message`, and `compute_popover_position` stubbed with `todo!()`, plus `#[cfg(test)] mod tests` asserting:
- macOS top bar centered anchor → centered horizontally below icon at `anchor.y + anchor.height + POPOVER_GAP`.
- Right-edge clamping → `x == screen.x + screen.width - popover_w - SCREEN_MARGIN`.
- Left-edge clamping → `x == screen.x + SCREEN_MARGIN`.
- Bottom Linux panel anchor → flips above anchor at `anchor.y - popover_h - POPOVER_GAP`.
- Bottom clamping when neither fits cleanly → stays inside `[screen.y + SCREEN_MARGIN, screen.y + screen.height - popover_h - SCREEN_MARGIN]`.
- `parse_popover_ipc_message`: parses `"open_dashboard"`, `"hide_popover"`, `"quit"`, rejects unknown `"cmd"`, missing `"cmd"`, invalid JSON, and empty string.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --lib tray::popover::tests`
Expected: FAIL (panics on `todo!()`).

- [ ] **Step 3: Implement `compute_popover_position` and `parse_popover_ipc_message`**

Implement pure math and `serde_json::from_str::<IpcPayload>(raw)` deserialization (`#[derive(Deserialize)] struct IpcPayload { cmd: String }`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --lib tray::popover::tests`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tray/popover.rs src/tray/mod.rs
git commit -m "feat(tray): add shared popover geometry and IPC command parser"
```

---

### Task 2: Upgraded `64×64` Anti-Aliased Obsidian Icon & `menu_bar_title()` (`src/tray/icon.rs`)

**Files:**
- Modify: `src/tray/icon.rs`

**Interfaces:**
- Produces:
  - `ICON_SIZE = 64` (up from `48`)
  - `QuotaIndicator::menu_bar_title(self) -> String` (e.g., `"69%"`, `"0%"`, clamps non-finite/negative/over-100)
  - Obsidian semantic ring palette in `render_tray_icon`:
    - `> 50%`: `(52, 211, 153)` emerald
    - `25..=50%`: `(56, 189, 248)` sky
    - `10..=25%`: `(245, 158, 11)` amber
    - `<= 10%` or Exhausted: `(251, 113, 133)` rose
    - track: `rgba(148, 163, 184, 0.35)`
  - 2×2 supersampled anti-aliasing inside `render_tray_icon` for crisp edges on Retina/HiDPI panels.

- [ ] **Step 1: Update & extend unit tests in `src/tray/icon.rs`**

Update `test_render_tray_icon_is_pure_and_cache_skips_existing_png` to assert `64×64` (`64 * 64 * 4` bytes) and add assertions in `test_quota_indicator_variants_and_formatting` for `menu_bar_title()`: `85.4` → `"85%"`, `85.6` → `"86%"`, `0.0` → `"0%"`, `f64::NAN` → `"0%"`, `150.0` → `"100%"`, `-5.0` → `"0%"`.

- [ ] **Step 2: Run icon tests to verify failure**

Run: `cargo test --lib tray::icon::tests`
Expected: FAIL (`menu_bar_title` not found / wrong dimensions).

- [ ] **Step 3: Implement `menu_bar_title()` and `64×64` supersampled Obsidian `render_tray_icon()`**

Also check if any test in `src/tray/mod.rs` asserts `48` pixels and update it to `64`.

- [ ] **Step 4: Run tray tests to verify they pass**

Run: `cargo test --lib tray`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tray/icon.rs src/tray/mod.rs
git commit -m "feat(tray): upgrade icon to 64x64 anti-aliased Obsidian ring and add menu_bar_title"
```

---

### Task 3: Add `wry = "0.51"` & `linux-popover` Feature in `Cargo.toml` and Update `install.sh`

**Files:**
- Modify: `Cargo.toml`
- Modify: `install.sh`

**Interfaces:**
- Produces:
  - `[features]` section with `default = []` and `linux-popover = ["dep:tao", "dep:wry"]`
  - Unconditional `[target.'cfg(target_os = "macos")'.dependencies]` entry `wry = "0.51"`
  - Optional `[target.'cfg(target_os = "linux")'.dependencies]` entries `tao = { version = "0.33", optional = true }` and `wry = { version = "0.51", optional = true }`
  - `install.sh` auto-detects `pkg-config --exists webkit2gtk-4.1` on Linux and passes `--features linux-popover` when available (printing a clear install hint otherwise).

- [ ] **Step 1: Update `Cargo.toml`**

Add `wry = "0.51"` for macOS and optional `tao`/`wry` + `[features] linux-popover` for Linux.

- [ ] **Step 2: Update `install.sh` Linux build line**

Detect `Linux` + `command -v pkg-config` + `pkg-config --exists webkit2gtk-4.1` and append `--features linux-popover` to `cargo build --release`.

- [ ] **Step 3: Verify dependency resolution and compilation**

Run: `cargo check --lib`
Expected: PASS (fetches/checks `wry = "0.51"` cleanly against `tao = "0.33"`).

- [ ] **Step 4: Commit**

```bash
git add Cargo.toml Cargo.lock install.sh
git commit -m "build(tray): add wry 0.51 and optional linux-popover feature"
```

---

### Task 4: Compact React Tray Popover View (`TrayPopover.jsx` + `/?view=tray` routing)

**Files:**
- Create: `frontend/src/components/TrayPopover.jsx`
- Modify: `frontend/src/main.jsx`
- Rebuild & sync: `frontend/dist/` → `src/web/dist/`

**Interfaces:**
- Consumes: `/api/quota`, `/api/events` (SSE), `/api/switch`, `/api/sync-surfaces`, `/api/shield`, `/api/balancer`, `window.ipc?.postMessage(JSON.stringify({ cmd }))` (`open_dashboard`, `hide_popover`, `quit`).
- Produces: Compact `#07090f` Obsidian Telemetry view rendered at `http://localhost:8765/?view=tray` (always dark mode inside the tray popover).

- [ ] **Step 1: Create `frontend/src/components/TrayPopover.jsx`**

Include:
- Top bar: brand mark (`Zap` + `Antigravity`), live SSE dot, Refresh button (`force=true`), Open Dashboard button (IPC `open_dashboard`, browser fallback `window.open('/', '_blank')`).
- Scrollable body:
  - Active Account compact card (email, surface badge, weekly `% left` / `% used` + bar, 5h limit + reset countdown, inline `Align IDE` / `Align App` when split).
  - Combined Gemini Pool mini-card (`remaining_pct%` left, `consumed_pct%` used of `total_capacity_pct%`, segmented multi-account color bar matching `HeroSummary.jsx`).
  - Accounts list sorted active-first then highest remaining `%` (Claude/GPT filtered out) with 1-click **Switch** button (no `window.confirm`, inline spinner + status toast line).
  - Quick toggles row: **IP / Geo-Shield** pill (`POST /api/shield { enabled }`) and **Balancer** pill (`POST /api/balancer { enabled }`).
- Footer bar: `Open Full Dashboard` link and `Quit` button (IPC `quit`).
- `Escape` keydown listener → sends `{"cmd":"hide_popover"}` via `window.ipc?.postMessage`.
- Window `focus` / `visibilitychange` listener → silent refresh (`loadData(false)`).
- Graceful empty/error states and `Number.isFinite` guards everywhere.

- [ ] **Step 2: Route `/?view=tray` in `frontend/src/main.jsx`**

Check `new URLSearchParams(window.location.search).get('view') === 'tray'`; if true, ensure `document.documentElement.classList.add('dark')` and render `<TrayPopover />`, else render `<App />`.

- [ ] **Step 3: Build frontend, sync `src/web/dist/`, and run web tests**

Run:
```bash
cd frontend && npm run build && cd .. && rsync -a --delete frontend/dist/ src/web/dist/ && cargo test --lib web
```
Expected: Vite build succeeds; `cargo test --lib web` passes all tests.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/TrayPopover.jsx frontend/src/main.jsx frontend/dist src/web/dist
git commit -m "feat(frontend): add compact Obsidian Telemetry TrayPopover view at ?view=tray"
```

---

### Task 5: macOS `wry` Popover Host & Minimal Right-Click Menu (`src/tray/macos.rs`)

**Files:**
- Modify: `src/tray/macos.rs`

**Interfaces:**
- Consumes: `src/tray/popover.rs` (`POPOVER_*`, `PopoverRect`, `PopoverIpcCommand`, `compute_popover_position`, `parse_popover_ipc_message`), `QuotaIndicator::menu_bar_title`.

- [ ] **Step 1: Simplify `build_macos_menu` to the minimal 3-item fallback menu**

Keep `Open Web Dashboard`, `Refresh Quotas`, separator, and `Quit` (clean, emoji-free labels).

- [ ] **Step 2: Wire `TrayIconEvent` left-click toggle, `set_title(menu_bar_title)`, and `tao` + `wry` popover window**

- Set `.with_show_menu_on_left_click(false)` and `.with_title(st.indicator.menu_bar_title())` on `TrayIconBuilder` (and update `ti.set_title(...)` on `MacTrayEvent::UpdateState`).
- Install `TrayIconEvent::set_event_handler` forwarding `Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. }` into `MacTrayEvent::TogglePopover(PopoverRect { ... })`.
- Lazily build (or hide at init) a frameless, always-on-top, non-resizable `360×540` `tao` window + `wry::WebViewBuilder` loading `POPOVER_URL` with `#07090f` background color:
  - `with_ipc_handler` parses via `parse_popover_ipc_message` and routes `OpenDashboard` / `Quit` to `cmd_tx`, or hides on `HidePopover`.
  - `with_navigation_handler` allows only `http://localhost:8765` / `http://127.0.0.1:8765` inside the WebView and opens any external `http(s)` URL via `open::that`.
- Position under `rect` via `compute_popover_position` using the active monitor geometry.
- Hide on `WindowEvent::Focused(false)` recording `last_hidden_at = Some(Instant::now())`; ignore blur-reopen race when `TogglePopover` arrives within `150ms` of blur-hide.

- [ ] **Step 3: Check compilation & run macOS unit tests**

Run: `cargo test --lib tray`
Expected: PASS (all tray unit tests pass).

- [ ] **Step 4: Commit**

```bash
git add src/tray/macos.rs
git commit -m "feat(tray): attach frameless wry Obsidian popover and live title on macOS"
```

---

### Task 6: Linux `ksni` Polish & `linux-popover` Host (`src/tray/applet.rs`, `src/tray/linux_popover.rs`, `src/tray/mod.rs`, `src/main.rs`)

**Files:**
- Modify: `src/tray/applet.rs`
- Create: `src/tray/linux_popover.rs`
- Modify: `src/tray/mod.rs`
- Modify: `src/main.rs`

**Interfaces:**
- Consumes: `src/tray/popover.rs`
- Produces:
  - `TrayCommand::TogglePopover(Option<(i32, i32)>)` variant (for Linux popover toggle; `activate(x, y)` emits it when `popover_enabled` is true on `TrayState`).
  - `#[cfg(all(target_os = "linux", feature = "linux-popover"))] pub fn run_linux_tray_with_daemon(...) -> Result<(), TrayError>` mirroring `run_macos_tray_with_daemon` (main-thread `tao`+`wry`, Tokio worker thread for `ksni` + web server + daemon).

- [ ] **Step 1: Add `TrayCommand::TogglePopover`, `popover_enabled` flag, and polish `AntigravityTray::menu()` in `src/tray/applet.rs`**

- Clean excessive emoji/bracket prefixes in `AntigravityTray::menu()` (keep `"Open Web Dashboard"`, pool summary, `"🔄 Switch Account"` submenu labels intact so existing switch tests stay clear and green).
- When `st.popover_enabled` is true, prepend `"Open Telemetry Popover"` sending `TrayCommand::TogglePopover(None)` so GNOME AppIndicator users can open the popover via DBusMenu.
- Handle `TrayCommand::TogglePopover` in `src/tray/mod.rs::handle_tray_command` and `src/tray/macos.rs::handle_macos_tray_command` (no-op / proxy forward as appropriate).

- [ ] **Step 2: Create `src/tray/linux_popover.rs` gated on `#[cfg(all(target_os = "linux", feature = "linux-popover"))]`**

Mirror `src/tray/macos.rs`: `tao` event loop on the main thread, Tokio worker running `start_web_server(8765)`, `ksni` service, and optional daemon feed; `wry::WebViewBuilder` loading `POPOVER_URL` with `#07090f` background, IPC handler (`OpenDashboard`, `HidePopover`, `Quit`), navigation guard, `compute_popover_position` on X11 (falling back to compositor placement when `(x, y)` is unavailable / on Wayland), and graceful fallback to `run_tray_with_feed` if WebView init fails.

- [ ] **Step 3: Wire `run_linux_tray_with_daemon` in `src/main.rs` (`#[cfg(all(target_os = "linux", feature = "linux-popover"))]`)**

- [ ] **Step 4: Run `cargo fmt --check` and full `cargo test --lib`**

Run: `cargo fmt -- --check && cargo test --lib`
Expected: PASS.

- [ ] **Step 5: Commit & install**

```bash
git add src/tray/ src/main.rs
git commit -m "feat(tray): polish Linux ksni menu and add linux-popover wry host"
./install.sh
```
Expected: Clean commit, `./install.sh` builds the release binary with the new `wry` macOS popover, installs `/Users/saber/.local/bin/agy-token`, and restarts the LaunchAgent.
