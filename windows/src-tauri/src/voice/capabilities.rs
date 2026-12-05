// Intent-scoped capability selection, sidecar detection, and diagnostics for « OK Coucou ».
// Inspired by OpenVoiceOS pipeline pre-routing and OpenHands ContextCondenser budgets:
// keeps always-on core schemas compact for small Local AI models while exposing
// Files/Git, Web Fetch, Browser Automation, Windows UIA & Office COM tools on demand.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::platform;
use crate::settings::Settings;

use super::mcp_host::McpServerConfig;
use super::policy::CapabilityDomain;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityDiagnostics {
    pub python_path: Option<String>,
    pub python_found: bool,
    pub node_path: Option<String>,
    pub node_found: bool,
    pub codex_cli_found: bool,
    pub browser_sidecar_script: Option<String>,
    pub browser_engine: Option<String>,
    pub desktop_sidecar_script: Option<String>,
    pub native_desktop_ready: bool,
    pub browser_sidecar_deps_ready: bool,
    pub desktop_sidecar_deps_ready: bool,
}

fn find_node() -> Option<PathBuf> {
    if let Some(p) = platform::find_on_path("node") {
        if p.is_file() {
            return Some(p);
        }
    }
    #[cfg(windows)]
    {
        for env_key in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(base) = std::env::var_os(env_key) {
                let p = PathBuf::from(base).join("nodejs\\node.exe");
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let p = PathBuf::from(local).join("Programs\\nodejs\\node.exe");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn node_playwright_ready(node: &Path, script: &Path) -> bool {
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let key = format!("{}|{}", node.to_string_lossy(), script.to_string_lossy());
    if let Ok(g) = CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock() {
        if let Some(&v) = g.get(&key) {
            return v;
        }
    }
    let has_pkg = script
        .parent()
        .map(|d| d.join("node_modules").join("playwright-core").join("package.json").is_file())
        .unwrap_or(false);
    let ok = if !has_pkg {
        false
    } else {
        let mut cmd = Command::new(node);
        cmd.arg(script)
            .arg("--check")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        platform::no_console(&mut cmd);
        cmd.status().is_ok_and(|s| s.success())
    };
    if let Ok(mut g) = CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock() {
        g.insert(key, ok);
    }
    ok
}

fn python_has_module(python: &Path, module: &str) -> bool {
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let key = format!("{}|{module}", python.to_string_lossy());
    if let Ok(g) = CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock() {
        if let Some(&v) = g.get(&key) {
            return v;
        }
    }
    let mut cmd = Command::new(python);
    cmd.args(["-c", &format!("import {module}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    platform::no_console(&mut cmd);
    let ok = cmd.status().is_ok_and(|s| s.success());
    if let Ok(mut g) = CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock() {
        g.insert(key, ok);
    }
    ok
}

/// Checks sidecar runtime availability (non-blocking local disk + PATH probe).
pub fn diagnose_environment(settings: &Settings) -> CapabilityDiagnostics {
    let python_buf = find_python(settings);
    let python_path = python_buf.as_ref().map(|p| p.to_string_lossy().to_string());
    let node_buf = find_node();
    let node_path = node_buf.as_ref().map(|p| p.to_string_lossy().to_string());
    let codex_cli_found = !platform::cli_candidates("codex").is_empty();

    let node_browser_script = find_sidecar_entry("coucou-browser-mcp", "cdp-server.mjs");
    let py_browser_script = find_sidecar_entry("coucou-browser-mcp", "server.py");
    let node_ready = node_buf
        .as_ref()
        .zip(node_browser_script.as_ref())
        .is_some_and(|(n, s)| node_playwright_ready(n, s));
    let py_browser_ready = python_buf
        .as_ref()
        .filter(|_| py_browser_script.is_some())
        .is_some_and(|py| python_has_module(py, "browser_use"));

    let (browser_sidecar_script, browser_engine, browser_sidecar_deps_ready) = if node_ready {
        (
            node_browser_script.map(|p| p.to_string_lossy().to_string()),
            Some("playwright-core".into()),
            true,
        )
    } else if py_browser_ready {
        (
            py_browser_script.map(|p| p.to_string_lossy().to_string()),
            Some("browser-use".into()),
            true,
        )
    } else {
        (
            node_browser_script
                .or(py_browser_script)
                .map(|p| p.to_string_lossy().to_string()),
            None,
            false,
        )
    };

    let desktop_sidecar_script = find_sidecar_entry("coucou-desktop-mcp", "server.py")
        .map(|p| p.to_string_lossy().to_string());
    let desktop_sidecar_deps_ready = python_buf
        .as_ref()
        .filter(|_| desktop_sidecar_script.is_some())
        .is_some_and(|py| python_has_module(py, "pywinauto"));

    CapabilityDiagnostics {
        python_found: python_path.is_some(),
        python_path,
        node_found: node_path.is_some(),
        node_path,
        codex_cli_found,
        browser_sidecar_script,
        browser_engine,
        desktop_sidecar_script,
        native_desktop_ready: cfg!(windows),
        browser_sidecar_deps_ready,
        desktop_sidecar_deps_ready,
    }
}

pub fn find_python(settings: &Settings) -> Option<PathBuf> {
    let custom = settings.voice_sidecar_python.trim();
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return Some(p);
        }
    }
    #[cfg(windows)]
    {
        for stem in ["python", "python3"] {
            if let Some(p) = platform::find_on_path(stem) {
                // Skip WindowsApps empty store shim (`...\Microsoft\WindowsApps\python.exe`)
                let s = p.to_string_lossy().to_ascii_lowercase();
                if !s.contains("windowsapps\\python") && p.is_file() {
                    return Some(p);
                }
            }
        }
        // Probe common user Python installations cleanly (Programs\Python and pythoncore-*)
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let l = PathBuf::from(local);
            for base_rel in ["Programs\\Python", "Python"] {
                let py_base = l.join(base_rel);
                if let Ok(rd) = std::fs::read_dir(py_base) {
                    for entry in rd.flatten() {
                        let cand = entry.path().join("python.exe");
                        if cand.is_file() {
                            return Some(cand);
                        }
                    }
                }
            }
        }
        None
    }
    #[cfg(not(windows))]
    {
        platform::find_on_path("python3").or_else(|| platform::find_on_path("python"))
    }
}

/// Locates bundled/workspace sidecar scripts cleanly across dev repo & packaged resource dirs.
pub fn find_sidecar_entry(sidecar_dir: &str, entry_file: &str) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("sidecars").join(sidecar_dir).join(entry_file));
            candidates.push(dir.join("resources").join("sidecars").join(sidecar_dir).join(entry_file));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("sidecars").join(sidecar_dir).join(entry_file));
        candidates.push(cwd.join("windows").join("sidecars").join(sidecar_dir).join(entry_file));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("sidecars").join(sidecar_dir).join(entry_file));
        }
    }
    candidates.push(
        crate::settings::local_dir()
            .join("sidecars")
            .join(sidecar_dir)
            .join(entry_file),
    );
    if let Some(windows_dir) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        candidates.push(windows_dir.join("sidecars").join(sidecar_dir).join(entry_file));
    }
    candidates.into_iter().find(|p| p.is_file())
}

