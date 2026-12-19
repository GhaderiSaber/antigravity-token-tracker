//! Auth and credential discovery module.

pub mod keyring;
pub mod models;
pub mod oauth;
pub mod process_discovery;
pub mod sqlite;
pub mod sync;

pub use keyring::{
    KeyringError, clear_desktop_keyring_secret, desktop_keyring_token, get_desktop_keyring_token,
    parse_keyring_token_record, probe_keyring_session, set_desktop_keyring_secret,
};
pub use models::{DiscoveredSession, KeyringTokenRecord, OAuthTokens, UserInfo};
pub use oauth::{
    CLIENT_ID, CLIENT_SECRETS, TOKEN_URL, USERINFO_URL, build_auth_url, ensure_valid_token,
    fetch_user_info, login_with_browser, parse_oauth_callback_request, refresh_access_token,
};
pub use process_discovery::{
    discover_antigravity_desktop_app, discover_antigravity_ide, fetch_quota_from_desktop_app,
    get_listening_ports_by_pid, is_desktop_language_server_cmdline, listening_ports_by_pid,
    query_local_user_status, read_desktop_last_login_username, resolve_desktop_session_email,
};
pub use sqlite::{
    default_ide_state_db, extract_tokens_from_state_db, extract_user_email_from_state_db,
    extract_user_tier,
};
pub use sync::{SyncError, merge_desktop_keyring_tokens, sync_from_antigravity};

