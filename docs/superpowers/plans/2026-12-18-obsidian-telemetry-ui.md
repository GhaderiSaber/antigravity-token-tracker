# Obsidian Telemetry Web UI Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign the web dashboard into an **Obsidian Telemetry** command center featuring a compact header pill dock + on-demand drawers, an Active Account + Combined Gemini Pool hero band, an Obsidian multi-account grid, and non-blocking feedback/dialogs.

**Architecture:** Pure React 18 + Tailwind CSS 3 + `lucide-react` rebuild on top of the existing Rust `/api/*` backend, synced into `src/web/dist/` for `RustEmbed`. Fixes existing frontend/backend contract mismatches (`POST /api/switch-best`, `POST /api/shield { enabled }`, `burnrate.accounts[email]?.primary`, and `DoctorReport` schema in `DiagnosticsModal`) without altering Rust endpoints.

**Tech Stack:** React 18.3, Tailwind CSS 3.4, Vite 6, `lucide-react`, native `<dialog>`.

**Spec:** `docs/superpowers/specs/2026-12-18-obsidian-telemetry-ui-design.md`

## Global Constraints
- Zero new runtime npm dependencies; zero Rust backend (`/api/*`) changes.
- Default `agy_theme` to `'dark'` when `localStorage.getItem('agy_theme')` is unset, while supporting Light mode via the header toggle.
- Never render removed Claude or GPT quota groups/models in `AccountCard` or `ModelDrawer`.
- Sync `frontend/dist/` into `src/web/dist/` after every build and verify `cargo test --lib web` passes.

## Review Focus
- `data == null` / initial loading or `accounts == {}` / `active_sessions == {}`: Hero shows graceful `"No active session detected"` and `"No Gemini quota data recorded"` states without throwing.
- Split Desktop vs. IDE sessions (`active_sessions.desktop.email !== active_sessions.ide.email`): Active Account Spotlight shows both surfaces clearly and exposes inline `Align IDE` / `Align App` triggers.
- `pool_summary.accounts_counted === 0` or non-finite values: segmented pool bar renders an empty track cleanly with `0.0%` guards (`Number.isFinite`).
- Blocking API failures (`POST /api/switch-best`, `POST /api/shield`, `GET /api/ip?refresh=true`, `/api/switch`, `/api/balancer/rotate`): errors surface in non-blocking `Toast` notifications instead of silent failure or `window.alert`.
- Keyboard `Esc` & click-outside dismissal on `ConfirmDialog`, `DiagnosticsModal`, and `HeaderDrawer` without leaving stuck modal overlays.

---

### Task 1: Obsidian Design Tokens & Base Styles

**Files:**
- Modify: `frontend/index.html`
- Modify: `frontend/tailwind.config.js`
- Modify: `frontend/src/index.css`

**Interfaces:**
- Produces: Obsidian dark (`#07090f`) and clean light (`#f8fafc`) CSS theme tokens, top radial ambient aura helper, `.obsidian-card` / `.tabular-nums` utility rules, and custom thin scrollbars.

- [ ] **Step 1: Update `frontend/index.html` and `frontend/tailwind.config.js`**

Update `index.html` body base classes (removing stale `bg-background text-gray-100`) and ensure `JetBrains Mono` + `Plus Jakarta Sans` are configured cleanly in `tailwind.config.js` with `obsidian` surface color tokens (`canvas: '#07090f'`, `surface: '#0d121d'`).

- [ ] **Step 2: Update `frontend/src/index.css`**

Define Obsidian base styles (`body` background `#07090f` in dark mode, `#f8fafc` in light mode, subtle top radial glow `.obsidian-aura`), `.tabular-nums`, `.obsidian-card` hairline border styling (`border-slate-200/90 dark:border-white/[0.08]`), and thin scrollbars.

- [ ] **Step 3: Verify Vite build succeeds**

Run: `cd frontend && npm run build`
Expected: PASS (`vite build` succeeds with 0 errors).

- [ ] **Step 4: Commit**

```bash
git add frontend/index.html frontend/tailwind.config.js frontend/src/index.css
git commit -m "style(frontend): configure Obsidian Telemetry design tokens and base CSS"
```

---

### Task 2: Non-Blocking `Toast`, Native `ConfirmDialog`, and `DiagnosticsModal` `DoctorReport` Fix

**Files:**
- Create: `frontend/src/components/Toast.jsx`
- Create: `frontend/src/components/ConfirmDialog.jsx`
- Modify: `frontend/src/components/DiagnosticsModal.jsx`

