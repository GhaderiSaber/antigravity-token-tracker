use super::burnrate::default_history_file;
use super::models::{AccountQuotaResult, GeminiPoolSummary, QuotaRefreshPolicy};
use crate::auth::{
    DiscoveredSession, discover_antigravity_desktop_app, discover_antigravity_ide,
    ensure_valid_token, fetch_quota_from_desktop_app,
};
use crate::storage::{
    AccountProfile, ModelQuota, QuotaBucket, QuotaGroup, QuotaSnapshot, load_accounts,
    merge_quota_updates, upsert_account,
};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tokio::task::JoinSet;

/// Endpoint returning grouped user quota summaries from Google CloudCode PA.
pub const QUOTA_SUMMARY_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";

/// Endpoint returning per-model quota buckets from Google CloudCode PA.
pub const QUOTA_MODELS_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota";

/// Fallback endpoint returning available models and per-model `quotaInfo` (used by unified auth accounts).
pub const QUOTA_AVAILABLE_MODELS_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels";

/// Time-to-live in seconds for in-memory cached quota results.
pub const CACHE_TTL_SECONDS: f64 = 600.0;

const QUOTA_HTTP_TIMEOUT_SECS: u64 = 12;
pub(super) const QUOTA_USER_AGENT: &str = "antigravity/hub/2.43.1";
pub(super) const CLOUDCODE_ACCOUNT_TRACK_HEADER: &str = "X-Aicode-Account-Track";
pub(super) const CLOUDCODE_ACCOUNT_TRACK_VALUE: &str = "consumer";

static QUOTA_CACHE: LazyLock<Mutex<HashMap<String, (f64, AccountQuotaResult)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Shared session discovery and HTTP client context for fetching account quotas.
#[derive(Debug, Clone, Default)]
pub struct QuotaFetchContext {
    /// Active Antigravity Desktop session discovered for the fetch batch.
    pub desktop_session: Option<DiscoveredSession>,
    /// Active Antigravity IDE session discovered for the fetch batch.
    pub ide_session: Option<DiscoveredSession>,
    /// Shared HTTP client with configured timeout and user-agent.
    pub client: Option<reqwest::Client>,
}

const _: () = {
    const fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<QuotaFetchContext>();
};

impl QuotaFetchContext {
    /// Creates an empty [`QuotaFetchContext`] with no discovered sessions or HTTP client.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Discovers active Desktop and IDE sessions once and builds a shared HTTP client.
    pub async fn discover() -> Self {
        let (desktop_session, ide_session) = tokio::join!(
            discover_antigravity_desktop_app(),
            discover_antigravity_ide()
        );
        Self {
            desktop_session,
            ide_session,
            client: build_quota_http_client(),
        }
    }
}

pub(super) fn build_quota_http_client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(QUOTA_HTTP_TIMEOUT_SECS))
        .user_agent(QUOTA_USER_AGENT)
        .build()
        .ok()
}

fn current_epoch_seconds() -> f64 {
    chrono::Utc::now().timestamp_millis() as f64 / 1000.0
}

fn cached_quota_result(email: &str, now: f64) -> Option<AccountQuotaResult> {
    let cache = QUOTA_CACHE.lock().expect("quota cache lock poisoned");
    cache
        .get(email)
        .filter(|(cached_time, _)| now - cached_time < CACHE_TTL_SECONDS)
        .map(|(_, cached_data)| cached_data.clone())
}

fn insert_quota_cache(email: String, now: f64, result: &AccountQuotaResult) {
    QUOTA_CACHE
        .lock()
        .expect("quota cache lock poisoned")
        .insert(email, (now, result.clone()));
}

/// Clears all entries from the in-memory quota cache.
pub fn clear_quota_cache() {
    QUOTA_CACHE
        .lock()
        .expect("quota cache lock poisoned")
        .clear();
}

