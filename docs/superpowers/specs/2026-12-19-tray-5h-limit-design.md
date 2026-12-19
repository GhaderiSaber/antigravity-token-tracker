# Tray Popover Dual Weekly / 5h Limit Bars & 5h-First Sorting Design

**Date:** 2026-12-19
**Size:** Small change (single React component `frontend/src/components/TrayPopover.jsx`)
**Status:** Approved

## Intent & Why
When opening the system tray popover to choose an account to switch to, users need to see each account's **5-hour rolling limit** alongside its **weekly limit**. Sorting solely by weekly remaining percentage hides exhausted 5h windows (e.g., an account with `70.6%` weekly left but only `1.7%` 5h left appeared above accounts with `100%` 5h left).

## Goals, Non-Goals, and Anti-Goals
- **Goals:**
  - Show **two side-by-side mini bars in a single row** inside each account card in `TrayPopover.jsx`: **Weekly (`W`) first (left)** and **5-hour (`5h`) second (right)**.
  - Sort the Accounts list **first by 5h remaining % (descending)**, **then by weekly remaining % (descending)**, then email alphabetically.
  - Do **not** pin the active account to the top of the Accounts list (it already has its own card at the top of the popover).
  - Surface the **5h reset countdown** prominently when `fiveHour` is below `100%` (alongside weekly refill countdown when space allows).
- **Non-Goals:**
  - Any Rust, backend, or `/api/quota` schema changes (both `weekly` and `fiveHour` are already returned by `/api/quota`).
  - Changing the Linux `ksni` fallback menu or full web dashboard (`App.jsx`).
- **Anti-Goals:**
  - Increasing row height with two tall stacked bars or hiding either limit behind a toggle.
  - Treating missing (`null` / non-finite) `fiveHour` or `weekly` values as `100%` or `0%` (render `N/A` with an empty muted bar and sort missing values last within their key).

## Constraints
- Must fit cleanly inside the `360×540` popover (inner left column beside `Switch` is ~`244px`, giving ~`118px` per bar column with `gap-2`).
- Zero new npm dependencies.
- Rebuild `frontend/` and sync `frontend/dist/` → `src/web/dist/` before `./install.sh`.

## Approaches Considered
1. **Dual stacked bars (`5h` above `W`)** — Clear, but adds ~14px height per row.
2. **Primary `5h` bar + compact `W` pill badge** — Tighter vertically, but loses the visual weekly bar for tie-breaking.
3. **Two side-by-side mini bars in one row (`W` left, `5h` right) *(Selected by user)*** — Keeps rows compact, displays both limits visually at the same time, and lets the eye scan both columns straight down the list.

## Design Details
- Extract `weeklyPct`, `fiveHourPct`, `resetTime` (weekly), and `fiveHourResetTime` per account using existing `getGeminiGroup`, `getWeeklyPct`, and `getFiveHourPct` helpers.
- Sort comparator (no active-pinning):
  1. `fiveHourPct` descending (`null` treated as `-1`)
  2. `weeklyPct` descending (`null` treated as `-1`)
  3. `email.localeCompare(b.email)`
- Each account row keeps its email header + `Switch` / `Active` control, followed by a `grid grid-cols-2 gap-2` strip:
  - Left column: `W` label + `XX%` (or `N/A`) + `h-1` semantic progress bar.
  - Right column: `5h` label + `XX%` (or `N/A`) + `h-1` semantic progress bar.
- Sub-line under the bar strip (`text-[9px] font-mono text-slate-500 truncate tabular-nums`):
  - Active badge prefix (`Active (App + IDE)` / `Active (App)` / `Active (IDE)`) when active.
  - When `fiveHourReset` has `diffSecs > 0` and `fiveHourPct !== null && fiveHourPct < 100`: show `5h resets <countdown>` (prioritized first so depleted accounts show when they recover).
  - Append `W refill <countdown>` when `weeklyReset` has `diffSecs > 0` (otherwise `Cached` / `Ready` for non-active rows with no active countdown).

## Left to the Builder
- Exact Tailwind spacing/color classes matching existing Obsidian Telemetry styles.
- Pure helper extraction (optional) or verification test ensuring the sort comparator handles ties, `null`, `0%`, and non-pinned active accounts.
