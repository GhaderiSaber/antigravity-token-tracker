# Obsidian Telemetry Tray Popover Design (macOS & Linux)

**Date:** 2026-12-19
**Size:** Project (Native Popover Host + Modern Menu Bar Icon + Compact React View)
**Status:** Draft (Pending Builder Check & User Approval)

## Intent & Why
The current system tray feels dated: a flat `48×48` primary-colored lightning ring with no menu bar percentage text, opening a plain OS native menu (`muda` on macOS / `ksni` on Linux) cluttered with emoji prefixes and bracketed text (`[Shield: ON]`, `[OFF - watermark]`).

Users want the tray on **both macOS and Linux** to feel like a modern native menu bar companion matching the **Obsidian Telemetry** web dashboard (`#07090f` dark canvas, 1px hairline surfaces, crisp `tabular-nums`, segmented Gemini pool bar, live countdowns, and 1-click account switching).

## Goals, Non-Goals, and Anti-Goals
- **Goals:**
  - Replace the left-click dropdown on **macOS** and **Linux** with a frameless, always-on-top, dark **Obsidian Telemetry popover panel** (`360×540` logical px) powered by `wry = "0.51"` (paired with `tao = "0.33"`) loading `http://localhost:8765/?view=tray`.
  - Build a dedicated compact React view (`TrayPopover.jsx`) reusing the existing Obsidian design tokens (`index.css`), `useLiveTicker`, live SSE (`/api/events`), and existing `/api/*` endpoints — with **zero** visual duplication across two UI codebases.
  - Upgrade the menu bar / tray icon (`src/tray/icon.rs`) to an anti-aliased Retina-crisp (`64×64`) Obsidian-palette ring (emerald/sky/amber/rose with subtle dark track and clean bolt glyph), plus a compact live percentage readout beside the icon on macOS (`with_title("68%")`).
  - Keep a minimal, clean native **right-click** fallback menu (`Open Web Dashboard`, `Refresh Quotas`, `Quit`) on macOS (and inside `ksni` on Linux if the popover cannot be created in a headless/unsupported session).
  - Auto-dismiss the popover when clicking outside (focus loss / blur), pressing `Esc`, or clicking the tray icon again while open.
- **Non-Goals:**
  - Replacing the full web dashboard (`http://localhost:8765/`).
  - Building a pure-Rust (`egui`/`softbuffer`) duplicate of the Obsidian UI.
  - Adding Claude or GPT quota groups/models (excluded consistently with the web dashboard & CLI).
  - Adding new HTTP control routes on `127.0.0.1:8765` for desktop lifecycle actions like `quit` (use `wry` IPC `window.ipc.postMessage` instead).
- **Anti-Goals:**
  - Leaving the app's native Dock/taskbar icon visible when opening the popover (`ActivationPolicy::Accessory` on macOS, `skip_taskbar` / undecorated tool window on Linux).
  - Showing blocking `window.alert()` / `window.confirm()` dialogs inside a `360px` popover.
  - Letting the popover open behind other windows or get clipped off the right/bottom edges of the screen.

## Constraints
- **Dependencies & Cargo Features *(Design call)*:**
  - Add `wry = "0.51"` (compatible with existing `tao = "0.33"`) unconditionally on **macOS** (uses built-in `WKWebView`, zero extra system packages).
  - On **Linux**, gate `tao = "0.33"` + `wry = "0.51"` behind an additive Cargo feature `linux-popover` so headless/CI Linux builds succeed without GTK/WebKit headers. `install.sh` automatically passes `--features linux-popover` when `pkg-config --exists webkit2gtk-4.1` succeeds and prints a clear install hint otherwise.
  - Keep `frontend/` free of new npm dependencies.
- **Embedded Assets:** After building `frontend/`, copy `frontend/dist/` → `src/web/dist/` so `RustEmbed` serves `/?view=tray` from the existing background Axum server on `127.0.0.1:8765`.
- **Platform Reality:**
  - **macOS:** `tray-icon` emits `TrayIconEvent::Click` with the icon's `rect` (`position`, `size`), enabling exact anchoring directly centered below the menu bar icon, clamped within the active monitor's bounds. Left-click toggles the popover; right-click opens the minimal native fallback menu (`with_show_menu_on_left_click(false)`).
  - **Linux:** `ksni`'s `activate(x, y)` sends a toggle command to the `tao` + `wry` popover thread. On X11, position near `(x, y)` clamped to screen bounds; on Wayland (where compositors restrict arbitrary window placement), let the compositor place/center the floating frameless popover. If WebView creation fails at runtime (e.g., missing display/WebKit), fall back cleanly to the existing `ksni` menu with a warning log.
- **WebView Security:** Restrict `wry` IPC messages to an explicit allowlist of typed commands (`open_dashboard`, `hide_popover`, `quit`), and only navigate external links (e.g., `ipwho.is`) via `open::that` instead of navigating the popover WebView away from `localhost:8765`.

