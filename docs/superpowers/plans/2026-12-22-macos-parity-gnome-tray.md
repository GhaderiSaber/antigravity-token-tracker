# macOS-Parity GNOME Shell Telemetry Tray Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the Ubuntu/GNOME Shell 50 top-bar extension to achieve visual, layout, icon, interaction, and live-data parity with the macOS menu bar tray (`src/tray/macos.rs`, `src/tray/icon.rs`, and `frontend/src/components/TrayPopover.jsx`), packaged canonically in the repo and installed by `install.sh`.

**Architecture:** Store the GNOME Shell 46–50 ESM extension under `gnome-extension/antigravity-telemetry@antigravity.local/` and split it into four focused modules: pure data/formatting/SSE logic (`telemetryLogic.js`, unit-tested with `node --test`), Cairo circular quota gauge rendering matching `src/tray/icon.rs` (`gaugeIcon.js`), `Soup 3.0` HTTP/SSE client matching `src/web/server.rs` (`apiClient.js`), and the `PanelMenu.Button` Obsidian `360×540` popover + right-click context menu (`extension.js` + `stylesheet.css`). The systemd user service continues running `agy-token web --port 8765` (no duplicate `ksni` AppIndicator icon and no ~550 MB WebKitGTK overhead), while `install.sh` installs and enables the extension automatically on GNOME.

**Tech Stack:** GNOME Shell 50.1 (GJS ESM, St, Clutter, Cairo, Soup 3.0, Gio, GLib), Node.js built-in test runner (`node --test`), Bash (`install.sh`), existing Rust Axum backend (`http://localhost:8765`).

**Spec:** Parity target derived directly from `src/tray/macos.rs`, `src/tray/icon.rs`, `src/tray/popover.rs`, `src/web/server.rs`, `frontend/src/components/TrayPopover.jsx`, `frontend/src/components/trayAccountUtils.js`, `frontend/src/hooks/useLiveTicker.js`, and `assets/logo.svg`.

## Global Constraints

- Extension UUID: `antigravity-telemetry@antigravity.local`; `shell-version`: `["46", "47", "48", "49", "50"]`.
- Target popover size: `360px` wide × `540px` max height; canvas `#07090f`, header/footer `#0a0e17`, cards `#0d121d`, hairline borders `rgba(255, 255, 255, 0.08)`.
- Semantic quota palette (matching `src/tray/icon.rs` & `TrayPopover.jsx`): emerald `#34d399` (>50%), sky `#38bdf8` (>25%), amber `#f59e0b` (>10%), rose `#fb7185` (≤10% or exhausted), muted `#94a3b8`.
- 8-color pool segment palette (exact order from `TrayPopover.jsx`): `['#34d399', '#38bdf8', '#818cf8', '#a78bfa', '#22d3ee', '#f59e0b', '#fb7185', '#2dd4bf']`.
- API contracts must match `src/web/server.rs` verbatim: `GET /api/quota`, `GET /api/quota?force=true`, `GET /api/events` (SSE), `POST /api/switch?email=<enc>&surface=both`, `POST /api/sync-surfaces?target=ide|desktop`, `POST /api/shield` JSON `{"enabled": bool}`, `POST /api/balancer` JSON `{"enabled": bool}`.
- Pure logic module `telemetryLogic.js` must contain zero `gi://` or `resource://` imports so `node --test` executes it directly.
- All timers (`GLib.timeout_add_seconds`) and `Gio.Cancellable` / `Soup.Session` requests must be cleanly stopped and aborted in `disable()` / `destroy()`.
- The 1-second live countdown ticker runs **only** while the popover menu is open (zero idle CPU when closed).
- Do not modify `src/tray/macos.rs`, `src/web/server.rs`, or `frontend/` — reuse the existing backend as-is.
- Never shell-interpolate dynamic values; use fixed argv arrays with `Gio.Subprocess` for `systemctl --user stop antigravity-token-tracker.service`.

## Review Focus

