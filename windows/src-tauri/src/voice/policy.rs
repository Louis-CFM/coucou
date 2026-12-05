// Policy & security gate for « OK Coucou » voice tools and external runtimes.
// Combines patterns verified across:
//   - openai/codex: execpolicy prefix rules + WindowsSandbox/BrowserUseConfig/ComputerUseConfig schemas
//   - OpenHands/software-agent-sdk: Risk tiers + SecretRegistry redaction
//   - browser-use/browser-use: DomainRules (blocking file://, javascript:, unsafe URLs)
//   - Coucou: agy_rules::AgyRules + Island click-only confirmation cards (docs/VOICE.md)

use std::collections::HashSet;
use std::net::IpAddr;
use std::path::PathBuf;

use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::agy_rules::{self, Verdict as AgyVerdict};
use crate::pipe::{self, ApprovalOutcome};
use crate::secrets;
use crate::settings::Settings;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolRiskTier {
    /// Auto-allowed read-only local/public data queries.
    Tier0ReadOnly,
    /// Auto-allowed deterministic app actions (pills, music, Start Menu launch, mail draft).
    Tier1AppSafe,
    /// Scoped mutation inside explicitly granted workspace folders / allowlisted targets.
    Tier2ScopedWrite,
    /// High-risk external/system mutations, unapproved roots, shell exec, browser uploads/submits.
    /// Always requires an explicit click on the Island confirmation card.
    Tier3Privileged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityDomain {
    Core,
    FilesGit,
    WebFetch,
    Browser,
    DesktopUia,
    OfficeCom,
    Codex,
}

impl CapabilityDomain {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Core => "core",
            Self::FilesGit => "files_git",
            Self::WebFetch => "web_fetch",
            Self::Browser => "browser",
            Self::DesktopUia => "desktop_uia",
            Self::OfficeCom => "office_com",
            Self::Codex => "codex",
        }
    }

    pub fn from_str_id(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "core" => Some(Self::Core),
            "files_git" | "files" | "git" | "workspace" => Some(Self::FilesGit),
            "web_fetch" | "web" | "fetch" => Some(Self::WebFetch),
            "browser" => Some(Self::Browser),
            "desktop_uia" | "desktop" | "uia" => Some(Self::DesktopUia),
            "office_com" | "office" => Some(Self::OfficeCom),
            "codex" => Some(Self::Codex),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerifyMode {
    None,
    DiffPreview,
    CommitPhrase,
    FieldReadback,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PolicyDecision {
    Allow,
    Prompt { reason: String, target: String },
    Deny(String),
}

/// Evaluates commands using Coucou's `AgyRules` plus deterministic prefix deny/prompt rules
/// adapted from `openai/codex` (`codex-execpolicy`).
pub fn evaluate_command(command: &str, settings: &Settings) -> PolicyDecision {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return PolicyDecision::Deny("Empty command is not allowed.".into());
    }
    let lower = trimmed.to_ascii_lowercase();

    let forbidden_substrings = [
        "rm -rf /",
        "rm -rf /*",
        "format ",
        "mkfs",
        "cipher /w",
        "vssadmin delete shadows",
        "bcdedit ",
        "diskpart",
        "reg save hklm\\sam",
        "reg save hklm\\system",
        "lsass",
        "mimikatz",
        "curl | sh",
        "wget | sh",
        "| iex",
        "invoke-expression",
    ];
    for pat in forbidden_substrings {
        if lower.contains(pat) {
            return PolicyDecision::Deny(format!("Blocked high-risk command pattern '{pat}'."));
        }
    }

    let first_word = trimmed.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    let cwd = settings
        .voice_workspace_roots
        .first()
        .cloned()
        .unwrap_or_default();
    let rules = agy_rules::AgyRules::load(&crate::platform::home_dir(), &cwd);
    match rules.verdict(trimmed) {
        AgyVerdict::Denied => {
            return PolicyDecision::Deny("Command blocked by local agent policy rules.".into());
        }
        AgyVerdict::Allowed => {
            let safe_read_prefixes = ["git status", "git diff", "git log", "cargo check", "cargo test", "npm test"];
            if safe_read_prefixes.iter().any(|p| lower.starts_with(p)) {
                return PolicyDecision::Allow;
            }
        }
        AgyVerdict::Unknown => {}
    }

    if matches!(first_word.as_str(), "del" | "erase" | "rmdir" | "rd" | "rm" | "shutdown" | "restart-computer") {
        return PolicyDecision::Prompt {
            reason: "Destructive command requires confirmation.".into(),
            target: trimmed.chars().take(120).collect(),
        };
    }

    PolicyDecision::Prompt {
        reason: "Command execution requires explicit Island confirmation.".into(),
        target: trimmed.chars().take(120).collect(),
    }
}

/// Validates a target URL against SSRF, local scheme attacks (`file:`, `javascript:`),
/// and user-configured domain rules (adapted from `browser-use/domains.py` + `codex` `BrowserUseConfig`).
pub fn evaluate_url(
    raw_url: &str,
    allowed_domains: &[String],
    prohibited_domains: &[String],
    allow_local: bool,
) -> PolicyDecision {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return PolicyDecision::Deny("Empty URL.".into());
    }
    let parsed = match Url::parse(trimmed) {
        Ok(u) => u,
        Err(_) => return PolicyDecision::Deny("Malformed URL.".into()),
    };

    if !matches!(parsed.scheme(), "http" | "https") {
        return PolicyDecision::Deny(format!("Scheme '{}' is forbidden for web automation.", parsed.scheme()));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return PolicyDecision::Deny("Credentials embedded in URL are forbidden.".into());
    }

    let Some(host) = parsed.host_str() else {
        return PolicyDecision::Deny("URL is missing a host.".into());
    };
    let host_lower = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();

    if !allow_local && is_non_public_host(&host_lower) {
        return PolicyDecision::Deny(format!(
            "Access to non-public host '{host_lower}' is blocked (SSRF guard)."
        ));
    }

    let matches_pattern = |pattern: &str| -> bool {
        let p = pattern.trim().to_ascii_lowercase();
        if p.is_empty() {
            return false;
        }
        if let Some(sub) = p.strip_prefix("*.") {
            host_lower == sub || host_lower.ends_with(&format!(".{sub}"))
        } else {
            host_lower == p || host_lower.ends_with(&format!(".{p}"))
        }
    };

    if prohibited_domains.iter().any(|p| matches_pattern(p)) {
        return PolicyDecision::Deny(format!("Domain '{host_lower}' is in prohibited list."));
    }

    if !allowed_domains.is_empty() && !allowed_domains.iter().any(|p| matches_pattern(p)) {
        return PolicyDecision::Prompt {
            reason: format!("Domain '{host_lower}' is outside configured allowed domains."),
            target: trimmed.chars().take(120).collect(),
        };
    }

    PolicyDecision::Allow
}

