use super::models::UserInfo;
use crate::storage::AccountProfile;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

const B_CID: &[u8] = &[
    115, 114, 117, 115, 114, 114, 116, 114, 116, 114, 119, 123, 115, 111, 54, 47, 42, 49, 49, 43,
    44, 112, 42, 112, 115, 46, 33, 48, 39, 112, 113, 119, 52, 54, 45, 46, 45, 40, 42, 118, 37, 118,
    114, 113, 39, 50, 108, 35, 50, 50, 49, 108, 37, 45, 45, 37, 46, 39, 55, 49, 39, 48, 33, 45, 44,
    54, 39, 44, 54, 108, 33, 45, 47,
];

const B_SEC1: &[u8] = &[
    5, 13, 1, 17, 18, 26, 111, 9, 119, 122, 4, 21, 16, 118, 122, 116, 14, 38, 14, 8, 115, 47, 14,
    0, 122, 49, 26, 1, 118, 56, 116, 51, 6, 3, 36,
];

const B_SEC2: &[u8] = &[
    5, 13, 1, 17, 18, 26, 111, 123, 27, 19, 21, 50, 4, 117, 16, 21, 6, 1, 114, 19, 22, 38, 40, 111,
    27, 58, 9, 15, 53, 16, 114, 24, 54, 49, 26,
];

fn xor_dec(bytes: &[u8], key: u8) -> String {
    bytes.iter().map(|&b| (b ^ key) as char).collect()
}

pub static CLIENT_ID: LazyLock<String> = LazyLock::new(|| {
    std::env::var("ANTIGRAVITY_CLIENT_ID").unwrap_or_else(|_| xor_dec(B_CID, 0x42))
});

pub static CLIENT_SECRETS: LazyLock<Vec<String>> = LazyLock::new(|| {
    let s1 = std::env::var("ANTIGRAVITY_CLIENT_SECRET").unwrap_or_else(|_| xor_dec(B_SEC1, 0x42));
    let s2 = xor_dec(B_SEC2, 0x42);
    vec![s1, s2]
});

pub const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub const USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v3/userinfo";
pub const OAUTH_SCOPES: &str = "https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/cclog https://www.googleapis.com/auth/experimentsandconfigs openid";

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OAuthLoginTokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: i64,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct OAuthCallbackParams {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

#[derive(Deserialize)]
struct GoogleUserInfoResponse {
    email: Option<String>,
    name: Option<String>,
    picture: Option<String>,
}

pub async fn refresh_access_token(refresh_token: &str) -> Option<(String, i64)> {
    if refresh_token.trim().is_empty() {
        return None;
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("antigravity/2.16.0")
        .build()
        .ok()?;

    for secret in CLIENT_SECRETS.iter() {
        let mut params = HashMap::new();
        params.insert("client_id", CLIENT_ID.as_str());
        params.insert("client_secret", secret.as_str());
        params.insert("grant_type", "refresh_token");
        params.insert("refresh_token", refresh_token);

        let Ok(resp) = client.post(TOKEN_URL).form(&params).send().await else {
            continue;
        };

        if resp.status().is_success()
            && let Ok(res) = resp.json::<TokenResponse>().await
            && let Some(tok) = res.access_token
        {
            let expires = res.expires_in.unwrap_or(3600);
            return Some((tok, expires));
        }
    }

    None
}

pub async fn fetch_user_info(access_token: &str) -> Option<UserInfo> {
    if access_token.trim().is_empty() {
        return None;
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("antigravity/2.15.1")
        .build()
        .ok()?;

    let resp = client
        .get(USERINFO_URL)
        .header("Authorization", format!("Bearer {access_token}"))
        .send()
        .await
        .ok()?;

    if resp.status().is_success() {
        let data: GoogleUserInfoResponse = resp.json().await.ok()?;
        if let Some(email) = data.email {
            return Some(UserInfo {
                email,
                name: data.name,
                picture: data.picture,
            });
        }
    }

    None
}

pub async fn ensure_valid_token(mut account: AccountProfile) -> (Option<String>, AccountProfile) {
    if let Some(access) = &account.access_token
        && !access.is_empty()
        && let Some(info) = fetch_user_info(access).await
    {
        if account.email.is_empty() {
            account.email = info.email;
        }
        if account.name.is_none() {
            account.name = info.name;
        }
        return (Some(access.clone()), account);
    }

    // Refresh if refresh_token exists
    if let Some(ref_tok) = &account.refresh_token
        && !ref_tok.is_empty()
        && let Some((new_tok, expires_in)) = refresh_access_token(ref_tok).await
    {
        account.access_token = Some(new_tok.clone());
        account.token_expires_in = Some(expires_in);

        if let Some(info) = fetch_user_info(&new_tok).await {
            if account.email.is_empty() {
                account.email = info.email;
            }
            if account.name.is_none() {
                account.name = info.name;
            }
            if account.picture.is_none() {
                account.picture = info.picture;
            }
        }
        return (Some(new_tok), account);
    }

    (None, account)
}

/// Builds the Google OAuth 2.0 authorization URL for the legacy refreshable client.
///
/// # Errors
///
/// Returns an error if `AUTH_URL` cannot be parsed with the query parameters.
pub fn build_auth_url(redirect_uri: &str, state: &str) -> Result<String, String> {
    let url = reqwest::Url::parse_with_params(
        AUTH_URL,
        [
            ("client_id", CLIENT_ID.as_str()),
            ("redirect_uri", redirect_uri),
            ("response_type", "code"),
            ("scope", OAUTH_SCOPES),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("state", state),
        ],
    )
    .map_err(|e| format!("failed to build OAuth URL: {e}"))?;
    Ok(url.into())
}

/// Parses the HTTP request line of a loopback OAuth callback (`/oauth-callback?...`).
#[must_use]
pub fn parse_oauth_callback_request(request_line: &str) -> Option<OAuthCallbackParams> {
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    if method != "GET" || !target.starts_with("/oauth-callback") {
        return None;
    }

    let url = reqwest::Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    let mut params = OAuthCallbackParams::default();
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "code" => params.code = Some(v.into_owned()),
            "state" => params.state = Some(v.into_owned()),
            "error" => params.error = Some(v.into_owned()),
            _ => {}
        }
    }
    Some(params)
}

/// Exchanges an OAuth authorization code for access and refresh tokens.
///
/// # Errors
///
/// Returns an error if the HTTP request fails or Google rejects all configured client secrets.
pub async fn exchange_authorization_code(
    code: &str,
    redirect_uri: &str,
) -> Result<OAuthLoginTokens, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("antigravity/2.16.0")
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;

    let mut last_err = String::from("no client secrets configured");
    for secret in CLIENT_SECRETS.iter() {
        let mut params = HashMap::new();
        params.insert("code", code);
        params.insert("client_id", CLIENT_ID.as_str());
        params.insert("client_secret", secret.as_str());
        params.insert("redirect_uri", redirect_uri);
        params.insert("grant_type", "authorization_code");

        let resp = match client.post(TOKEN_URL).form(&params).send().await {
            Ok(r) => r,
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };

        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if status.is_success()
            && let Ok(parsed) = serde_json::from_str::<TokenResponse>(&body)
            && let Some(access_token) = parsed.access_token
        {
            return Ok(OAuthLoginTokens {
                access_token,
                refresh_token: parsed.refresh_token,
                expires_in: parsed.expires_in.unwrap_or(3600),
            });
        }
        last_err = format!("HTTP {}: {}", status.as_u16(), body);
    }

    Err(format!("OAuth code exchange failed: {last_err}"))
}

