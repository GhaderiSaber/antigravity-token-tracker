# Obsidian Telemetry Web UI Redesign

**Date:** 2026-12-18
**Size:** Project (Full Frontend UI Redesign)
**Status:** Draft (Pending Builder Check & User Approval)

## Intent & Why
Users primarily open the web dashboard (`localhost:8765`) to check two things at a glance:
1. **The currently active account's quota** (remaining %, 5-hour limit, and reset countdown).
2. **All accounts' combined Gemini quota together** (`remaining_pct` vs. `consumed_pct` out of `total_capacity_pct`, plus quick scanning of every account card).

The previous UI stacked 9 repetitive full-width sections vertically, duplicated status indicators across multiple cards (IP/Shield, Balancer, active session, refill schedule), and used blocking browser `alert()`/`confirm()` dialogs. This redesign adopts the **Obsidian Telemetry** aesthetic (Linear / Vercel Geist inspired): a dark-first, 1px hairline command center that elevates **Active Account + Combined Pool + All Accounts Grid** onto the main canvas while tucking secondary telemetry and controls into **compact header pills & on-demand panels**.

## Goals, Non-Goals, and Anti-Goals
- **Goals:**
  - Put **Active Account Spotlight** and **Combined Gemini Pool** in a prominent 2-column hero band right beneath a single compact header bar.
  - Tuck secondary panels (**IP / Geo-Shield**, **Auto-Balancer**, **24h Trend Chart**, **Refill Schedule**, **Diagnostics**, **Sync & Theme**) into compact interactive header pills and on-demand drawers/popovers/modals.
  - Display all accounts in a dense, scannable 2–3 column responsive **Obsidian** grid (`tabular-nums`), with weekly remaining/consumed, 5h limit, inline reset clock, surface switching, and collapsible `ModelDrawer` (excluding removed Claude/GPT models).
  - Replace all blocking `window.alert()` / `window.confirm()` calls with non-blocking inline toasts and lightweight confirmation popovers/modals.
  - Default to **Dark mode** (`#07090f` Obsidian canvas) for first-time visitors (`!localStorage.getItem('agy_theme')`), while preserving a 1-click **Light/Dark** theme toggle.
- **Non-Goals:**
  - Modifying Rust backend `/api/*` endpoints or CLI/Tray surfaces.
  - Adding heavy external npm component or charting libraries (keep React 18 + Tailwind CSS 3 + `lucide-react`).
  - Re-introducing Claude or GPT quota groups/models.
- **Anti-Goals:**
  - Stacking all 9 sections permanently on the main canvas.
  - Reserving empty columns inside cards when an account only has `Gemini Models`.
  - Blocking user workflows with native browser `alert()`/`confirm()` popups.

## Constraints
- **Tech Stack:** React 18.3, Vite 6, Tailwind CSS 3.4, `lucide-react`. No new runtime npm dependencies.
- **Embedded Assets:** Built output in `frontend/dist/` MUST be copied to `src/web/dist/` so `RustEmbed` serves the redesigned UI from the Rust binary and `cargo test --lib web` passes.
- **API Compatibility:** Must consume the existing `/api/quota`, `/api/history`, `/api/events` (SSE), `/api/switch`, `/api/switch-best`, `/api/sync-surfaces`, `/api/shield`, `/api/balancer`, `/api/balancer/rotate`, and `/api/doctor` contracts as-is.
- **Visual Direction:** Obsidian Telemetry (chosen in Brainstorm Companion):
  - Dark canvas `#07090f` with subtle top radial cyan/emerald glow, card surfaces `rgba(15, 23, 42, 0.72)` / `bg-[#0d121d]`, 1px hairline borders (`border-white/10`), and clean high-contrast light mode (`#f8fafc` canvas, `bg-white`, `border-slate-200`).
  - `tabular-nums` (`font-variant-numeric: tabular-nums`) on all percentages, countdowns, and capacity figures.