1. **Flat vs nested API config shape:** `/api/quota` returns top-level `shield.enabled` and `balancer.enabled`, whereas `/api/shield` and `/api/balancer` nest them under `.config`; reading `shield.config.enabled` silently displays `OFF` even when Shield is `ON` — pinned by Task 1 tests.
2. **Non-finite, missing, negative, or >100% quota values:** `NaN`, `null`, `undefined`, `-5`, or `150` must clamp safely to `null` or `0..=100` without crashing Cairo drawing or rendering `NaN%` — pinned by Task 1 and Task 2 checks.
3. **Split-session and case-insensitive email matching:** `desktop.email` and `ide.email` differing only in case must count as `Synced` (not `Split Session`), and differing emails must expose `Align IDE` / `Align App` buttons — pinned by Task 1 tests.
4. **Partial or malformed SSE chunks:** Chunked `data: {...}\n\n` frames split across reads, heartbeat comments (`: keep-alive`), or invalid JSON must not drop valid events or throw inside GJS — pinned by Task 1 tests.
5. **Reinstall drift and Wayland extension loading:** Running `./install.sh` must copy all extension files (including new modules and `assets/logo.svg`), keep the systemd unit on `agy-token web --port 8765` (never reverting to `tray`), call `systemctl --user restart`, and handle GNOME Shell's Wayland reload limitation gracefully — pinned by Task 5 verification.

---

### File Map

- Create: `gnome-extension/antigravity-telemetry@antigravity.local/metadata.json` — Extension manifest (`uuid`, `shell-version`, `url`).
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/icons/antigravity-logo.svg` — Copy of `assets/logo.svg` for the popover header.
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/telemetryLogic.js` — Pure ESM helpers (quota extraction, sorting, reset formatting, active/split session view-model, gauge color/fraction math, SSE frame parser).
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/gaugeIcon.js` — Cairo renderer implementing the exact `src/tray/icon.rs` circular quota gauge + Delta emblem.
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/apiClient.js` — `Soup 3.0` HTTP/JSON helper and streaming SSE client with 5s reconnect and clean cancellation.
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/stylesheet.css` — Obsidian `360×540` theme matching `TrayPopover.jsx`.
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/extension.js` — `PanelMenu.Button`, left-click popover, right-click macOS context menu, middle-click refresh, 1s open-only ticker, action handlers.
- Create: `tests/gnome_extension/telemetryLogic.test.mjs` — `node --test` unit test suite for `telemetryLogic.js`.
- Modify: `install.sh:80-118` — Install extension directory & icon on Linux/GNOME, pre-enable in `gsettings`, switch systemd unit to `agy-token web --port 8765`, and restart service cleanly.

---

### Task 1: Pure Telemetry Logic Module & Unit Tests

