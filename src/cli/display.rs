use crate::balancer::models::BalancerConfig;
use crate::quota::models::AccountQuotaResult;
use crate::quota::quota::compute_gemini_pool_summary;
use crate::shield::models::{EgressGeo, ShieldConfig};
use std::collections::HashMap;
use std::fmt::Write;

#[must_use]
pub fn format_progress_bar(pct: f64) -> String {
    let filled = ((pct / 100.0) * 10.0).round() as usize;
    let filled = filled.min(10);
    let empty = 10 - filled;
    format!("{:.1}% [{}{}]", pct, "█".repeat(filled), "░".repeat(empty))
}

fn is_removed_third_party_group(display_name: &str) -> bool {
    let lower = display_name.to_lowercase();
    lower.contains("claude") || lower.contains("gpt")
}

#[must_use]
pub fn render_account_table(email: &str, account: &AccountQuotaResult, is_active: bool) -> String {
    let mut out = String::new();
    let tier = if account.tier.is_empty() {
        "Standard"
    } else {
        &account.tier
    };
    let active_str = if is_active { " (● ACTIVE)" } else { "" };
    let _ = writeln!(
        out,
        "╭─ Account: {email} [{tier}{active_str}] ──────────────────────────────╮"
    );
    let _ = writeln!(
        out,
        "│ {:<28} │ {:<18} │ {:<15} │ {:<12} │",
        "Group Name", "Weekly Quota", "Reset In", "Status"
    );
    out.push_str(
        "├──────────────────────────────┼────────────────────┼─────────────────┼──────────────┤\n",
    );

    let visible_groups: Vec<_> = account
        .groups
        .iter()
        .filter(|g| !is_removed_third_party_group(&g.display_name))
        .collect();

    if visible_groups.is_empty() {
        let _ = writeln!(
            out,
            "│ {:<28} │ {:<18} │ {:<15} │ {:<12} │",
            "No quota recorded", "-", "-", "NO DATA"
        );
    } else {
        for g in visible_groups {
            let g_name = if g.display_name.len() > 28 {
                format!("{}...", &g.display_name[..25])
            } else {
                g.display_name.clone()
            };
            let w_pct = g
                .weekly
                .as_ref()
                .and_then(|w| w.remaining_percent)
                .unwrap_or(0.0);
            let w_bar = format_progress_bar(w_pct);
            let w_reset = g
                .weekly
                .as_ref()
                .and_then(|w| w.countdown.as_deref())
                .unwrap_or("-");
            let badge = g
                .weekly
                .as_ref()
                .and_then(|w| w.status_badge.as_deref())
                .unwrap_or("HEALTHY");

            let _ = writeln!(
                out,
                "│ {g_name:<28} │ {w_bar:<18} │ {w_reset:<15} │ {badge:<12} │"
            );
        }
    }

    out.push_str(
        "╰──────────────────────────────┴────────────────────┴─────────────────┴──────────────╯\n",
    );
    if let Some(err) = account.error.as_deref().filter(|e| !e.is_empty()) {
        let _ = writeln!(out, "  ⚠ {err}");
    }
    out
}

