//! Shared geometry, constants, and IPC command parsing for the Obsidian Telemetry tray popover.

use serde::Deserialize;

/// Logical width of the tray popover window in points/pixels.
pub const POPOVER_WIDTH: f64 = 360.0;

/// Logical height of the tray popover window in points/pixels.
pub const POPOVER_HEIGHT: f64 = 540.0;

/// Gap between the tray icon anchor rect and the popover window edge.
pub const POPOVER_GAP: f64 = 6.0;

/// Minimum margin between the popover window and monitor edges.
pub const SCREEN_MARGIN: f64 = 8.0;

/// Local dashboard URL loaded by the tray popover WebView.
pub const POPOVER_URL: &str = "http://localhost:8765/?view=tray";

/// Obsidian canvas background color (`#07090f`) used to prevent a white flash before paint.
pub const POPOVER_BG_RGBA: (u8, u8, u8, u8) = (7, 9, 15, 255);

/// Rectangle in logical screen coordinates describing an anchor icon or monitor work area.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PopoverRect {
    /// Left X coordinate.
    pub x: f64,
    /// Top Y coordinate.
    pub y: f64,
    /// Width in logical pixels.
    pub width: f64,
    /// Height in logical pixels.
    pub height: f64,
}

/// Allowlisted commands emitted by `TrayPopover.jsx` over `window.ipc.postMessage`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PopoverIpcCommand {
    /// Open the full web dashboard in the user's default browser.
    OpenDashboard,
    /// Hide the tray popover window.
    HidePopover,
    /// Exit the tray application cleanly.
    Quit,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawIpcPayload {
    cmd: String,
}

/// Parses a JSON IPC payload string from the popover WebView into a typed [`PopoverIpcCommand`].
///
/// Returns `None` for malformed JSON, missing `cmd` fields, or unknown command names.
#[must_use]
pub fn parse_popover_ipc_message(raw: &str) -> Option<PopoverIpcCommand> {
    let payload: RawIpcPayload = serde_json::from_str(raw).ok()?;
    match payload.cmd.as_str() {
        "open_dashboard" => Some(PopoverIpcCommand::OpenDashboard),
        "hide_popover" => Some(PopoverIpcCommand::HidePopover),
        "quit" => Some(PopoverIpcCommand::Quit),
        _ => None,
    }
}

/// Computes the top-left `(x, y)` origin for a popover window anchored to `anchor` within `screen`.
///
/// Centers horizontally against `anchor`, places below `anchor` when there is space (otherwise
/// flips above `anchor` for bottom panels), and clamps inside `screen` with [`SCREEN_MARGIN`].
#[must_use]
pub fn compute_popover_position(
    anchor: PopoverRect,
    popover_size: (f64, f64),
    screen: PopoverRect,
) -> (f64, f64) {
    let (popover_w, popover_h) = popover_size;

    let min_x = screen.x + SCREEN_MARGIN;
    let max_x = (screen.x + screen.width - popover_w - SCREEN_MARGIN).max(min_x);
    let centered_x = anchor.x + (anchor.width - popover_w) / 2.0;
    let x = centered_x.clamp(min_x, max_x);

    let min_y = screen.y + SCREEN_MARGIN;
    let max_y = (screen.y + screen.height - popover_h - SCREEN_MARGIN).max(min_y);
    let below_y = anchor.y + anchor.height + POPOVER_GAP;
    let above_y = anchor.y - popover_h - POPOVER_GAP;
    let raw_y = if below_y + popover_h <= screen.y + screen.height - SCREEN_MARGIN {
        below_y
    } else if above_y >= min_y {
        above_y
    } else {
        below_y
    };
    let y = raw_y.clamp(min_y, max_y);

    (x, y)
}