**Files:**
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/telemetryLogic.js`
- Test: `tests/gnome_extension/telemetryLogic.test.mjs`

**Interfaces:**
- Consumes: Raw `/api/quota` JSON object and SSE text chunks.
- Produces:
  - `SEGMENT_COLORS`: `string[]` (exact 8-color array from `TrayPopover.jsx`).
  - `SSE_RELOAD_EVENTS`: `Set<string>` (`quota_updated`, `account_switched`, `surfaces_synced`, `shield_updated`, `balancer_updated`, `balancer_rotated`).
  - `clampPct(raw: unknown): number | null`
  - `toneForPct(pct: number | null): 'emerald' | 'sky' | 'amber' | 'rose' | 'muted'`
  - `hexForTone(tone: string): string`
  - `menuBarTitle(pct: number | null): string` (`"86%"`, `"0%"` for exhausted/≤0, `"--%"` when null/offline)
  - `shortEmail(email: string): string`
  - `getGeminiGroup(account: object | null): object | null`
  - `getWeeklyPct(account: object | null): number | null`
  - `getFiveHourPct(account: object | null): number | null`
  - `parseResetTimestamp(isoStr: string | null, nowObj?: Date): { diffSecs: number }`
  - `formatCountdown(seconds: number): string` (`"Resetting now"`, `"Xd Xh Xm Xs"`, `"Xh Xm Xs"`, `"Xm Xs"`, `"Xs"`)
  - `buildSortedTrayAccounts(accountsMap: object): Array<object>` (sorted by `fiveHourPct` desc, `weeklyPct` desc, `email` asc — exact parity with `trayAccountUtils.js`)
  - `formatAccountResets(item: object, now: Date): { surfaceLabel: string | null, weeklyLabel: string, fiveHourLabel: string }`
  - `deriveTrayViewModel(data: object | null, now?: Date): object` (returns `{ hasDesktop, hasIde, isSplit, activeSurface, activeEmail, activeWeeklyPct, activeUsedPct, activeFiveHourPct, activeWeeklyResetLabel, activeFiveResetLabel, panelPct, poolCount, poolRemaining, poolConsumed, poolTotal, sortedAccounts, poolSegments, isShieldOn, isRestricted, countryCode, geoFlag, isBalancerOn, balancerStrat }`; handles flat `shield.enabled`/`balancer.enabled` and `.config.enabled` fallback)
  - `createSseParser(onEvent: (payload: object) => void): { push(chunk: string): void, reset(): void }`

- [ ] **Step 1: Write the failing test suite `tests/gnome_extension/telemetryLogic.test.mjs`**

Include tests asserting:
- `clampPct` handles `null`, `undefined`, `NaN`, `-5` → `0`, `150` → `100`, `85.4` → `85.4`.
- `toneForPct` boundaries: `null` → `'muted'`, `0`/`10` → `'rose'`, `10.1`/`25` → `'amber'`, `25.1`/`50` → `'sky'`, `50.1`/`100` → `'emerald'`.
- `menuBarTitle`: `85.6` → `'86%'`, `0` → `'0%'`, `null` → `'--%'`.
- `buildSortedTrayAccounts` sorts by `fiveHourPct` desc, then `weeklyPct` desc, then `email` asc.
- `formatAccountResets` produces exact `'App + IDE'`, `'App'`, `'IDE'`, `null`, `'Refill ...'`, `'Cached'`, `'Ready'`, `'Resets ...'`, `'Full'`, `''`.
- `deriveTrayViewModel` handles:
  - flat `shield: { enabled: true }` and `balancer: { enabled: true, strategy: 'expiry_first' }` → `isShieldOn: true`, `isBalancerOn: true`, `balancerStrat: 'EXPIRY FIRST'`;
  - nested fallback `shield: { config: { enabled: true } }` → `isShieldOn: true`;
  - case-insensitive matching `desktop.email: 'User@Example.com'`, `ide.email: 'user@example.com'` → `isSplit: false`;
  - distinct emails `desktop.email: 'a@example.com'`, `ide.email: 'b@example.com'` → `isSplit: true`;
  - `poolSegments` sorted descending by `weeklyPct` excluding `null`.
- `createSseParser` handles:
  - chunk split mid-JSON across two `push()` calls;
  - `: keep-alive\n\n` comment frames ignored;
  - malformed JSON ignored without throwing;
  - `data: {"type":"quota_updated"}\n\n` emits `{ type: 'quota_updated' }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/gnome_extension/telemetryLogic.test.mjs`
Expected: FAIL with module not found (`telemetryLogic.js`).

- [ ] **Step 3: Implement `gnome-extension/antigravity-telemetry@antigravity.local/telemetryLogic.js`**

Export every constant and function listed in **Interfaces** above. Keep parity with `frontend/src/components/trayAccountUtils.js` and `frontend/src/hooks/useLiveTicker.js`, and handle both flat and nested `shield`/`balancer` shapes inside `deriveTrayViewModel`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/gnome_extension/telemetryLogic.test.mjs`
Expected: PASS (all tests pass, 0 failures).

- [ ] **Step 5: Commit**

```bash
git add gnome-extension/antigravity-telemetry@antigravity.local/telemetryLogic.js tests/gnome_extension/telemetryLogic.test.mjs
git commit -m "feat(gnome-tray): add telemetry view-model, formatting, and SSE parser with tests"
```

---

### Task 2: Live Cairo Circular Quota Gauge Icon (`gaugeIcon.js`)

**Files:**
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/gaugeIcon.js`

**Interfaces:**
- Consumes: `clampPct`, `toneForPct`, `hexForTone` from `./telemetryLogic.js`.
- Produces:
  - `drawQuotaGauge(cr, width, height, pct, online)`: draws the circular quota gauge centered in `width × height` matching `src/tray/icon.rs:render_tray_icon` geometry on a normalized 64×64 grid:
    - Scale uniformly by `Math.min(width, height) / 64.0`.
    - Inner dark obsidian disk (`center=(32,32)`, `r=21.5`, `rgba(11, 16, 27, 0.94)`).
    - Track ring (`r=25`, `lineWidth=8`, `rgba(148, 163, 184, 0.42)`).
    - Semantic progress arc clockwise from 12 o'clock (`-Math.PI / 2` to `-Math.PI / 2 + 2π * fraction`) with semantic RGB (or muted `#94a3b8` when `!online` / `pct === null`).
    - White Delta polygon (`#f8fafc`): `(32,18), (44,41), (37.6,41), (32,29.8), (26.4,41), (20,41)`.
    - Semantic core dot (`center=(32,40.8)`, `r=2.6`).

- [ ] **Step 1: Write `gnome-extension/antigravity-telemetry@antigravity.local/gaugeIcon.js`**