/// Reconstructs the most recent historical quota snapshot for `email` from `history_file`.
#[must_use]
pub fn historical_quota_from_file(email: &str, history_file: &Path) -> Option<QuotaSnapshot> {
    if !history_file.is_file() {
        return None;
    }

    let email_clean = email.trim().to_lowercase();
    let mut last_record: Option<Value> = None;
    let mut last_timestamp: Option<f64> = None;

    if let Ok(file) = File::open(history_file) {
        let reader = BufReader::new(file);
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(data) = serde_json::from_str::<Value>(trimmed)
                && let Some(accs) = data.get("accounts").and_then(|a| a.as_object())
                && let Some(acc_val) = accs.get(&email_clean)
                && let Some(g_data) = acc_val.get("groups").and_then(|g| g.as_object())
            {
                let has_weekly = g_data
                    .values()
                    .any(|v| v.get("weekly_pct").is_some_and(|p| !p.is_null()));
                if has_weekly {
                    last_record = Some(acc_val.clone());
                    last_timestamp = data.get("timestamp").and_then(Value::as_f64);
                }
            }
        }
    }

    let record = last_record?;
    let groups_obj = record.get("groups")?.as_object()?;
    let mut parsed_groups = Vec::with_capacity(groups_obj.len());

    for (g_name, g_vals) in groups_obj {
        let w_pct = g_vals.get("weekly_pct").and_then(Value::as_f64);
        let w_reset = g_vals
            .get("weekly_reset")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let f_pct = g_vals.get("5h_pct").and_then(Value::as_f64);

        let weekly_bucket = w_pct.map(|pct| QuotaBucket {
            bucket_id: Some(format!(
                "{}-weekly",
                g_name.to_lowercase().replace(' ', "-")
            )),
            window: Some("weekly".to_string()),
            display_name: Some(g_name.clone()),
            remaining_fraction: Some((pct / 100.0 * 10000.0).round() / 10000.0),
            remaining_percent: Some((pct * 100.0).round() / 100.0),
            reset_time: Some(w_reset.to_string()),
            description: Some(String::new()),
            ..Default::default()
        });

        let five_hour_bucket = f_pct.map(|pct| QuotaBucket {
            bucket_id: Some(format!("{}-5h", g_name.to_lowercase().replace(' ', "-"))),
            window: Some("5h".to_string()),
            display_name: Some(g_name.clone()),
            remaining_fraction: Some((pct / 100.0 * 10000.0).round() / 10000.0),
            remaining_percent: Some((pct * 100.0).round() / 100.0),
            reset_time: Some(String::new()),
            description: Some(String::new()),
            ..Default::default()
        });

        parsed_groups.push(QuotaGroup {
            display_name: g_name.clone(),
            description: Some(String::new()),
            weekly: weekly_bucket,
            five_hour: five_hour_bucket,
        });
    }

    let now = current_epoch_seconds();
    Some(QuotaSnapshot {
        checked_at: Some(last_timestamp.unwrap_or(now)),
        groups: parsed_groups,
        models: Vec::new(),
        is_cached: Some(true),
        is_gemini_exhausted: None,
        is_3p_exhausted: None,
    })
}

/// Reconstructs the most recent historical quota snapshot for `email` from the default history file.
#[must_use]
pub fn historical_quota(email: &str) -> Option<QuotaSnapshot> {
    historical_quota_from_file(email, &default_history_file())
}

/// Compatibility alias for [`historical_quota`].
#[inline]
#[must_use]
pub fn get_historical_quota(email: &str) -> Option<QuotaSnapshot> {
    historical_quota(email)
}

