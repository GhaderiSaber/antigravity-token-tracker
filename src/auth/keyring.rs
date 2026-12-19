use super::models::KeyringTokenRecord;
use base64::Engine;
use base64::engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE_NO_PAD as BASE64_URL};
use serde_json::Value;
#[cfg(target_os = "linux")]
use std::collections::HashMap;
use std::path::PathBuf;
#[cfg(target_os = "linux")]
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value as ZValue};

#[cfg(target_os = "linux")]
const SECRET_SERVICE_DEST: &str = "org.freedesktop.secrets";
#[cfg(target_os = "linux")]
const SECRET_SERVICE_PATH: &str = "/org/freedesktop/secrets";
#[cfg(target_os = "linux")]
const SECRET_SERVICE_IFACE: &str = "org.freedesktop.Secret.Service";
#[cfg(target_os = "linux")]
const SECRET_COLLECTION_IFACE: &str = "org.freedesktop.Secret.Collection";
#[cfg(target_os = "linux")]
const SECRET_ITEM_IFACE: &str = "org.freedesktop.Secret.Item";
const DESKTOP_KEYRING_SERVICE: &str = "gemini";
const DESKTOP_KEYRING_USERNAME_UNIFIED: &str = "antigravity-unified";
const DESKTOP_KEYRING_USERNAME_LEGACY: &str = "antigravity";
const DESKTOP_KEYRING_USERNAMES: &[&str] = &[
    DESKTOP_KEYRING_USERNAME_UNIFIED,
    DESKTOP_KEYRING_USERNAME_LEGACY,
];

/// Returns the OS keyring username (`"antigravity-unified"` or `"antigravity"`) matching `secret_json_str`.
#[must_use]
pub(crate) fn desktop_keyring_target_username(secret_json_str: &str) -> &'static str {
    let is_unified = serde_json::from_str::<Value>(secret_json_str)
        .ok()
        .and_then(|v| v.get("unified").and_then(Value::as_bool))
        .unwrap_or(false);
    if is_unified {
        DESKTOP_KEYRING_USERNAME_UNIFIED
    } else {
        DESKTOP_KEYRING_USERNAME_LEGACY
    }
}

#[cfg(target_os = "linux")]
fn desktop_keyring_label(username: &str) -> String {
    format!("Password for '{username}' on '{DESKTOP_KEYRING_SERVICE}'")
}

/// Errors returned when interacting with the OS desktop keyring.
#[must_use]
#[derive(Debug, thiserror::Error)]
pub enum KeyringError {
    /// Failed to communicate with `org.freedesktop.secrets` over D-Bus.
    #[cfg(target_os = "linux")]
    #[error("D-Bus secret service error: {0}")]
    Dbus(#[from] zbus::Error),
    /// Failed to communicate with the OS keyring CLI/API.
    #[error("keyring command error: {0}")]
    Command(String),
    /// Stored keyring secret could not be decoded as UTF-8 or JSON.
    #[error("invalid keyring payload: {0}")]
    InvalidPayload(String),
}

/// Returns the `(algorithm, input)` arguments required by `org.freedesktop.Secret.Service.OpenSession` (`(sv)`).
#[cfg(target_os = "linux")]
#[must_use]
pub(crate) fn open_plain_session_args() -> (&'static str, ZValue<'static>) {
    ("plain", ZValue::from(""))
}

#[cfg(target_os = "linux")]
fn desktop_search_attributes(username: &str) -> HashMap<&'static str, &str> {
    let mut attrs = HashMap::new();
    attrs.insert("service", DESKTOP_KEYRING_SERVICE);
    attrs.insert("username", username);
    attrs
}

#[cfg(target_os = "linux")]
async fn open_plain_session(
    connection: &zbus::Connection,
) -> Result<(zbus::Proxy<'static>, OwnedObjectPath), KeyringError> {
    let service_proxy = zbus::Proxy::new(
        connection,
        SECRET_SERVICE_DEST,
        SECRET_SERVICE_PATH,
        SECRET_SERVICE_IFACE,
    )
    .await?;

    let (_empty_variant, session_path): (OwnedValue, OwnedObjectPath) = service_proxy
        .call("OpenSession", &open_plain_session_args())
        .await?;

    Ok((service_proxy, session_path))
}