## Approaches Considered
1. **Approach 1: Shared `wry` WebView Popover loading `/?view=tray` *(Selected)***
   - Uses `tao = "0.33"` + `wry = "0.51"` hosting the exact React Obsidian Telemetry view (`http://localhost:8765/?view=tray`).
   - *Trade-off:* Zero UI duplication and native `WKWebView` on macOS with zero extra runtime dependencies; Linux builds require `libwebkit2gtk-4.1-dev` and Wayland centers rather than pixel-pins the window.
2. **Approach 2: Pure-Rust Custom Popover (`egui` / `softbuffer`)**
   - *Trade-off:* Avoids WebKit on Linux, but duplicates the entire Obsidian Telemetry design system and state logic in Rust.
3. **Approach 3: Polished Native Menu + Chrome `--app` Mini Window**
   - *Trade-off:* No new Rust crates, but depends on an external Chromium browser and lacks native popover anchoring/auto-dismiss.

## Architecture & Component Design

### 1. Upgraded Menu Bar / Tray Icon & Title (`src/tray/icon.rs`)
- Increase rendered icon resolution from `48×48` to **`64×64`** with supersampled/distance-field anti-aliasing so the ring and bolt glyph look razor-sharp on Retina (2×) and HiDPI panels.
- Replace primary Google colors with the **Obsidian Telemetry** semantic palette:
  - `> 50%`: Emerald `#34d399` `(52, 211, 153)`
  - `25..=50%`: Sky `#38bdf8` `(56, 189, 248)`
  - `10..=25%`: Amber `#f59e0b` `(245, 158, 11)`
  - `<= 10%` or Exhausted: Rose `#fb7185` `(251, 113, 133)`
  - Track: crisp subtle slate ring `rgba(148, 163, 184, 0.35)`.
- Add `QuotaIndicator::menu_bar_title(self) -> String` returning concise rounded percentage text (e.g., `"69%"` or `"0%"`) for macOS `tray_icon.set_title(Some(...))`.

### 2. Popover Window Geometry & Helpers (`src/tray/popover.rs`)
Shared pure helpers (unit-testable without a GUI/display):
- Constants: `POPOVER_WIDTH: f64 = 360.0`, `POPOVER_HEIGHT: f64 = 540.0`, `POPOVER_GAP: f64 = 6.0`.
- `compute_popover_position(anchor_x, anchor_y, anchor_w, anchor_h, popover_w, popover_h, screen_x, screen_y, screen_w, screen_h) -> (f64, f64)` — centers horizontally beneath the icon (or above if anchor is in the bottom half of the screen, e.g. bottom Linux panels) and clamps inside the monitor bounds with an `8.0px` margin.
- `PopoverIpcCommand` enum (`OpenDashboard`, `HidePopover`, `Quit`) + `parse_popover_ipc_message(raw: &str) -> Option<PopoverIpcCommand>` validating JSON strings like `{"cmd":"open_dashboard"}`.

### 3. macOS Tray Popover Host (`src/tray/macos.rs`)
- Set `.with_show_menu_on_left_click(false)` on `TrayIconBuilder` so:
  - **Left-click** (`TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. }`) toggles the frameless `wry` popover window positioned via `compute_popover_position` under `rect` and calls `set_visible(true)` + `set_focus()`.
  - **Right-click** shows a stripped-down, emoji-free native fallback menu (`Open Web Dashboard`, `Refresh Quotas`, separator, `Quit`).
- Create the `tao` popover window **lazily on first click** (or hidden at startup with `with_visible(false)`), with:
  - `with_decorations(false)`, `with_always_on_top(true)`, `with_resizable(false)`, `with_inner_size(LogicalSize::new(360.0, 540.0))`.
  - Background color `#07090f` matching Obsidian canvas so there is never a white flash on open.
- Auto-hide rules:
  - Hide on `WindowEvent::Focused(false)` (debounced briefly ~120ms against the tray icon click itself so clicking the icon while open toggles closed rather than immediately reopening).
  - Hide on `Escape` (handled inside `TrayPopover.jsx` sending `hide_popover` IPC).
  - Keep `ActivationPolicy::Accessory` so no Dock icon appears.
- Handle `TrayIcon` updates: update both icon bitmap (`build_tray_icon_image`) and menu bar title (`ti.set_title(Some(st.indicator.menu_bar_title()))`).