Implement `drawQuotaGauge(cr, width, height, pct, online)` using pure Cairo calls (`cr.save()`, `cr.translate()`, `cr.scale()`, `cr.arc()`, `cr.moveTo()`, `cr.lineTo()`, `cr.closePath()`, `cr.fill()`, `cr.stroke()`, `cr.restore()`). Clamp `pct` with `clampPct(pct)` and guard non-positive `width`/`height` (early return).

- [ ] **Step 2: Verify module syntax**

Run: `node --check gnome-extension/antigravity-telemetry@antigravity.local/gaugeIcon.js`
Expected: Exit code 0, no output.

- [ ] **Step 3: Commit**

```bash
git add gnome-extension/antigravity-telemetry@antigravity.local/gaugeIcon.js
git commit -m "feat(gnome-tray): add Cairo circular quota gauge renderer matching macOS icon"
```

---

### Task 3: `Soup 3.0` HTTP & Streaming SSE Client (`apiClient.js`)

**Files:**
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/apiClient.js`

**Interfaces:**
- Consumes: `createSseParser`, `SSE_RELOAD_EVENTS` from `./telemetryLogic.js`.
- Produces:
  - `API_BASE = 'http://localhost:8765'`
  - `class ApiClient`:
    - `constructor({ onSseStateChange, onSseEvent })`
    - `fetchQuota(force = false): Promise<object>` → `GET /api/quota` or `GET /api/quota?force=true`
    - `switchAccount(email: string, surface = 'both'): Promise<object>` → `POST /api/switch?email=${encodeURIComponent(email)}&surface=${encodeURIComponent(surface)}`
    - `syncSurfaces(target: 'ide' | 'desktop'): Promise<object>` → `POST /api/sync-surfaces?target=${encodeURIComponent(target)}`
    - `setShieldEnabled(enabled: boolean): Promise<object>` → `POST /api/shield` with JSON `{ enabled }`
    - `setBalancerEnabled(enabled: boolean): Promise<object>` → `POST /api/balancer` with JSON `{ enabled }`
    - `startSse(): void` → opens streaming `Soup.Session.send_async` on `GET /api/events`, reads chunks recursively with `read_bytes_async(4096, ...)`, feeds `createSseParser`, sets connected state on HTTP 200 / `connected` event, calls `onSseEvent(payload)` when `SSE_RELOAD_EVENTS.has(payload.type)`, and reconnects after 5s on error/EOF unless destroyed.
    - `destroy(): void` → sets `_destroyed = true`, cancels active `Gio.Cancellable`, removes reconnect timer, and aborts both HTTP and SSE `Soup.Session` instances.

- [ ] **Step 1: Write `gnome-extension/antigravity-telemetry@antigravity.local/apiClient.js`**

Use a dedicated `Soup.Session({ timeout: 0 })` for SSE streaming (so keep-alive streams do not hit the 12s request timeout) and a separate `Soup.Session({ timeout: 12 })` for JSON requests. Decode UTF-8 chunks with `new TextDecoder('utf-8')` in streaming mode (`{ stream: true }`). Ensure `destroy()` guards against double-free and clears every `GLib` timeout ID.

- [ ] **Step 2: Verify module syntax**

Run: `node --check gnome-extension/antigravity-telemetry@antigravity.local/apiClient.js`
Expected: Exit code 0, no output.

- [ ] **Step 3: Commit**

```bash
git add gnome-extension/antigravity-telemetry@antigravity.local/apiClient.js
git commit -m "feat(gnome-tray): add Soup 3.0 API and streaming SSE client"
```

---

### Task 4: Obsidian `360×540` Popover UI, Context Menu & Extension Entrypoint

**Files:**
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/metadata.json`
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/icons/antigravity-logo.svg` (copied from `assets/logo.svg`)
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/stylesheet.css`
- Create: `gnome-extension/antigravity-telemetry@antigravity.local/extension.js`