#[cfg(target_os = "linux")]
async fn search_desktop_items(
    service_proxy: &zbus::Proxy<'_>,
    username: &str,
) -> Result<Vec<OwnedObjectPath>, KeyringError> {
    let (unlocked, _locked): (Vec<OwnedObjectPath>, Vec<OwnedObjectPath>) = service_proxy
        .call("SearchItems", &(desktop_search_attributes(username),))
        .await?;
    Ok(unlocked)
}

#[cfg(target_os = "linux")]
async fn delete_linux_desktop_items(
    connection: &zbus::Connection,
    service_proxy: &zbus::Proxy<'_>,
    username: &str,
) -> Result<bool, KeyringError> {
    let unlocked = search_desktop_items(service_proxy, username).await?;
    let Some(item_path) = unlocked.first() else {
        return Ok(false);
    };

    let item_proxy = zbus::Proxy::new(
        connection,
        SECRET_SERVICE_DEST,
        item_path.as_str(),
        SECRET_ITEM_IFACE,
    )
    .await?;
    let _prompt: OwnedObjectPath = item_proxy.call("Delete", &()).await?;
    Ok(true)
}

#[cfg(target_os = "macos")]
async fn read_macos_keychain_item(username: &str) -> Option<KeyringTokenRecord> {
    let output = tokio::process::Command::new("security")
        .args([
            "find-generic-password",
            "-s",
            DESKTOP_KEYRING_SERVICE,
            "-a",
            username,
            "-w",
        ])
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let raw_val = String::from_utf8(output.stdout).ok()?;
    parse_keyring_token_record(raw_val.trim())
}

#[cfg(target_os = "macos")]
async fn delete_macos_keychain_item(username: &str) -> Result<bool, KeyringError> {
    let output = tokio::process::Command::new("security")
        .args([
            "delete-generic-password",
            "-s",
            DESKTOP_KEYRING_SERVICE,
            "-a",
            username,
        ])
        .output()
        .await
        .map_err(|e| KeyringError::Command(e.to_string()))?;
    if output.status.success() {
        Ok(true)
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("could not be found") {
            Ok(false)
        } else {
            Err(KeyringError::Command(stderr.trim().to_string()))
        }
    }
}

const GO_KEYRING_B64_PREFIX: &str = "go-keyring-base64:";

fn decode_keyring_secret_payload(raw_val: &str) -> Option<String> {
    let trimmed = raw_val.trim();
    if let Some(encoded) = trimmed.strip_prefix(GO_KEYRING_B64_PREFIX) {
        let decoded = BASE64_STD.decode(encoded.trim()).ok()?;
        String::from_utf8(decoded).ok()
    } else {
        Some(raw_val.to_string())
    }
}

/// Parses a raw Antigravity desktop keyring JSON secret into a [`KeyringTokenRecord`].
///
/// Supports both plain JSON and `go-keyring-base64:`-encoded payloads (used on macOS).
/// Prefers `id_token_email` (Antigravity v2.35+) and falls back to extracting the `email`
/// claim from a legacy `id_token` JWT payload.
#[must_use]
pub fn parse_keyring_token_record(raw_val: &str) -> Option<KeyringTokenRecord> {
    let decoded_raw = decode_keyring_secret_payload(raw_val)?;
    let data: Value = serde_json::from_str(&decoded_raw).ok()?;

    let mut email = data
        .get("id_token_email")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_default();

    if email.is_empty()
        && let Some(id_tok) = data.get("id_token").and_then(|v| v.as_str())
    {
        let parts: Vec<&str> = id_tok.split('.').collect();
        if parts.len() >= 2
            && let Ok(dec) = BASE64_URL.decode(parts[1])
            && let Ok(claims) = serde_json::from_slice::<Value>(&dec)
            && let Some(em) = claims.get("email").and_then(|v| v.as_str())
        {
            email = em.trim().to_lowercase();
        }
    }

    Some(KeyringTokenRecord {
        email,
        data,
        raw_secret: decoded_raw,
    })
}