### 4. Linux Tray Popover Host (`src/tray/mod.rs`, `src/tray/applet.rs`, `src/tray/linux_popover.rs`)
- **Main-thread ownership *(Design call)*:** On Linux with `--features linux-popover`, mirror macOS (`run_macos_tray_with_daemon`) by running the `tao` + `wry` event loop on the **main thread** (via `run_linux_tray_with_daemon`) and placing Tokio (`ksni`, web server on `8765`, daemon ticks) on a worker thread, avoiding fragile off-main-thread GTK3/WebKitGTK crashes. Keep `pub async fn run_tray_with_feed` intact for headless / non-popover builds and existing tests.
- Keep `ksni` `StatusNotifierItem` for D-Bus integration (`activate(x, y)` sends `TrayCommand::TogglePopover(Some((x, y)))` when `linux-popover` is enabled, otherwise `OpenDashboard`).
- If `tao` event loop or `wry` initialization fails at runtime (e.g., missing `DISPLAY`/`WAYLAND_DISPLAY`), log a warning and fall back cleanly to the `ksni`-only runner (`run_tray_with_feed`).
- **Linux `ksni` menu *(Design call)*:** Keep the existing full `ksni` menu items (summary, pool, Switch Account submenu, Shield, Failover, Balancer, Refresh, Quit) polished of excessive emoji prefixes and bracketed strings where safe (preserving existing switch-submenu behavior), and add an **`Open Telemetry Popover`** item at the top when the popover host is active so **Ubuntu/GNOME AppIndicator** users (where left-click opens the DBusMenu rather than firing `Activate`) can open the Obsidian popover in 1 click. On **macOS**, right-click opens the minimal 3-item fallback menu (`Open Web Dashboard`, `Refresh Quotas`, `Quit`).

### 5. Compact React Popover View (`frontend/src/components/TrayPopover.jsx` & `frontend/src/main.jsx`)
- In `frontend/src/main.jsx` (or `App.jsx`), detect `new URLSearchParams(window.location.search).get('view') === 'tray'` and render `<TrayPopover />` instead of the full desktop page.
- `TrayPopover.jsx` (`w-full h-screen flex flex-col bg-[#07090f] text-slate-100 overflow-hidden select-none`):
  - **Top Bar (`px-3.5 py-2.5 border-b border-white/[0.07]`):** `⚡ Antigravity` brand, live SSE indicator dot, compact **Refresh** icon button, and **Open Dashboard** button (calls IPC `open_dashboard`, with `window.open('/', '_blank')` fallback when viewed in a browser).
  - **Scrollable Body (`flex-1 overflow-y-auto px-3.5 py-3 space-y-3`):**
    1. **Active Account Compact Card:** email, surface pill (`Desktop` / `IDE` / `Synced`), weekly `% left` + `% used`, razor-sharp meter bar, live 5h limit & refill countdown, plus compact `Align IDE` / `Align App` buttons if surfaces are split.
    2. **Combined Gemini Pool Mini-Card:** `remaining_pct%` left vs. `consumed_pct%` used out of `total_capacity_pct%`, segmented multi-account color bar (matching `HeroSummary.jsx`).
    3. **Accounts List:** Compact rows sorted active-first then highest remaining `%` (Claude/GPT hidden). Each row shows email prefix, color-coded remaining `%`, thin meter bar, refill countdown, and 1-click **Switch** button (no `window.confirm` popup — immediate switch with inline spinner + compact toast/status line).
    4. **Quick Toggles Row:** Compact **IP / Geo-Shield** pill (`US · Shield ON/OFF`, click calls `POST /api/shield` with `{ enabled: !isShieldOn }`) and **Balancer** pill (`Balancer: OFF / STRAT`, click calls `POST /api/balancer` with `{ enabled: !isBalancerOn }`, preserving the saved rotation strategy *(Design call)*).
  - **Bottom Footer (`px-3.5 py-2 border-t border-white/[0.07]`):** `Open Full Dashboard` link and subtle `Quit` button (calls IPC `quit`).
- Press `Esc` inside `TrayPopover` → posts `{"cmd":"hide_popover"}` via `window.ipc?.postMessage(...)`.
- Fetches `/api/quota` on load, subscribes to `/api/events` SSE for instant updates, and silently refreshes when the popover regains focus (`window` `focus` / `visibilitychange`).

## Left to the Builder
- Exact CSS/Tailwind spacing, subtle transitions, and SVG bolt geometry / anti-aliasing implementation in `src/tray/icon.rs`.
- Structuring `macOS` click-vs-blur toggle debounce (e.g., recording `last_hidden_at: Instant`).
- Unit tests covering `compute_popover_position` (top bar macOS, bottom bar Linux, right/bottom screen clamping), `parse_popover_ipc_message` (valid, unknown, malformed JSON), `QuotaIndicator::menu_bar_title`, and anti-aliased `64×64` icon dimensions.
- **Updating `Cargo.toml` / `Cargo.lock`:** Add `wry = "0.51"` on macOS and optional `tao`/`wry` behind `linux-popover` on Linux; update `install.sh` to auto-enable `--features linux-popover` when `pkg-config --exists webkit2gtk-4.1` succeeds; keep `cargo fmt` + `cargo test` green.