// Backwards-compatibility aliases
pub use keyring as keyring_reader;
pub use oauth as credentials;
pub use sqlite as sqlite_reader;

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD as BASE64;
    use rusqlite::Connection;
    use tempfile::tempdir;

    #[test]
    fn test_client_credentials_decoding() {
        assert!(!CLIENT_ID.is_empty());
        assert!(CLIENT_ID.contains(".apps.googleusercontent.com"));
        assert!(!CLIENT_SECRETS.is_empty());
        assert!(!CLIENT_SECRETS[0].is_empty());
    }

    #[test]
    fn test_sqlite_token_extraction() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("state.vscdb");

        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)",
            [],
        )
        .unwrap();

        // 1. Insert dummy oauthToken payload
        let raw_token_inner = b"dummy prefix ya29.a0TestAccessToken123456789012345678901234567890 mid 1//01TestRefreshToken12345678901234567890 end";
        let encoded_inner = BASE64.encode(raw_token_inner);
        let outer_payload = format!("some_header_{encoded_inner}_footer");
        let encoded_outer = BASE64.encode(outer_payload.as_bytes());

        conn.execute(
            "INSERT INTO ItemTable (key, value) VALUES ('antigravityUnifiedStateSync.oauthToken', ?)",
            [&encoded_outer],
        )
        .unwrap();

        // 2. Insert dummy userStatus payload with email and tier
        let raw_status = b"some binary data user@example.com and Google AI Pro tier info";
        let encoded_status = BASE64.encode(raw_status);

        conn.execute(
            "INSERT INTO ItemTable (key, value) VALUES ('antigravityUnifiedStateSync.userStatus', ?)",
            [&encoded_status],
        )
        .unwrap();

        // Verify token extraction
        let tokens = extract_tokens_from_state_db(&db_path).unwrap();
        assert!(tokens.access_token.starts_with("ya29."));
        assert!(tokens.refresh_token.starts_with("1//"));

        // Verify email extraction
        let email = extract_user_email_from_state_db(&db_path).unwrap();
        assert_eq!(email, "user@example.com");

        // Verify tier extraction
        let tier = extract_user_tier(&db_path);
        assert_eq!(tier, "Google AI Pro");
    }

    #[test]
    fn test_read_desktop_last_login_username_supports_agy_and_jetski_keys() {
        let dir = tempdir().unwrap();
        let agy_path = dir.path().join("app_storage_agy.json");
        std::fs::write(
            &agy_path,
            r#"{"agy.onboarding.lastLoginUsername": "User@Example.COM "}"#,
        )
        .unwrap();
        assert_eq!(
            read_desktop_last_login_username(&agy_path).as_deref(),
            Some("user@example.com")
        );

        let jetski_path = dir.path().join("app_storage_jetski.json");
        std::fs::write(
            &jetski_path,
            r#"{"jetski.onboarding.lastLoginUsername": "legacy@example.com"}"#,
        )
        .unwrap();
        assert_eq!(
            read_desktop_last_login_username(&jetski_path).as_deref(),
            Some("legacy@example.com")
        );

        let both_path = dir.path().join("app_storage_both.json");
        std::fs::write(
            &both_path,
            r#"{"jetski.onboarding.lastLoginUsername": "legacy@example.com", "agy.onboarding.lastLoginUsername": "New@Example.COM"}"#,
        )
        .unwrap();
        assert_eq!(
            read_desktop_last_login_username(&both_path).as_deref(),
            Some("new@example.com")
        );

        let empty_path = dir.path().join("app_storage_empty.json");
        std::fs::write(
            &empty_path,
            r#"{"agy.onboarding.lastLoginUsername": "   ", "jetski.onboarding.lastLoginUsername": ""}"#,
        )
        .unwrap();
        assert_eq!(read_desktop_last_login_username(&empty_path), None);

        let missing_path = dir.path().join("does_not_exist.json");
        assert_eq!(read_desktop_last_login_username(&missing_path), None);
    }

    #[test]
    fn test_is_desktop_language_server_cmdline_v235() {
        let v235_cmd = "/snap/antigravity/80/opt/antigravity/resources/bin/language_server --standalone --override_ide_name antigravity --subclient_type hub --app_data_dir antigravity --read_host_bridge_token_from_stdin";
        assert!(is_desktop_language_server_cmdline(v235_cmd));

        let ide_cmd = "/snap/antigravity-ide/bin/language_server --subclient_type ide --app_data_dir antigravity-ide";
        assert!(!is_desktop_language_server_cmdline(ide_cmd));

        let non_ls_cmd = "/usr/bin/antigravity --app_data_dir antigravity";
        assert!(!is_desktop_language_server_cmdline(non_ls_cmd));
    }

    #[test]
    fn test_resolve_desktop_session_email_priority_and_normalization() {
        assert_eq!(
            resolve_desktop_session_email(
                " Live@Example.COM ",
                Some("keyring@example.com"),
                Some("storage@example.com"),
            )
            .as_deref(),
            Some("live@example.com")
        );
        assert_eq!(
            resolve_desktop_session_email(
                "   ",
                Some(" Keyring@Example.COM "),
                Some("storage@example.com"),
            )
            .as_deref(),
            Some("keyring@example.com")
        );
        assert_eq!(
            resolve_desktop_session_email("", Some("  "), Some(" Storage@Example.COM ")).as_deref(),
            Some("storage@example.com")
        );
        assert_eq!(resolve_desktop_session_email("", None, Some("  ")), None);
    }

    #[test]
    fn test_apply_desktop_session_metadata_preserves_port_and_csrf_when_none() {
        let mut profile = crate::storage::AccountProfile {
            email: "user@example.com".into(),
            name: Some("Existing Name".into()),
            tier: Some("Pro".into()),
            app_port: Some(43123),
            app_csrf_token: Some("existing-csrf".into()),
            ..Default::default()
        };

        let headless_session = DiscoveredSession {
            email: "user@example.com".into(),
            name: None,
            port: None,
            csrf_token: None,
            tier: None,
            surface: Some("Antigravity Desktop App".into()),
            pid: Some(1234),
        };
        sync::apply_desktop_session_metadata(&mut profile, &headless_session);
        assert_eq!(profile.name.as_deref(), Some("Existing Name"));
        assert_eq!(profile.tier.as_deref(), Some("Pro"));
        assert_eq!(profile.app_port, Some(43123));
        assert_eq!(profile.app_csrf_token.as_deref(), Some("existing-csrf"));

        let full_session = DiscoveredSession {
            email: "user@example.com".into(),
            name: Some("Updated Name".into()),
            port: Some(44000),
            csrf_token: Some("new-csrf".into()),
            tier: Some("Ultra".into()),
            surface: Some("Antigravity Desktop App".into()),
            pid: Some(1234),
        };
        sync::apply_desktop_session_metadata(&mut profile, &full_session);
        assert_eq!(profile.name.as_deref(), Some("Updated Name"));
        assert_eq!(profile.tier.as_deref(), Some("Ultra"));
        assert_eq!(profile.app_port, Some(44000));
        assert_eq!(profile.app_csrf_token.as_deref(), Some("new-csrf"));
    }

    #[tokio::test]
    async fn test_sync_error_implements_std_error_and_propagates_storage_failure() {
        fn assert_error<E: std::error::Error + Send + Sync + 'static>() {}
        assert_error::<SyncError>();

        let dir = tempdir().unwrap();
        let blocker_file = dir.path().join("not-a-directory");
        std::fs::write(&blocker_file, b"occupied").unwrap();
        let storage = crate::storage::StorageManager::new(&blocker_file);

        let err = sync_from_antigravity(&storage)
            .await
            .expect_err("saving into a regular file path must return SyncError");
        assert!(matches!(err, SyncError::Storage(_)));
        assert!(!err.to_string().is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn test_keyring_open_session_signature_is_sv() {
        use zbus::zvariant::{Type, Value};

        fn sig_of<T: Type>(_: &T) -> String {
            T::SIGNATURE.to_string()
        }

        let args = keyring::open_plain_session_args();
        assert_eq!(args.0, "plain");
        assert!(matches!(args.1, Value::Str(_)));
        assert_eq!(sig_of(&args), "(sv)");
    }

    #[test]
    fn test_parse_keyring_token_record_supports_id_token_email_and_jwt_fallback() {
        let v235_raw = r#"{
            "token": {"access_token": "ya29.test", "refresh_token": "1//test"},
            "auth_method": "consumer",
            "id_token_email": "  DuzenApp@Gmail.com ",
            "writer_id": "abc"
        }"#;
        let rec = parse_keyring_token_record(v235_raw).expect("valid v2.35 keyring JSON");
        assert_eq!(rec.email, "duzenapp@gmail.com");

        let jwt_payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"email":"JwtUser@Example.com"}"#);
        let legacy_raw = format!(
            r#"{{"token":{{"access_token":"ya29.legacy"}},"auth_method":"OAUTH","id_token":"hdr.{jwt_payload}.sig"}}"#
        );
        let rec_legacy =
            parse_keyring_token_record(&legacy_raw).expect("valid legacy keyring JSON");
        assert_eq!(rec_legacy.email, "jwtuser@example.com");

        let no_email_raw = r#"{"token":{"access_token":"ya29.none"}}"#;
        let rec_none = parse_keyring_token_record(no_email_raw).expect("valid JSON without email");
        assert_eq!(rec_none.email, "");
    }

    #[test]
    fn test_parse_keyring_token_record_supports_go_keyring_base64() {
        let json_payload = r#"{"token":{"access_token":"ya29.mac","refresh_token":"1//mac"},"id_token_email":"MacUser@Example.com"}"#;
        let encoded = format!(
            "go-keyring-base64:{}",
            base64::engine::general_purpose::STANDARD.encode(json_payload)
        );
        let rec = parse_keyring_token_record(&encoded).expect("valid go-keyring-base64 JSON");
        assert_eq!(rec.email, "macuser@example.com");
        assert_eq!(rec.raw_secret, json_payload);
    }

    #[test]
    fn test_build_auth_url_contains_required_params() {
        let url = oauth::build_auth_url("http://127.0.0.1:43210/oauth-callback", "state-123")
            .expect("valid auth url");
        assert!(url.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
        assert!(url.contains("client_id="));
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A43210%2Foauth-callback"));
        assert!(url.contains("response_type=code"));
        assert!(url.contains("access_type=offline"));
        assert!(url.contains("prompt=consent"));
        assert!(url.contains("state=state-123"));
    }

    #[test]
    fn test_parse_oauth_callback_request_extracts_code_state_and_error() {
        let ok = oauth::parse_oauth_callback_request(
            "GET /oauth-callback?code=4%2F0Abc&state=state-123 HTTP/1.1",
        )
        .expect("valid callback");
        assert_eq!(ok.code.as_deref(), Some("4/0Abc"));
        assert_eq!(ok.state.as_deref(), Some("state-123"));
        assert_eq!(ok.error, None);

        let err = oauth::parse_oauth_callback_request(
            "GET /oauth-callback?error=access_denied&state=state-123 HTTP/1.1",
        )
        .expect("valid error callback");
        assert_eq!(err.code, None);
        assert_eq!(err.state.as_deref(), Some("state-123"));
        assert_eq!(err.error.as_deref(), Some("access_denied"));

        assert!(oauth::parse_oauth_callback_request("GET /favicon.ico HTTP/1.1").is_none());
        assert!(oauth::parse_oauth_callback_request("POST /oauth-callback HTTP/1.1").is_none());
    }

    #[test]
    fn test_merge_desktop_keyring_tokens_preserves_refreshable_over_unified() {
        let unified_kr = serde_json::json!({
            "unified": true,
            "token": {
                "access_token": "ya29.unified",
                "refresh_token": "1//unified-rt"
            }
        });

        let mut account = crate::storage::AccountProfile {
            email: "simdatone@example.com".into(),
            access_token: Some("ya29.login".into()),
            refresh_token: Some("1//login-rt".into()),
            ..Default::default()
        };

        let updated = merge_desktop_keyring_tokens(&mut account, &unified_kr);
        assert!(
            !updated,
            "unified keyring must not overwrite existing refreshable token"
        );
        assert_eq!(account.access_token.as_deref(), Some("ya29.login"));
        assert_eq!(account.refresh_token.as_deref(), Some("1//login-rt"));

        // Non-unified keyring or missing existing refresh_token should update
        let mut empty_acc = crate::storage::AccountProfile {
            email: "fresh@example.com".into(),
            ..Default::default()
        };
        assert!(merge_desktop_keyring_tokens(&mut empty_acc, &unified_kr));
        assert_eq!(empty_acc.access_token.as_deref(), Some("ya29.unified"));
        assert_eq!(empty_acc.refresh_token.as_deref(), Some("1//unified-rt"));

        let legacy_kr = serde_json::json!({
            "unified": false,
            "token": {
                "access_token": "ya29.legacy-new",
                "refresh_token": "1//legacy-new"
            }
        });
        assert!(merge_desktop_keyring_tokens(&mut account, &legacy_kr));
        assert_eq!(account.access_token.as_deref(), Some("ya29.legacy-new"));
        assert_eq!(account.refresh_token.as_deref(), Some("1//legacy-new"));
    }

    #[test]
    fn test_macos_keychain_add_args_grants_antigravity_acl() {
        let trusted = [
            std::path::PathBuf::from("/usr/bin/security"),
            std::path::PathBuf::from("/Applications/Antigravity.app"),
        ];
        let args = keyring::macos_keychain_add_args("antigravity-unified", "secret-val", &trusted);
        assert!(args.windows(2).any(|w| w == ["-s", "gemini"]));
        assert!(args.windows(2).any(|w| w == ["-a", "antigravity-unified"]));
        assert!(args.windows(2).any(|w| w == ["-w", "secret-val"]));
        assert!(args.windows(2).any(|w| w == ["-T", "/usr/bin/security"]));
        assert!(
            args.windows(2)
                .any(|w| w == ["-T", "/Applications/Antigravity.app"])
        );
    }
}