/// Verifies that the OS keyring is accessible.
///
/// # Errors
///
/// Returns [`KeyringError`] if the OS keyring is unreachable or rejects the probe.
pub async fn probe_keyring_session() -> Result<(), KeyringError> {
    #[cfg(target_os = "linux")]
    {
        let connection = zbus::Connection::session().await?;
        let (service_proxy, _session_path) = open_plain_session(&connection).await?;
        let _ = search_desktop_items(&service_proxy, DESKTOP_KEYRING_USERNAME_UNIFIED).await?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        let output = tokio::process::Command::new("security")
            .args(["default-keychain"])
            .output()
            .await
            .map_err(|e| KeyringError::Command(e.to_string()))?;
        if output.status.success() {
            Ok(())
        } else {
            Err(KeyringError::Command(
                String::from_utf8_lossy(&output.stderr).trim().to_string(),
            ))
        }
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        Err(KeyringError::Command(
            "keyring unsupported on this platform".to_string(),
        ))
    }
}

/// Reads the active Antigravity Desktop secret from the OS keyring.
pub async fn desktop_keyring_token() -> Option<KeyringTokenRecord> {
    #[cfg(target_os = "linux")]
    {
        let connection = zbus::Connection::session().await.ok()?;
        let (service_proxy, session_path) = open_plain_session(&connection).await.ok()?;
        for username in DESKTOP_KEYRING_USERNAMES {
            let Ok(unlocked) = search_desktop_items(&service_proxy, username).await else {
                continue;
            };
            let Some(item_path) = unlocked.first() else {
                continue;
            };
            let Ok(item_proxy) = zbus::Proxy::new(
                &connection,
                SECRET_SERVICE_DEST,
                item_path.as_str(),
                SECRET_ITEM_IFACE,
            )
            .await
            else {
                continue;
            };

            if let Ok(secret_res) = item_proxy
                .call::<_, _, (OwnedObjectPath, Vec<u8>, Vec<u8>, String)>(
                    "GetSecret",
                    &(session_path.clone(),),
                )
                .await
                && let Ok(raw_val) = String::from_utf8(secret_res.2)
                && let Some(rec) = parse_keyring_token_record(&raw_val)
            {
                return Some(rec);
            }
        }
        None
    }

    #[cfg(target_os = "macos")]
    {
        for username in DESKTOP_KEYRING_USERNAMES {
            if let Some(rec) = read_macos_keychain_item(username).await {
                return Some(rec);
            }
        }
        None
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        None
    }
}

/// Builds `security add-generic-password` arguments with explicit `-T` ACL entries.
#[must_use]
pub(crate) fn macos_keychain_add_args(
    username: &str,
    encoded_secret: &str,
    trusted_apps: &[PathBuf],
) -> Vec<String> {
    let mut args = vec![
        "add-generic-password".to_string(),
        "-s".to_string(),
        DESKTOP_KEYRING_SERVICE.to_string(),
        "-a".to_string(),
        username.to_string(),
        "-w".to_string(),
        encoded_secret.to_string(),
    ];
    for app in trusted_apps {
        args.push("-T".to_string());
        args.push(app.to_string_lossy().into_owned());
    }
    args
}

#[cfg(target_os = "macos")]
fn macos_trusted_antigravity_apps() -> Vec<PathBuf> {
    const CANDIDATES: &[&str] = &[
        "/usr/bin/security",
        "/Applications/Antigravity.app",
        "/Applications/Antigravity.app/Contents/Resources/bin/language_server",
    ];
    CANDIDATES
        .iter()
        .map(PathBuf::from)
        .filter(|path| path.exists())
        .collect()
}