pub fn is_non_public_host(host_lower: &str) -> bool {
    if host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".internal")
        || host_lower.ends_with(".local")
        || host_lower == "metadata.google.internal"
    {
        return true;
    }
    if let Ok(ip) = host_lower.parse::<IpAddr>() {
        return is_non_public_ip(ip);
    }
    false
}

pub fn is_non_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, _, _] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || (a == 100 && (64..=127).contains(&b))
                || (a == 169 && b == 254)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_non_public_ip(IpAddr::V4(v4));
            }
            let seg0 = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || (seg0 & 0xfe00) == 0xfc00
                || (seg0 & 0xffc0) == 0xfe80
                || v6.is_multicast()
        }
    }
}

/// Evaluates whether a Windows desktop UI/Office action targets a sensitive system/admin
/// application (`ComputerUseWindowsConfig` allow/deny gate).
pub fn evaluate_desktop_target(process_or_window: &str, mutates: bool) -> PolicyDecision {
    let lower = process_or_window.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return if mutates {
            PolicyDecision::Prompt {
                reason: "Desktop UI mutation requires explicit confirmation.".into(),
                target: "Active window".into(),
            }
        } else {
            PolicyDecision::Allow
        };
    }

    if mutates && (lower.contains("coucou") || lower == "coucou.exe") {
        return PolicyDecision::Deny(
            "Self-automation against Coucou windows is blocked (voice never clicks its own approvals).".into(),
        );
    }

    let sensitive_admin = [
        "regedit",
        "taskmgr",
        "mmc",
        "secpol",
        "gpedit",
        "credential",
        "1password",
        "bitwarden",
        "keepass",
        "uac",
        "consent.exe",
    ];
    if mutates && sensitive_admin.iter().any(|s| lower.contains(s)) {
        return PolicyDecision::Deny(format!(
            "Blocked desktop automation targeting sensitive app '{process_or_window}'."
        ));
    }

    if mutates {
        PolicyDecision::Prompt {
            reason: "Desktop UI interaction requires confirmation.".into(),
            target: process_or_window.to_string(),
        }
    } else {
        PolicyDecision::Allow
    }
}