/// Parses grouped weekly and 5-hour quota buckets from a `retrieveUserQuotaSummary` response.
#[must_use]
pub fn parse_quota_summary(quota_summary_data: &Value) -> Vec<QuotaGroup> {
    let mut parsed_groups = Vec::new();
    let raw_groups = quota_summary_data
        .get("groups")
        .and_then(|g| g.as_array())
        .cloned()
        .unwrap_or_default();

    for rg in raw_groups {
        let group_name = rg
            .get("displayName")
            .and_then(|v| v.as_str())
            .unwrap_or("Unnamed Group")
            .to_string();
        let group_desc = rg
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let buckets = rg
            .get("buckets")
            .and_then(|b| b.as_array())
            .cloned()
            .unwrap_or_default();

        let mut weekly_bucket = None;
        let mut five_hour_bucket = None;

        for b in buckets {
            let bucket_id = b
                .get("bucketId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let window = b
                .get("window")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let remaining_fraction = b
                .get("remainingFraction")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let remaining_percent = ((remaining_fraction * 100.0) * 100.0).round() / 100.0;
            let reset_time = b
                .get("resetTime")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let desc = b
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let display_name = b
                .get("displayName")
                .and_then(|v| v.as_str())
                .unwrap_or(&bucket_id)
                .to_string();

            let bucket_info = QuotaBucket {
                bucket_id: Some(bucket_id.clone()),
                window: Some(window.clone()),
                display_name: Some(display_name),
                remaining_fraction: Some(remaining_fraction),
                remaining_percent: Some(remaining_percent),
                reset_time: Some(reset_time),
                description: Some(desc),
                ..Default::default()
            };

            if bucket_id.contains("weekly") || window == "weekly" {
                weekly_bucket = Some(bucket_info);
            } else if bucket_id.contains("5h") || window == "5h" {
                five_hour_bucket = Some(bucket_info);
            }
        }

        parsed_groups.push(QuotaGroup {
            display_name: group_name,
            description: Some(group_desc),
            weekly: weekly_bucket,
            five_hour: five_hour_bucket,
        });
    }

    parsed_groups
}

/// Parses individual model quota buckets from a `retrieveUserQuota` response.
#[must_use]
pub fn parse_models_quota(models_data: &Value) -> Vec<ModelQuota> {
    let mut parsed_models = Vec::new();
    if let Some(buckets) = models_data.get("buckets").and_then(|b| b.as_array()) {
        for mb in buckets {
            let Some(id) = mb.get("modelId").and_then(|v| v.as_str()) else {
                continue;
            };
            if id.is_empty() {
                continue;
            }
            let model_id = id.to_string();
            let frac = mb
                .get("remainingFraction")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let pct = ((frac * 100.0) * 100.0).round() / 100.0;
            let reset = mb
                .get("resetTime")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            parsed_models.push(ModelQuota {
                model_id,
                remaining_fraction: Some(frac),
                remaining_percent: Some(pct),
                reset_time: Some(reset),
            });
        }
    }
    parsed_models
}

fn round_percent(fraction: f64) -> f64 {
    ((fraction * 100.0) * 100.0).round() / 100.0
}

fn build_group_from_model_entries(
    display_name: &str,
    bucket_id: &str,
    entries: &[(String, f64, Option<String>)],
) -> Option<QuotaGroup> {
    let (_, min_frac, min_reset) = entries.iter().min_by(|a, b| a.1.total_cmp(&b.1))?;

    let pct = round_percent(*min_frac);
    let bucket = QuotaBucket {
        bucket_id: Some(bucket_id.to_string()),
        window: Some("weekly".to_string()),
        display_name: Some("Weekly Limit Remaining".to_string()),
        remaining_fraction: Some(*min_frac),
        remaining_percent: Some(pct),
        reset_time: Some(min_reset.clone().unwrap_or_default()),
        description: None,
        ..Default::default()
    };

    Some(QuotaGroup {
        display_name: display_name.to_string(),
        description: None,
        weekly: Some(bucket),
        five_hour: None,
    })
}

/// Synthesizes grouped and per-model quota records from a `fetchAvailableModels` response.
#[must_use]
pub fn parse_available_models_quota(data: &Value) -> (Vec<QuotaGroup>, Vec<ModelQuota>) {
    let Some(models_obj) = data.get("models").and_then(Value::as_object) else {
        return (Vec::new(), Vec::new());
    };

    let mut keys: Vec<&String> = models_obj.keys().collect();
    keys.sort();

    let mut parsed_models = Vec::new();
    let mut gemini_chat: Vec<(String, f64, Option<String>)> = Vec::new();
    let mut gemini_tab: Vec<(String, f64, Option<String>)> = Vec::new();
    let mut third_party: Vec<(String, f64, Option<String>)> = Vec::new();

    for model_id in keys {
        let Some(entry) = models_obj.get(model_id) else {
            continue;
        };
        let Some(frac) = entry
            .get("quotaInfo")
            .and_then(|q| q.get("remainingFraction"))
            .and_then(Value::as_f64)
        else {
            continue;
        };
        let reset = entry
            .get("quotaInfo")
            .and_then(|q| q.get("resetTime"))
            .and_then(Value::as_str)
            .map(String::from);

        parsed_models.push(ModelQuota {
            model_id: model_id.clone(),
            remaining_fraction: Some(frac),
            remaining_percent: Some(round_percent(frac)),
            reset_time: Some(reset.clone().unwrap_or_default()),
        });

        let provider = entry
            .get("modelProvider")
            .and_then(Value::as_str)
            .unwrap_or("");
        let lower_id = model_id.to_lowercase();
        let is_third_party = provider == "MODEL_PROVIDER_ANTHROPIC"
            || provider == "MODEL_PROVIDER_OPENAI"
            || lower_id.contains("claude")
            || lower_id.contains("gpt");

        let item = (model_id.clone(), frac, reset);
        if is_third_party {
            third_party.push(item);
        } else if lower_id.starts_with("tab_") {
            gemini_tab.push(item);
        } else {
            gemini_chat.push(item);
        }
    }

    let gemini_entries = if gemini_chat.is_empty() {
        &gemini_tab
    } else {
        &gemini_chat
    };

    let mut groups = Vec::new();
    if let Some(g) =
        build_group_from_model_entries("Gemini Models", "gemini-weekly", gemini_entries)
    {
        groups.push(g);
    }
    if let Some(g) =
        build_group_from_model_entries("Claude and GPT models", "3p-weekly", &third_party)
    {
        groups.push(g);
    }

    (groups, parsed_models)
}

enum QuotaSource {
    Live,
    Cached,
}

struct QuotaResultPayload {
    groups: Vec<QuotaGroup>,
    models: Vec<ModelQuota>,
    checked_at: f64,
    source: QuotaSource,
    error: Option<String>,
}

fn build_quota_result(
    account: &AccountProfile,
    email: &str,
    payload: QuotaResultPayload,
) -> AccountQuotaResult {
    AccountQuotaResult {
        email: email.to_string(),
        name: account.name.clone().unwrap_or_default(),
        tier: account.tier.clone().unwrap_or_else(|| "Standard".into()),
        is_current_ide_session: account.is_current_ide_session.unwrap_or(false),
        is_current_desktop_session: account.is_current_desktop_session.unwrap_or(false),
        groups: payload.groups,
        models: payload.models,
        checked_at: payload.checked_at,
        is_cached: matches!(payload.source, QuotaSource::Cached),
        error: payload.error,
    }
}

async fn fetch_from_local_session(
    session: Option<&DiscoveredSession>,
    email: &str,
) -> Option<Value> {
    let session = session?;
    if !session.email.trim().eq_ignore_ascii_case(email) {
        return None;
    }
    let (Some(port), Some(csrf)) = (session.port, &session.csrf_token) else {
        return None;
    };
    fetch_quota_from_desktop_app(port, csrf).await
}

/// Formats an HTTP error response from Google CloudCode PA into a concise diagnostic string.
#[must_use]
pub(super) fn format_cloudcode_api_error(status: u16, body: &str) -> String {
    if let Ok(val) = serde_json::from_str::<Value>(body)
        && let Some(err_obj) = val.get("error")
    {
        let api_status = err_obj
            .get("status")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let msg = err_obj
            .get("message")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        return match (api_status, msg) {
            (Some(st), Some(m)) => format!("CloudCode API HTTP {status} ({st}): {m}"),
            (None, Some(m)) => format!("CloudCode API HTTP {status}: {m}"),
            (Some(st), None) => format!("CloudCode API HTTP {status} ({st})"),
            (None, None) => format!("CloudCode API HTTP {status}"),
        };
    }

    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("CloudCode API HTTP {status}")
    } else {
        format!("CloudCode API HTTP {status}: {trimmed}")
    }
}

