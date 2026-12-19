# Combined Gemini Quota Remaining & Consumed Design

**Date:** 2026-12-17
**Size:** Small change

## Intent & Why
Users managing multiple Antigravity accounts want an immediate, at-a-glance view of their **combined Gemini quota pool**—both how much capacity remains across all accounts and how much has been consumed (for example, with two accounts at `70%` and `50%` remaining, showing `120%` remaining and `80%` consumed out of `200%`).

## Goals, Non-Goals, and Anti-Goals
- **Goals:**
  - Show combined **Weekly Gemini** remaining % and consumed % across all accounts in the **Web Dashboard**, **CLI (`status`)**, and **System Tray** (macOS & Linux).
  - Derive all three surfaces from one shared Rust calculation so numbers never drift.
- **Non-Goals:**
  - Historical cumulative burn-over-time (e.g., 24h/7d total tokens burned) — "consumed" here is current pool usage (`total_capacity_pct - remaining_pct`).
  - Combining 3P/Claude or 5-hour buckets into this headline metric (future enhancement if needed).
- **Anti-Goals:**
  - Counting accounts that have no Gemini weekly quota recorded yet as `0% remaining / 100% consumed` (they should be excluded from the pool count until quota data exists).
  - Duplicating the summation logic separately in JavaScript, CLI, and Tray.

## Approaches Considered
1. **Approach 1: Shared Rust Pool Summary across all surfaces *(Selected)***
   - Compute `GeminiPoolSummary` once in `src/quota/` from `&HashMap<String, AccountQuotaResult>`, expose it in `/api/quota`, and render it in Web, CLI, and Tray.
   - *Trade-off:* Adds one field to `/api/quota` and touches both Rust and React, but guarantees a single source of truth with zero drift across surfaces.
2. **Approach 2: Per-surface independent calculation**
   - Compute sums separately in React, CLI, and Tray from existing account payloads.
   - *Trade-off:* Avoids touching `/api/quota`, but duplicates Gemini-matching and edge-case handling in three places.

## Design

### 1. Shared Calculation (`src/quota/`)
Add `GeminiPoolSummary` in `src/quota/models.rs` and `compute_gemini_pool_summary(quotas: &HashMap<String, AccountQuotaResult>) -> GeminiPoolSummary` in `src/quota/quota.rs` (re-exported from `src/quota/mod.rs`):
- `accounts_counted: usize` — number of accounts that have a `groups` entry whose `display_name` case-insensitively contains `"gemini"` with a `weekly.remaining_percent` value.
- `total_capacity_pct: f64` — `accounts_counted as f64 * 100.0`.
- `remaining_pct: f64` — sum of each counted account's `remaining_percent` clamped to `[0.0, 100.0]`.
- `consumed_pct: f64` — `(total_capacity_pct - remaining_pct).max(0.0)`.
- `remaining_share_pct: f64` — `(remaining_pct / total_capacity_pct) * 100.0` (or `0.0` when `accounts_counted == 0`), for progress-bar width.

### 2. Web API & Dashboard (`src/web/server.rs`, `frontend/src/`)
- `/api/quota` includes `"pool_summary": compute_gemini_pool_summary(&analyzed)` at the top level of the JSON response.
- In `KpiSummaryRow.jsx` (or a compact full-width banner/card directly tied to the KPI row), display the **Combined Gemini Pool**:
  - Remaining: e.g. `120.0%`
  - Consumed: e.g. `80.0%`
  - Total pool & account count: e.g. `of 200% (2 accounts)`
  - Visual progress bar showing remaining vs. consumed share.

### 3. CLI (`src/cli/display.rs`)
- `render_status_dashboard` computes `compute_gemini_pool_summary(all_quotas)` and renders a compact **Gemini Combined Pool** summary box (showing Remaining %, Consumed %, Total Pool %, and account count) alongside the existing status sections.

### 4. System Tray (`src/tray/mod.rs`, `src/tray/applet.rs`, `src/tray/macos.rs`)
- Add `pool_summary: GeminiPoolSummary` to `TrayState`, populated in `build_tray_state_from_data` via `compute_gemini_pool_summary(input.quotas)`.
- Display a read-only summary item in both the macOS menu (`src/tray/macos.rs`) and Linux `ksni` menu (`src/tray/applet.rs`), e.g.:
  `📊 Gemini Pool: 120.0% left · 80.0% used (2 accts)` (or `📊 Gemini Pool: No quota data` when `accounts_counted == 0`).

## Left to the Builder
- Exact Tailwind classes and placement polish in `KpiSummaryRow.jsx` (or dedicated summary strip above/within it) and ASCII box alignment in `src/cli/display.rs`.
- Unit tests for `compute_gemini_pool_summary` (0 accounts, partial/missing Gemini data, clamping, normal multi-account sums) and rendering checks in CLI/Tray/Web.
