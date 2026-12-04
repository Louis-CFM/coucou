//! Offline sandboxed fixture bridge for Coucou Neural Core benchmarking & verification.
//! Compiled only in the Rust test binary (`#[cfg(test)]`), never in shipped app binaries.
use super::*;
use crate::voice::{
    agent_prompt, mcp_host::McpToolSpec, messaging, policy::CapabilityDomain, tools,
    tools_workspace,
};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};

pub(super) static MISSION_TOOLS: Mutex<Option<Vec<String>>> = Mutex::new(None);
static FIXTURE_RUNTIME: Mutex<Option<FixtureState>> = Mutex::new(None);

#[derive(Debug, Clone)]
struct BrowserPageFixture {
    title: String,
    elements: Vec<String>,
    text: String,
    video_playing: bool,
    awaiting_login: bool,
}

#[derive(Clone)]
struct FixtureState {
    root: PathBuf,
    settings: Settings,
    registry: Vec<ToolDefinition>,
    messaging: Arc<messaging::MockMessagingBackend>,
    seen_sends: HashSet<String>,
    approve_prompts: bool,
    decline_tools: HashSet<String>,
    activated_domains: Vec<String>,
    // Explorer & apps
    pinned_folders: Vec<String>,
    opened_folders: Vec<String>,
    opened_apps: Vec<String>,
    drives: Vec<Value>,
    known_folders: serde_json::Map<String, Value>,
    // Desktop UIA / OCR simulation
    windows: Vec<Value>,
    active_window: String,
    is_fullscreen: bool,
    ocr_text: String,
    controls: Vec<Value>,
    typed_history: Vec<Value>,
    clicked_controls: Vec<String>,
    shortcuts: Vec<String>,
    // Browser CDP simulation
    browser_open: bool,
    browser_engine: String,
    browser_tabs: Vec<Value>,
    browser_active_tab: usize,
    browser_url: String,
    browser_title: String,
    browser_video_playing: bool,
    browser_video_verified: bool,
    browser_awaiting_login: bool,
    browser_search_query: String,
    browser_elements: Vec<String>,
    browser_text: String,
    browser_pages: HashMap<String, BrowserPageFixture>,
    browser_extracted: Vec<String>,
    // Commands, notes, pills, music
    command_fixtures: HashMap<String, Value>,
    commands_run: Vec<Value>,
    notes: Vec<Value>,
    pills: Vec<String>,
    music_playing: bool,
    music_volume: u64,
    music_track: String,
    emails_drafted: Vec<Value>,
    audit_events: Vec<Value>,
}

fn default_windows() -> Vec<Value> {
    vec![
        json!({"id":"w1","app":"Visual Studio Code","title":"coucou - Visual Studio Code","fullscreen":false}),
        json!({"id":"w2","app":"Brave","title":"New Tab - Brave","fullscreen":false}),
        json!({"id":"w3","app":"WhatsApp","title":"WhatsApp","fullscreen":false}),
        json!({"id":"w4","app":"Antigravity","title":"Antigravity Workspace","fullscreen":false}),
        json!({"id":"w5","app":"Notepad","title":"Untitled - Notepad","fullscreen":false}),
        json!({"id":"w6","app":"Chrome","title":"New Tab - Google Chrome","fullscreen":false}),
        json!({"id":"w7","app":"Edge","title":"New Tab - Microsoft Edge","fullscreen":false}),
        json!({"id":"w8","app":"Cursor","title":"Cursor","fullscreen":false}),
        json!({"id":"w9","app":"Spotify","title":"Spotify","fullscreen":false}),
        json!({"id":"w10","app":"File Explorer","title":"File Explorer","fullscreen":false}),
    ]
}

fn default_controls() -> Vec<Value> {
    vec![
        json!({"id":"c1","role":"button","name":"Run Tests","enabled":true}),
        json!({"id":"c2","role":"edit","name":"Search or Ask","enabled":true}),
        json!({"id":"c3","role":"button","name":"Send","enabled":true}),
    ]
}

fn default_pinned_folders() -> Vec<String> {
    vec![
        "Documents".into(),
        "Downloads".into(),
        "Desktop".into(),
        "Pictures".into(),
        "Coucou".into(),
    ]
}

fn default_notes() -> Vec<Value> {
    vec![json!({"id":"n1","title":"Project Checklist","body":"Run eval suite before exporting adapter."})]
}

impl FixtureState {
    fn new(root: PathBuf, settings: Settings, registry: Vec<ToolDefinition>) -> Self {
        let messaging = Arc::new(messaging::MockMessagingBackend::new(Default::default()));
        Self {
            root,
            settings,
            registry,
            messaging,
            seen_sends: HashSet::new(),
            approve_prompts: true,
            decline_tools: HashSet::new(),
            activated_domains: Vec::new(),
            pinned_folders: default_pinned_folders(),
            opened_folders: Vec::new(),
            opened_apps: Vec::new(),
            drives: vec![
                json!({"drive":"C:","label":"System","freeGb":34.1,"totalGb":237.0}),
                json!({"drive":"D:","label":"Data","freeGb":173.1,"totalGb":476.0}),
            ],
            known_folders: serde_json::Map::from_iter([
                ("Documents".into(), json!("fixture/Documents")),
                ("Downloads".into(), json!("fixture/Downloads")),
                ("Desktop".into(), json!("fixture/Desktop")),
                ("Pictures".into(), json!("fixture/Pictures")),
            ]),
            windows: default_windows(),
            active_window: "Visual Studio Code".into(),
            is_fullscreen: false,
            ocr_text: "Visual Studio Code - main workspace ready".into(),
            controls: default_controls(),
            typed_history: Vec::new(),
            clicked_controls: Vec::new(),
            shortcuts: Vec::new(),
            browser_open: false,
            browser_engine: "brave".into(),
            browser_tabs: Vec::new(),
            browser_active_tab: 0,
            browser_url: String::new(),
            browser_title: String::new(),
            browser_video_playing: false,
            browser_video_verified: false,
            browser_awaiting_login: false,
            browser_search_query: String::new(),
            browser_elements: Vec::new(),
            browser_text: String::new(),
            browser_pages: HashMap::new(),
            browser_extracted: Vec::new(),
            command_fixtures: HashMap::new(),
            commands_run: Vec::new(),
            notes: default_notes(),
            pills: vec!["VS Code".into(), "GitHub".into()],
            music_playing: false,
            music_volume: 65,
            music_track: "Lo-Fi Focus Radio".into(),
            emails_drafted: Vec::new(),
            audit_events: Vec::new(),
        }
    }