pub(super) fn build_cloudcode_post_request(
    client: &reqwest::Client,
    url: &str,
    token: &str,
) -> reqwest::RequestBuilder {
    client
        .post(url)
        .bearer_auth(token)
        .header("Content-Type", "application/json")
        .header(
            CLOUDCODE_ACCOUNT_TRACK_HEADER,
            CLOUDCODE_ACCOUNT_TRACK_VALUE,
        )
        .body("{}")
}

async fn post_cloudcode_json(
    client: &reqwest::Client,
    url: &str,
    token: &str,
) -> Result<Value, String> {
    let resp = build_cloudcode_post_request(client, url, token)
        .send()
        .await
        .map_err(|e| format!("CloudCode API request failed: {e}"))?;
    let status = resp.status();
    if status.is_success() {
        resp.json::<Value>()
            .await
            .map_err(|e| format!("CloudCode API invalid JSON: {e}"))
    } else {
        let body = resp.text().await.unwrap_or_default();
        Err(format_cloudcode_api_error(status.as_u16(), &body))
    }
}

fn is_gemini_group_name(display_name: &str) -> bool {
    display_name.to_lowercase().contains("gemini")
}

fn has_gemini_weekly_quota(groups: &[QuotaGroup]) -> bool {
    groups.iter().any(|group| {
        is_gemini_group_name(&group.display_name)
            && group
                .weekly
                .as_ref()
                .and_then(|bucket| bucket.remaining_percent)
                .is_some_and(f64::is_finite)
    })
}

