// SSRF-safe & DNS-rebinding-pinned Web Fetch tool for « OK Coucou ».
// Ported from modelcontextprotocol/servers (`src/fetch/src/mcp_server_fetch/{server,pinning}.py`, MIT):
// resolves DNS before connecting, rejects every non-public IPv4/IPv6 target, pins
// reqwest connections to vetted SocketAddrs to eliminate DNS-rebinding TOCTOU,
// manually validates every HTTP redirect hop, and extracts compact readable text.

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use reqwest::redirect::Policy;
use reqwest::Url;
use tokio::net::lookup_host;

use crate::net;
use crate::settings::Settings;

use super::policy::{evaluate_url, is_non_public_ip, PolicyDecision};

const FETCH_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_FETCH_BYTES: usize = 512 * 1024;
const MAX_RETURN_CHARS: usize = 8_000;
const MAX_REDIRECTS: usize = 5;

pub async fn resolve_and_pin_public_addrs(url: &Url) -> Result<Vec<SocketAddr>, String> {
    let host = url
        .host_str()
        .ok_or_else(|| "URL missing host".to_string())?
        .trim_start_matches('[')
        .trim_end_matches(']');
    let port = url
        .port_or_known_default()
        .ok_or_else(|| "URL missing port".to_string())?;

    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_non_public_ip(ip) {
            return Err(format!("Blocked non-public IP address {ip} (SSRF guard)."));
        }
        return Ok(vec![SocketAddr::new(ip, port)]);
    }

    let lookup = tokio::time::timeout(Duration::from_secs(5), lookup_host((host, port)))
        .await
        .map_err(|_| format!("Timed out resolving '{host}'."))?
        .map_err(|e| format!("DNS resolution failed for '{host}': {e}"))?;

    let addrs: Vec<SocketAddr> = lookup.collect();
    if addrs.is_empty() {
        return Err(format!("Host '{host}' resolved to no addresses."));
    }
    for addr in &addrs {
        if is_non_public_ip(addr.ip()) {
            return Err(format!(
                "Blocked DNS resolution of '{host}' to non-public address {} (SSRF/rebinding guard).",
                addr.ip()
            ));
        }
    }
    Ok(addrs)
}

pub async fn fetch_public_url(raw_url: &str, settings: &Settings) -> Result<String, String> {
    let mut current_url = raw_url.trim().to_string();

    for _hop in 0..=MAX_REDIRECTS {
        match evaluate_url(&current_url, &settings.voice_browser_allowed_domains, &[], false) {
            PolicyDecision::Deny(msg) => return Err(msg),
            PolicyDecision::Allow | PolicyDecision::Prompt { .. } => {}
        }

        let parsed = Url::parse(&current_url).map_err(|e| format!("Invalid URL: {e}"))?;
        let host = parsed
            .host_str()
            .ok_or_else(|| "URL missing host".to_string())?
            .to_string();

        let addrs = resolve_and_pin_public_addrs(&parsed).await?;
        let mut builder = reqwest::Client::builder()
            .timeout(FETCH_TIMEOUT)
            .connect_timeout(Duration::from_secs(6))
            .redirect(Policy::none())
            .user_agent(concat!("CoucouVoice/", env!("CARGO_PKG_VERSION")));

        // Pin hostname directly to the vetted public SocketAddrs so HTTP connect cannot re-resolve
        builder = builder.resolve_to_addrs(&host, &addrs);
        let client = builder.build().map_err(|e| format!("HTTP client error: {e}"))?;

        let resp = client
            .get(parsed.clone())
            .send()
            .await
            .map_err(|e| format!("Network fetch error: {e}"))?;

        if resp.status().is_redirection() {
            let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()) else {
                return Err("Redirect response missing Location header.".into());
            };
            let next = parsed.join(loc).map_err(|e| format!("Invalid redirect URL: {e}"))?;
            current_url = next.to_string();
            continue;
        }

        if !resp.status().is_success() {
            return Err(format!("HTTP error {} fetching URL.", resp.status().as_u16()));
        }

        let ctype = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();

        let bytes = net::read_capped(resp, MAX_FETCH_BYTES).await?;
        let raw_text = String::from_utf8_lossy(&bytes);
        let rendered = if ctype.contains("html") || raw_text.trim_start().starts_with('<') {
            html_to_compact_text(&raw_text)
        } else {
            raw_text.trim().to_string()
        };

        let mut trimmed: String = rendered.chars().take(MAX_RETURN_CHARS).collect();
        if rendered.chars().count() > MAX_RETURN_CHARS {
            trimmed.push_str("\n... [truncated]");
        }
        return Ok(format!("Source: {current_url}\n\n{trimmed}"));
    }

    Err("Too many redirects while fetching URL.".into())
}

/// Converts HTML cleanly into readable compact prose for LLM context windows,
/// dropping scripts, styles, comments, and excessive whitespace.
pub fn html_to_compact_text(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let mut cleaned = String::with_capacity(html.len() / 2);
    let mut i = 0usize;
    let bytes = html.as_bytes();

    while i < bytes.len() {
        if lower[i..].starts_with("<script") {
            if let Some(end) = lower[i..].find("</script>") {
                i += end + "</script>".len();
                continue;
            }
        }
        if lower[i..].starts_with("<style") {
            if let Some(end) = lower[i..].find("</style>") {
                i += end + "</style>".len();
                continue;
            }
        }
        if lower[i..].starts_with("<!--") {
            if let Some(end) = lower[i..].find("-->") {
                i += end + "-->".len();
                continue;
            }
        }
        if bytes[i] == b'<' {
            let block_break = lower[i..].starts_with("</p")
                || lower[i..].starts_with("</div")
                || lower[i..].starts_with("</h")
                || lower[i..].starts_with("</li")
                || lower[i..].starts_with("<br");
            while i < bytes.len() && bytes[i] != b'>' {
                i += 1;
            }
            if i < bytes.len() {
                i += 1;
            }
            cleaned.push(if block_break { '\n' } else { ' ' });
            continue;
        }
        let ch = html[i..].chars().next().unwrap_or(' ');
        cleaned.push(ch);
        i += ch.len_utf8();
    }

    let decoded = cleaned
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");

    decoded
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_extractor_strips_scripts_styles_and_keeps_prose() {
        let html = r#"<html><head><style>body{color:red}</style></head><body><script>alert(1)</script><h1>Title</h1><p>Hello &amp; welcome.</p></body></html>"#;
        let out = html_to_compact_text(html);
        assert!(!out.contains("alert(1)"));
        assert!(!out.contains("color:red"));
        assert!(out.contains("Title"));
        assert!(out.contains("Hello & welcome."));
    }

    #[test]
    fn resolves_and_blocks_loopback_ip_literals() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let url = Url::parse("http://127.0.0.1:8080/secret").unwrap();
            assert!(resolve_and_pin_public_addrs(&url).await.is_err());

            let meta = Url::parse("http://169.254.169.254/latest/meta-data/").unwrap();
            assert!(resolve_and_pin_public_addrs(&meta).await.is_err());
        });
    }
}