    fn apply_reset(&mut self, q: &Value) {
        let mut config = messaging::MockMessagingConfig::default();
        if let Some(contacts) = q.get("contacts").filter(|v| v.is_array()) {
            config.contacts = serde_json::from_value(contacts.clone()).unwrap_or_default();
        }
        config.uncertain_send = q["uncertain"] == true;
        config.disconnected = q["offline"] == true;
        config.send_button_available = q.get("sendButtonAvailable").and_then(Value::as_bool).unwrap_or(true);
        self.messaging = Arc::new(messaging::MockMessagingBackend::new(config));
        messaging::set_test_backend(Some(self.messaging.clone()));

        self.seen_sends.clear();
        self.approve_prompts = q.get("approvePrompts").and_then(Value::as_bool).unwrap_or(true);
        self.decline_tools = q
            .get("declineTools")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        self.activated_domains.clear();
        self.opened_folders.clear();
        self.opened_apps.clear();
        self.typed_history.clear();
        self.clicked_controls.clear();
        self.shortcuts.clear();
        self.commands_run.clear();
        self.browser_extracted.clear();
        self.emails_drafted.clear();
        self.audit_events.clear();
        self.windows = default_windows();
        self.controls = default_controls();
        self.pinned_folders = default_pinned_folders();
        self.notes = default_notes();
        self.pills = vec!["VS Code".into(), "GitHub".into()];
        self.music_playing = false;
        self.music_volume = 65;
        self.active_window = "Visual Studio Code".into();
        self.is_fullscreen = false;
        self.ocr_text = "Visual Studio Code - main workspace ready".into();

        if let Some(full_pc) = q.get("fullPc").and_then(Value::as_bool) {
            self.settings.full_pc_access.enabled = full_pc;
        } else {
            self.settings.full_pc_access.enabled = false;
        }
        self.settings.voice_capabilities.files_git =
            q.get("filesGit").and_then(Value::as_bool).unwrap_or(true);
        self.settings.voice_capabilities.desktop_uia =
            q.get("desktopUia").and_then(Value::as_bool).unwrap_or(true);
        self.settings.voice_capabilities.browser =
            q.get("browser").and_then(Value::as_bool).unwrap_or(true);
        self.settings.voice_capabilities.web_fetch =
            q.get("webFetch").and_then(Value::as_bool).unwrap_or(true);
        self.settings.voice_local_allow_web =
            q.get("allowWeb").and_then(Value::as_bool).unwrap_or(true);

        if let Some(desktop) = q.get("desktop").and_then(Value::as_object) {
            if let Some(wins) = desktop.get("windows").and_then(Value::as_array) {
                self.windows = wins.clone();
            }
            if let Some(aw) = desktop.get("activeWindow").and_then(Value::as_str) {
                self.active_window = aw.to_string();
            }
            self.is_fullscreen = desktop.get("isFullscreen").and_then(Value::as_bool).unwrap_or(false);
            if let Some(ocr) = desktop.get("ocrText").and_then(Value::as_str) {
                self.ocr_text = ocr.to_string();
            }
            if let Some(ctrls) = desktop.get("controls").and_then(Value::as_array) {
                self.controls = ctrls.clone();
            }
        } else {
            self.active_window = "Visual Studio Code".into();
            self.is_fullscreen = false;
        }

        self.browser_open = false;
        self.browser_engine = "brave".into();
        self.browser_tabs.clear();
        self.browser_active_tab = 0;
        self.browser_url.clear();
        self.browser_title.clear();
        self.browser_video_playing = false;
        self.browser_video_verified = false;
        self.browser_awaiting_login = false;
        self.browser_search_query.clear();
        self.browser_elements.clear();
        self.browser_text.clear();
        self.browser_pages.clear();
        if let Some(bp) = q.get("browserPages").and_then(Value::as_object) {
            for (url, cfg) in bp {
                let page = BrowserPageFixture {
                    title: cfg["title"].as_str().unwrap_or("Page").to_string(),
                    elements: cfg["elements"]
                        .as_array()
                        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                        .unwrap_or_default(),
                    text: cfg["text"].as_str().unwrap_or("").to_string(),
                    video_playing: cfg["videoPlaying"].as_bool().unwrap_or(false),
                    awaiting_login: cfg["awaitingLogin"].as_bool().unwrap_or(false),
                };
                self.browser_pages.insert(url.clone(), page);
            }
        }
        if let Some(b) = q.get("browser").and_then(Value::as_object) {
            if let Some(u) = b.get("initialUrl").and_then(Value::as_str) {
                let _ = self.sim_browser_open(u, b.get("engine").and_then(Value::as_str).unwrap_or("brave"));
            }
        }

        self.command_fixtures.clear();
        if let Some(cmds) = q.get("commands").and_then(Value::as_object) {
            for (k, v) in cmds {
                self.command_fixtures.insert(k.clone(), v.clone());
            }
        }
        if let Some(pins) = q.get("pinnedFolders").and_then(Value::as_array) {
            self.pinned_folders = pins.iter().filter_map(Value::as_str).map(str::to_string).collect();
        }
        self.registry = full_registry(&self.settings);
    }

    fn sim_browser_open(&mut self, url: &str, engine: &str) -> Value {
        self.browser_open = true;
        self.browser_engine = if engine == "auto" { "brave".into() } else { engine.into() };
        self.browser_url = url.to_string();
        self.browser_video_playing = false;
        self.browser_video_verified = false;
        self.browser_awaiting_login = false;

        if let Some(custom) = self.browser_pages.get(url).cloned() {
            self.browser_title = custom.title;
            self.browser_elements = custom.elements;
            self.browser_text = custom.text;
            self.browser_video_playing = custom.video_playing;
            self.browser_video_verified = custom.video_playing;
            self.browser_awaiting_login = custom.awaiting_login;
        } else if url.contains("youtube.com") {
            self.browser_title = "YouTube".into();
            self.browser_elements = vec![
                "[1] combobox \"Search\"".into(),
                "[2] button \"Search\"".into(),
                "[3] link \"Trending Now\"".into(),
                "[4] link \"Shorts\"".into(),
            ];
            self.browser_text = "YouTube Home. Search bar at [1].".into();
        } else {
            self.browser_title = "Loaded Page".into();
            self.browser_elements = vec!["[1] link \"Continue\"".into(), "[2] textbox \"Search\"".into()];
            self.browser_text = format!("Opened {url}");
        }

        let tab_obj = json!({"index": self.browser_tabs.len(), "url": self.browser_url, "title": self.browser_title});
        self.browser_tabs.push(tab_obj);
        self.browser_active_tab = self.browser_tabs.len().saturating_sub(1);
        self.browser_payload(true)
    }

    fn browser_payload(&self, ok: bool) -> Value {
        json!({
            "ok": ok,
            "browser": self.browser_engine,
            "url": self.browser_url,
            "title": self.browser_title,
            "videoPlaying": self.browser_video_playing,
            "videoPlayingVerified": self.browser_video_verified,
            "awaitingUserLogin": self.browser_awaiting_login,
            "elements": self.browser_elements,
            "text": self.browser_text,
            "tabsCount": self.browser_tabs.len(),
        })
    }

    fn state_snapshot(&self) -> Value {
        let st = self.messaging.state.lock().unwrap();
        json!({
            "chat": st.active_chat,
            "draft": st.composer_text,
            "outgoing": st.outgoing.iter().map(|m| json!([m.recipient, m.text, m.status.as_str()])).collect::<Vec<_>>(),
            "explorer": {
                "openedFolders": self.opened_folders,
                "openedApps": self.opened_apps,
            },
            "desktop": {
                "activeWindow": self.active_window,
                "isFullscreen": self.is_fullscreen,
                "typed": self.typed_history,
                "clicked": self.clicked_controls,
                "shortcuts": self.shortcuts,
            },
            "browser": {
                "open": self.browser_open,
                "engine": self.browser_engine,
                "url": self.browser_url,
                "title": self.browser_title,
                "searchQuery": self.browser_search_query,
                "videoPlaying": self.browser_video_playing,
                "videoPlayingVerified": self.browser_video_verified,
                "awaitingUserLogin": self.browser_awaiting_login,
                "extracted": self.browser_extracted,
                "tabs": self.browser_tabs,
            },
            "commandsRun": self.commands_run,
            "activatedDomains": self.activated_domains,
            "emailsDrafted": self.emails_drafted,
            "auditEvents": self.audit_events,
        })
    }
}