fn collect_gemini_model_entries(models: &[ModelQuota]) -> Vec<(String, f64, Option<String>)> {
    let mut gemini_chat: Vec<(String, f64, Option<String>)> = Vec::new();
    let mut gemini_tab: Vec<(String, f64, Option<String>)> = Vec::new();

    for model in models {
        let lower_id = model.model_id.to_lowercase();
        if lower_id.contains("claude") || lower_id.contains("gpt") {
            continue;
        }
        let Some(frac) = model
            .remaining_fraction
            .or_else(|| model.remaining_percent.map(|p| p / 100.0))
            .filter(|f| f.is_finite())
        else {
            continue;
        };
        let reset = model
            .reset_time
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(String::from);
        let entry = (model.model_id.clone(), frac, reset);
        if lower_id.starts_with("tab_") {
            gemini_tab.push(entry);
        } else {
            gemini_chat.push(entry);
        }
    }

    if gemini_chat.is_empty() {
        gemini_tab
    } else {
        gemini_chat
    }
}

/// Backfills a `"Gemini Models"` quota group from per-model quota buckets when
/// `retrieveUserQuotaSummary` returns `200 OK` without a Gemini weekly entry.
pub(super) fn backfill_missing_gemini_group(
    groups: &mut Vec<QuotaGroup>,
    models: &[ModelQuota],
) -> bool {
    if has_gemini_weekly_quota(groups) {
        return false;
    }

    let entries = collect_gemini_model_entries(models);
    let Some(mut gemini_group) =
        build_group_from_model_entries("Gemini Models", "gemini-weekly", &entries)
    else {
        return false;
    };
    let five_hour_bucket = gemini_group.weekly.as_ref().map(|w| QuotaBucket {
        bucket_id: Some("gemini-5h".to_string()),
        window: Some("5h".to_string()),
        display_name: Some("Five Hour Limit Remaining".to_string()),
        remaining_fraction: w.remaining_fraction,
        remaining_percent: w.remaining_percent,
        reset_time: w.reset_time.clone(),
        description: None,
        ..Default::default()
    });
    gemini_group.five_hour = five_hour_bucket;
    gemini_group.description =
        Some("Derived from per-model quota (summary omitted Gemini group)".to_string());

    if let Some(existing) = groups
        .iter_mut()
        .find(|g| is_gemini_group_name(&g.display_name))
    {
        existing.weekly = gemini_group.weekly;
        if existing.five_hour.is_none() {
            existing.five_hour = gemini_group.five_hour;
        }
        if existing.description.is_none() {
            existing.description = gemini_group.description;
        }
    } else {
        groups.insert(0, gemini_group);
    }
    true
}