**Interfaces:**
- Consumes: `telemetryLogic.js`, `gaugeIcon.js`, `apiClient.js`.
- Produces: Complete GNOME Shell 46–50 extension with exact macOS parity:
  - **Top bar:** `St.DrawingArea` (`18×18`, calling `drawQuotaGauge`) + `St.Label` (`menuBarTitle(vm.panelPct)`).
  - **Mouse interaction (`vfunc_event`):**
    - Left-click (button 1): toggles anchored Obsidian telemetry popover (`this.menu`).
    - Right-click (button 3): toggles secondary macOS-parity context menu (`Open Web Dashboard`, `Refresh Quotas`, separator, `Quit`).
    - Middle-click (button 2): triggers `_loadData(true)`.
  - **Popover layout (exact `TrayPopover.jsx` order, `360px` wide × `540px` max height):**
    1. Header (`#0a0e17`): `24×24` Orbital Delta SVG logo, `Antigravity`, `LIVE`/`POLL` pill (pulsing-style emerald dot when SSE connected), Refresh button, Open Dashboard button.
    2. Conditional inline status bar (3.2s timeout, emerald ok / rose err with warning icon).
    3. Scrollable body (`St.ScrollView`):
       - **Active Account Card** (`#0d121d`): `ACTIVE ACCOUNT` sky dot + surface badge (`App + IDE Synced` / `Split Session` / `Desktop` / `IDE`), email, big weekly `%` + `left` + rose `% used`, weekly progress bar + `Weekly limit` / `Refill ...`, divider + `5h Rolling` `% left` + progress bar + `Resets ...`/`Full`/`N/A`, conditional `Align IDE` / `Align App` buttons when `vm.isSplit`.
       - **Gemini Pool Mini-Card** (`#0d121d`): `GEMINI POOL (N accts)` + `600% cap`, big emerald remaining `% left` + rose `% used`, **8-color segmented progress bar** using `SEGMENT_COLORS` weighted by `seg.weeklyPct / poolTotal`.
       - **Accounts List:** `ACCOUNTS (N)`, sorted by `buildSortedTrayAccounts`; each row has short email + surface badge (`App + IDE` / `App` / `IDE`), **2-column `W` and `5h` mini bars with live countdowns**, and right-side `Active` pill (only when `isDesktop && isIde`) or `Switch` button (calling `switchAccount(email, 'both')`).
       - **Quick Toggles 2-column row:** Shield button (`{geoFlag} {countryCode} · ON/OFF`, rose when restricted, emerald when on, slate when off) + Balancer button (`{balancerStrat}` purple when on, `BAL: OFF` when off).
    4. Footer (`#0a0e17`): `Open Full Dashboard` (sky-400) + `Quit` (stops `antigravity-token-tracker.service` via `Gio.Subprocess` fixed argv `['systemctl', '--user', 'stop', 'antigravity-token-tracker.service']` and closes menu).
  - **Timers:**
    - 1s live countdown ticker starts on `menu` open and stops on `menu` close (plus `destroy()`).
    - 60s fallback poll timer refreshes silently when SSE is disconnected (always cleaned up on `destroy()`).
  - **Menu manager:** Register the right-click `PopupMenu.PopupMenu` with `this._menuManager = new PopupMenu.PopupMenuManager(this)` so clicking outside dismisses it cleanly, and destroy both menus cleanly in `destroy()`.

- [ ] **Step 1: Copy `assets/logo.svg` and write `metadata.json`**

Run: `mkdir -p gnome-extension/antigravity-telemetry@antigravity.local/icons && cp assets/logo.svg gnome-extension/antigravity-telemetry@antigravity.local/icons/antigravity-logo.svg`
Create `metadata.json` with `uuid: "antigravity-telemetry@antigravity.local"`, `name: "Antigravity Telemetry Popover"`, `shell-version: ["46", "47", "48", "49", "50"]`, `url: "http://localhost:8765"`.

- [ ] **Step 2: Write `gnome-extension/antigravity-telemetry@antigravity.local/stylesheet.css`**

Style `.agy-popup-menu .popup-menu-content` (`#07090f`, `border-radius: 14px`, `border: 1px solid rgba(255, 255, 255, 0.08)`), `.agy-root` (`width: 360px; max-height: 540px`), `.agy-header`/`.agy-footer` (`#0a0e17`), `.agy-card`/`.agy-account-row` (`#0d121d`), `.agy-mini-grid` (`spacing: 8px` 2-col row for `W`/`5h`), `.agy-segmented-track`, `.agy-toggle-shield-on`/`.agy-toggle-restricted`/`.agy-toggle-balancer-on`, `.agy-align-btn`, and `.agy-status-ok`/`.agy-status-err`.

- [ ] **Step 3: Write `gnome-extension/antigravity-telemetry@antigravity.local/extension.js`**