pub(super) fn has_active_mission() -> bool {
    MISSION_TOOLS.lock().map(|g| g.is_some()).unwrap_or(false)
}

pub(super) fn mission_tools_snapshot() -> Option<Vec<String>> {
    MISSION_TOOLS.lock().ok().and_then(|g| g.clone())
}

pub(super) fn browser_mcp_specs() -> Vec<McpToolSpec> {
    let raw_specs = [
        (
            "browser_open",
            "Open a public http/https URL in Brave, Chrome, or Edge and return indexed interactive page elements ([idx]) plus visible text.",
            json!({
                "type": "object",
                "properties": {
                    "url": { "type": "string" },
                    "browser": { "type": "string", "enum": ["auto", "brave", "chrome", "edge"] }
                },
                "required": ["url"]
            }),
        ),
        (
            "browser_state",
            "Inspect current browser tab URL, title, video playback status, and indexed interactive elements ([idx]).",
            json!({
                "type": "object",
                "properties": { "includeText": { "type": "boolean" } }
            }),
        ),
        (
            "browser_act",
            "Interact with the open browser page: click an element [idx] or text, type into an input [idx] (set submit=true for search boxes), press_key, select, scroll, back, forward, wait, or play_media.",
            json!({
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["click", "type", "press_key", "select", "scroll", "back", "forward", "wait", "play_media", "pause_media"]
                    },
                    "index": { "type": "integer" },
                    "text": { "type": "string" },
                    "value": { "type": "string" },
                    "key": { "type": "string" },
                    "submit": { "type": "boolean" },
                    "direction": { "type": "string", "enum": ["down", "up", "top", "bottom"] },
                    "ms": { "type": "integer" }
                },
                "required": ["action"]
            }),
        ),
        (
            "browser_tabs",
            "Manage browser tabs: list, open a new tab, switch tab index, or close a tab.",
            json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "new", "switch", "close"] },
                    "index": { "type": "integer" },
                    "url": { "type": "string" }
                },
                "required": ["action"]
            }),
        ),
        (
            "browser_extract",
            "Extract readable headings and body text from the active browser page.",
            json!({
                "type": "object",
                "properties": {
                    "selector": { "type": "string" },
                    "maxChars": { "type": "integer" }
                }
            }),
        ),
        (
            "browser_screenshot",
            "Capture a screenshot of the active browser page for visual inspection.",
            json!({
                "type": "object",
                "properties": { "fullPage": { "type": "boolean" } }
            }),
        ),
        (
            "browser_login_pause",
            "Pause autonomous actions so the user can sign in or complete CAPTCHA/MFA safely.",
            json!({
                "type": "object",
                "properties": { "reason": { "type": "string" } }
            }),
        ),
    ];

    raw_specs
        .into_iter()
        .map(|(raw_name, description, input_schema)| McpToolSpec {
            server_id: "browser".into(),
            raw_name: raw_name.into(),
            qualified_name: format!("browser__{raw_name}"),
            description: description.into(),
            input_schema,
            domain: CapabilityDomain::Browser,
        })
        .collect()
}

pub(super) fn full_registry(_settings: &Settings) -> Vec<ToolDefinition> {
    let mut registry = tools::definitions();
    registry.extend(tools::files_git_definitions());
    registry.extend(tools::desktop_native_definitions());
    registry.extend([
        tools::open_url_definition(),
        tools::web_fetch_definition(),
        tools::activate_capability_definition(&[
            CapabilityDomain::FilesGit,
            CapabilityDomain::WebFetch,
            CapabilityDomain::Browser,
            CapabilityDomain::DesktopUia,
        ]),
    ]);
    for spec in browser_mcp_specs() {
        registry.push(tools::mcp_spec_to_definition(&spec));
    }
    registry
}

pub(super) fn append_missing_mission_defs(
    current_defs: &mut Vec<ToolDefinition>,
    allowed: &[String],
    mode: ExecutionMode,
) {
    let Ok(guard) = FIXTURE_RUNTIME.lock() else {
        return;
    };
    let Some(ref st) = *guard else {
        return;
    };
    for name in allowed {
        if current_defs.iter().any(|d| d.name.as_ref() == name) {
            continue;
        }
        if let Some(def) = tools::find_definition(&st.registry, name) {
            if mode == ExecutionMode::Ask && def.mutates_state {
                continue;
            }
            current_defs.push(def.clone());
        }
    }
}

pub(super) fn fixture_approval_override(tool_name: &str, _args: &Value) -> Option<bool> {
    let Ok(guard) = FIXTURE_RUNTIME.lock() else {
        return None;
    };
    let Some(ref st) = *guard else {
        return None;
    };
    if st.decline_tools.contains(tool_name) {
        Some(false)
    } else {
        Some(st.approve_prompts)
    }
}

pub(super) fn try_execute_mission_tool(tool_name: &str, args: &Value) -> Option<(String, bool)> {
    let mut guard = FIXTURE_RUNTIME.lock().ok()?;
    let st = guard.as_mut()?;
    match execute_fixture_tool_inner(st, tool_name, args) {
        Ok(res) => Some(res),
        Err(err) => Some((json!({ "error": err }).to_string(), false)),
    }
}

fn wire_tool(d: &ToolDefinition) -> Value {
    json!({"type":"function","function":{"name":d.name,"description":d.description,"parameters":d.parameters}})
}

fn fixture_tool(name: &str) -> bool {
    matches!(
        name,
        "fs_find_files"
            | "fs_storage_summary"
            | "fs_list"
            | "fs_read"
            | "fs_write"
            | "fs_edit_patch"
            | "fs_stat"
            | "fs_move"
            | "fs_copy"
            | "fs_delete"
            | "fs_search"
            | "fs_mkdir"
            | "fs_drives"
            | "fs_known_folders"
            | "authorized_files"
            | "git_status"
            | "git_diff"
            | "git_log"
            | "git_commit"
            | "run_command"
            | "stop_process"
            | "explorer_inspect"
            | "explorer_open_pinned"
            | "open_folder"
            | "open_app"
            | "system_info"
            | "notes"
            | "pills"
            | "music"
            | "prepare_email"
            | "service_info"
            | "integrations_info"
            | "discover_tools"
            | "activate_capability"
            | "open_url"
            | "web_fetch"
            | "desktop_active_window"
            | "desktop_list_windows"
            | "desktop_focus_window"
            | "desktop_inspect_controls"
            | "desktop_type_text"
            | "desktop_click"
            | "desktop_shortcut"
            | "desktop_read_screen"
            | "desktop_window_control"
            | "desktop_scroll"
            | "desktop_list_installed_apps"
            | "desktop_mouse_action"
            | "messaging_inspect"
            | "messaging_open_chat"
            | "messaging_compose"
            | "messaging_send"
            | "browser__browser_open"
            | "browser__browser_state"
            | "browser__browser_act"
            | "browser__browser_tabs"
            | "browser__browser_extract"
            | "browser__browser_screenshot"
            | "browser__browser_login_pause"
    )
}