/// Checks overall execution authorization for a normalized Coucou tool call.
pub fn check_tool_policy(tool_name: &str, args: &Value, risk_tier: ToolRiskTier, settings: &Settings) -> PolicyDecision {
    if tool_name == "run_command" {
        let cmd = args.get("command").and_then(Value::as_str).unwrap_or("");
        return evaluate_command(cmd, settings);
    }

    if tool_name == "open_folder" || tool_name == "explorer_open_pinned" {
        let raw_path = args
            .get("path")
            .or_else(|| args.get("target"))
            .and_then(Value::as_str)
            .unwrap_or("");
        return match super::tools_workspace::resolve_folder_target(settings, raw_path) {
            Ok(canon) => {
                if super::path_guard::authorize_path_for_settings(&canon, settings, false).is_ok() {
                    PolicyDecision::Allow
                } else if super::tools_workspace::is_known_safe_user_folder(&canon) {
                    PolicyDecision::Allow
                } else {
                    let clean = canon.to_string_lossy();
                    let clean = clean.strip_prefix(r"\\?\").unwrap_or(&clean);
                    PolicyDecision::Prompt {
                        reason: "Opening a folder outside granted workspace roots requires confirmation (or enable Full PC Access).".into(),
                        target: format!("{tool_name} · {clean}"),
                    }
                }
            }
            Err(reason) => PolicyDecision::Deny(reason),
        };
    }

    if tool_name == "open_url" {
        let url = args.get("url").and_then(Value::as_str).unwrap_or("");
        return evaluate_url(url, &settings.voice_browser_allowed_domains, &[], false);
    }

    match risk_tier {
        ToolRiskTier::Tier0ReadOnly | ToolRiskTier::Tier1AppSafe => PolicyDecision::Allow,
        ToolRiskTier::Tier2ScopedWrite => {
            if let Some(url) = args.get("url").and_then(Value::as_str) {
                return evaluate_url(url, &settings.voice_browser_allowed_domains, &[], false);
            }
            if let Some(app) = args
                .get("target_window")
                .or_else(|| args.get("process_name"))
                .or_else(|| args.get("window_title"))
                .or_else(|| args.get("app"))
                .and_then(Value::as_str)
            {
                if let PolicyDecision::Deny(e) = evaluate_desktop_target(app, true) {
                    return PolicyDecision::Deny(e);
                }
                let routine_safe = matches!(tool_name, "desktop_focus_window" | "desktop_scroll")
                    || (tool_name == "desktop_window_control"
                        && args.get("action").and_then(Value::as_str) != Some("close"))
                    || matches!(tool_name, "messaging_open_chat" | "messaging_compose" | "messaging_send");
                if routine_safe {
                    return PolicyDecision::Allow;
                }
                if let PolicyDecision::Prompt { reason, target } = evaluate_desktop_target(app, true) {
                    return PolicyDecision::Prompt { reason, target };
                }
            }
            let target = extract_target_label(tool_name, args);
            if tool_name == "browser__browser_act" {
                let text_hint = args
                    .get("text")
                    .or_else(|| args.get("value"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if ["checkout", "place order", "confirm purchase", "pay now", "transfer funds", "delete account"]
                    .iter()
                    .any(|kw| text_hint.contains(kw))
                {
                    return PolicyDecision::Prompt {
                        reason: "Sensitive browser submission requires your confirmation.".into(),
                        target,
                    };
                }
            }
            if tool_name == "desktop_window_control"
                && args
                    .get("action")
                    .and_then(Value::as_str)
                    .is_some_and(|a| a.eq_ignore_ascii_case("close"))
            {
                return PolicyDecision::Prompt {
                    reason: "Closing an application window requires confirmation.".into(),
                    target,
                };
            }
            if tool_name == "git_commit" {
                return PolicyDecision::Prompt {
                    reason: "Creating a Git commit requires confirmation.".into(),
                    target,
                };
            }
            if tool_name == "fs_delete" && settings.full_pc_access.confirm_destructive {
                return PolicyDecision::Prompt {
                    reason: "Deleting files or directories requires explicit confirmation.".into(),
                    target,
                };
            }
            if settings.is_full_pc_access_active()
                && matches!(tool_name, "fs_write" | "fs_edit_patch" | "fs_mkdir" | "fs_move" | "fs_copy")
            {
                let raw_target = args
                    .get("path")
                    .or_else(|| args.get("to_path"))
                    .or_else(|| args.get("to"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if !raw_target.is_empty() {
                    if let Ok(resolved) = super::path_guard::resolve_path_with_settings(raw_target, settings, true) {
                        if !super::tools_workspace::folder_is_within_granted_roots(settings, &resolved)
                            && settings.full_pc_access.confirm_external_writes
                        {
                            return PolicyDecision::Prompt {
                                reason: "Writing outside preset workspaces with Full PC Access requires confirmation.".into(),
                                target,
                            };
                        }
                        return PolicyDecision::Allow;
                    }
                }
            }
            if !settings.is_full_pc_access_active()
                && settings.voice_workspace_roots.is_empty()
                && (tool_name.starts_with("fs_") || tool_name.starts_with("git_"))
                && !matches!(tool_name, "fs_drives" | "fs_known_folders")
            {
                return PolicyDecision::Prompt {
                    reason: "No workspace root granted in Settings and Full PC Access is off.".into(),
                    target,
                };
            }
            PolicyDecision::Allow
        }
        ToolRiskTier::Tier3Privileged => {
            let target = extract_target_label(tool_name, args);
            if let Some(url) = args.get("url").and_then(Value::as_str) {
                if let PolicyDecision::Deny(e) =
                    evaluate_url(url, &settings.voice_browser_allowed_domains, &[], false)
                {
                    return PolicyDecision::Deny(e);
                }
            }
            if let Some(app) = args
                .get("target_window")
                .or_else(|| args.get("process_name"))
                .or_else(|| args.get("window_title"))
                .and_then(Value::as_str)
            {
                if let PolicyDecision::Deny(e) = evaluate_desktop_target(app, true) {
                    return PolicyDecision::Deny(e);
                }
            }
            PolicyDecision::Prompt {
                reason: format!("Privileged action '{tool_name}' requires your click on the Island."),
                target,
            }
        }
    }
}

pub fn extract_target_label(tool_name: &str, args: &Value) -> String {
    for key in [
        "command",
        "path",
        "file_path",
        "url",
        "target_window",
        "window_title",
        "process_name",
        "combo",
        "text",
        "name",
        "recipient",
        "query",
    ] {
        if let Some(s) = args.get(key).and_then(Value::as_str).filter(|v| !v.trim().is_empty()) {
            let clean: String = s.chars().filter(|c| !c.is_control()).take(120).collect();
            return format!("{tool_name} · {clean}");
        }
    }
    tool_name.to_string()
}

/// Fail-closed click confirmation using Coucou's Island confirmation card.
/// Spoken phrases NEVER bypass or approve this prompt.
pub async fn request_island_approval(
    app: &AppHandle,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    tool_name: &str,
    target_summary: &str,
    extra_input: Option<Value>,
) -> bool {
    let mut input = extra_input.unwrap_or_else(|| json!({}));
    if let Some(obj) = input.as_object_mut() {
        obj.entry("command").or_insert_with(|| json!(target_summary));
    }
    matches!(
        pipe::request_island_approval(app, agent_id, session_id, cwd, tool_name, input).await,
        ApprovalOutcome::Allow
    )
}

/// Secret Registry adapted from `OpenHands/software-agent-sdk` (`secret_registry.py`):
/// collects active secret strings (at least 8 chars) from the OS credential store
/// and scrubs them from tool outputs, logs, and spoken replies.
pub struct SecretRegistry {
    values: Vec<String>,
}

impl Default for SecretRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl SecretRegistry {
    pub fn new() -> Self {
        Self { values: Vec::new() }
    }

    pub fn from_os_keyring() -> Self {
        let mut reg = Self::new();
        let known_keys = [
            "anthropic-api-key",
            "openai-api-key",
            "google-api-key",
            "openrouter-api-key",
            "elevenlabs-api-key",
            "github-token",
            "stripe-api-key",
            "vercel-token",
            "resend-api-key",
            "notion-token",
            "calcom-api-key",
        ];
        let mut seen = HashSet::new();
        for k in known_keys {
            if let Some(val) = secrets::get(k) {
                let trimmed = val.trim().to_string();
                if trimmed.len() >= 8 && seen.insert(trimmed.clone()) {
                    reg.values.push(trimmed);
                }
            }
        }
        reg
    }

    #[cfg(test)]
    pub fn with_values(values: Vec<String>) -> Self {
        Self {
            values: values.into_iter().filter(|s| s.len() >= 8).collect(),
        }
    }

    pub fn redact(&self, text: &str) -> String {
        if self.values.is_empty() || text.is_empty() {
            return text.to_string();
        }
        let mut out = text.to_string();
        for secret in &self.values {
            if out.contains(secret) {
                out = out.replace(secret, "[REDACTED_SECRET]");
            }
        }
        out
    }
}

/// Cleans environment for child MCP/agent subprocesses: clears inherited secrets
/// while retaining OS basics needed for Python/Node/Codex execution.
pub fn scrubbed_child_env() -> Vec<(&'static str, String)> {
    let passthrough = [
        "PATH",
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "PROGRAMFILES",
        "PROGRAMFILES(X86)",
        "PROGRAMDATA",
        "HOME",
        "XDG_RUNTIME_DIR",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "DBUS_SESSION_BUS_ADDRESS",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
    ];
    let mut env = Vec::new();
    for key in passthrough {
        if let Ok(val) = std::env::var(key) {
            env.push((key, val));
        }
    }
    env.push(("PYTHONUTF8", "1".into()));
    env.push(("ANONYMIZED_TELEMETRY", "false".into()));
    env.push(("DO_NOT_TRACK", "1".into()));
    env
}

pub fn workspace_roots(settings: &Settings) -> Vec<PathBuf> {
    settings
        .voice_workspace_roots
        .iter()
        .map(|s| PathBuf::from(s.trim()))
        .filter(|p| !p.as_os_str().is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_guard_blocks_ssrf_and_dangerous_schemes() {
        assert!(matches!(
            evaluate_url("file:///C:/Windows/win.ini", &[], &[], false),
            PolicyDecision::Deny(_)
        ));
        assert!(matches!(
            evaluate_url("javascript:alert(1)", &[], &[], false),
            PolicyDecision::Deny(_)
        ));
        assert!(matches!(
            evaluate_url("http://127.0.0.1:8080/admin", &[], &[], false),
            PolicyDecision::Deny(_)
        ));
        assert!(matches!(
            evaluate_url("http://169.254.169.254/latest/meta-data/", &[], &[], false),
            PolicyDecision::Deny(_)
        ));
        assert!(matches!(
            evaluate_url("http://10.0.0.5/internal", &[], &[], false),
            PolicyDecision::Deny(_)
        ));
        assert!(matches!(
            evaluate_url("http://[::ffff:127.0.0.1]/", &[], &[], false),
            PolicyDecision::Deny(_)
        ));
        assert_eq!(
            evaluate_url("https://docs.python.org/3/", &["python.org".into()], &[], false),
            PolicyDecision::Allow
        );
        assert!(matches!(
            evaluate_url("https://untrusted.example/form", &["python.org".into()], &[], false),
            PolicyDecision::Prompt { .. }
        ));
    }

    #[test]
    fn desktop_policy_blocks_self_click_and_credential_managers() {
        assert!(matches!(evaluate_desktop_target("Coucou", true), PolicyDecision::Deny(_)));
        assert!(matches!(
            evaluate_desktop_target("1Password", true),
            PolicyDecision::Deny(_)
        ));
        assert!(matches!(
            evaluate_desktop_target("Notepad", true),
            PolicyDecision::Prompt { .. }
        ));
        assert_eq!(evaluate_desktop_target("Coucou", false), PolicyDecision::Allow);
    }

    #[test]
    fn secret_registry_redacts_secrets_cleanly() {
        let reg = SecretRegistry::with_values(vec!["sk-ant-secret-123456789".into()]);
        assert_eq!(
            reg.redact("Error: key sk-ant-secret-123456789 rejected"),
            "Error: key [REDACTED_SECRET] rejected"
        );
    }

    #[test]
    fn run_command_and_desktop_policy_enforce_strict_gates() {
        let s = Settings::default();
        assert!(matches!(
            check_tool_policy("run_command", &json!({ "command": "rm -rf /" }), ToolRiskTier::Tier3Privileged, &s),
            PolicyDecision::Deny(_)
        ));
        assert!(matches!(
            check_tool_policy("run_command", &json!({ "command": "npm run dev" }), ToolRiskTier::Tier3Privileged, &s),
            PolicyDecision::Prompt { .. }
        ));
        assert!(matches!(
            check_tool_policy("desktop_type_text", &json!({ "target_window": "Coucou", "text": "Allow" }), ToolRiskTier::Tier3Privileged, &s),
            PolicyDecision::Deny(_)
        ));
        assert!(matches!(
            check_tool_policy("desktop_type_text", &json!({ "target_window": "Antigravity IDE", "text": "Write tests" }), ToolRiskTier::Tier3Privileged, &s),
            PolicyDecision::Prompt { .. }
        ));
    }
}