pub fn sidecar_mcp_config(domain: CapabilityDomain, settings: &Settings) -> Option<McpServerConfig> {
    match domain {
        CapabilityDomain::Browser => {
            if !settings.voice_capabilities.browser {
                return None;
            }
            if let (Some(node), Some(script)) =
                (find_node(), find_sidecar_entry("coucou-browser-mcp", "cdp-server.mjs"))
            {
                if node_playwright_ready(&node, &script) {
                    let mut args = vec![script.to_string_lossy().to_string()];
                    for dom in &settings.voice_browser_allowed_domains {
                        if !dom.trim().is_empty() {
                            args.push("--allow-domain".into());
                            args.push(dom.trim().to_string());
                        }
                    }
                    return Some(McpServerConfig {
                        id: "browser".into(),
                        command: node.to_string_lossy().to_string(),
                        args,
                        cwd: script.parent().map(PathBuf::from),
                        domain: CapabilityDomain::Browser,
                    });
                }
            }
            let python = find_python(settings)?;
            let script = find_sidecar_entry("coucou-browser-mcp", "server.py")?;
            if !python_has_module(&python, "browser_use") {
                return None;
            }
            let mut args = vec![script.to_string_lossy().to_string()];
            for dom in &settings.voice_browser_allowed_domains {
                if !dom.trim().is_empty() {
                    args.push("--allow-domain".into());
                    args.push(dom.trim().to_string());
                }
            }
            Some(McpServerConfig {
                id: "browser".into(),
                command: python.to_string_lossy().to_string(),
                args,
                cwd: script.parent().map(PathBuf::from),
                domain: CapabilityDomain::Browser,
            })
        }
        CapabilityDomain::DesktopUia | CapabilityDomain::OfficeCom => {
            let python = find_python(settings)?;
            #[cfg(not(windows))]
            {
                let _ = settings;
                return None;
            }
            #[cfg(windows)]
            {
                if !settings.voice_capabilities.desktop_uia && !settings.voice_capabilities.office_com {
                    return None;
                }
                let script = find_sidecar_entry("coucou-desktop-mcp", "server.py")?;
                let has_uia = settings.voice_capabilities.desktop_uia && python_has_module(&python, "pywinauto");
                let has_office = settings.voice_capabilities.office_com && python_has_module(&python, "win32com.client");
                if !has_uia && !has_office {
                    return None;
                }
                let mut args = vec![script.to_string_lossy().to_string()];
                if has_uia {
                    args.push("--enable-uia".into());
                }
                if has_office {
                    args.push("--enable-office".into());
                }
                Some(McpServerConfig {
                    id: "desktop".into(),
                    command: python.to_string_lossy().to_string(),
                    args,
                    cwd: script.parent().map(PathBuf::from),
                    domain,
                })
            }
        }
        _ => None,
    }
}