/// Stores or replaces the Antigravity Desktop credential payload in the OS keyring.
///
/// # Errors
///
/// Returns [`KeyringError`] if the OS keyring write fails.
pub async fn set_desktop_keyring_secret(secret_json_str: &str) -> Result<(), KeyringError> {
    let target_username = desktop_keyring_target_username(secret_json_str);
    let stale_username = if target_username == DESKTOP_KEYRING_USERNAME_UNIFIED {
        DESKTOP_KEYRING_USERNAME_LEGACY
    } else {
        DESKTOP_KEYRING_USERNAME_UNIFIED
    };

    #[cfg(target_os = "linux")]
    {
        let connection = zbus::Connection::session().await?;
        let (service_proxy, session_path) = open_plain_session(&connection).await?;
        let unlocked = search_desktop_items(&service_proxy, target_username).await?;

        let secret_struct = (
            session_path,
            Vec::<u8>::new(),
            secret_json_str.as_bytes().to_vec(),
            "text/plain; charset=utf-8",
        );

        if let Some(item_path) = unlocked.first() {
            let item_proxy = zbus::Proxy::new(
                &connection,
                SECRET_SERVICE_DEST,
                item_path.as_str(),
                SECRET_ITEM_IFACE,
            )
            .await?;
            let (): () = item_proxy.call("SetSecret", &(secret_struct,)).await?;
        } else {
            let default_col: OwnedObjectPath =
                service_proxy.call("ReadAlias", &("default",)).await?;
            let col_proxy = zbus::Proxy::new(
                &connection,
                SECRET_SERVICE_DEST,
                default_col.as_str(),
                SECRET_COLLECTION_IFACE,
            )
            .await?;

            let label = desktop_keyring_label(target_username);
            let mut item_props = HashMap::new();
            item_props.insert(
                "org.freedesktop.Secret.Item.Label",
                ZValue::from(label.as_str()),
            );
            item_props.insert(
                "org.freedesktop.Secret.Item.Attributes",
                ZValue::from(desktop_search_attributes(target_username)),
            );

            let (_item_path, _prompt): (OwnedObjectPath, OwnedObjectPath) = col_proxy
                .call("CreateItem", &(item_props, secret_struct, true))
                .await?;
        }

        let _ = delete_linux_desktop_items(&connection, &service_proxy, stale_username).await;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        let encoded_secret = format!(
            "{GO_KEYRING_B64_PREFIX}{}",
            BASE64_STD.encode(secret_json_str.as_bytes())
        );
        // Delete existing item first so `-T` ACL entries (trusting Antigravity + security) are applied.
        let _ = delete_macos_keychain_item(target_username).await;
        let _ = delete_macos_keychain_item(stale_username).await;

        let trusted_apps = macos_trusted_antigravity_apps();
        let args = macos_keychain_add_args(target_username, &encoded_secret, &trusted_apps);
        let output = tokio::process::Command::new("security")
            .args(&args)
            .output()
            .await
            .map_err(|e| KeyringError::Command(e.to_string()))?;
        if output.status.success() {
            Ok(())
        } else {
            Err(KeyringError::Command(
                String::from_utf8_lossy(&output.stderr).trim().to_string(),
            ))
        }
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = (secret_json_str, target_username, stale_username);
        Err(KeyringError::Command(
            "keyring unsupported on this platform".to_string(),
        ))
    }
}

/// Deletes the Antigravity Desktop credential items from the OS keyring if present.
///
/// # Errors
///
/// Returns [`KeyringError`] if communicating with the OS keyring fails.
pub async fn clear_desktop_keyring_secret() -> Result<bool, KeyringError> {
    #[cfg(target_os = "linux")]
    {
        let connection = zbus::Connection::session().await?;
        let service_proxy = zbus::Proxy::new(
            &connection,
            SECRET_SERVICE_DEST,
            SECRET_SERVICE_PATH,
            SECRET_SERVICE_IFACE,
        )
        .await?;

        let mut deleted = false;
        for username in DESKTOP_KEYRING_USERNAMES {
            if delete_linux_desktop_items(&connection, &service_proxy, username).await? {
                deleted = true;
            }
        }
        Ok(deleted)
    }

    #[cfg(target_os = "macos")]
    {
        let mut deleted = false;
        for username in DESKTOP_KEYRING_USERNAMES {
            if delete_macos_keychain_item(username).await? {
                deleted = true;
            }
        }
        Ok(deleted)
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        Ok(false)
    }
}

#[inline]
pub async fn get_desktop_keyring_token() -> Option<KeyringTokenRecord> {
    desktop_keyring_token().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_desktop_keyring_target_username_detects_unified() {
        assert_eq!(
            desktop_keyring_target_username(r#"{"unified":true,"id_token_email":"a@b.com"}"#),
            "antigravity-unified"
        );
        assert_eq!(
            desktop_keyring_target_username(r#"{"id_token_email":"a@b.com"}"#),
            "antigravity"
        );
    }
}