/// Merges a `retrieveUserQuotaSummary` response with optional `retrieveUserQuota` model buckets,
/// synthesizing a `"Gemini Models"` group if the summary omitted one.
pub(super) fn merge_summary_and_models(
    summary: &Value,
    models: Option<&Value>,
) -> (Vec<QuotaGroup>, Vec<ModelQuota>) {
    let mut parsed_groups = parse_quota_summary(summary);
    let parsed_models = models.map(parse_models_quota).unwrap_or_default();
    backfill_missing_gemini_group(&mut parsed_groups, &parsed_models);
    (parsed_groups, parsed_models)
}

enum CloudCodeQuotaFetch {
    Structured {
        summary: Value,
        models: Option<Value>,
        available_models: Option<Value>,
    },
    AvailableModels {
        groups: Vec<QuotaGroup>,
        models: Vec<ModelQuota>,
    },
    Unavailable(Option<String>),
}

async fn fetch_from_cloudcode_api(
    account: &mut AccountProfile,
    shared_client: Option<&reqwest::Client>,
) -> CloudCodeQuotaFetch {
    if account.access_token.is_none() && account.refresh_token.is_none() {
        return CloudCodeQuotaFetch::Unavailable(None);
    }

    let (token_opt, updated_acc) = ensure_valid_token(account.clone()).await;
    let Some(token) = token_opt else {
        return CloudCodeQuotaFetch::Unavailable(Some(
            "OAuth token expired or invalid. Log into Antigravity and run `agy-token sync`.".into(),
        ));
    };

    if updated_acc != *account {
        *account = updated_acc;
    }

    let owned_client;
    let client = match shared_client {
        Some(client) => client,
        None => {
            owned_client = build_quota_http_client();
            let Some(client) = owned_client.as_ref() else {
                return CloudCodeQuotaFetch::Unavailable(None);
            };
            client
        }
    };

    let (summary_res, models_res) = tokio::join!(
        post_cloudcode_json(client, QUOTA_SUMMARY_URL, &token),
        post_cloudcode_json(client, QUOTA_MODELS_URL, &token),
    );
    match summary_res {
        Ok(summary) => {
            let models = models_res.ok();
            let (parsed_groups, _) = merge_summary_and_models(&summary, models.as_ref());
            let available_models = if has_gemini_weekly_quota(&parsed_groups) {
                None
            } else {
                post_cloudcode_json(client, QUOTA_AVAILABLE_MODELS_URL, &token)
                    .await
                    .ok()
            };
            CloudCodeQuotaFetch::Structured {
                summary,
                models,
                available_models,
            }
        }
        Err(summary_err) => {
            if let Ok(avail_val) =
                post_cloudcode_json(client, QUOTA_AVAILABLE_MODELS_URL, &token).await
            {
                let (groups, models) = parse_available_models_quota(&avail_val);
                if !groups.is_empty() || !models.is_empty() {
                    return CloudCodeQuotaFetch::AvailableModels { groups, models };
                }
            }
            CloudCodeQuotaFetch::Unavailable(Some(summary_err))
        }
    }
}