/// Returns enabled optional domains beyond `Core` for the active provider.
pub fn enabled_optional_domains(settings: &Settings, is_local: bool) -> Vec<CapabilityDomain> {
    let mut list = Vec::new();
    let web_allowed = !is_local || settings.voice_local_allow_web;

    if settings.voice_capabilities.files_git || settings.is_full_pc_access_active() {
        list.push(CapabilityDomain::FilesGit);
    }
    if settings.voice_capabilities.web_fetch && web_allowed {
        list.push(CapabilityDomain::WebFetch);
    }
    if settings.voice_capabilities.browser && web_allowed {
        list.push(CapabilityDomain::Browser);
    }
    if settings.voice_capabilities.desktop_uia {
        list.push(CapabilityDomain::DesktopUia);
    }
    if settings.voice_capabilities.office_com {
        list.push(CapabilityDomain::OfficeCom);
    }
    list
}

#[derive(Debug, Clone)]
pub struct IntentClassification {
    pub domains: HashSet<CapabilityDomain>,
    pub is_actionable: bool,
    pub category: &'static str,
}

/// Classifies spoken/written instructions for capability pre-attachment and
/// detects whether the user is requesting a real action vs pure Q&A.
pub fn classify_intent(transcript: &str, settings: &Settings, is_local: bool) -> IntentClassification {
    classify_intent_with_context(transcript, settings, is_local, None)
}