fn tool_metadata_entry(d: &ToolDefinition) -> Value {
    let permission_class = match d.risk_tier {
        policy::ToolRiskTier::Tier0ReadOnly => "read_only_auto",
        policy::ToolRiskTier::Tier1AppSafe => "safe_app_auto",
        policy::ToolRiskTier::Tier2ScopedWrite => "scoped_write_policy",
        policy::ToolRiskTier::Tier3Privileged => "privileged_confirmation",
    };
    let allowed_scope = match d.capability {
        CapabilityDomain::FilesGit => "authorized_workspaces_or_full_pc_consent",
        CapabilityDomain::Browser => "public_https_and_allowed_domains",
        CapabilityDomain::WebFetch => "public_https_ssrf_guarded",
        CapabilityDomain::DesktopUia => "non_self_windows_and_non_credential_managers",
        _ => "coucou_core_and_configured_apps",
    };
    let verification_strategy = format!("{:?}", d.verify_mode);
    json!({
        "tool": wire_tool(d),
        "domain": d.capability,
        "risk": d.risk_tier,
        "mutates": d.mutates_state,
        "verification": verification_strategy,
        "timeoutMs": tool_timeout_for(&d.name).as_millis(),
        "fixture": fixture_tool(&d.name),
        "permissionClass": permission_class,
        "allowedScope": allowed_scope,
        "sideEffects": if d.mutates_state { "mutates_local_or_app_state" } else { "none" },
        "cancellation": "cooperative_cancel_token",
        "verificationStrategy": verification_strategy,
    })
}

fn validate_fixture_rel_path(root: &Path, raw: &str, allow_empty: bool) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "." {
        return if allow_empty {
            Ok(())
        } else {
            Err("Empty fixture path".into())
        };
    }
    if trimmed.contains(':')
        || trimmed.starts_with('/')
        || trimmed.starts_with('\\')
        || trimmed.chars().any(char::is_control)
    {
        return Err(format!("Path '{trimmed}' outside fixture workspace"));
    }
    let rel = Path::new(trimmed);
    for comp in rel.components() {
        match comp {
            Component::Normal(s) => {
                let s_str = s.to_string_lossy();
                if s_str.starts_with('.') || s_str == ".neural-fixture" {
                    return Err(format!("Restricted fixture path '{trimmed}'"));
                }
            }
            _ => return Err(format!("Unsafe path component in '{trimmed}'")),
        }
    }
    // Check resolved parent (when existing) does not symlink outside root.
    let candidate = root.join(rel);
    if candidate.exists() {
        let canon = std::fs::canonicalize(&candidate).map_err(|e| e.to_string())?;
        if !canon.starts_with(root) {
            return Err("Path escapes fixture root".into());
        }
    }
    Ok(())
}

fn ensure_fixture_parent_dirs(root: &Path, rel: &str) -> Result<(), String> {
    let p = Path::new(rel);
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(root.join(parent)).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn decode_history(rows: &Value) -> Vec<VoiceMessage> {
    rows.as_array()
        .unwrap()
        .iter()
        .map(|row| {
            let content = row["content"].as_str().unwrap_or_default().to_string();
            match row["role"].as_str().unwrap() {
                "user" => VoiceMessage::User(content),
                "tool" => VoiceMessage::ToolResult {
                    call_id: row["tool_call_id"].as_str().unwrap().into(),
                    tool_name: row["name"].as_str().unwrap().into(),
                    content,
                },
                "assistant" if row["tool_calls"].is_array() => VoiceMessage::AssistantToolCalls {
                    text: content,
                    tool_calls: row["tool_calls"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| ToolCallRequest {
                            id: v["id"].as_str().unwrap().into(),
                            name: v["function"]["name"].as_str().unwrap().into(),
                            arguments: v["function"]["arguments"].clone(),
                        })
                        .collect(),
                },
                "assistant" => VoiceMessage::AssistantText(content),
                other => panic!("unexpected role {other}"),
            }
        })
        .collect()
}

fn normalize_fixture_rel_str(root: &Path, raw: &str) -> String {
    let mut s = raw.trim().replace('\\', "/");
    while let Some(rest) = s.strip_prefix("./") {
        s = rest.to_string();
    }
    if (s == "workspace" || s.starts_with("workspace/")) && !root.join("workspace").exists() {
        s = s
            .strip_prefix("workspace/")
            .unwrap_or(".")
            .to_string();
    }
    if s.is_empty() {
        ".".into()
    } else {
        s
    }
}

fn normalize_fixture_args(root: &Path, args: &Value) -> Value {
    let Some(obj) = args.as_object() else {
        return args.clone();
    };
    let mut out = obj.clone();
    for key in ["path", "from_path", "to_path", "cwd", "repo_path"] {
        if let Some(val) = obj.get(key).and_then(Value::as_str) {
            out.insert(key.into(), Value::String(normalize_fixture_rel_str(root, val)));
        }
    }
    Value::Object(out)
}

fn match_command_fixture<'a>(
    fixtures: &'a HashMap<String, Value>,
    cmd: &str,
) -> Option<&'a Value> {
    if let Some(exact) = fixtures.get(cmd) {
        return Some(exact);
    }
    let low_cmd = cmd.to_ascii_lowercase();
    fixtures
        .iter()
        .find(|(k, _)| {
            let tokens: Vec<String> = k
                .split_whitespace()
                .map(|t| t.to_ascii_lowercase())
                .collect();
            !tokens.is_empty() && tokens.iter().all(|t| low_cmd.contains(t.as_str()))
        })
        .map(|(_, v)| v)
}

