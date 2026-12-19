# Combined Gemini Quota Remaining & Consumed Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Display the combined Weekly Gemini quota remaining and consumed across all accounts in the Web Dashboard, CLI `status` output, and macOS/Linux System Tray.

**Architecture:** Compute a single `GeminiPoolSummary` struct in `src/quota/` from `&HashMap<String, AccountQuotaResult>`, expose it in `/api/quota` as `pool_summary`, and render it in `KpiSummaryRow.jsx`, `render_status_dashboard` (`src/cli/display.rs`), and `TrayState` (`src/tray/`).

**Tech Stack:** Rust (`axum`, `serde`, `serde_json`, `ksni`, `tray-icon`, `muda`), React 18, Tailwind CSS, Vite (`frontend/dist` synced to `src/web/dist/`).

**Spec:** `docs/superpowers/specs/2026-12-17-combined-gemini-quota-design.md`

## Global Constraints
- Measure each account's **Weekly Gemini** quota (`display_name` case-insensitively containing `"gemini"` and `weekly.remaining_percent`).
- Exclude accounts with no Gemini weekly quota data recorded from `accounts_counted` so they do not inflate `total_capacity_pct` or `consumed_pct`.
- Clamp each counted account's `remaining_percent` to `[0.0, 100.0]`; `total_capacity_pct = accounts_counted as f64 * 100.0`; `consumed_pct = (total_capacity_pct - remaining_pct).max(0.0)`.
- Embedded web assets are served from `src/web/dist/` via `RustEmbed`; any frontend edit must be built with `npm run build` in `frontend/` and copied into `src/web/dist/`.

## Review Focus
- Empty `quotas` map (`0` accounts): `accounts_counted == 0`, `total_capacity_pct == 0.0`, `remaining_pct == 0.0`, `consumed_pct == 0.0`, `remaining_share_pct == 0.0` (no `NaN` from division by zero) — tested in Task 1.
- Account with no Gemini group or `weekly: None` / `remaining_percent: None`: excluded from `accounts_counted` — tested in Task 1.
- Out-of-bounds or non-finite `remaining_percent` (`< 0.0`, `> 100.0`, `NaN`): finite values clamped to `[0.0, 100.0]`, non-finite values skipped — tested in Task 1.
- Multiple Gemini groups on a single account: only the first matching Gemini weekly group per account is counted — tested in Task 1.
- Zero-account fallback copy in CLI and Tray (`"No Gemini quota data"` / `"📊 Gemini Pool: No quota data"`) instead of `"0.0% left · 0.0% used (0 accts)"` — tested in Task 4 and Task 5.

---

### Task 1: Shared `GeminiPoolSummary` & `compute_gemini_pool_summary`

**Files:**
- Modify: `src/quota/models.rs`
- Modify: `src/quota/quota.rs`
- Modify: `src/quota/mod.rs`

**Interfaces:**
- Produces:
  - `pub struct GeminiPoolSummary` in `src/quota/models.rs` (re-exported in `src/quota/mod.rs`) with `#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]` and fields:
    - `pub accounts_counted: usize`
    - `pub total_capacity_pct: f64`
    - `pub remaining_pct: f64`
    - `pub consumed_pct: f64`
    - `pub remaining_share_pct: f64`
  - `pub fn compute_gemini_pool_summary(quotas: &HashMap<String, AccountQuotaResult>) -> GeminiPoolSummary` in `src/quota/quota.rs` (re-exported in `src/quota/mod.rs`).

- [ ] **Step 1: Write the failing unit tests in `src/quota/mod.rs`**