#[must_use]
pub fn render_status_dashboard(
    all_quotas: &HashMap<String, AccountQuotaResult>,
    geo_info: &EgressGeo,
    shield_cfg: &ShieldConfig,
    bal_cfg: &BalancerConfig,
) -> String {
    let mut out = String::new();

    // 1. IP Header
    out.push_str(
        "\n╭─ 🌐 Egress IP & Network Status ──────────────────────────────────────────────╮\n",
    );
    let safe_badge = if geo_info.is_restricted {
        "⚠️ RESTRICTED REGION - VPN REQUIRED"
    } else {
        "✓ Safe Egress"
    };
    let _ = writeln!(
        out,
        "│ IP: {} {} ({}, {}) | Status: {:<20} │",
        geo_info.flag, geo_info.ip, geo_info.city, geo_info.country_code, safe_badge
    );
    out.push_str(
        "╰──────────────────────────────────────────────────────────────────────────────╯\n\n",
    );

    // 1.5. Combined Gemini Pool Summary
    let pool = compute_gemini_pool_summary(all_quotas);
    out.push_str(
        "╭─ 📊 Gemini Combined Pool ────────────────────────────────────────────────────╮\n",
    );
    if pool.accounts_counted == 0 {
        let _ = writeln!(out, "│ {:<76} │", "No Gemini quota data recorded");
    } else {
        let unit = if pool.accounts_counted == 1 {
            "account"
        } else {
            "accounts"
        };
        let summary_line = format!(
            "Remaining: {:.1}% | Consumed: {:.1}% | Total: {:.1}% ({} {unit})",
            pool.remaining_pct, pool.consumed_pct, pool.total_capacity_pct, pool.accounts_counted
        );
        let _ = writeln!(out, "│ {summary_line:<76} │");
    }
    out.push_str(
        "╰──────────────────────────────────────────────────────────────────────────────╯\n\n",
    );

    // 2. Account Quotas
    for (email, q) in all_quotas {
        let is_active = q.is_current_desktop_session || q.is_current_ide_session;
        out.push_str(&render_account_table(email, q, is_active));
        out.push('\n');
    }

    // 3. Shield & Balancer Summary
    out.push_str(
        "╭─ 🛡️ System Protection & Automation ──────────────────────────────────────────╮\n",
    );
    let _ = writeln!(
        out,
        "│ Geo-Shield: {:<10} | Mode: {:<12} | Action: {:<20} │",
        if shield_cfg.enabled {
            "ENABLED"
        } else {
            "DISABLED"
        },
        shield_cfg.mode,
        shield_cfg.action
    );
    let _ = writeln!(
        out,
        "│ Auto-Balancer: {:<7} | Strategy: {:<8} | Watermark Spread: {:<13} │",
        if bal_cfg.enabled {
            "ENABLED"
        } else {
            "DISABLED"
        },
        bal_cfg.strategy,
        format!("{:.1}%", bal_cfg.watermark_spread_pct)
    );
    out.push_str(
        "╰──────────────────────────────────────────────────────────────────────────────╯\n",
    );

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quota::models::{QuotaBucket, QuotaGroup};

    #[test]
    fn test_render_account_table_displays_error_with_cached_groups() {
        let account = AccountQuotaResult {
            email: "user@example.com".to_string(),
            name: String::new(),
            tier: "Standard".to_string(),
            is_current_ide_session: false,
            is_current_desktop_session: true,
            groups: vec![QuotaGroup {
                display_name: "Gemini Models".to_string(),
                description: None,
                weekly: Some(QuotaBucket {
                    remaining_percent: Some(100.0),
                    status_badge: Some("HEALTHY".to_string()),
                    ..Default::default()
                }),
                five_hour: None,
            }],
            models: Vec::new(),
            checked_at: 0.0,
            is_cached: true,
            error: Some("OAuth token expired or invalid.".to_string()),
        };

        let rendered = render_account_table("user@example.com", &account, true);
        assert!(rendered.contains("Gemini Models"));
        assert!(rendered.contains("⚠ OAuth token expired or invalid."));
    }

    #[test]
    fn test_render_status_dashboard_shows_combined_gemini_pool() {
        let mut quotas = HashMap::new();
        quotas.insert(
            "a@example.com".to_string(),
            AccountQuotaResult {
                email: "a@example.com".to_string(),
                name: String::new(),
                tier: "Standard".to_string(),
                is_current_ide_session: false,
                is_current_desktop_session: true,
                groups: vec![QuotaGroup {
                    display_name: "Gemini Models".to_string(),
                    description: None,
                    weekly: Some(QuotaBucket {
                        remaining_percent: Some(70.0),
                        ..Default::default()
                    }),
                    five_hour: None,
                }],
                models: Vec::new(),
                checked_at: 0.0,
                is_cached: false,
                error: None,
            },
        );
        quotas.insert(
            "b@example.com".to_string(),
            AccountQuotaResult {
                email: "b@example.com".to_string(),
                name: String::new(),
                tier: "Standard".to_string(),
                is_current_ide_session: false,
                is_current_desktop_session: false,
                groups: vec![QuotaGroup {
                    display_name: "Gemini Pro".to_string(),
                    description: None,
                    weekly: Some(QuotaBucket {
                        remaining_percent: Some(50.0),
                        ..Default::default()
                    }),
                    five_hour: None,
                }],
                models: Vec::new(),
                checked_at: 0.0,
                is_cached: false,
                error: None,
            },
        );

        let rendered = render_status_dashboard(
            &quotas,
            &EgressGeo::default(),
            &ShieldConfig::default(),
            &BalancerConfig::default(),
        );
        assert!(rendered.contains("120.0%"), "output:\n{rendered}");
        assert!(rendered.contains("80.0%"), "output:\n{rendered}");
        assert!(rendered.contains("200.0%"), "output:\n{rendered}");
        assert!(rendered.contains("2 accounts"), "output:\n{rendered}");
    }

    #[test]
    fn test_render_status_dashboard_empty_pool_fallback() {
        let rendered = render_status_dashboard(
            &HashMap::new(),
            &EgressGeo::default(),
            &ShieldConfig::default(),
            &BalancerConfig::default(),
        );
        assert!(
            rendered.contains("No Gemini quota data"),
            "output:\n{rendered}"
        );
    }

    #[test]
    fn test_render_account_table_hides_claude_and_gpt_groups() {
        let account = AccountQuotaResult {
            email: "user@example.com".to_string(),
            name: String::new(),
            tier: "Standard".to_string(),
            is_current_ide_session: false,
            is_current_desktop_session: true,
            groups: vec![
                QuotaGroup {
                    display_name: "Gemini Models".to_string(),
                    description: None,
                    weekly: Some(QuotaBucket {
                        remaining_percent: Some(75.0),
                        status_badge: Some("HEALTHY".to_string()),
                        ..Default::default()
                    }),
                    five_hour: None,
                },
                QuotaGroup {
                    display_name: "Claude and GPT models".to_string(),
                    description: None,
                    weekly: Some(QuotaBucket {
                        remaining_percent: Some(100.0),
                        status_badge: Some("HEALTHY".to_string()),
                        ..Default::default()
                    }),
                    five_hour: None,
                },
            ],
            models: Vec::new(),
            checked_at: 0.0,
            is_cached: false,
            error: None,
        };

        let rendered = render_account_table("user@example.com", &account, true);
        assert!(rendered.contains("Gemini Models"), "output:\n{rendered}");
        assert!(
            !rendered.contains("Claude and GPT models"),
            "output:\n{rendered}"
        );
    }
}