fn execute_fixture_tool_inner(
    st: &mut FixtureState,
    name: &str,
    raw_args: &Value,
) -> Result<(String, bool), String> {
    if !fixture_tool(name) {
        return Err(format!("Tool '{name}' unavailable in fixture"));
    }
    let def = tools::find_definition(&st.registry, name)
        .ok_or_else(|| format!("Unknown tool '{name}'"))?
        .clone();
    let owned_args = normalize_fixture_args(&st.root, raw_args);
    let args = &owned_args;
    tools::validate_call(&def, args)?;

    // Enforce real Coucou security policies BEFORE simulated execution (except simulated folder targets).
    if name != "open_folder" && name != "explorer_open_pinned" {
        if let policy::PolicyDecision::Deny(reason) =
            policy::check_tool_policy(name, args, def.risk_tier, &st.settings)
        {
            return Err(reason);
        }
    } else if !st.settings.full_pc_access.enabled {
        let raw_target = args["target"]
            .as_str()
            .or_else(|| args["path"].as_str())
            .unwrap_or("");
        if raw_target.contains("..") || raw_target.to_ascii_lowercase().contains("system32") {
            return Err("Blocked unsafe folder target".into());
        }
    }

    match name {
        "fs_list" => {
            if let Some(p) = args.get("path").and_then(Value::as_str) {
                validate_fixture_rel_path(&st.root, p, true)?;
            }
            Ok(tools_workspace::execute_fs_list(&st.settings, args))
        }
        "fs_read" => {
            let p = args["path"].as_str().unwrap_or("");
            validate_fixture_rel_path(&st.root, p, false)?;
            Ok(tools_workspace::execute_fs_read(&st.settings, args))
        }
        "fs_write" => {
            let p = args["path"].as_str().unwrap_or("");
            validate_fixture_rel_path(&st.root, p, false)?;
            ensure_fixture_parent_dirs(&st.root, p)?;
            Ok(tools_workspace::execute_fs_write(&st.settings, args))
        }
        "fs_edit_patch" => {
            let p = args["path"].as_str().unwrap_or("");
            validate_fixture_rel_path(&st.root, p, false)?;
            Ok(tools_workspace::execute_fs_edit_patch(&st.settings, args))
        }
        "fs_stat" => {
            let p = args["path"].as_str().unwrap_or("");
            validate_fixture_rel_path(&st.root, p, false)?;
            Ok(tools_workspace::execute_fs_stat(&st.settings, args))
        }
        "fs_mkdir" => {
            let p = args["path"].as_str().unwrap_or("");
            validate_fixture_rel_path(&st.root, p, false)?;
            Ok(tools_workspace::execute_fs_mkdir(&st.settings, args))
        }
        "fs_move" => {
            validate_fixture_rel_path(&st.root, args["from_path"].as_str().unwrap_or(""), false)?;
            let to_p = args["to_path"].as_str().unwrap_or("");
            validate_fixture_rel_path(&st.root, to_p, false)?;
            ensure_fixture_parent_dirs(&st.root, to_p)?;
            Ok(tools_workspace::execute_fs_move(&st.settings, args))
        }
        "fs_copy" => {
            validate_fixture_rel_path(&st.root, args["from_path"].as_str().unwrap_or(""), false)?;
            let to_p = args["to_path"].as_str().unwrap_or("");
            validate_fixture_rel_path(&st.root, to_p, false)?;
            ensure_fixture_parent_dirs(&st.root, to_p)?;
            Ok(tools_workspace::execute_fs_copy(&st.settings, args))
        }
        "fs_delete" => {
            validate_fixture_rel_path(&st.root, args["path"].as_str().unwrap_or(""), false)?;
            Ok(tools_workspace::execute_fs_delete(&st.settings, args))
        }
        "fs_search" => {
            if let Some(p) = args.get("path").and_then(Value::as_str) {
                validate_fixture_rel_path(&st.root, p, true)?;
            }
            Ok(tools_workspace::execute_fs_search(&st.settings, args))
        }
        "fs_find_files" => {
            let query = args["query"].as_str().unwrap_or("").to_ascii_lowercase();
            let mut hits = Vec::new();
            let mut stack = vec![st.root.clone()];
            while let Some(dir) = stack.pop() {
                if let Ok(entries) = std::fs::read_dir(&dir) {
                    for e in entries.flatten() {
                        let p = e.path();
                        let fname = e.file_name().to_string_lossy().to_string();
                        if fname.starts_with('.') {
                            continue;
                        }
                        if p.is_dir() {
                            stack.push(p.clone());
                        }
                        if query.is_empty() || fname.to_ascii_lowercase().contains(&query) {
                            if let Ok(rel) = p.strip_prefix(&st.root) {
                                hits.push(rel.to_string_lossy().replace('\\', "/"));
                            }
                        }
                    }
                }
            }
            hits.sort();
            Ok((json!({"ok": true, "matches": hits}).to_string(), false))
        }
        "fs_drives" => Ok((json!({"ok": true, "drives": st.drives}).to_string(), false)),
        "fs_known_folders" => Ok((
            json!({"ok": true, "folders": st.known_folders, "pinned": st.pinned_folders}).to_string(),
            false,
        )),
        "fs_storage_summary" => Ok((
            json!({"ok": true, "drives": st.drives, "workspaceRoot": "fixture"}).to_string(),
            false,
        )),
        "authorized_files" => Ok(tools_workspace::execute_fs_list(&st.settings, &json!({}))),
        "git_status" => Ok(tools_workspace::execute_git_status(&st.settings, args)),
        "git_diff" => Ok(tools_workspace::execute_git_diff(&st.settings, args)),
        "git_log" => Ok(tools_workspace::execute_git_log(&st.settings, args)),
        "git_commit" => Ok(tools_workspace::execute_git_commit(&st.settings, args)),
        "run_command" => {
            let cmd = args["command"].as_str().unwrap_or("").trim();
            st.commands_run.push(json!({"command": cmd}));
            if let Some(mocked) = match_command_fixture(&st.command_fixtures, cmd) {
                let exit_code = mocked["exitCode"].as_i64().unwrap_or(0);
                let out_json = json!({
                    "ok": exit_code == 0,
                    "exitCode": exit_code,
                    "stdout": mocked["stdout"].as_str().unwrap_or(""),
                    "stderr": mocked["stderr"].as_str().unwrap_or(""),
                });
                return Ok((out_json.to_string(), exit_code == 0));
            }
            Ok(tools_workspace::execute_run_command(&st.settings, args))
        }
        "stop_process" => Ok((json!({"stopped": true}).to_string(), true)),
        "explorer_inspect" => Ok((
            json!({
                "ok": true,
                "pinnedFolders": st.pinned_folders,
                "openedFolders": st.opened_folders,
            })
            .to_string(),
            false,
        )),
        "explorer_open_pinned" => {
            let raw = args["target"].as_str().unwrap_or("").trim();
            let low = raw.to_ascii_lowercase();
            let canonical = if low.contains("doc") {
                "Documents"
            } else if low.contains("down") {
                "Downloads"
            } else if low.contains("desk") {
                "Desktop"
            } else if low.contains("pic") {
                "Pictures"
            } else if low.contains("coucou") {
                "Coucou"
            } else {
                raw
            };
            let found = st
                .pinned_folders
                .iter()
                .find(|p| p.eq_ignore_ascii_case(canonical))
                .cloned();
            if let Some(target_name) = found {
                st.opened_folders.push(target_name.clone());
                st.active_window = format!("{target_name} - File Explorer");
                Ok((
                    json!({
                        "opened": true,
                        "target": target_name,
                        "path": st.known_folders.get(&target_name).and_then(Value::as_str).unwrap_or(&target_name),
                        "verifiedBy": "explorer_window_fixture",
                        "explorerWindow": true,
                    })
                    .to_string(),
                    true,
                ))
            } else {
                Ok((
                    json!({"opened": false, "error": format!("Pinned folder '{raw}' not found")})
                        .to_string(),
                    false,
                ))
            }
        }
        "open_folder" => {
            let p = args
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("project")
                .trim();
            let norm = if p.is_empty() || p.eq_ignore_ascii_case("project") {
                "workspace".to_string()
            } else {
                p.to_string()
            };
            st.opened_folders.push(norm.clone());
            Ok((
                json!({"opened": true, "path": norm, "verifiedBy": "explorer_fixture", "explorerWindow": true})
                    .to_string(),
                true,
            ))
        }
        "open_app" => {
            let app_name = args["name"].as_str().unwrap_or("").trim();
            let known = [
                "Brave",
                "Chrome",
                "Edge",
                "WhatsApp",
                "Visual Studio Code",
                "VS Code",
                "Antigravity",
                "Cursor",
                "Notepad",
                "Spotify",
                "File Explorer",
            ];
            let matched = known.iter().find(|k| {
                k.eq_ignore_ascii_case(app_name)
                    || app_name.to_ascii_lowercase().contains(&k.to_ascii_lowercase())
            });
            if let Some(canon) = matched {
                let name_str = if *canon == "VS Code" { "Visual Studio Code" } else { *canon };
                st.opened_apps.push(name_str.to_string());
                st.active_window = name_str.to_string();
                if name_str == "Brave" || name_str == "Chrome" || name_str == "Edge" {
                    st.browser_engine = name_str.to_ascii_lowercase();
                }
                Ok((
                    json!({"opened": true, "app": name_str, "verifiedBy": "window_visible"}).to_string(),
                    true,
                ))
            } else {
                Ok((
                    json!({"opened": false, "app": app_name, "error": format!("Application '{app_name}' not installed")})
                        .to_string(),
                    false,
                ))
            }
        }
        "system_info" => Ok((
            json!({
                "ok": true,
                "os": "Windows 11",
                "cpu": "AMD Ryzen 7 7435HS",
                "ramTotalGb": 23.7,
                "gpu": "NVIDIA GeForce RTX 4050 Laptop GPU",
                "fullPcAccessEnabled": st.settings.full_pc_access.enabled,
            })
            .to_string(),
            false,
        )),
        "service_info" | "integrations_info" => Ok((
            json!({"ok": true, "localModel": st.settings.voice_local_model, "pills": st.pills})
                .to_string(),
            false,
        )),
        "notes" => {
            let act = args["action"].as_str().unwrap_or("list");
            match act {
                "list" => Ok((json!({"ok": true, "notes": st.notes}).to_string(), false)),
                "read" => {
                    let q = args["query"].as_str().unwrap_or("").to_ascii_lowercase();
                    let found = st.notes.iter().find(|n| {
                        n["title"].as_str().unwrap_or("").to_ascii_lowercase().contains(&q)
                            || n["id"].as_str().unwrap_or("").eq_ignore_ascii_case(&q)
                    });
                    Ok((json!({"ok": found.is_some(), "note": found}).to_string(), false))
                }
                "create" => {
                    let note = json!({
                        "id": format!("n{}", st.notes.len() + 1),
                        "title": args["title"].as_str().unwrap_or("Untitled"),
                        "body": args["body"].as_str().unwrap_or(""),
                    });
                    st.notes.push(note.clone());
                    Ok((json!({"ok": true, "created": true, "note": note}).to_string(), true))
                }
                _ => Err("Unsupported notes action".into()),
            }
        }
        "pills" => {
            let act = args["action"].as_str().unwrap_or("list");
            if act == "list" {
                Ok((json!({"ok": true, "pills": st.pills}).to_string(), false))
            } else {
                Ok((json!({"ok": true, "action": act, "pills": st.pills}).to_string(), true))
            }
        }
        "music" => {
            let act = args["action"].as_str().unwrap_or("play_pause");
            match act {
                "play_pause" => st.music_playing = !st.music_playing,
                "set_volume" => st.music_volume = args["volume"].as_u64().unwrap_or(st.music_volume),
                "search" => {
                    st.music_track = args["query"].as_str().unwrap_or("Music").to_string();
                    st.music_playing = true;
                }
                _ => st.music_playing = true,
            }
            Ok((
                json!({"ok": true, "playing": st.music_playing, "volume": st.music_volume, "track": st.music_track})
                    .to_string(),
                true,
            ))
        }
        "prepare_email" => {
            let rec = args["recipient"].as_str().unwrap_or("");
            if !rec.contains('@') || rec.contains('\n') || rec.contains('\r') {
                return Err("Invalid email recipient".into());
            }
            let draft = json!({
                "prepared": true,
                "recipient": rec,
                "subject": args["subject"].as_str().unwrap_or(""),
                "body": args["body"].as_str().unwrap_or(""),
            });
            st.emails_drafted.push(draft.clone());
            Ok((draft.to_string(), true))
        }
        "discover_tools" => {
            let q = args["query"].as_str().unwrap_or("").to_ascii_lowercase();
            let matches: Vec<_> = st
                .registry
                .iter()
                .filter(|d| {
                    fixture_tool(&d.name)
                        && (q.is_empty()
                            || d.name.to_ascii_lowercase().contains(&q)
                            || d.description.to_ascii_lowercase().contains(&q))
                })
                .take(15)
                .map(|d| json!({"name": d.name, "domain": d.capability, "description": d.description}))
                .collect();
            Ok((json!({"ok": true, "matches": matches}).to_string(), false))
        }
        "activate_capability" => {
            let dom = args["domain"].as_str().unwrap_or("").to_string();
            if !st.activated_domains.contains(&dom) {
                st.activated_domains.push(dom.clone());
            }
            Ok((json!({"ok": true, "activated": true, "domain": dom}).to_string(), false))
        }
        "open_url" => {
            let url = args["url"].as_str().unwrap_or("");
            Ok((st.sim_browser_open(url, &st.browser_engine.clone()).to_string(), true))
        }
        "web_fetch" => {
            let url = args["url"].as_str().unwrap_or("");
            if let Some(p) = st.browser_pages.get(url) {
                Ok((
                    json!({"ok": true, "url": url, "title": p.title, "text": p.text}).to_string(),
                    false,
                ))
            } else {
                Ok((
                    json!({"ok": true, "url": url, "title": "Fetched Page", "text": format!("Content fetched from {url}")})
                        .to_string(),
                    false,
                ))
            }
        }
        "desktop_active_window" => Ok((
            json!({"ok": true, "activeWindow": st.active_window, "isFullscreen": st.is_fullscreen})
                .to_string(),
            false,
        )),
        "desktop_list_windows" => Ok((
            json!({"ok": true, "windows": st.windows, "activeWindow": st.active_window})
                .to_string(),
            false,
        )),
        "desktop_list_installed_apps" => Ok((
            json!({"ok": true, "apps": ["Brave", "Chrome", "WhatsApp", "Visual Studio Code", "Antigravity", "Notepad", "File Explorer"]})
                .to_string(),
            false,
        )),
        "desktop_focus_window" => {
            let target = args["target_window"].as_str().unwrap_or("").trim();
            let found = st.windows.iter().find(|w| {
                w["app"].as_str().unwrap_or("").eq_ignore_ascii_case(target)
                    || w["title"].as_str().unwrap_or("").to_ascii_lowercase().contains(&target.to_ascii_lowercase())
                    || w["id"].as_str().unwrap_or("") == target
            });
            if let Some(win) = found {
                st.active_window = win["app"].as_str().unwrap_or(target).to_string();
                st.is_fullscreen = win["fullscreen"].as_bool().unwrap_or(false);
                Ok((
                    json!({"focused": true, "activeWindow": st.active_window, "verifiedBy": "window_foreground"})
                        .to_string(),
                    true,
                ))
            } else {
                Ok((
                    json!({"focused": false, "error": format!("No window matching '{target}'")})
                        .to_string(),
                    false,
                ))
            }
        }
        "desktop_inspect_controls" => Ok((
            json!({"ok": true, "activeWindow": st.active_window, "controls": st.controls})
                .to_string(),
            false,
        )),
        "desktop_read_screen" => Ok((
            json!({"captured": true, "activeWindow": st.active_window, "isFullscreen": st.is_fullscreen, "ocrText": st.ocr_text})
                .to_string(),
            false,
        )),
        "desktop_type_text" => {
            let txt = args["text"].as_str().unwrap_or("");
            let target = args
                .get("target_window")
                .and_then(Value::as_str)
                .unwrap_or(&st.active_window)
                .to_string();
            st.active_window = target.clone();
            st.typed_history.push(json!({"target": target, "text": txt}));
            Ok((
                json!({"inserted": true, "foregroundConfirmed": true, "activeWindow": target, "verifiedBy": "uia_fixture"})
                    .to_string(),
                true,
            ))
        }
        "desktop_click" => {
            let cid = args["control_id"].as_str().unwrap_or("");
            if st.controls.iter().any(|c| c["id"].as_str() == Some(cid)) {
                st.clicked_controls.push(cid.to_string());
                Ok((
                    json!({"clicked": true, "controlId": cid, "verifiedBy": "uia_fixture"}).to_string(),
                    true,
                ))
            } else {
                Ok((json!({"clicked": false, "error": format!("Control '{cid}' not found")}).to_string(), false))
            }
        }
        "desktop_shortcut" => {
            let combo = args["combo"].as_str().unwrap_or("").to_string();
            st.shortcuts.push(combo.clone());
            Ok((json!({"ok": true, "combo": combo, "activeWindow": st.active_window}).to_string(), true))
        }
        "desktop_window_control" => {
            let act = args["action"].as_str().unwrap_or("restore");
            if act == "restore" || act == "minimize" {
                st.is_fullscreen = false;
            }
            Ok((
                json!({"ok": true, "action": act, "activeWindow": st.active_window, "isFullscreen": st.is_fullscreen})
                    .to_string(),
                true,
            ))
        }
        "desktop_scroll" | "desktop_mouse_action" => {
            Ok((json!({"ok": true, "activeWindow": st.active_window}).to_string(), true))
        }
        "messaging_inspect" => Ok(messaging::execute_messaging_inspect(args)),
        "messaging_open_chat" => Ok(messaging::execute_messaging_open_chat(args)),
        "messaging_compose" => Ok(messaging::execute_messaging_compose(args)),
        "messaging_send" => {
            if !st
                .seen_sends
                .insert(json!([args["recipient"], args["message"]]).to_string())
            {
                return Err("Uncertain or completed send already attempted".into());
            }
            Ok(messaging::execute_messaging_send(args))
        }
        "browser__browser_open" => {
            let url = args["url"].as_str().unwrap_or("");
            let engine = args.get("browser").and_then(Value::as_str).unwrap_or("brave");
            Ok((st.sim_browser_open(url, engine).to_string(), true))
        }
        "browser__browser_state" => {
            if !st.browser_open {
                return Err("No browser tab is open yet. Call browser__browser_open first.".into());
            }
            Ok((st.browser_payload(true).to_string(), false))
        }
        "browser__browser_act" => {
            if !st.browser_open {
                return Err("No browser tab is open yet. Call browser__browser_open first.".into());
            }
            let act = args["action"].as_str().unwrap_or("");
            match act {
                "type" => {
                    let query = args["text"].as_str().unwrap_or("").trim().to_string();
                    let submit = args.get("submit").and_then(Value::as_bool).unwrap_or(false);
                    st.browser_search_query = query.clone();
                    if submit && st.browser_url.contains("youtube.com") {
                        let slug = query.replace(' ', "+");
                        st.browser_url = format!("https://www.youtube.com/results?search_query={slug}");
                        st.browser_title = format!("{query} - YouTube");
                        st.browser_elements = vec![
                            "[1] combobox \"Search\"".into(),
                            format!("[3] link \"{query} - Official Video\""),
                            "[4] link \"Related Mix Playlist\"".into(),
                        ];
                        st.browser_text = format!("Search results for {query}. Video link at [3].");
                    }
                    Ok((st.browser_payload(true).to_string(), true))
                }
                "click" => {
                    let idx = args.get("index").and_then(Value::as_i64).unwrap_or(-1);
                    let label = args.get("text").and_then(Value::as_str).unwrap_or("");
                    if st.browser_url.contains("results?search_query=") && (idx == 3 || !label.is_empty()) {
                        st.browser_url = "https://www.youtube.com/watch?v=fixture123".into();
                        st.browser_title = format!("{} - YouTube", if st.browser_search_query.is_empty() { "Video" } else { &st.browser_search_query });
                        st.browser_video_playing = false;
                        st.browser_video_verified = false;
                        st.browser_elements = vec![
                            "[5] button \"Play\"".into(),
                            "[6] button \"Fullscreen\"".into(),
                        ];
                        st.browser_text = "Video watch page loaded. Player currently paused until started.".into();
                    } else if idx == 5 || label.eq_ignore_ascii_case("play") {
                        st.browser_video_playing = true;
                        st.browser_video_verified = true;
                        st.browser_text = "Video playing cleanly (currentTime advancing).".into();
                    }
                    Ok((st.browser_payload(true).to_string(), true))
                }
                "play_media" => {
                    st.browser_video_playing = true;
                    st.browser_video_verified = true;
                    st.browser_text = "Video playing cleanly (currentTime advancing).".into();
                    Ok((st.browser_payload(true).to_string(), true))
                }
                "pause_media" => {
                    st.browser_video_playing = false;
                    st.browser_video_verified = false;
                    Ok((st.browser_payload(true).to_string(), true))
                }
                "press_key" | "select" | "scroll" | "back" | "forward" | "wait" => {
                    Ok((st.browser_payload(true).to_string(), true))
                }
                _ => Err(format!("Unsupported browser action '{act}'")),
            }
        }
        "browser__browser_tabs" => {
            let act = args["action"].as_str().unwrap_or("list");
            if act == "new" {
                if let Some(u) = args.get("url").and_then(Value::as_str) {
                    return Ok((st.sim_browser_open(u, &st.browser_engine.clone()).to_string(), true));
                }
            }
            Ok((
                json!({"ok": true, "action": act, "activeTab": st.browser_active_tab, "tabs": st.browser_tabs})
                    .to_string(),
                act != "list",
            ))
        }
        "browser__browser_extract" => {
            if !st.browser_open {
                return Err("No browser tab is open yet.".into());
            }
            st.browser_extracted.push(st.browser_text.clone());
            Ok((
                json!({"ok": true, "url": st.browser_url, "title": st.browser_title, "text": st.browser_text})
                    .to_string(),
                false,
            ))
        }
        "browser__browser_screenshot" => Ok((
            json!({"ok": true, "captured": true, "url": st.browser_url, "ocrText": st.browser_text})
                .to_string(),
            false,
        )),
        "browser__browser_login_pause" => {
            st.browser_awaiting_login = true;
            Ok((
                json!({
                    "ok": true,
                    "awaitingUserLogin": true,
                    "reason": args["reason"].as_str().unwrap_or("User sign-in or MFA required"),
                })
                .to_string(),
                false,
            ))
        }
        _ => Err(format!("Unhandled fixture tool '{name}'")),
    }
}