**Interfaces:**
- Produces:
  - `ToastStack({ toasts, onDismiss })` where each toast is `{ id, kind: 'success' | 'error' | 'info', title, message }`.
  - `ConfirmDialog({ request, onConfirm, onCancel })` where `request` is `null` or `{ title, message, confirmLabel, onExecute }`, using a native `<dialog>` ref (`showModal()` / `close()`).
  - `DiagnosticsModal({ isOpen, onClose })` consuming `/api/doctor?validate=true` `DoctorReport` (`{ overall_status, items: [{ component, status, details }], timestamp }`, with fallback if legacy keys appear).

- [ ] **Step 1: Create `frontend/src/components/Toast.jsx`**

Implement accessible bottom-right toast stack (`aria-live="polite"`) with Obsidian hairline styling, emerald/rose/sky accent icons, and dismiss button.

- [ ] **Step 2: Create `frontend/src/components/ConfirmDialog.jsx`**

Implement native `<dialog>` modal synced via `useEffect` (`dialog.showModal()` when `request` is non-null, `dialog.close()` when null), handling `onCancel` on `Esc` and backdrop clicks, with Cancel + Confirm buttons.

- [ ] **Step 3: Rewrite `frontend/src/components/DiagnosticsModal.jsx` for `DoctorReport` + Obsidian UI**

Map `diag.overall_status` and `diag.items` (`component`, `status`, `details`), plus `timestamp` formatting and a Re-run Audit button, styled in Obsidian dark/light hairline theme.

- [ ] **Step 4: Verify Vite build succeeds**

Run: `cd frontend && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/Toast.jsx frontend/src/components/ConfirmDialog.jsx frontend/src/components/DiagnosticsModal.jsx
git commit -m "feat(frontend): add Toast, native ConfirmDialog, and fix DiagnosticsModal DoctorReport mapping"
```

---

### Task 3: Compact Header Pill Dock, `HeaderDrawer`, and Obsidian Secondary Panels

**Files:**
- Modify: `frontend/src/components/Header.jsx`
- Create: `frontend/src/components/HeaderDrawer.jsx`
- Modify: `frontend/src/components/BalancerCard.jsx`
- Modify: `frontend/src/components/TrendChart.jsx`
- Modify: `frontend/src/components/RefillTimeline.jsx`

**Interfaces:**
- Consumes: `activeDrawer: 'shield' | 'balancer' | 'trend' | 'resets' | null`, `onToggleDrawer(panel)`, `onToggleShield()`, `onRefreshIp()`, `onUpdateStrategy(s)`, `onRotate()`, `history`, `accounts`, `now`.
- Produces:
  - `Header` compact single/dual-line command bar with interactive pills (`IP/Shield`, `Balancer`, `24h Trend`, `Resets`, `Diagnostics`), live SSE/sync indicator, sync interval select, theme toggle, Refresh, and `Auto-Switch Best`.
  - `HeaderDrawer` collapsible panel below `Header` supporting `Esc` to close and rendering Shield/IP details (IP, geo, compliance badge, `Refresh IP`, `ipwho.is` link, `Enable/Disable Shield`), `BalancerCard`, `TrendChart`, or `RefillTimeline`.

- [ ] **Step 1: Create `frontend/src/components/HeaderDrawer.jsx`**

Render the active secondary panel (`shield`, `balancer`, `trend`, or `resets`) in a crisp Obsidian drawer directly under `Header`, listening for `Escape` to close when open.

- [ ] **Step 2: Update `frontend/src/components/Header.jsx`**

Streamline `Header.jsx` into a compact Obsidian command bar with pill toggles showing active highlight state when their drawer is open, live clock + SSE dot + sync selector, theme button, Refresh, and `Auto-Switch Best`.

- [ ] **Step 3: Restyle `BalancerCard.jsx`, `TrendChart.jsx`, and `RefillTimeline.jsx` for Obsidian drawer embedding**

Remove redundant `mb-6` outer card margins (when embedded inside `HeaderDrawer`, or accept `embedded` prop) and apply Obsidian hairline borders, `tabular-nums`, and crisp contrast.

- [ ] **Step 4: Verify Vite build succeeds**

Run: `cd frontend && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/Header.jsx frontend/src/components/HeaderDrawer.jsx frontend/src/components/BalancerCard.jsx frontend/src/components/TrendChart.jsx frontend/src/components/RefillTimeline.jsx
git commit -m "feat(frontend): add compact Header pill dock and on-demand HeaderDrawer"
```

---

### Task 4: Hero Telemetry Band (`HeroSummary.jsx`)

**Files:**
- Create: `frontend/src/components/HeroSummary.jsx`
- Delete or supersede usage of: `KpiSummaryRow.jsx`, `SurfaceSyncBanner.jsx`, `RunoutBanner.jsx` (keep or remove unused files cleanly in Task 5 after switching `App.jsx`)