Add a `#[test] fn test_compute_gemini_pool_summary()` in `src/quota/mod.rs` covering:
- 2 accounts (`70.0` and `50.0` remaining) -> `accounts_counted == 2`, `total_capacity_pct == 200.0`, `remaining_pct == 120.0`, `consumed_pct == 80.0`, `remaining_share_pct == 60.0`.
- Empty map -> all fields `0` / `0.0` (no `NaN`).
- Account with only 3P/Claude group or `weekly: None` -> excluded from `accounts_counted`.
- Out-of-bounds / non-finite values (`120.0` clamped to `100.0`, `-5.0` clamped to `0.0`, `f64::NAN` skipped).
- Account with two Gemini groups -> only the first Gemini weekly group is counted.

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --lib quota::tests::test_compute_gemini_pool_summary`
Expected: FAIL with `cannot find function compute_gemini_pool_summary` / `cannot find struct GeminiPoolSummary`.

- [ ] **Step 3: Add `GeminiPoolSummary` in `src/quota/models.rs` and `compute_gemini_pool_summary` in `src/quota/quota.rs`, and re-export both in `src/quota/mod.rs`**

In `compute_gemini_pool_summary`, iterate over `quotas.values()`, find the first group where `g.display_name.to_lowercase().contains("gemini")` and `g.weekly.as_ref().and_then(|w| w.remaining_percent)` is `Some(pct)` with `pct.is_finite()`, clamp `pct` to `0.0..=100.0`, accumulate `remaining_pct` and `accounts_counted`, then compute `total_capacity_pct`, `consumed_pct`, and `remaining_share_pct`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --lib quota::tests::test_compute_gemini_pool_summary`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/quota/models.rs src/quota/quota.rs src/quota/mod.rs
git commit -m "feat(quota): add shared GeminiPoolSummary calculation"
```

---

### Task 2: Expose `pool_summary` in `/api/quota`

**Files:**
- Modify: `src/web/server.rs:173-256`

**Interfaces:**
- Consumes: `crate::quota::compute_gemini_pool_summary`
- Produces: Top-level `"pool_summary"` JSON object in `GET /api/quota` response containing `accounts_counted`, `total_capacity_pct`, `remaining_pct`, `consumed_pct`, `remaining_share_pct`.

- [ ] **Step 1: Write the failing test in `src/web/server.rs`**

Add a unit test `test_pool_summary_json_serialization` (or test a pure helper `build_quota_response_json(&analyzed, ...)` if extracted) asserting the serialized JSON has keys `accounts_counted`, `total_capacity_pct`, `remaining_pct`, `consumed_pct`, `remaining_share_pct` with `120.0` remaining and `80.0` consumed for `70% + 50%`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --lib web::server::tests::test_pool_summary_json_serialization`
Expected: FAIL

- [ ] **Step 3: Update `get_quota_handler` in `src/web/server.rs`**

Import `compute_gemini_pool_summary` from `crate::quota::quota::compute_gemini_pool_summary`, compute `let pool_summary = compute_gemini_pool_summary(&analyzed);`, and add `"pool_summary": pool_summary,` to the `Json(json!({ ... }))` response in `get_quota_handler`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --lib web`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/web/server.rs
git commit -m "feat(web): include pool_summary in /api/quota response"
```

---

### Task 3: Web Dashboard Combined Gemini Pool UI

**Files:**
- Modify: `frontend/src/components/KpiSummaryRow.jsx`
- Rebuild: `frontend/dist/` -> `src/web/dist/`

**Interfaces:**
- Consumes: `data?.pool_summary` (`accounts_counted`, `total_capacity_pct`, `remaining_pct`, `consumed_pct`, `remaining_share_pct`).

- [ ] **Step 1: Update `frontend/src/components/KpiSummaryRow.jsx`**

Add a compact **Combined Gemini Quota Pool** banner/card inside `KpiSummaryRow.jsx` (above the 4-column grid, or as a clean full-width summary strip) that reads `data?.pool_summary`:
- When `accounts_counted > 0`: display Remaining (`remaining_pct.toFixed(1)%`), Consumed (`consumed_pct.toFixed(1)%`), Total Pool (`total_capacity_pct.toFixed(0)%` across `accounts_counted` accounts), and a two-tone progress bar using `remaining_share_pct`.
- When `accounts_counted === 0` or missing: display `No Gemini quota data recorded`.

- [ ] **Step 2: Build frontend and sync `src/web/dist/`**