/// Context-aware intent classifier that inherits active session domain (e.g. an ongoing
/// WhatsApp or File Explorer multi-turn flow) when the user gives short anaphoric follow-ups
/// such as "Yeah typed right, now open the chat" or "open that".
pub fn classify_intent_with_context(
    transcript: &str,
    settings: &Settings,
    is_local: bool,
    facts: Option<&super::planner::ConfirmedFacts>,
) -> IntentClassification {
    let mut active = HashSet::new();
    active.insert(CapabilityDomain::Core);

    let enabled = enabled_optional_domains(settings, is_local);
    let lower = format!(" {} ", transcript.trim().to_ascii_lowercase());
    let has_any = |kws: &[&str]| kws.iter().any(|k| lower.contains(k));

    let explorer_nav_match = has_any(&[
        "file explorer",
        "explorer",
        "pinned",
        "pind",
        "peend",
        "quick access",
        "selected item",
        "drives",
        " drive",
        "known folder",
        "documents",
        "downloads",
        "desktop",
        "pictures",
        "videos",
        "open folder",
    ]);

    let files_git_match = has_any(&[
        "file",
        "folder",
        "directory",
        "repo",
        "git",
        "diff",
        "commit",
        "patch",
        "code",
        "codebase",
        "read ",
        "write ",
        "edit",
        "project",
        "fix",
        "error",
        "bug",
        "component",
        "analyze",
        "analyse",
        "implement",
        "create",
        "new file",
        "save ",
        "refactor",
        "search",
        "find ",
        "resume",
        ".pdf",
        ".docx",
        ".xlsx",
        ".txt",
        ".md",
        "server",
        "dev server",
        "development server",
        "build",
        "test",
        "check code",
        "check error",
        "check status",
        "check tests",
        "cargo check",
        "lint",
        "compile",
        "run ",
        "terminal",
        "command",
        "script",
        "workspace",
        "move ",
        "copy ",
        "rename ",
        "delete file",
        "stat ",
        "metadata",
        "storage",
        "disk",
        "cleanup",
        "clean up",
        "space",
    ]);
    // Avoid attaching all dev/git tools for simple File Explorer folder navigation,
    // UNLESS the user asks to search/find/read/list files or mentions specific file types.
    let dev_or_content_op = has_any(&[
        "repo", "git", "diff", "commit", "patch", "code", "codebase", "read ", "write ",
        "edit", "project", "fix", "error", "bug", "implement", "create", "new file",
        "save ", "refactor", "search", "find ", "build", "test", "lint", "compile",
        "run ", "terminal", "command", "script", "workspace", "move ", "copy ",
        "rename ", "delete", "stat ", "metadata", "storage", "disk", "cleanup",
        "clean up", "space", "summarize", "summarise", "content", "list files", "what files",
        ".pdf", ".docx", ".xlsx", ".txt", ".md",
    ]);
    if enabled.contains(&CapabilityDomain::FilesGit) && ((files_git_match && !explorer_nav_match) || dev_or_content_op) {
        active.insert(CapabilityDomain::FilesGit);
    }

    let web_match = has_any(&[
        "http://",
        "https://",
        "website",
        "webpage",
        "fetch",
        "url",
        "docs",
        "article",
        "weather",
        "news",
    ]);
    if enabled.contains(&CapabilityDomain::WebFetch) && web_match {
        active.insert(CapabilityDomain::WebFetch);
    }

    let browser_match = has_any(&[
        "browser",
        "chrome",
        "google chrome",
        "edge",
        "firefox",
        "brave",
        "youtube",
        "video",
        "watch ",
        "tutorial",
        "search web",
        "search for",
        "search on",
        "google ",
        "tab",
        "click link",
        "open site",
        "open url",
        "fill form",
        "navigate",
        "page",
    ]);
    if enabled.contains(&CapabilityDomain::Browser) && browser_match {
        active.insert(CapabilityDomain::Browser);
    }

    let office_match = has_any(&[
        "word",
        "excel",
        "powerpoint",
        "spreadsheet",
        "word document",
        "create document",
        "new document",
        "docx",
        "xlsx",
        "pptx",
        "slide",
    ]);
    if enabled.contains(&CapabilityDomain::OfficeCom) && office_match {
        active.insert(CapabilityDomain::OfficeCom);
    }

    let desktop_match = has_any(&[
        "window",
        "button",
        "click",
        "screen",
        "type ",
        "typing",
        "insert",
        "paste",
        "prompt",
        "antigravity",
        "vscode",
        "vs code",
        "visual studio",
        "cursor",
        "editor",
        "selected",
        "desktop",
        "menu",
        "focus",
        "switch to",
        "shortcut",
        "hotkey",
        "press ",
        "notepad",
        "screenshot",
        "capture",
        "read screen",
        "ocr",
        "minimize",
        "maximize",
        "restore",
        "close window",
        "scroll",
        "installed apps",
        "list apps",
        "whatsapp",
        "telegram",
        "slack",
        "discord",
        "send ",
        "message",
        "messaging",
        "contact",
        "chat with",
        "open the chat",
        "open his chat",
        "open her chat",
        "open chat",
        "typed right",
        "search bar",
        "reply ",
        "dm ",
    ]);
    let has_active_messaging_context = facts.is_some_and(|f| {
        f.confirmed_contact.is_some()
            || f.active_app.as_deref().is_some_and(|a| {
                matches!(
                    a.to_ascii_lowercase().as_str(),
                    "whatsapp" | "telegram" | "slack" | "discord" | "teams" | "messages"
                )
            })
    });
    let explicit_non_messaging_switch = explorer_nav_match || browser_match || office_match;
    let mentions_confirmed_contact = facts
        .and_then(|f| f.confirmed_contact.as_deref())
        .is_some_and(|c| {
            let low = c.trim().to_ascii_lowercase();
            !low.is_empty() && lower.contains(&low)
        });
    let contextual_messaging_followup = has_active_messaging_context
        && !explicit_non_messaging_switch
        && (mentions_confirmed_contact
            || has_any(&[
                "chat", "contact", "name", "typed", "search", "open that", "open it",
                "send ", "reply", "him", "her", "message", "yes", "yeah",
            ]));
    if enabled.contains(&CapabilityDomain::DesktopUia) && (desktop_match || contextual_messaging_followup) {
        active.insert(CapabilityDomain::DesktopUia);
    }

    let messaging_match = has_any(&[
        "whatsapp",
        "telegram",
        "slack",
        "discord",
        "send ",
        "message ",
        "messaging",
        "text ",
        "dm ",
        "reply to ",
        "chat with",
        "open the chat",
        "open his chat",
        "open her chat",
        "open chat",
        "contact is",
        "contact name",
        "name of the contact",
    ]) || contextual_messaging_followup;

    let core_action_match = has_any(&[
        "open ",
        "launch ",
        "start ",
        "play ",
        "pause",
        "resume",
        "next track",
        "next song",
        "previous",
        "volume",
        "mute",
        "email",
        "mail",
        "pill",
        "note",
        "todo",
        "to-do",
        "reminder",
        "change ",
        "modify ",
        "update ",
        "delete ",
        "remove ",
        "add ",
        "send ",
    ]);

    let has_active_explorer_followup = facts.is_some_and(|f| {
        f.active_app.as_deref() == Some("File Explorer") && f.selected_resource.is_some()
    }) && has_any(&["open that", "open it", "that folder", "pinned"]);

    let is_actionable = core_action_match
        || explorer_nav_match
        || has_active_explorer_followup
        || messaging_match
        || files_git_match
        || desktop_match
        || office_match
        || browser_match
        || web_match;

    let category = if messaging_match {
        "messaging"
    } else if explorer_nav_match || has_active_explorer_followup {
        if dev_or_content_op {
            "workspace_or_dev"
        } else {
            "file_explorer"
        }
    } else if desktop_match {
        "desktop_or_editor"
    } else if files_git_match {
        "workspace_or_dev"
    } else if browser_match || web_match {
        "browser_or_web"
    } else if office_match {
        "office"
    } else if core_action_match {
        "app_or_core_action"
    } else {
        "chat_or_qa"
    };

    IntentClassification {
        domains: active,
        is_actionable,
        category,
    }
}