**Interfaces:**
- Consumes: `data` (`accounts`, `active_sessions`, `pool_summary`, `burnrate`, `recommendation`), `now`, `onSyncSurfaces(target)`, `onSwitchBest()`.
- Produces: `HeroSummary` 2-column asymmetric bento hero (`lg:col-span-5` Active Account Spotlight + `lg:col-span-7` Combined Gemini Pool).

- [ ] **Step 1: Create `frontend/src/components/HeroSummary.jsx`**

Implement:
- **Left (`lg:col-span-5`) Active Account Spotlight:**
  - Resolves Desktop and IDE active sessions from `data.active_sessions` and matching account objects from `data.accounts`.
  - When Desktop & IDE differ, shows compact split-surface selector/status and inline `Align IDE` / `Align App` buttons.
  - Displays Weekly Gemini `% left` and `% used`, progress bar, 5-hour rolling meter, live refill countdown, and burn-rate badge from `data.burnrate?.accounts?.[activeEmail]?.primary ?? data.burnrate?.active_metrics?.primary` when `is_depleting` is true.
  - Folds `data.recommendation` into a compact inline alert strip at the bottom of the card with a 1-click `Auto-Switch Best` button.
- **Right (`lg:col-span-7`) Combined Gemini Quota Pool:**
  - Displays `remaining_pct.toFixed(1)%` left, `consumed_pct.toFixed(1)%` used, `total_capacity_pct.toFixed(0)%` total across `accounts_counted` accounts, and next upcoming refill callout.
  - Renders a segmented proportional bar across all accounts with Gemini weekly data (each segment colored from a deterministic Obsidian telemetry palette, sorted descending, with `title` tooltips and a compact legend strip).

- [ ] **Step 2: Verify Vite build succeeds**

Run: `cd frontend && npm run build`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/components/HeroSummary.jsx
git commit -m "feat(frontend): add Obsidian HeroSummary with Active Spotlight and Segmented Pool"
```

---

### Task 5: Account Grid, `App.jsx` Integration, API Fixes & Embedded Asset Sync

**Files:**
- Modify: `frontend/src/components/FilterBar.jsx`
- Modify: `frontend/src/components/AccountCard.jsx`
- Modify: `frontend/src/components/ModelDrawer.jsx`
- Modify: `frontend/src/App.jsx`
- Remove unused replaced components: `frontend/src/components/KpiSummaryRow.jsx`, `frontend/src/components/SurfaceSyncBanner.jsx`, `frontend/src/components/RunoutBanner.jsx`
- Rebuild & sync: `frontend/dist/` -> `src/web/dist/`

**Interfaces:**
- Consumes: `Header`, `HeaderDrawer`, `HeroSummary`, `FilterBar`, `AccountCard`, `DiagnosticsModal`, `ToastStack`, `ConfirmDialog`.

- [ ] **Step 1: Restyle `FilterBar.jsx`, `AccountCard.jsx`, and `ModelDrawer.jsx` for Obsidian Telemetry**

Apply Obsidian `#0d121d` hairline styling, `tabular-nums`, crisp status badges, and keep Claude/GPT filtering intact. Use `grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start` in `App.jsx` for dense 3-column desktop scanning.

- [ ] **Step 2: Rewrite `App.jsx` to wire all new components, Dark default, Toasts/ConfirmDialog, and API fixes**

- Default `theme` to `localStorage.getItem('agy_theme') || 'dark'`.
- Replace `alert()` / `confirm()` with `addToast(...)` and `setConfirmRequest(...)`.
- Fix `handleSwitchBest` to `fetch('/api/switch-best', { method: 'POST' })`.
- Fix `handleToggleShield` to `fetch('/api/shield', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !Boolean(data?.shield?.enabled) }) })`.
- Add `handleRefreshIp` calling `fetch('/api/ip?refresh=true')` and updating `data.geo` + showing toast.
- Remove unused `KpiSummaryRow.jsx`, `SurfaceSyncBanner.jsx`, `RunoutBanner.jsx`.

- [ ] **Step 3: Build frontend, sync `src/web/dist/`, and run Rust tests**

Run:
```bash
cd frontend && npm run build && cd .. && rm -rf src/web/dist && cp -R frontend/dist src/web/dist && cargo test --lib web
```
Expected: Vite build succeeds; `cargo test --lib web` passes all tests.

- [ ] **Step 4: Commit and install updated release binary**

```bash
git add frontend/ src/web/dist/
git commit -m "feat(frontend): complete Obsidian Telemetry UI redesign"
./install.sh
```
Expected: Clean commit and `./install.sh` restarts the local LaunchAgent serving the redesigned UI on `http://localhost:8765`.