Wire `AntigravityIndicator` (`PanelMenu.Button`), `St.DrawingArea` (`repaint` → `drawQuotaGauge`), left/right/middle click handling via `vfunc_event`, `ApiClient` (with SSE driving `LIVE`/`POLL` pill and reload events), open-only 1s ticker updating countdown labels (or re-rendering efficiently while preserving scroll position via `scroll.get_vscroll_bar().get_adjustment().get_value()`), and clean teardown in `destroy()`.

- [ ] **Step 4: Validate JSON and JS syntax**

Run: `python3 -m json.tool gnome-extension/antigravity-telemetry@antigravity.local/metadata.json >/dev/null && node --check gnome-extension/antigravity-telemetry@antigravity.local/extension.js && echo OK`
Expected: `OK` (exit code 0).

- [ ] **Step 5: Commit**

```bash
git add gnome-extension/antigravity-telemetry@antigravity.local/metadata.json gnome-extension/antigravity-telemetry@antigravity.local/icons/antigravity-logo.svg gnome-extension/antigravity-telemetry@antigravity.local/stylesheet.css gnome-extension/antigravity-telemetry@antigravity.local/extension.js
git commit -m "feat(gnome-tray): build macOS-parity Obsidian Telemetry popover and context menu"
```

---

### Task 5: Installer Integration & End-to-End Verification

**Files:**
- Modify: `install.sh:80-118`

**Interfaces:**
- Consumes: `gnome-extension/antigravity-telemetry@antigravity.local/` directory from Tasks 1–4.
- Produces: Idempotent `install.sh` Linux/GNOME branch that:
  1. When `gnome-shell` is installed and `$SCRIPT_DIR/gnome-extension/antigravity-telemetry@antigravity.local` exists, copies it cleanly into `$HOME/.local/share/gnome-shell/extensions/antigravity-telemetry@antigravity.local` (`rm -rf` target dir first to avoid stale files).
  2. Enables `antigravity-telemetry@antigravity.local` via `gnome-extensions enable` if already recognized, or appends it to `org.gnome.shell enabled-extensions` via `gsettings` + Python `ast.literal_eval` (idempotent, preserves existing extensions).
  3. Configures `antigravity-token-tracker.service` with `ExecStart=$TARGET_BIN web --port 8765` (no duplicate `ksni` icon), reloads systemd, enables & restarts the service.
  4. Prints a clear notice if `gnome-extensions info` still reports `doesn't exist` (telling the user to log out and back in once on Wayland).

- [ ] **Step 1: Update `install.sh` GNOME extension installation block**

Replace the existing `if [ -d "$GNOME_EXT_DIR" ]; then` block in `install.sh:81-91` with source-copy + idempotent enable + `web --port 8765` systemd unit + `restart`. Keep the existing non-GNOME `tray --interval 60` fallback intact.

- [ ] **Step 2: Validate `install.sh` syntax and run unit tests**

Run: `bash -n install.sh && node --test tests/gnome_extension/telemetryLogic.test.mjs`
Expected: `bash -n` exits 0; all `node --test` assertions PASS.

- [ ] **Step 3: Sync extension into `~/.local/share/gnome-shell/extensions/` and verify service + API**

Run:
```bash
rm -rf "$HOME/.local/share/gnome-shell/extensions/antigravity-telemetry@antigravity.local"
cp -r gnome-extension/antigravity-telemetry@antigravity.local "$HOME/.local/share/gnome-shell/extensions/"
systemctl --user daemon-reload && systemctl --user restart antigravity-token-tracker.service
systemctl --user is-active antigravity-token-tracker.service
curl -s http://localhost:8765/api/quota | python3 -c "import sys,json; d=json.load(sys.stdin); assert 'accounts' in d and 'pool_summary' in d and 'shield' in d and 'balancer' in d; print('API OK:', len(d['accounts']), 'accounts')"
ls -la "$HOME/.local/share/gnome-shell/extensions/antigravity-telemetry@antigravity.local"
```
Expected: `active`, `API OK: <N> accounts`, and all extension files present (`metadata.json`, `extension.js`, `stylesheet.css`, `telemetryLogic.js`, `gaugeIcon.js`, `apiClient.js`, `icons/antigravity-logo.svg`).

- [ ] **Step 4: Commit `install.sh`**

```bash
git add install.sh
git commit -m "build(install): install and enable macOS-parity GNOME Telemetry extension automatically"
```
(Note for user after deployment: on Wayland, log out and log back in once so GNOME Shell loads the updated extension modules, and verify left-click popover, right-click context menu, live circular gauge icon, SSE `LIVE` badge, segmented pool bar, dual `W`/`5h` bars, and toggle pills.)