async fn fetch_account_quota_inner(
    account: &mut AccountProfile,
    policy: QuotaRefreshPolicy,
    ctx: &QuotaFetchContext,
    history_file: Option<&Path>,
) -> AccountQuotaResult {
    let email = account.email.trim().to_lowercase();
    let now = current_epoch_seconds();

    if !policy.is_force_refresh()
        && let Some(cached) = cached_quota_result(&email, now)
    {
        return cached;
    }

    // Option A / A2: Active Desktop App or IDE session
    let mut local_summary = fetch_from_local_session(ctx.desktop_session.as_ref(), &email).await;
    if local_summary.is_none() {
        local_summary = fetch_from_local_session(ctx.ide_session.as_ref(), &email).await;
    }

    let mut api_error = None;
    let parsed_live = if let Some(summary_val) = local_summary {
        Some((parse_quota_summary(&summary_val), Vec::new()))
    } else {
        match fetch_from_cloudcode_api(account, ctx.client.as_ref()).await {
            CloudCodeQuotaFetch::Structured {
                summary,
                models,
                available_models,
            } => {
                let (mut groups, mut parsed_models) =
                    merge_summary_and_models(&summary, models.as_ref());
                if !has_gemini_weekly_quota(&groups)
                    && let Some(avail) = available_models.as_ref()
                {
                    let (avail_groups, avail_models) = parse_available_models_quota(avail);
                    if !backfill_missing_gemini_group(&mut groups, &avail_models)
                        && let Some(gemini_g) = avail_groups
                            .into_iter()
                            .find(|g| is_gemini_group_name(&g.display_name))
                    {
                        groups.insert(0, gemini_g);
                    }
                    if parsed_models.is_empty() {
                        parsed_models = avail_models;
                    }
                }
                Some((groups, parsed_models))
            }
            CloudCodeQuotaFetch::AvailableModels { groups, models } => Some((groups, models)),
            CloudCodeQuotaFetch::Unavailable(err) => {
                api_error = err;
                None
            }
        }
    };

    let Some((parsed_groups, parsed_models)) = parsed_live else {
        // Fallback to persistent last-known quota or historical JSONL snapshot
        let mut last_known = account.last_known_quota.clone();
        if last_known.as_ref().is_none_or(|k| k.groups.is_empty()) {
            let hist = match history_file {
                Some(path) => historical_quota_from_file(&email, path),
                None => historical_quota(&email),
            };
            if let Some(hist) = hist {
                account.last_known_quota = Some(hist.clone());
                last_known = Some(hist);
            }
        }

        if let Some(lk) = last_known
            && !lk.groups.is_empty()
        {
            let result = build_quota_result(
                account,
                &email,
                QuotaResultPayload {
                    groups: lk.groups,
                    models: lk.models,
                    checked_at: lk.checked_at.unwrap_or(now),
                    source: QuotaSource::Cached,
                    error: api_error,
                },
            );
            insert_quota_cache(email, now, &result);
            return result;
        }

        return build_quota_result(
            account,
            &email,
            QuotaResultPayload {
                groups: Vec::new(),
                models: Vec::new(),
                checked_at: now,
                source: QuotaSource::Live,
                error: Some(api_error.unwrap_or_else(|| {
                    "Account session inactive. Log into Antigravity to refresh quota.".into()
                })),
            },
        );
    };

    let result = build_quota_result(
        account,
        &email,
        QuotaResultPayload {
            groups: parsed_groups.clone(),
            models: parsed_models.clone(),
            checked_at: now,
            source: QuotaSource::Live,
            error: None,
        },
    );

    account.last_known_quota = Some(QuotaSnapshot {
        checked_at: Some(now),
        groups: parsed_groups,
        models: parsed_models,
        is_cached: Some(false),
        is_gemini_exhausted: None,
        is_3p_exhausted: None,
    });

    insert_quota_cache(email, now, &result);
    result
}

/// Fetches quota for a single `account` using pre-discovered sessions and a shared HTTP client.
///
/// Updates `account` in memory (tokens or `last_known_quota`) without writing to disk.
pub async fn fetch_account_quota_with_context(
    account: &mut AccountProfile,
    policy: impl Into<QuotaRefreshPolicy>,
    ctx: &QuotaFetchContext,
) -> AccountQuotaResult {
    fetch_account_quota_inner(account, policy.into(), ctx, None).await
}

/// Fetches quota for a single `account` and persists any profile updates to storage.
pub async fn fetch_account_quota(
    account: &mut AccountProfile,
    policy: impl Into<QuotaRefreshPolicy>,
) -> AccountQuotaResult {
    let policy = policy.into();
    let email = account.email.trim().to_lowercase();
    let now = current_epoch_seconds();

    if !policy.is_force_refresh()
        && let Some(cached) = cached_quota_result(&email, now)
    {
        return cached;
    }

    let ctx = QuotaFetchContext::discover().await;
    let original = account.clone();
    let result = fetch_account_quota_with_context(account, policy, &ctx).await;
    if *account != original {
        let _ = upsert_account(account);
    }
    result
}