## Approaches Considered
1. **Approach 1: Pure React + Tailwind Redesign on Existing Stack *(Selected)***
   - Rebuild design tokens (`index.css`, `tailwind.config.js`) and components cleanly using native HTML `<dialog>`/popovers, Tailwind CSS, and existing SVG trend rendering.
   - *Trade-off:* Zero new dependencies, minimal gzipped bundle size (~60–70 KB), and zero backend churn.
2. **Approach 2: Add Radix UI / shadcn + Recharts**
   - *Trade-off:* Unnecessary dependency weight and build complexity for capabilities native `<dialog>`/popovers and custom SVG already cover.

## Architecture & Component Design

### 1. Design Tokens & Typography (`frontend/src/index.css`, `frontend/tailwind.config.js`, `frontend/index.html`)
- Default theme in `App.jsx`: `localStorage.getItem('agy_theme') || 'dark'`.
- Obsidian dark surface utilities/tokens:
  - Canvas `#07090f` with subtle radial gradient aura at top (`radial-gradient(ellipse 80% 40% at 50% -10%, rgba(56,189,248,0.12), transparent)`).
  - Card/surface hairline border (`border-slate-200/90 dark:border-white/[0.08]`) and subtle hover elevation (`hover:border-slate-300 dark:hover:border-white/[0.16]`).
  - Utility class `.tabular-nums` across all numeric displays.

- **Compact Header Pill Dock (`frontend/src/components/Header.jsx` + `HeaderDrawer.jsx`):**
  - Left: Brand mark (`⚡ Antigravity`), live SSE/polling status indicator, and last-synced timestamp.
  - Right (Compact Interactive Pills):
    - **IP & Geo-Shield Pill** (`🇺🇸 194.59.251.138 · Shield ON/OFF`): Clicking opens the **Shield & IP** view inside `HeaderDrawer`.
    - **Balancer Pill** (`Balancer: OFF / WATERMARK`): Clicking opens the **Balancer** view inside `HeaderDrawer` (reusing `BalancerCard` strategy selector, enable/disable toggle, and "Rotate Pool Now" button).
    - **24h Trend Pill** (`Trend`): Clicking opens the **24h Trend** view inside `HeaderDrawer` (reusing `TrendChart`).
    - **Resets Pill** (`Resets`): Clicking opens the **Refill Schedule** view inside `HeaderDrawer` (reusing `RefillTimeline`).
    - **Diagnostics Pill** (`Doctor`): Opens `DiagnosticsModal`.
    - **Sync Interval + Refresh + Theme Toggle + Primary CTA (`Auto-Switch Best`)**.
  - **Drawer behavior & Shield/IP scope *(Design call — settled without expanding into a policy editor)*:** Only one `HeaderDrawer` panel (`shield` | `balancer` | `trend` | `resets`) is open at a time directly beneath the header bar, dismissible via close button or `Esc`. The **Shield & IP** panel displays `data.geo` (IP, flag, city/country, ISP, compliance badge), a **Refresh IP** action (`GET /api/ip?refresh=true`), an external `ipwho.is` verification link, and an **Enable / Disable Shield** toggle button—matching existing UI scope rather than building a full country-whitelist/mode policy form.

### 3. Hero Telemetry Band (`frontend/src/components/HeroSummary.jsx`)
Replaces `KpiSummaryRow.jsx`, `SurfaceSyncBanner.jsx`, `RunoutBanner.jsx`, and the standalone `data.recommendation` banner on the main canvas with a 2-column asymmetric bento hero (`grid-cols-1 lg:grid-cols-12 gap-4`):
- **Left (`lg:col-span-5`) — Active Account Spotlight:**
  - Shows active Desktop App and/or IDE session account (email, name, tier, surface badge).
  - If Desktop and IDE are on *different* accounts, shows an inline compact **Split Surface** pill with 1-click `Align IDE` / `Align App` buttons right inside the card.
  - Displays big hero remaining % (`41.0% left`), consumed % (`59.0% used`), razor-sharp progress bar, 5-hour rolling limit, live weekly refill countdown, and an inline burn-rate badge (`-X.X%/hr · Empty in Y`) when depleting.
  - **Burn-rate lookup *(Design call)*:** Since `/api/quota` populates per-account velocity under `data.burnrate.accounts[email]?.primary` (while `burnrate.active_metrics` may be `null`), look up `data.burnrate?.accounts?.[activeEmail]?.primary ?? data.burnrate?.active_metrics?.primary`.
  - **Recommendation alert *(Design call)*:** Fold `data.recommendation` directly into the bottom of the Active Account Spotlight as a compact inline warning/action strip (with a 1-click `Auto-Switch Best` button) instead of a separate full-width banner above `FilterBar`.
  - If both Desktop and IDE are active on different accounts, displays a compact surface switcher/dual summary so both active quotas are visible.
  - Graceful fallback when no active session is detected (`No active session detected`).