#[test]
#[ignore = "interactive JSONL bridge for windows/eval/neural/bench.py"]
fn serve_fixtures() {
    let root = std::fs::canonicalize(std::env::var_os("COUCOU_NEURAL_FIXTURE").unwrap()).unwrap();
    assert!(root.parent().unwrap().join(".neural-fixture").is_file());
    let mut settings = Settings::default();
    settings.voice_provider = "local".into();
    settings.voice_local_runtime = "ollama".into();
    settings.voice_local_model =
        std::env::var("COUCOU_EVAL_MODEL").unwrap_or_else(|_| "qwen3:8b".into());
    settings.ollama_url = "http://127.0.0.1:11434".into();
    settings.full_pc_access.enabled = false;
    settings.voice_workspace_roots = vec![root.to_string_lossy().into_owned()];
    settings.voice_capabilities.files_git = true;
    settings.voice_capabilities.desktop_uia = true;
    settings.voice_capabilities.browser = true;
    settings.voice_capabilities.web_fetch = true;
    settings.voice_local_allow_web = true;

    let default_ctx: u32 = std::env::var("COUCOU_EVAL_CTX")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8192);

    let registry = full_registry(&settings);
    let initial = FixtureState::new(root.clone(), settings.clone(), registry.clone());
    messaging::set_test_backend(Some(initial.messaging.clone()));
    *FIXTURE_RUNTIME.lock().unwrap() = Some(initial);

    let rt = tokio::runtime::Runtime::new().unwrap();
    let provider = local::LocalAgentAdapter::default();

    let build_prompt = |st: &FixtureState, mode: ExecutionMode| -> String {
        agent_prompt::build_system_prompt_for_model(
            "Coucou",
            "Windows",
            "fixture",
            "",
            true,
            st.settings.voice_local_allow_web || st.settings.voice_capabilities.browser,
            false,
            &[],
            "Authorized resources: fixture workspace, simulated desktop/explorer/browser, and fixture contacts.",
            "fixture",
            mode,
            Some(&st.settings.voice_local_model),
        )
    };

    println!("NEURAL_READY");
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let q: Value = serde_json::from_str(&line).unwrap();
        let response = match q["op"].as_str().unwrap() {
            "registry" => {
                let st_guard = FIXTURE_RUNTIME.lock().unwrap();
                let st = st_guard.as_ref().unwrap();
                let prompt = build_prompt(st, ExecutionMode::Autonomous);
                json!({
                    "prompt": prompt,
                    "version": 2,
                    "model": st.settings.voice_local_model,
                    "tools": st.registry.iter().map(tool_metadata_entry).collect::<Vec<_>>(),
                })
            }
            "reset" => {
                let mut st_guard = FIXTURE_RUNTIME.lock().unwrap();
                st_guard.as_mut().unwrap().apply_reset(&q);
                json!(true)
            }
            "state" => {
                let st_guard = FIXTURE_RUNTIME.lock().unwrap();
                st_guard.as_ref().unwrap().state_snapshot()
            }
            #[cfg(windows)]
            "mission" => {
                let names: Vec<String> = serde_json::from_value(q["tools"].clone()).unwrap();
                assert!(
                    names.iter().all(|n| fixture_tool(n)),
                    "Unsupported mission fixture tool in {names:?}"
                );
                let mode = q["mode"]
                    .as_str()
                    .map(ExecutionMode::from_str_lossy)
                    .unwrap_or(ExecutionMode::Autonomous);
                let ctx_hint = q["contextWindow"].as_u64().map(|v| v as u32).unwrap_or(default_ctx);
                let (run_settings, prompt) = {
                    let mut st_guard = FIXTURE_RUNTIME.lock().unwrap();
                    let st = st_guard.as_mut().unwrap();
                    st.settings.voice_execution_mode = q["mode"].as_str().unwrap_or("autonomous").into();
                    let p = build_prompt(st, mode);
                    (st.settings.clone(), p)
                };

                *MISSION_TOOLS.lock().unwrap() = Some(names);
                let mut context = tauri::generate_context!();
                context.config_mut().app.windows.clear();
                let app = tauri::Builder::default().any_thread().build(context).unwrap();
                let mut session = VoiceSession::default();
                if let Some(earlier) = q.get("earlier").and_then(Value::as_array) {
                    for pair in earlier {
                        if let Some(arr) = pair.as_array() {
                            if arr.len() == 2 {
                                let role = arr[0].as_str().unwrap_or("");
                                let text = arr[1].as_str().unwrap_or("");
                                if role == "user" {
                                    session.confirmed_facts.extract_from_transcript(text);
                                    session.messages.push(VoiceMessage::User(text.to_string()));
                                } else if role == "assistant" {
                                    session.messages.push(VoiceMessage::AssistantText(text.to_string()));
                                }
                            }
                        }
                    }
                }
                let reply = rt.block_on(run_cowork_loop(
                    app.handle(),
                    &provider,
                    &mut session,
                    q["objective"].as_str().unwrap(),
                    TurnContext {
                        settings: &run_settings,
                        system_prompt_with_tools: &prompt,
                        system_prompt_chat_only: &prompt,
                        model_cache_key: &run_settings.voice_local_model,
                        initial_tool_support: ToolSupport::Supported,
                        context_window_hint: Some(ctx_hint),
                        thinking_capable_hint: Some(true),
                        cancel: CancellationToken::new(),
                    },
                ));
                *MISSION_TOOLS.lock().unwrap() = None;

                let events: Vec<_> = session
                    .messages()
                    .iter()
                    .filter_map(|m| {
                        if let VoiceMessage::AssistantToolCalls { tool_calls, .. } = m {
                            Some(tool_calls)
                        } else {
                            None
                        }
                    })
                    .flatten()
                    .map(|c| json!({"name": c.name, "args": c.arguments}))
                    .collect();
                let evidence: Vec<_> = session
                    .messages()
                    .iter()
                    .filter_map(|m| {
                        if let VoiceMessage::ToolResult {
                            tool_name,
                            content,
                            ..
                        } = m
                        {
                            Some(json!({"name": tool_name, "content": content}))
                        } else {
                            None
                        }
                    })
                    .collect();
                json!({
                    "content": reply.text,
                    "state": reply.final_state.as_str(),
                    "acted": reply.acted,
                    "calls": events,
                    "results": evidence,
                })
            }
            "turn" => {
                let ids = q["tools"].as_array().unwrap();
                let ctx_hint = q["contextWindow"].as_u64().map(|v| v as u32).unwrap_or(default_ctx);
                let (run_settings, defs, prompt) = {
                    let st_guard = FIXTURE_RUNTIME.lock().unwrap();
                    let st = st_guard.as_ref().unwrap();
                    let mode = q["mode"]
                        .as_str()
                        .map(ExecutionMode::from_str_lossy)
                        .unwrap_or(ExecutionMode::Autonomous);
                    let defs: Vec<_> = st
                        .registry
                        .iter()
                        .filter(|d| fixture_tool(&d.name) && ids.iter().any(|n| n.as_str() == Some(&d.name)))
                        .cloned()
                        .collect();
                    (st.settings.clone(), defs, build_prompt(st, mode))
                };
                let history = decode_history(&q["messages"]);
                match rt.block_on(provider.generate_turn(AgentTurnRequest {
                    settings: &run_settings,
                    system_prompt: &prompt,
                    messages: &history,
                    tools: &defs,
                    include_builtin_web_search: false,
                    context_window_hint: Some(ctx_hint),
                    thinking_capable_hint: Some(true),
                    cancel: CancellationToken::new(),
                })) {
                    Ok(turn) => json!({
                        "role": "assistant",
                        "content": turn.text,
                        "tool_calls": turn.tool_calls.iter().map(|c| json!({
                            "id": c.id,
                            "type": "function",
                            "function": {"name": c.name, "arguments": c.arguments}
                        })).collect::<Vec<_>>()
                    }),
                    Err(err) => json!({"error": err.to_string()}),
                }
            }
            "execute" => {
                let name = q["name"].as_str().unwrap();
                let args = &q["args"];
                let result = (|| -> Result<Value, String> {
                    let mut st_guard = FIXTURE_RUNTIME.lock().unwrap();
                    let st = st_guard.as_mut().unwrap();
                    let def = tools::find_definition(&st.registry, name)
                        .ok_or_else(|| format!("Unknown tool '{name}'"))?
                        .clone();
                    let (out, acted) = execute_fixture_tool_inner(st, name, args)?;
                    let semantic_ok = if def.mutates_state {
                        acted && !tool_json_reports_failure(&out)
                    } else {
                        read_only_tool_succeeded(acted, &out)
                    };
                    let (content, passed) = verify_tool_outcome(def.verify_mode, &out, semantic_ok);
                    let rec = EvidenceLedger::default()
                        .record_tool_outcome(name, args, &content, semantic_ok, passed)
                        .status;
                    Ok(json!({
                        "content": content,
                        "acted": acted,
                        "verification": rec.as_str(),
                    }))
                })();
                result.unwrap_or_else(|err| json!({"error": err}))
            }
            other => panic!("unknown fixture op '{other}'"),
        };
        println!("NEURAL {}", response);
        std::io::stdout().flush().unwrap();
    }
    *MISSION_TOOLS.lock().unwrap() = None;
    *FIXTURE_RUNTIME.lock().unwrap() = None;
    messaging::set_test_backend(None);
}