pub(super) async fn fetch_accounts_quota_with_history(
    accounts: &mut HashMap<String, AccountProfile>,
    policy: impl Into<QuotaRefreshPolicy>,
    ctx: &QuotaFetchContext,
    history_file: Option<&Path>,
) -> (HashMap<String, AccountQuotaResult>, bool) {
    let policy = policy.into();
    let history_path = history_file.map(Path::to_path_buf);
    let mut join_set = JoinSet::new();

    for (email, acc) in accounts.iter() {
        if email.is_empty() {
            continue;
        }
        let email_key = email.clone();
        let mut acc_owned = acc.clone();
        let ctx_owned = ctx.clone();
        let hist_owned = history_path.clone();

        join_set.spawn(async move {
            let original = acc_owned.clone();
            let res = fetch_account_quota_inner(
                &mut acc_owned,
                policy,
                &ctx_owned,
                hist_owned.as_deref(),
            )
            .await;
            let acc_changed = acc_owned != original;
            (email_key, acc_owned, acc_changed, res)
        });
    }

    let mut results = HashMap::with_capacity(accounts.len());
    let mut any_updated = false;

    while let Some(joined) = join_set.join_next().await {
        if let Ok((email, updated_acc, acc_changed, res)) = joined {
            if acc_changed {
                accounts.insert(email.clone(), updated_acc);
                any_updated = true;
            }
            results.insert(email, res);
        }
    }

    (results, any_updated)
}

/// Concurrently fetches quota for every account in `accounts` using a shared [`QuotaFetchContext`].
pub async fn fetch_accounts_quota_with_context(
    accounts: &mut HashMap<String, AccountProfile>,
    policy: impl Into<QuotaRefreshPolicy>,
    ctx: &QuotaFetchContext,
) -> HashMap<String, AccountQuotaResult> {
    let (results, _) = fetch_accounts_quota_with_history(accounts, policy, ctx, None).await;
    results
}

/// Discovers active sessions once, fetches all registered account quotas concurrently, and saves changes once.
pub async fn fetch_all_accounts_quota(
    policy: impl Into<QuotaRefreshPolicy>,
) -> HashMap<String, AccountQuotaResult> {
    let policy = policy.into();
    let mut registry = load_accounts().unwrap_or_default();
    if registry.accounts.is_empty() {
        return HashMap::new();
    }

    let ctx = QuotaFetchContext::discover().await;
    let (results, updated) =
        fetch_accounts_quota_with_history(&mut registry.accounts, policy, &ctx, None).await;

    if updated {
        let _ = merge_quota_updates(&registry.accounts);
    }
    results
}

/// Computes the combined Weekly Gemini quota summary across all accounts with valid Gemini data.
#[must_use]
pub fn compute_gemini_pool_summary(
    quotas: &HashMap<String, AccountQuotaResult>,
) -> GeminiPoolSummary {
    let mut accounts_counted: usize = 0;
    let mut remaining_pct: f64 = 0.0;

    for account in quotas.values() {
        let gemini_weekly = account.groups.iter().find_map(|group| {
            if group.display_name.to_lowercase().contains("gemini") {
                group
                    .weekly
                    .as_ref()
                    .and_then(|bucket| bucket.remaining_percent)
                    .filter(|pct| pct.is_finite())
            } else {
                None
            }
        });

        if let Some(pct) = gemini_weekly {
            accounts_counted += 1;
            remaining_pct += pct.clamp(0.0, 100.0);
        }
    }

    if accounts_counted == 0 {
        return GeminiPoolSummary::default();
    }

    let total_capacity_pct = accounts_counted as f64 * 100.0;
    let consumed_pct = (total_capacity_pct - remaining_pct).max(0.0);
    let remaining_share_pct = ((remaining_pct / total_capacity_pct) * 100.0).clamp(0.0, 100.0);

    GeminiPoolSummary {
        accounts_counted,
        total_capacity_pct,
        remaining_pct,
        consumed_pct,
        remaining_share_pct,
    }
}