/// Returns `true` when `url` is an allowed local dashboard URL that may load inside the popover.
#[must_use]
pub fn is_allowed_popover_url(url: &str) -> bool {
    if url == "about:blank" {
        return true;
    }
    let Some(rest) = url.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    matches!(authority, "localhost:8765" | "127.0.0.1:8765")
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: PopoverRect = PopoverRect {
        x: 0.0,
        y: 0.0,
        width: 1440.0,
        height: 900.0,
    };

    #[test]
    fn test_compute_popover_position_top_bar_centered() {
        let anchor = PopoverRect {
            x: 800.0,
            y: 0.0,
            width: 40.0,
            height: 24.0,
        };
        let (x, y) = compute_popover_position(anchor, (POPOVER_WIDTH, POPOVER_HEIGHT), SCREEN);
        assert_eq!(x, 640.0, "expected centered x below icon");
        assert_eq!(y, 30.0, "expected y = anchor bottom + POPOVER_GAP");
    }

    #[test]
    fn test_compute_popover_position_clamps_right_and_left_edges() {
        let right_anchor = PopoverRect {
            x: 1400.0,
            y: 0.0,
            width: 28.0,
            height: 24.0,
        };
        let (rx, _) =
            compute_popover_position(right_anchor, (POPOVER_WIDTH, POPOVER_HEIGHT), SCREEN);
        assert_eq!(rx, 1440.0 - POPOVER_WIDTH - SCREEN_MARGIN);

        let left_anchor = PopoverRect {
            x: 4.0,
            y: 0.0,
            width: 28.0,
            height: 24.0,
        };
        let (lx, _) =
            compute_popover_position(left_anchor, (POPOVER_WIDTH, POPOVER_HEIGHT), SCREEN);
        assert_eq!(lx, SCREEN_MARGIN);
    }

    #[test]
    fn test_compute_popover_position_bottom_panel_flips_above() {
        let bottom_anchor = PopoverRect {
            x: 700.0,
            y: 868.0,
            width: 32.0,
            height: 32.0,
        };
        let (x, y) =
            compute_popover_position(bottom_anchor, (POPOVER_WIDTH, POPOVER_HEIGHT), SCREEN);
        assert_eq!(x, 536.0);
        assert_eq!(y, 868.0 - POPOVER_HEIGHT - POPOVER_GAP);
    }

    #[test]
    fn test_compute_popover_position_clamps_within_short_screen() {
        let short_screen = PopoverRect {
            x: 100.0,
            y: 50.0,
            width: 400.0,
            height: 500.0,
        };
        let anchor = PopoverRect {
            x: 280.0,
            y: 290.0,
            width: 30.0,
            height: 24.0,
        };
        let (x, y) =
            compute_popover_position(anchor, (POPOVER_WIDTH, POPOVER_HEIGHT), short_screen);
        assert_eq!(x, 115.0, "expected centered x inside [108.0, 132.0]");
        assert_eq!(y, short_screen.y + SCREEN_MARGIN);
    }

    #[test]
    fn test_parse_popover_ipc_message() {
        assert_eq!(
            parse_popover_ipc_message(r#"{"cmd":"open_dashboard"}"#),
            Some(PopoverIpcCommand::OpenDashboard)
        );
        assert_eq!(
            parse_popover_ipc_message(r#"{"cmd":"hide_popover"}"#),
            Some(PopoverIpcCommand::HidePopover)
        );
        assert_eq!(
            parse_popover_ipc_message(r#"{"cmd":"quit"}"#),
            Some(PopoverIpcCommand::Quit)
        );
        assert_eq!(parse_popover_ipc_message(r#"{"cmd":"delete_all"}"#), None);
        assert_eq!(
            parse_popover_ipc_message(r#"{"cmd":"quit","extra":1}"#),
            None
        );
        assert_eq!(parse_popover_ipc_message(r#"{"other":"x"}"#), None);
        assert_eq!(parse_popover_ipc_message("not json"), None);
        assert_eq!(parse_popover_ipc_message(""), None);
    }

    #[test]
    fn test_is_allowed_popover_url() {
        assert!(is_allowed_popover_url("http://localhost:8765/?view=tray"));
        assert!(is_allowed_popover_url("http://127.0.0.1:8765/"));
        assert!(is_allowed_popover_url("about:blank"));
        assert!(!is_allowed_popover_url("https://ipwho.is"));
        assert!(!is_allowed_popover_url("http://localhost:9999/evil"));
        assert!(!is_allowed_popover_url("http://localhost:8765.evil.com/"));
        assert!(!is_allowed_popover_url("http://localhost:8765@evil.com/"));
        assert!(!is_allowed_popover_url(r"http://localhost:8765\@evil.com/"));
        assert!(!is_allowed_popover_url("javascript:alert(1)"));
        assert!(!is_allowed_popover_url("file:///etc/passwd"));
    }
}
