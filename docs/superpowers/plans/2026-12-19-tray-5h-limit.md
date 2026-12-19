# Tray Popover Dual Weekly / 5h Bars & 5h-First Sorting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show side-by-side Weekly (`W` left) and 5-hour (`5h` right) progress bars on every account row in `TrayPopover.jsx`, sorting accounts purely by 5h remaining % descending then weekly remaining % descending (without pinning the active account).

**Architecture:** Extract pure account row data/sort helpers into `frontend/src/components/trayAccountUtils.js` (so we can verify sorting and missing-value rules cleanly with Node's built-in test runner without adding npm deps), update `TrayPopover.jsx` to render the two side-by-side bars and smart reset sub-line, rebuild & sync `src/web/dist/`, verify with tests + live browser check, and reinstall via `./install.sh`.

**Tech Stack:** React 18, Tailwind CSS 3, Vite 6, Node built-in `assert` check (zero new npm dependencies), Rust `cargo test --lib web`.

**Spec:** `docs/superpowers/specs/2026-12-19-tray-5h-limit-design.md`

## Global Constraints
- Bar order inside each account row: **Weekly (`W`) first (left)**, **5-hour (`5h`) second (right)** inside a single `grid grid-cols-2 gap-2` strip.
- Sort order: `fiveHourPct` descending (`null`/non-finite treated as `-1`), then `weeklyPct` descending (`null`/non-finite treated as `-1`), then `email` alphabetically (`localeCompare`).
- Do **not** pin the active account to the top of the Accounts list.
- Zero Rust/API changes; zero new npm dependencies.
- Rebuild `frontend/`, sync `frontend/dist/` → `src/web/dist/`, verify `cargo test --lib web`, and reinstall via `./install.sh`.

## Review Focus
- Account with high weekly (`70.6%`) and depleted 5h (`1.7%`) must sort **below** accounts with higher 5h (`100%`, `42.1%`, `5.0%`).
- Accounts tied on 5h (`100%` each) must break ties by weekly % descending (`37.6%` → `31.1%` → `21.0%`), then email alphabetically.
- Active account with low 5h must **not** jump above non-active accounts with higher 5h.
- Missing (`null` / `undefined` / `NaN`) `fiveHour` or `weekly` renders `N/A` with an empty muted bar and sorts last (`-1`) within its key — never treated as `0%` or `100%`.
- `5h resets <countdown>` only appears when `fiveHourPct !== null && fiveHourPct < 100` and `diffSecs > 0`; otherwise show weekly refill / `Ready` / `Cached`.

---

### Task 1: Account Sorting Helper & Side-by-Side Weekly / 5h Bars

**Files:**
- Create: `frontend/src/components/trayAccountUtils.js`
- Modify: `frontend/src/components/TrayPopover.jsx`
- Rebuild & sync: `frontend/dist/` → `src/web/dist/`

**Interfaces:**
- Produces in `frontend/src/components/trayAccountUtils.js`:
  - `getGeminiGroup(account)`
  - `getWeeklyPct(account)`
  - `getFiveHourPct(account)`
  - `buildSortedTrayAccounts(accountsMap)` → array of `{ acc, email, weeklyPct, fiveHourPct, resetTime, fiveHourResetTime, isDesktop, isIde, isActive }`
  - `formatAccountSubline(item, now, parseResetTimestamp, formatCountdown)` → compact status string prioritizing `5h resets ...` when `fiveHourPct !== null && fiveHourPct < 100 && diffSecs > 0`

- [ ] **Step 1: Create `frontend/src/components/trayAccountUtils.js` and verify failing/passing assertions with Node**

Run a `node --input-type=module` assertion test covering:
- `70.6%` W / `1.7%` 5h sorts below `21.0%` W / `100%` 5h.
- Ties at `100%` 5h sort by weekly descending (`37.6` → `31.1` → `21.0`).
- Active account at `1.7%` 5h is NOT pinned to index 0.
- `null` / `NaN` `fiveHour` sorts below `0%`, and `weeklyPct`/`fiveHourPct` return `null` instead of `0`.

- [ ] **Step 2: Update `frontend/src/components/TrayPopover.jsx`**

- Import helpers from `./trayAccountUtils`.
- Remove duplicate inline `getGeminiGroup`, `getWeeklyPct`, `getFiveHourPct`, and inline `sortedAccounts` sorting logic.
- Render the side-by-side `grid grid-cols-2 gap-2` strip inside each account row:
  - Left column: `W` label + `XX%` (or `N/A`) + `h-1` bar.
  - Right column: `5h` label + `XX%` (or `N/A`) + `h-1` bar.
- Use `formatAccountSubline(...)` for the compact status line beneath the bars.

- [ ] **Step 3: Build frontend, sync `src/web/dist/`, and run `cargo test --lib web`**

Run:
```bash
cd frontend && npm run build && cd .. && rsync -a --delete frontend/dist/ src/web/dist/ && cargo test --lib web
```
Expected: Vite build succeeds; `cargo test --lib web` passes 6/6.

- [ ] **Step 4: Commit & install**

```bash
git add docs/superpowers/specs/2026-12-19-tray-5h-limit-design.md docs/superpowers/plans/2026-12-19-tray-5h-limit.md frontend/src/components/trayAccountUtils.js frontend/src/components/TrayPopover.jsx frontend/dist src/web/dist
git commit -m "feat(tray): show side-by-side W and 5h bars and sort accounts 5h-first"
./install.sh
```
Expected: Clean commit, release build succeeds, LaunchAgent restarts, and `http://localhost:8765/?view=tray` visually verifies both side-by-side bars and the 5h-first sort order.