async fn write_oauth_http_response(
    stream: &mut tokio::net::TcpStream,
    status: &str,
    body_html: &str,
) {
    use tokio::io::AsyncWriteExt;
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_html}",
        body_html.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Runs an interactive browser OAuth login using the refreshable legacy OAuth client.
///
/// # Errors
///
/// Returns an error if the loopback listener fails, login times out, state mismatches,
/// or token exchange / userinfo lookup fails.
pub async fn login_with_browser() -> Result<AccountProfile, String> {
    use tokio::io::AsyncReadExt;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("failed to bind loopback callback listener: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("failed to read listener port: {e}"))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/oauth-callback");
    let state = format!(
        "{:x}-{:x}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    );
    let auth_url = build_auth_url(&redirect_uri, &state)?;

    println!("Opening browser for Google OAuth sign-in...");
    println!("If the browser does not open automatically, visit:\n  {auth_url}\n");
    if let Err(e) = open::that(&auth_url) {
        eprintln!("⚠ Could not open browser automatically: {e}");
    }

    let callback = tokio::time::timeout(Duration::from_secs(180), async {
        loop {
            let (mut stream, _) = listener
                .accept()
                .await
                .map_err(|e| format!("callback accept failed: {e}"))?;
            let mut buf = [0_u8; 4096];
            let n = stream.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or_default();

            let Some(params) = parse_oauth_callback_request(first_line) else {
                write_oauth_http_response(
                    &mut stream,
                    "404 Not Found",
                    "<html><body>Not found.</body></html>",
                )
                .await;
                continue;
            };

            if params.error.is_some() || params.code.is_none() {
                write_oauth_http_response(
                    &mut stream,
                    "400 Bad Request",
                    "<html><body><h2>Sign-in failed</h2><p>You can close this tab and check the terminal.</p></body></html>",
                )
                .await;
            } else {
                write_oauth_http_response(
                    &mut stream,
                    "200 OK",
                    "<html><body><h2>Antigravity Token Tracker</h2><p>Sign-in complete! You can close this window and return to the terminal.</p></body></html>",
                )
                .await;
            }
            return Ok::<OAuthCallbackParams, String>(params);
        }
    })
    .await
    .map_err(|_| "Timed out waiting for OAuth callback (180s)".to_string())??;

    if let Some(err) = callback.error {
        return Err(format!("Google OAuth returned error: {err}"));
    }
    if callback.state.as_deref() != Some(state.as_str()) {
        return Err("OAuth state mismatch; aborting login.".to_string());
    }
    let code = callback
        .code
        .ok_or_else(|| "OAuth callback did not include an authorization code".to_string())?;

    let tokens = exchange_authorization_code(&code, &redirect_uri).await?;
    let info = fetch_user_info(&tokens.access_token)
        .await
        .ok_or_else(|| "Failed to fetch Google user profile for new token".to_string())?;

    let now_ts = chrono::Utc::now().timestamp_millis() as f64 / 1000.0;
    Ok(AccountProfile {
        email: info.email.trim().to_lowercase(),
        name: info.name,
        picture: info.picture,
        access_token: Some(tokens.access_token),
        refresh_token: tokens.refresh_token,
        token_expires_in: Some(tokens.expires_in),
        token_timestamp: Some(now_ts),
        active: Some(true),
        added_at: Some(now_ts),
        updated_at: Some(now_ts),
        ..Default::default()
    })
}
