use axum::{
    Router,
    body::Body,
    extract::State,
    http::{HeaderValue, Request, StatusCode, header},
    response::{IntoResponse, Json, Response},
    routing::get,
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, RwLock};
use tower::ServiceExt;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BootStatus {
    pub ready: bool,
    pub stage: String,
    pub error: Option<String>,
}

impl Default for BootStatus {
    fn default() -> Self {
        Self {
            ready: false,
            stage: "starting".to_string(),
            error: None,
        }
    }
}

#[derive(Clone)]
pub struct BootManager {
    status: Arc<RwLock<BootStatus>>,
    ready_router: Arc<RwLock<Option<Router>>>,
    expected_host: Option<String>,
    secure_cookies: bool,
}

impl BootManager {
    pub fn new() -> Self {
        Self {
            status: Arc::new(RwLock::new(BootStatus::default())),
            ready_router: Arc::new(RwLock::new(None)),
            expected_host: None,
            secure_cookies: false,
        }
    }

    pub fn with_config(config: &crate::config::Config) -> Self {
        Self {
            status: Arc::new(RwLock::new(BootStatus::default())),
            ready_router: Arc::new(RwLock::new(None)),
            expected_host: Some(config.host()),
            secure_cookies: config.secure_cookies(),
        }
    }

    pub fn set_stage(&self, stage: impl Into<String>) {
        if let Ok(mut status) = self.status.write() {
            status.stage = stage.into();
        }
    }

    pub fn set_ready(&self, router: Router) {
        if let Ok(mut status) = self.status.write() {
            status.ready = true;
            status.stage = "ready".to_string();
            status.error = None;
        }
        if let Ok(mut ready) = self.ready_router.write() {
            *ready = Some(router);
        }
    }

    pub fn set_error(&self, error: impl Into<String>) {
        let err_str = error.into();
        if let Ok(mut status) = self.status.write() {
            status.ready = false;
            status.stage = "error".to_string();
            status.error = Some(err_str);
        }
    }

    pub fn status(&self) -> BootStatus {
        self.status
            .read()
            .map(|s| s.clone())
            .unwrap_or_else(|_| BootStatus {
                ready: false,
                stage: "error".to_string(),
                error: Some("Lock poisoned".to_string()),
            })
    }

    pub fn is_ready(&self) -> bool {
        self.status.read().map(|s| s.ready).unwrap_or(false)
    }

    pub fn ready_router(&self) -> Option<Router> {
        self.ready_router.read().ok().and_then(|r| r.clone())
    }
}

impl Default for BootManager {
    fn default() -> Self {
        Self::new()
    }
}

pub fn router(boot: BootManager) -> Router {
    Router::new()
        .route("/api/boot-status", get(boot_status_handler))
        .route("/favicon.svg", get(favicon_handler))
        .route("/favicon.ico", get(favicon_handler))
        .route("/favicon-32x32.png", get(favicon_handler))
        .route("/icon-192.png", get(favicon_handler))
        .route("/apple-touch-icon.png", get(favicon_handler))
        .route("/apple-touch-icon-precomposed.png", get(favicon_handler))
        .route("/site.webmanifest", get(favicon_handler))
        .fallback(dispatch_handler)
        .with_state(boot)
}

fn check_boot_host(boot: &BootManager, req: &Request<Body>) -> bool {
    let Some(expected) = boot.expected_host.as_deref() else {
        return true;
    };
    req.headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        == Some(expected)
}

fn boot_security_headers(mut response: Response, secure_cookies: bool) -> Response {
    let headers = response.headers_mut();
    if !headers.contains_key(header::CACHE_CONTROL) {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob:; object-src 'none'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        ),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        axum::http::HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
    );
    headers.insert(
        axum::http::HeaderName::from_static("cross-origin-opener-policy"),
        HeaderValue::from_static("same-origin-allow-popups"),
    );
    headers.insert(
        axum::http::HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    if secure_cookies {
        headers.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=63072000; includeSubDomains"),
        );
    }
    response
}

async fn boot_status_handler(State(boot): State<BootManager>, req: Request<Body>) -> Response {
    if !check_boot_host(&boot, &req) {
        return boot_security_headers(StatusCode::FORBIDDEN.into_response(), boot.secure_cookies);
    }
    boot_security_headers(Json(boot.status()).into_response(), boot.secure_cookies)
}

async fn favicon_handler(State(boot): State<BootManager>, req: Request<Body>) -> Response {
    if !check_boot_host(&boot, &req) {
        return boot_security_headers(StatusCode::FORBIDDEN.into_response(), boot.secure_cookies);
    }
    if let Some(router) = boot.ready_router() {
        router
            .oneshot(req)
            .await
            .unwrap_or_else(|infallible| match infallible {})
    } else {
        let (mime, bytes): (&'static str, &'static [u8]) = match req.uri().path() {
            "/favicon.ico" => ("image/x-icon", include_bytes!("../static/favicon.ico")),
            "/favicon-32x32.png" => ("image/png", include_bytes!("../static/favicon-32x32.png")),
            "/icon-192.png" => ("image/png", include_bytes!("../static/icon-192.png")),
            "/apple-touch-icon.png" | "/apple-touch-icon-precomposed.png" => (
                "image/png",
                include_bytes!("../static/apple-touch-icon.png"),
            ),
            "/site.webmanifest" => (
                "application/manifest+json; charset=utf-8",
                include_bytes!("../static/site.webmanifest"),
            ),
            _ => ("image/svg+xml", include_bytes!("../static/favicon.svg")),
        };
        let response = (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, HeaderValue::from_static(mime)),
                (
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=86400"),
                ),
            ],
            bytes,
        )
            .into_response();
        boot_security_headers(response, boot.secure_cookies)
    }
}