- **Right (`lg:col-span-7`) — Combined Gemini Quota Pool:**
  - Headline numbers: `392.4%` Remaining (`#34d399` emerald) and `207.6%` Consumed (`#fb7185` rose) out of `600%` Total across `6 accounts`.
  - **Segmented Multi-Account Pool Bar:** Proportional colored segments inside the pool track, one per counted account, showing each account's remaining contribution (with native `title` tooltip + compact color legend strip showing `account: XX.X%` sorted highest-to-lowest) plus the remaining/consumed split.
  - Includes a quick **Next Refill** callout chip in the card header (`Next refill: simdatone in 2d 3h`).

### 4. All Accounts Workspace (`FilterBar.jsx`, `AccountCard.jsx`, `ModelDrawer.jsx`)
- **Filter & Search Bar:** Sleek pill tabs (`All (6)`, `Active (1)`, `Ready >20% (6)`, `Resetting Soon (0)`, `Depleted (0)`) + compact search input.
- **Responsive Account Grid (`grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start`):**
  - Each `<article>` card has:
    - Compact header: email, optional name, tier pill, active/cached badge, and crisp surface-switch buttons (`Both`, `App`, `IDE` or `Switch IDE` / `Switch App`).
    - Single-column `Gemini Models` telemetry (no empty second column!): Weekly `% left` & `% used`, bar, inline refill countdown + local time, and 5-hour limit bar + reset.
    - Collapsible `ModelDrawer` at bottom (with Claude/GPT filtered out).
    - Inline error notice if `account.error` is present.

### 5. Non-Blocking Feedback, Confirmations & API Contract Fixes (`Toast.jsx`, `ConfirmDialog.jsx`, `DiagnosticsModal.jsx`, `App.jsx`)
- Replace every `window.alert(...)` and `window.confirm(...)` in `App.jsx` with:
  - A sleek bottom-right **Toast** stack (auto-dismiss after ~4s, success/error styling, manual close button).
  - A clean **ConfirmDialog** (native `<dialog>` with `showModal()`, Obsidian styling, `Esc` support) for switching confirmations (`Switch Account`, `Auto-Switch Best`, `Align Surfaces`).
- **Frontend-only API compatibility fixes *(Design call — keeps Rust backend untouched)*:**
  - `handleSwitchBest`: call `fetch('/api/switch-best', { method: 'POST' })` (matching the server's `POST`-only route).
  - `handleToggleShield`: call `fetch('/api/shield', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !isShieldOn }) })` (matching the server's `Json` body requirement).
  - `DiagnosticsModal.jsx`: map the actual `/api/doctor` `DoctorReport` schema (`overall_status`, `items: [{ component, status, details }]`, `timestamp`) instead of the legacy `overall_health` / `system_checks` keys.

## Left to the Builder
- Exact Tailwind spacing, subtle hover transitions, and color segment palette for the multi-account pool bar.
- Updating `TrendChart.jsx`, `RefillTimeline.jsx`, `BalancerCard.jsx`, and `DiagnosticsModal.jsx` styling to match the Obsidian `#07090f` / hairline aesthetic (removing `mb-6` outer margins where they sit inside the header drawer).
- Ensuring accessible focus rings (`focus-visible:ring-2`), keyboard `Esc` dismissal for the header drawer and dialogs, and clean responsiveness on mobile (`< 640px`) through desktop (`1280px+`).
