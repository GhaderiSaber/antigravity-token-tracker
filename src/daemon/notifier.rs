#[cfg(target_os = "linux")]
use std::collections::HashMap;
use tokio::process::Command;
#[cfg(target_os = "linux")]
use tokio_stream::StreamExt;

/// Escapes backslashes and double quotes for safe embedding in AppleScript string literals.
#[must_use]
pub(crate) fn escape_applescript_string(input: &str) -> String {
    input.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Sends a desktop notification with interactive action buttons (`org.freedesktop.Notifications` on Linux).
///
/// On macOS, dispatches a standard notification banner via `osascript` and returns `None`.
pub async fn send_desktop_notification_with_actions(
    summary: &str,
    body: &str,
    urgency: &str,
    actions: &[(&str, &str)],
) -> Option<u32> {
    #[cfg(target_os = "linux")]
    {
        let connection = zbus::Connection::session().await.ok()?;
        let proxy = zbus::Proxy::new(
            &connection,
            "org.freedesktop.Notifications",
            "/org/freedesktop/Notifications",
            "org.freedesktop.Notifications",
        )
        .await
        .ok()?;

        let mut hints = HashMap::new();
        let urgency_val: u8 = match urgency {
            "low" => 0,
            "critical" => 2,
            _ => 1,
        };
        hints.insert("urgency", zbus::zvariant::Value::from(urgency_val));

        let flat_actions: Vec<&str> = actions
            .iter()
            .flat_map(|(id, label)| [*id, *label])
            .collect();
        let res: Result<u32, _> = proxy
            .call(
                "Notify",
                &(
                    "Antigravity Token Tracker",
                    0u32,
                    "dialog-information",
                    summary,
                    body,
                    flat_actions,
                    hints,
                    5000i32,
                ),
            )
            .await;
        res.ok()
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = actions;
        let _ = send_desktop_notification(summary, body, urgency).await;
        None
    }
}

/// Sends a desktop notification via the OS notification mechanism.
pub async fn send_desktop_notification(summary: &str, body: &str, urgency: &str) -> bool {
    #[cfg(target_os = "linux")]
    {
        if send_desktop_notification_with_actions(summary, body, urgency, &[])
            .await
            .is_some()
        {
            return true;
        }

        // Fallback to notify-send
        Command::new("notify-send")
            .args([
                "-u",
                urgency,
                "-a",
                "Antigravity Token Tracker",
                summary,
                body,
            ])
            .output()
            .await
            .is_ok_and(|o| o.status.success())
    }

    #[cfg(target_os = "macos")]
    {
        let _ = urgency;
        let script = format!(
            "display notification \"{}\" with title \"{}\"",
            escape_applescript_string(body),
            escape_applescript_string(summary)
        );
        Command::new("osascript")
            .args(["-e", &script])
            .output()
            .await
            .is_ok_and(|o| o.status.success())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = (summary, body, urgency);
        false
    }
}

/// Spawns a background task listening for notification action invocations.
#[must_use]
pub fn spawn_notification_action_listener(
    on_action: impl Fn(String) + Send + Sync + 'static,
) -> tokio::task::JoinHandle<()> {
    #[cfg(target_os = "linux")]
    {
        tokio::spawn(async move {
            let Ok(connection) = zbus::Connection::session().await else {
                return;
            };
            let Ok(proxy) = zbus::Proxy::new(
                &connection,
                "org.freedesktop.Notifications",
                "/org/freedesktop/Notifications",
                "org.freedesktop.Notifications",
            )
            .await
            else {
                return;
            };
            let Ok(mut stream) = proxy.receive_signal("ActionInvoked").await else {
                return;
            };

            while let Some(msg) = stream.next().await {
                if let Ok((_id, action_key)) = msg.body().deserialize::<(u32, String)>() {
                    on_action(action_key);
                }
            }
        })
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = on_action;
        tokio::spawn(async move {
            std::future::pending::<()>().await;
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_escape_applescript_string() {
        assert_eq!(
            escape_applescript_string(r#"Alert: "quota" \ low"#),
            r#"Alert: \"quota\" \\ low"#
        );
    }
}