async fn dispatch_handler(State(boot): State<BootManager>, req: Request<Body>) -> Response {
    if !check_boot_host(&boot, &req) {
        return boot_security_headers(StatusCode::FORBIDDEN.into_response(), boot.secure_cookies);
    }
    if let Some(router) = boot.ready_router() {
        router
            .oneshot(req)
            .await
            .unwrap_or_else(|infallible| match infallible {})
    } else {
        let path = req.uri().path();
        if path == "/healthz" || path.starts_with("/api/") {
            let status = boot.status();
            let mut response = (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "error": "Server is starting up",
                    "ready": false,
                    "stage": status.stage,
                    "details": status.error,
                })),
            )
                .into_response();
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
            boot_security_headers(response, boot.secure_cookies)
        } else {
            let status = boot.status();
            let html = standalone_splash_html(&status);
            let response = (
                StatusCode::OK,
                [(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("text/html; charset=utf-8"),
                )],
                html,
            )
                .into_response();
            boot_security_headers(response, boot.secure_cookies)
        }
    }
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub fn standalone_splash_html(status: &BootStatus) -> String {
    let error_display = if status.error.is_some() {
        "block"
    } else {
        "none"
    };
    let loader_display = if status.error.is_some() {
        "none"
    } else {
        "block"
    };
    let initial_status = if status.error.is_some() {
        "A critical error occurred while starting the archive."
    } else if status.stage == "migrating" || status.stage == "opening_database" {
        "Opening and verifying SQLite WAL archive..."
    } else if status.stage == "starting_workers" {
        "Starting background collection and artwork workers..."
    } else {
        "Starting scrobbl.rs..."
    };
    let initial_progress = if status.error.is_some() {
        "100%"
    } else if status.stage == "starting_workers" {
        "84%"
    } else if status.stage == "migrating" || status.stage == "opening_database" {
        "58%"
    } else {
        "28%"
    };
    let escaped_error = html_escape(status.error.as_deref().unwrap_or(""));

    format!(
        r#"<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="text-scale" content="scale" />
    <meta name="color-scheme" content="dark light" />
    <meta name="apple-mobile-web-app-title" content="scrobbl.rs" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="icon" href="/favicon-32x32.png" type="image/png" sizes="32x32" />
    <link rel="icon" href="/icon-192.png" type="image/png" sizes="192x192" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/site.webmanifest" />
    <title>scrobbl.rs — Starting</title>
    <style>
      :root {{
        color-scheme: dark light;
        --splash-bg: #13151b;
        --splash-surface: #1c1f27;
        --splash-surface-raised: #292d38;
        --splash-border: #454a58;
        --splash-text: #f2f3f7;
        --splash-muted: #bac0cc;
        --splash-accent: #c9ee8b;
        --splash-error: #ffaaa0;
      }}
      @media (prefers-color-scheme: light) {{
        :root {{
          --splash-bg: #f5f6fa;
          --splash-surface: #ffffff;
          --splash-surface-raised: #e9ecf3;
          --splash-border: #9da7b6;
          --splash-text: #18212d;
          --splash-muted: #425065;
          --splash-error: #a22620;
        }}
      }}
      * {{ box-sizing: border-box; }}
      html, body {{
        margin: 0;
        padding: 0;
        width: 100%;
        min-height: 100vh;
        min-height: 100dvh;
        background: var(--splash-bg);
        color: var(--splash-text);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }}
      .splash-container {{
        display: grid;
        place-items: center;
        min-height: 100vh;
        min-height: 100dvh;
        padding: 24px;
      }}
      .splash-card {{
        width: min(460px, 100%);
        background: var(--splash-surface);
        border: 1px solid var(--splash-border);
        border-radius: 12px;
        padding: 26px;
        display: grid;
        gap: 16px;
      }}
      .splash-header {{
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }}
      .splash-brand {{
        font-size: 1.25rem;
        font-weight: 600;
        letter-spacing: -0.035em;
        line-height: 1.2;
      }}
      .splash-brand .accent {{ color: var(--splash-accent); }}
      .splash-pill {{
        display: inline-flex;
        align-items: center;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 0.75rem;
        font-weight: 600;
        background: var(--splash-surface-raised);
        border: 1px solid var(--splash-border);
        color: var(--splash-muted);
      }}
      .splash-status {{
        font-size: 0.875rem;
        color: var(--splash-text);
        margin: 0;
        line-height: 1.5;
      }}
      .splash-loader {{
        display: {loader_display};
        width: 100%;
        height: 4px;
        border-radius: 3px;
        background: var(--splash-surface-raised);
        overflow: hidden;
      }}
      .splash-bar {{
        height: 100%;
        width: {initial_progress};
        border-radius: 3px;
        background: var(--splash-accent);
        transition: width 320ms cubic-bezier(0.16, 1, 0.3, 1);
      }}
      @media (prefers-reduced-motion: reduce) {{
        .splash-bar {{ transition: none; }}
      }}
      @media (max-width: 560px) {{
        .splash-card {{ padding: 18px; }}
      }}
      .splash-error-panel {{
        display: {error_display};
        padding: 16px;
        border-radius: 10px;
        background: var(--splash-surface-raised);
        border: 1px solid var(--splash-error);
      }}
      .splash-error-title {{
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--splash-error);
        margin: 0 0 8px;
      }}
      .splash-error-message {{
        font-size: 0.75rem;
        color: var(--splash-text);
        margin: 0;
        line-height: 1.5;
        white-space: pre-wrap;
        word-break: break-word;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        background: var(--splash-bg);
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid var(--splash-border);
      }}
      .splash-retry-btn {{
        margin-top: 12px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 10px 15px;
        min-height: 44px;
        font-size: 0.8125rem;
        font-weight: 600;
        border-radius: 8px;
        background: var(--splash-surface);
        color: var(--splash-text);
        border: 1px solid var(--splash-border);
        cursor: pointer;
      }}
    </style>
  </head>
  <body>
    <div class="splash-container">
      <div class="splash-card">
        <div class="splash-header">
          <div class="splash-brand">scrobbl<span class="accent">.</span>rs</div>
          <div class="splash-pill">
            <span id="splash-badge">Starting</span>
          </div>
        </div>
        <p class="splash-status" id="splash-status">{initial_status}</p>
        <div class="splash-loader" id="splash-loader" aria-hidden="true">
          <div class="splash-bar" id="splash-bar"></div>
        </div>
        <div class="splash-error-panel" id="splash-error-panel">
          <div class="splash-error-title">Startup error</div>
          <pre class="splash-error-message" id="splash-error-message">{escaped_error}</pre>
          <button type="button" class="splash-retry-btn" id="splash-retry-btn">Reload page</button>
        </div>
      </div>
    </div>
    <script>
      (function() {{
        var retryBtn = document.getElementById('splash-retry-btn');
        if (retryBtn) {{
          retryBtn.addEventListener('click', function() {{ window.location.reload(); }});
        }}
        var timer = setInterval(function() {{
          fetch('/api/boot-status', {{ cache: 'no-store' }})
            .then(function(r) {{ return r.json(); }})
            .then(function(s) {{
              if (s.ready) {{
                clearInterval(timer);
                window.location.reload();
              }} else if (s.error) {{
                clearInterval(timer);
                var loader = document.getElementById('splash-loader');
                var badge = document.getElementById('splash-badge');
                var statusEl = document.getElementById('splash-status');
                var errPanel = document.getElementById('splash-error-panel');
                var errMsg = document.getElementById('splash-error-message');
                if (loader) loader.style.display = 'none';
                if (badge) badge.textContent = 'Error';
                if (statusEl) statusEl.textContent = 'A critical error occurred while starting the archive.';
                if (errMsg) errMsg.textContent = s.error;
                if (errPanel) errPanel.style.display = 'block';
              }} else if (s.stage) {{
                var statusEl = document.getElementById('splash-status');
                var barEl = document.getElementById('splash-bar');
                if (statusEl) {{
                  if (s.stage === 'migrating' || s.stage === 'opening_database') {{
                    statusEl.textContent = 'Opening and verifying SQLite WAL archive...';
                    if (barEl) barEl.style.width = '58%';
                  }} else if (s.stage === 'starting_workers') {{
                    statusEl.textContent = 'Starting background collection and artwork workers...';
                    if (barEl) barEl.style.width = '84%';
                  }} else {{
                    statusEl.textContent = 'Starting scrobbl.rs...';
                    if (barEl) barEl.style.width = '28%';
                  }}
                }}
              }}
            }})
            .catch(function() {{}});
        }}, 500);
      }})();
    </script>
  </body>
</html>
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standalone_splash_html_supports_text_scale_color_scheme_and_dvh() {
        let html = standalone_splash_html(&BootStatus::default());
        assert!(
            html.contains(r#"<meta name="text-scale" content="scale" />"#),
            "pre-boot splash must opt into OS text-scale"
        );
        assert!(
            html.contains("color-scheme: dark light;"),
            "pre-boot splash must declare dark light color-scheme"
        );
        assert!(
            html.contains("@media (prefers-color-scheme: light)"),
            "pre-boot splash must define light-mode splash tokens"
        );
        assert!(
            html.contains("min-height: 100dvh;"),
            "pre-boot splash must use 100dvh for dynamic viewport height"
        );
        assert!(
            html.contains("font-size: 1.25rem;")
                && html.contains("font-size: 0.75rem;")
                && html.contains("font-size: 0.875rem;")
                && html.contains("font-size: 0.8125rem;"),
            "pre-boot splash typography should use rem units"
        );
    }
}