Run:
```bash
cd frontend && npm run build && cd .. && rm -rf src/web/dist && cp -R frontend/dist src/web/dist
```
Expected: Vite build succeeds with 0 errors and `src/web/dist/index.html` + `assets/` are updated.

- [ ] **Step 3: Verify Rust build embeds updated assets cleanly**

Run: `cargo check`
Expected: Compiles with 0 errors.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/KpiSummaryRow.jsx frontend/dist src/web/dist
git commit -m "feat(frontend): show combined Gemini remaining and consumed quota pool"
```

---

### Task 4: CLI Combined Gemini Pool Box

**Files:**
- Modify: `src/cli/display.rs:84-183`

**Interfaces:**
- Consumes: `crate::quota::compute_gemini_pool_summary`

- [ ] **Step 1: Write the failing unit tests in `src/cli/display.rs`**

Add two tests in `src/cli/display.rs`:
- `test_render_status_dashboard_shows_combined_gemini_pool`: passes 2 accounts (`70.0%` and `50.0%` Gemini weekly remaining) and asserts `render_status_dashboard` contains `"120.0%"`, `"80.0%"`, `"200.0%"` (or `"200%"`), and `"2 accounts"`.
- `test_render_status_dashboard_empty_pool_fallback`: passes an empty `HashMap` and asserts `render_status_dashboard` contains `"No Gemini quota data"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --lib cli::display::tests`
Expected: FAIL

- [ ] **Step 3: Implement the Gemini Combined Pool section in `render_status_dashboard` (`src/cli/display.rs`)**

Call `compute_gemini_pool_summary(all_quotas)` and render a `╭─ 📊 Gemini Combined Pool ... ─╮` box right after the IP header (before Account Quotas), showing Remaining, Consumed, Total Pool, and account count (or `"No Gemini quota data"` when `accounts_counted == 0`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --lib cli::display::tests`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/cli/display.rs
git commit -m "feat(cli): display combined Gemini pool summary in status dashboard"
```

---

### Task 5: System Tray `TrayState` & macOS/Linux Menus

**Files:**
- Modify: `src/tray/applet.rs:34-66, 200-220`
- Modify: `src/tray/mod.rs:95-140`
- Modify: `src/tray/macos.rs:86-105`

**Interfaces:**
- Consumes: `crate::quota::GeminiPoolSummary`, `crate::quota::compute_gemini_pool_summary`
- Produces:
  - `pub pool_summary: GeminiPoolSummary` on `TrayState` in `src/tray/applet.rs`
  - `pub fn format_pool_summary_label(summary: &GeminiPoolSummary) -> String` in `src/tray/applet.rs`

- [ ] **Step 1: Write the failing unit tests in `src/tray/applet.rs` (or `src/tray/mod.rs`)**

Add tests for:
- `format_pool_summary_label` with `accounts_counted = 2, remaining_pct = 120.0, consumed_pct = 80.0` -> `"📊 Gemini Pool: 120.0% left · 80.0% used (2 accts)"`
- `format_pool_summary_label` with `accounts_counted = 0` -> `"📊 Gemini Pool: No quota data"`
- `build_tray_state_from_data` populates `state.pool_summary` from `input.quotas`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --lib tray`
Expected: FAIL

- [ ] **Step 3: Implement `pool_summary` in `TrayState`, `format_pool_summary_label`, `build_tray_state_from_data`, and menu items in `applet.rs` (Linux) & `macos.rs` (macOS)**

Add `pub pool_summary: GeminiPoolSummary` to `TrayState`, populate it in `build_tray_state_from_data` (and any test struct literals in `src/tray/`), and insert a read-only `MenuItem` / `StandardItem` using `format_pool_summary_label(&st.pool_summary)` right below the Active Session summary item in both `src/tray/applet.rs` and `src/tray/macos.rs`.

- [ ] **Step 4: Run full test suite to verify everything passes**

Run: `cargo test`
Expected: All unit and integration tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tray/applet.rs src/tray/mod.rs src/tray/macos.rs
git commit -m "feat(tray): show combined Gemini pool remaining and consumed in tray menu"
```