/// OpenVoiceOS-inspired lightweight intent matcher: infers which 1–2 enabled capability
/// packs should be pre-attached on turn 0 based on the transcript without overwhelming
/// small local models with irrelevant schemas.
#[cfg_attr(not(test), allow(dead_code))]
pub fn infer_initial_domains(transcript: &str, settings: &Settings, is_local: bool) -> HashSet<CapabilityDomain> {
    classify_intent(transcript, settings, is_local).domains
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intent_router_keeps_local_schemas_minimal_and_respects_web_gate() {
        let mut s = Settings::default();
        s.voice_capabilities.files_git = true;
        s.voice_capabilities.web_fetch = true;
        s.voice_capabilities.browser = true;
        s.voice_local_allow_web = false;

        // With web disabled for Local, internet domains stay off even when spoken
        let domains = infer_initial_domains("open chrome website and check git status", &s, true);
        assert!(domains.contains(&CapabilityDomain::Core));
        assert!(domains.contains(&CapabilityDomain::FilesGit));
        assert!(!domains.contains(&CapabilityDomain::WebFetch));
        assert!(!domains.contains(&CapabilityDomain::Browser));

        // When allowed for Local, matching domains attach
        s.voice_local_allow_web = true;
        let domains_web = infer_initial_domains("fetch https://example.com webpage", &s, true);
        assert!(domains_web.contains(&CapabilityDomain::WebFetch));
    }

    #[test]
    fn intent_classifier_covers_actionable_vs_conversational_prompts() {
        let mut s = Settings::default();
        s.voice_capabilities.files_git = true;
        s.voice_capabilities.desktop_uia = true;
        s.voice_capabilities.browser = true;
        s.voice_local_allow_web = true;

        for prompt in [
            "Open Visual Studio Code.",
            "Open Google Chrome.",
            "Open my project folder.",
            "Fix the error in my code.",
            "Create a new file.",
            "Edit the selected component.",
            "Write a detailed prompt in Antigravity.",
            "Type this content into the active editor.",
            "Run the development server.",
            "Analyze this project and implement the requested changes.",
        ] {
            let cls = classify_intent(prompt, &s, true);
            assert!(cls.is_actionable, "expected actionable for '{prompt}'");
        }

        let dev = classify_intent("Analyze this project and implement the requested changes.", &s, true);
        assert!(dev.domains.contains(&CapabilityDomain::FilesGit));

        let agy = classify_intent("Write a detailed prompt in Antigravity.", &s, true);
        assert!(agy.domains.contains(&CapabilityDomain::DesktopUia));

        let qa = classify_intent("What is the capital of France?", &s, true);
        assert!(!qa.is_actionable);

        let wa = classify_intent("Send Hi to John on WhatsApp.", &s, true);
        assert!(wa.is_actionable);
        assert_eq!(wa.category, "messaging");
        assert!(wa.domains.contains(&CapabilityDomain::DesktopUia));

        let yt = classify_intent(
            "Open Brave browser, open YouTube, search for React tutorials, and play a video.",
            &s,
            true,
        );
        assert!(yt.is_actionable);
        assert!(yt.domains.contains(&CapabilityDomain::Browser));
    }

    #[test]
    fn browser_playwright_sidecar_detects_installed_runtime() {
        let node = find_node().expect("expected node runtime in test environment");
        let root = std::env::temp_dir().join(format!(
            "coucou-browser-mcp-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);

        // Uninstalled playwright-core returns false even when cdp-server.mjs exists.
        let missing_dir = root.join("missing");
        std::fs::create_dir_all(&missing_dir).unwrap();
        let missing_script = missing_dir.join("cdp-server.mjs");
        std::fs::write(&missing_script, "if (!process.argv.includes('--check')) process.exit(1);\n").unwrap();
        assert!(!node_playwright_ready(&node, &missing_script));

        // Installed playwright-core + valid syntax check returns true.
        let ready_dir = root.join("ready");
        std::fs::create_dir_all(ready_dir.join("node_modules/playwright-core")).unwrap();
        std::fs::write(
            ready_dir.join("node_modules/playwright-core/package.json"),
            r#"{"name":"playwright-core","version":"1.0.0"}"#,
        )
        .unwrap();
        let ready_script = ready_dir.join("cdp-server.mjs");
        std::fs::write(&ready_script, "if (!process.argv.includes('--check')) process.exit(1);\n").unwrap();
        assert!(node_playwright_ready(&node, &ready_script));

        // Installed playwright-core + failing check script returns false.
        let broken_dir = root.join("broken");
        std::fs::create_dir_all(broken_dir.join("node_modules/playwright-core")).unwrap();
        std::fs::write(
            broken_dir.join("node_modules/playwright-core/package.json"),
            r#"{"name":"playwright-core","version":"1.0.0"}"#,
        )
        .unwrap();
        let broken_script = broken_dir.join("cdp-server.mjs");
        std::fs::write(&broken_script, "process.exit(2);\n").unwrap();
        assert!(!node_playwright_ready(&node, &broken_script));

        let _ = std::fs::remove_dir_all(&root);

        // Verify workspace sidecar discovery & diagnostics consistency (handles clean CI checkouts without sidecar node_modules).
        let mut s = Settings::default();
        s.voice_capabilities.browser = true;
        let repo_script =
            find_sidecar_entry("coucou-browser-mcp", "cdp-server.mjs").expect("browser MCP sidecar script");
        let diag = diagnose_environment(&s);
        assert!(diag.browser_sidecar_script.is_some());
        let has_local_playwright = repo_script
            .parent()
            .is_some_and(|d| d.join("node_modules").join("playwright-core").join("package.json").is_file());
        let cfg = sidecar_mcp_config(CapabilityDomain::Browser, &s);
        if has_local_playwright {
            let cfg = cfg.expect("expected Node Playwright browser sidecar config");
            assert!(cfg.args.iter().any(|a| a.ends_with("cdp-server.mjs")));
            assert!(diag.browser_sidecar_deps_ready);
            assert_eq!(diag.browser_engine.as_deref(), Some("playwright-core"));
        } else if diag.browser_sidecar_deps_ready {
            assert!(cfg.is_some());
        } else {
            assert!(cfg.is_none());
            assert!(diag.browser_engine.is_none());
        }
    }

    #[test]
    fn model_capability_profile_reflects_tools_coding_and_vision_accurately() {
        let qwen_info = super::super::provider::VoiceModelInfo {
            id: "qwen3:8b".into(),
            label: "qwen3:8b".into(),
            runtime: "ollama".into(),
            is_cloud_backed: false,
            tool_support: crate::local_chat::ToolSupport::Supported,
            loaded: Some(true),
            thinking_capable: Some(true),
            vision_capable: Some(false),
            context_window: Some(40960),
            parameter_size: Some("8.2B".into()),
            size_bytes: None,
            specialized: None,
            edition: None,
            base_model: None,
        };
        let profile = qwen_info.capability_profile();
        assert!(profile.native_tools);
        assert!(profile.multi_tool_calls);
        assert!(profile.coding);
        assert!(profile.long_context);
        assert!(!profile.vision);
        assert!(!profile.specialized);

        let coucou_info = super::super::provider::VoiceModelInfo {
            id: "coucou-qwen3-8b-agent-v1".into(),
            label: "coucou-qwen3-8b-agent-v1".into(),
            specialized: Some(true),
            edition: Some("Qwen3-8B Coucou Edition".into()),
            base_model: Some("qwen3:8b".into()),
            ..qwen_info.clone()
        };
        let coucou_profile = coucou_info.capability_profile();
        assert!(coucou_profile.specialized);
        assert_eq!(coucou_profile.edition, "Qwen3-8B Coucou Edition");
        assert_eq!(coucou_profile.base_model.as_deref(), Some("qwen3:8b"));
        assert!(coucou_profile.native_tools);
        assert!(!coucou_profile.vision);

        let vl_info = super::super::provider::VoiceModelInfo {
            id: "qwen2.5vl:7b".into(),
            vision_capable: Some(true),
            ..qwen_info
        };
        assert!(vl_info.capability_profile().vision);
    }

    #[test]
    fn context_aware_routing_preserves_whatsapp_and_explorer_followups() {
        let mut s = Settings::default();
        s.voice_capabilities.files_git = true;
        s.voice_capabilities.desktop_uia = true;
        let mut facts = super::super::planner::ConfirmedFacts::default();
        facts.extract_from_transcript("Open my WhatsApp chat with Prakash");
        assert_eq!(facts.active_app.as_deref(), Some("WhatsApp"));
        assert_eq!(facts.confirmed_contact.as_deref(), Some("Prakash"));

        let follow = classify_intent_with_context(
            "Yeah typed right, now open the chat",
            &s,
            true,
            Some(&facts),
        );
        assert!(follow.is_actionable);
        assert_eq!(follow.category, "messaging");
        assert!(follow.domains.contains(&CapabilityDomain::DesktopUia));

        let exp = classify_intent_with_context(
            "in the file explorer there was a Pind section some called documents open that",
            &s,
            true,
            None,
        );
        assert!(exp.is_actionable);
        assert_eq!(exp.category, "file_explorer");

        let exp_find = classify_intent_with_context(
            "find resume pdf in Downloads",
            &s,
            true,
            None,
        );
        assert!(exp_find.domains.contains(&CapabilityDomain::FilesGit));
    }
}
