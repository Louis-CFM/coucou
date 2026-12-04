// Preferences, stored as plain JSON in settings.json under platform::config_dir().
// No secret ever lands here — API keys live in the OS keychain (see secrets.rs).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError, RwLock};

/// A field the file lacks takes its value from `Default`, so a settings.json
/// written by an older build still loads, whatever has been added since.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub sound_enabled: bool,
    pub sound_volume: f64,
    pub auto_close_interval: f64,
    /// Hovering the island opens it all the way, and it folds again shortly
    /// after the pointer leaves (the Mac's "Open on hover"). Off by default.
    pub open_on_hover: bool,
    pub alerts_from_all_pills: bool,
    pub absence_interval: f64,
    pub active_integrations: Vec<String>,
    /// The always-on workspace pill (src/core/pills.ts checks it is one).
    pub main_pill: String,
    /// "primary" = the main display, "cursor" = whichever display the mouse is on.
    pub screen: String,
    pub autostart: bool,
    pub hooks_installed: bool,
    /// Claude model used by the chat. Changeable in the settings window.
    pub model: String,
    /// Show the Claude plan pill (5 h and weekly limits) in the island's header.
    /// Off until the user turns it on, so the header stays as it shipped.
    pub show_plan_in_notch: bool,
    /// Show the Claude plan percentage in the compact island next to the agent dots.
    pub show_plan_in_compact_island: bool,
    /// Coucou's status line relay is the one in Claude Code's settings.json.
    /// Like `hooks_installed`, the real state wins at launch over what was stored.
    pub plan_relay_installed: bool,
    /// Show the Codex plan pill (5 h / weekly limits from `codex app-server`).
    /// Off by default; nothing is installed for it.
    pub show_codex_plan_in_notch: bool,
    /// Who the chat talks to: "anthropic", a cloud provider of
    /// openai_compat.rs ("openai", "google", "openrouter"), or a model server
    /// of local_chat.rs ("ollama", "lmstudio", "custom"). Picked in the chat view.
    pub chat_provider: String,
    /// The model picked for each provider other than Anthropic (whose model is
    /// `model`), by provider id.
    pub chat_models: BTreeMap<String, String>,
    /// Settings → Chat → Your AI subscriptions: the switch of each provider
    /// that can answer through its own terminal tool (cli_relay.rs). A
    /// provider not in it was never switched: see cli_relay::uses_subscription.
    pub chat_subscriptions: BTreeMap<String, bool>,
    /// Addresses of the model servers once connected; empty means not connected.
    pub ollama_url: String,
    pub lmstudio_url: String,
    /// Any other OpenAI-compatible server; its key, if any, is in the keychain.
    pub custom_url: String,
    /// Global shortcuts the user changed, by action id; the others keep their
    /// default (see shortcuts.rs).
    pub shortcuts: crate::shortcuts::Bindings,
    /// Mochi's outfit, picked in the wardrobe: "auto" (dresses for the
    /// season), "none" or an outfit id — the Mac's raw values. The island reads
    /// anything it doesn't know as "auto", so the value is stored as it comes.
    pub mochi_outfit: String,
    /// A colour of the user's own for a pill's Mochi, by pill ID ("#RRGGBB"),
    /// picked in Settings → Active pills. Empty means the catalog's colours.
    /// Kept as it comes, like `mochi_outfit`: src/core/pill-colors.ts reads
    /// whatever is not a colour as "no choice".
    pub pill_colors: BTreeMap<String, String>,
    /// Interface language: "" follows the system, else one of i18n::LANGUAGES
    /// ("fr", "pt-BR", "zh-Hans"…). Kept as it comes, like `mochi_outfit`: a
    /// code this build doesn't know reads as "".
    pub language: String,
    /// Mochi on the desktop: whether he lives there, and his spot. Owned by
    /// the Rust side (desktop.rs) — what a webview sends back is ignored.
    pub desktop_mochi: DesktopMochiPref,
    /// The phone link (phone_link/) is on: a TLS server for the Android app on
    /// the local network. Off until the user turns it on in Settings → Phone;
    /// owned by the Rust side, so what a webview sends back is ignored.
    pub phone_link: bool,
    /// The phone may chat through this computer's API keys (phone_link/chat.rs).
    /// Off until the user turns it on in Settings → Android phone; owned by the
    /// Rust side like `phone_link`, so what a webview sends back is ignored.
    pub phone_chat: bool,
    /// Which models the phone may use, as "provider/model". Empty allows none.
    /// Also owned by the Rust side (phone_link::set_chat_models cleans it).
    pub phone_chat_models: Vec<String>,
    /// The phone may see session details (steps, last line, project folder name, colour). Off until the
    /// user turns it on in Settings → Android phone; owned by the Rust side like `phone_link`.
    pub phone_details: bool,
    /// Let the phone answer the questions Claude Code asks (cap `answers`). Off by default; owned by Rust like the other phone switches.
    pub phone_answers: bool,
    /// Show the files an agent changed on the phone, and their diffs on request (cap `diffs`). Off by default; owned by Rust like the other phone switches.
    pub phone_diffs: bool,
    /// Show the Claude and Codex plan usage on the phone (cap `usage`). Off by default; owned by Rust like the other phone switches.
    pub phone_usage: bool,
    /// Show last week's recap (counts only) on the phone (cap `recap`). Off by default; owned by Rust like the other phone switches.
    pub phone_recap: bool,
    /// Let the phone start a Claude Code session in one of the island's projects (cap `launch`). Off by default; owned by Rust like the other phone switches.
    pub phone_launch: bool,
    /// The service pills whose cards the phone may see, by pill id (cap `services`). None by default; owned by Rust like the other phone switches.
    pub phone_services: Vec<String>,
    /// Reach the phone through the user's own relay when it is not on this network (phone_link/relay_client.rs).
    /// Off by default; owned by Rust like the other phone switches. The access key, the room and the pairing key live
    /// in the OS keystore, never here.
    pub phone_relay: bool,
    /// The relay's address (`wss://…`), empty until the user enters it. Not a secret. Owned by Rust.
    pub phone_relay_url: String,
    /// The date and time in the middle of the compact island. Off by default.
    pub show_clock: bool,
    /// A click on an agent's pill brings its terminal or editor forward too. Off by default.
    pub click_opens_window: bool,
    /// What the closed island shows at the top of the screen, where the Mac
    /// has its notch: "mochi" (the Mac's island on a screen without a notch),
    /// "time", "datetime", "claude" (the plan's usage), "music" (what plays),
    /// "empty" (the black shape alone) or "hidden" (nothing; the top edge of
    /// the screen wakes it). Kept as it comes, like `mochi_outfit`: the island
    /// reads what it doesn't know as "mochi".
    pub closed_island: String,
    /// Smart notch behavior: full on desktop, tucked away over maximized apps.
    pub smart_notch: bool,
    pub visibility: Option<String>,
    pub notch_style: Option<String>,
    pub notch_scale: Option<f64>,
    pub show_battery: Option<bool>,
    pub show_battery_percentage: Option<bool>,
    pub show_tab_chat: Option<bool>,
    pub show_tab_shelf: Option<bool>,
    pub show_tab_drop: Option<bool>,
    pub show_tab_launch: Option<bool>,
    /// Settings → Agents → Antigravity → Approve commands from the notch: a shell command
    /// none of Antigravity's rules covers waits for Allow / Deny on the island
    /// (agy_approvals.rs). Off by default; owned by the Rust side like `phone_link`, so
    /// what a webview sends back is ignored. The Mac's key is the same.
    pub agy_approvals_enabled: bool,
    /// User-configured folder where files received via Coudrop are saved.
    /// Empty string means the default (%USERPROFILE%\Downloads\Coudrop).
    pub coudrop_download_dir: String,
    /// User-chosen companion name (empty when unconfigured; defaults to DEFAULT_COMPANION_NAME in UI/prompts).
    pub companion_name: String,
    /// True once first-run companion naming is completed or skipped (or migrated from an existing install).
    pub companion_setup_completed: bool,
    /// AI provider for « OK Coucou »: "local", "claude", or "codex".
    pub voice_provider: String,
    /// Preferred local runtime for « OK Coucou »: "" (auto), "ollama", "lmstudio", or "custom".
    pub voice_local_runtime: String,
    /// Selected model ID for « OK Coucou » in local mode ("" inherits `chat_models[runtime]`).
    pub voice_local_model: String,
    /// Enabled capability domains for « OK Coucou » beyond core tools:
    /// e.g. "files_git", "web_fetch", "browser", "desktop_uia", "office_com".
    pub voice_capabilities: VoiceCapabilitiesPref,
    /// User-granted local workspace folders accessible to scoped file/git/Codex voice tools.
    pub voice_workspace_roots: Vec<String>,
    /// Allowlisted domain patterns for web fetch / browser sidecar (empty = prompt outside defaults).
    pub voice_browser_allowed_domains: Vec<String>,
    /// Explicitly permit Local AI models to invoke web fetch / browser internet tools.
    pub voice_local_allow_web: bool,
    /// Optional explicit Python interpreter path for Browser / Desktop MCP sidecars.
    pub voice_sidecar_python: String,
    /// Execution mode for « OK Coucou »: "ask", "action", or "autonomous".
    pub voice_execution_mode: String,
    /// Explicit Full PC Access master authorization & granular scopes (off by default).
    pub full_pc_access: FullPcAccessConfig,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceCapabilitiesPref {
    pub files_git: bool,
    pub web_fetch: bool,
    pub browser: bool,
    pub desktop_uia: bool,
    pub office_com: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FullPcCategories {
    pub drives: bool,
    pub user_folders: bool,
    pub projects: bool,
    pub custom_dirs: bool,
    pub removable_media: bool,
    pub apps: bool,
    pub documents: bool,
}

impl Default for FullPcCategories {
    fn default() -> Self {
        Self {
            drives: true,
            user_folders: true,
            projects: true,
            custom_dirs: true,
            removable_media: true,
            apps: true,
            documents: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FullPcAccessConfig {
    pub enabled: bool,
    /// Authorization lifetime: "session" | "timed_15m" | "timed_1h" | "permanent"
    pub duration_mode: String,
    /// Epoch milliseconds when a timed grant expires (`None` for permanent or inactive).
    pub expires_at_ms: Option<u64>,
    pub categories: FullPcCategories,
    pub custom_roots: Vec<String>,
    pub confirm_external_writes: bool,
    pub confirm_destructive: bool,
    pub allow_code_outside_workspace: bool,
}

impl Default for FullPcAccessConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            duration_mode: "session".into(),
            expires_at_ms: None,
            categories: FullPcCategories::default(),
            custom_roots: Vec::new(),
            confirm_external_writes: true,
            confirm_destructive: true,
            allow_code_outside_workspace: true,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopMochiPref {
    /// He was on the desktop when the app quit: he flies back out at launch.
    pub on_desktop: bool,
    /// Top-left corner of his window where the user last left him.
    pub spot: Option<DesktopSpot>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DesktopSpot {
    pub x: f64,
    pub y: f64,
    /// What x and y are measured in (`DesktopMode::space`).
    pub space: String,
}

fn default_model() -> String {
    crate::claude::DEFAULT_MODEL.to_string()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            sound_enabled: true,
            sound_volume: 0.12,
            auto_close_interval: 15.0,
            open_on_hover: false,
            alerts_from_all_pills: false,
            absence_interval: 180.0,
            active_integrations: vec![
                "integration_resend".into(),
                "integration_n8n".into(),
                "integration_vercel".into(),
                "integration_github".into(),
            ],
            main_pill: "integration_claude".into(),
            screen: "primary".into(),
            autostart: false,
            hooks_installed: false,
            model: default_model(),
            show_plan_in_notch: false,
            show_plan_in_compact_island: false,
            plan_relay_installed: false,
            show_codex_plan_in_notch: false,
            chat_provider: crate::chat::ANTHROPIC.into(),
            chat_models: BTreeMap::new(),
            chat_subscriptions: BTreeMap::new(),
            ollama_url: String::new(),
            lmstudio_url: String::new(),
            custom_url: String::new(),
            shortcuts: Default::default(),
            mochi_outfit: "auto".into(),
            pill_colors: BTreeMap::new(),
            language: String::new(),
            desktop_mochi: DesktopMochiPref::default(),
            phone_link: false,
            phone_chat: false,
            phone_chat_models: Vec::new(),
            phone_details: false,
            phone_answers: false,
            phone_diffs: false,
            phone_usage: false,
            phone_recap: false,
            phone_launch: false,
            phone_services: Vec::new(),
            phone_relay: false,
            phone_relay_url: String::new(),
            show_clock: false,
            click_opens_window: false,
            closed_island: "mochi".into(),
            smart_notch: true,
            visibility: Some("smart".into()),
            notch_style: Some("notch".into()),
            notch_scale: Some(1.0),
            show_battery: Some(true),
            show_battery_percentage: Some(true),
            show_tab_chat: Some(true),
            show_tab_shelf: Some(true),
            show_tab_drop: Some(true),
            show_tab_launch: Some(true),
            agy_approvals_enabled: false,
            coudrop_download_dir: String::new(),
            companion_name: String::new(),
            companion_setup_completed: false,
            voice_provider: "local".into(),
            voice_local_runtime: String::new(),
            voice_local_model: String::new(),
            voice_capabilities: VoiceCapabilitiesPref::default(),
            voice_workspace_roots: Vec::new(),
            voice_browser_allowed_domains: Vec::new(),
            voice_local_allow_web: false,
            voice_sidecar_python: String::new(),
            voice_execution_mode: "action".into(),
            full_pc_access: FullPcAccessConfig::default(),
        }
    }
}

pub const DEFAULT_COMPANION_NAME: &str = "Mochi";
pub const COMPANION_NAME_MAX_GRAPHEMES: usize = 24;

static ACTIVE_COMPANION_NAME: OnceLock<RwLock<String>> = OnceLock::new();

fn active_companion_lock() -> &'static RwLock<String> {
    ACTIVE_COMPANION_NAME.get_or_init(|| RwLock::new(DEFAULT_COMPANION_NAME.to_string()))
}

fn is_cluster_continuation(prev: char, cur: char) -> bool {
    let cp = cur as u32;
    if prev == '\u{200D}' {
        // Any scalar glued by a Zero-Width Joiner stays inside the current emoji/ligature cluster.
        return true;
    }
    matches!(
        cp,
        0x0300..=0x036F
            | 0x0900..=0x0903
            | 0x093A..=0x094F
            | 0x0951..=0x0957
            | 0x0962..=0x0963
            | 0x0981..=0x0983
            | 0x09BC
            | 0x09BE..=0x09C4
            | 0x09C7..=0x09C8
            | 0x09CB..=0x09CD
            | 0x09D7
            | 0x09E2..=0x09E3
            | 0x064B..=0x065F
            | 0x0670
            | 0x1AB0..=0x1AFF
            | 0x1DC0..=0x1DFF
            | 0x20D0..=0x20FF
            | 0x200D
            | 0xFE00..=0xFE0F
            | 0xFE20..=0xFE2F
            | 0x1F3FB..=0x1F3FF
    )
}

/// Counts user-perceived character clusters without adding external dependencies.
pub fn companion_grapheme_len(s: &str) -> usize {
    let mut count = 0usize;
    let mut prev: Option<char> = None;
    let mut in_ri_pair = false;
    for ch in s.chars() {
        let is_ri = matches!(ch as u32, 0x1F1E6..=0x1F1FF);
        if let Some(p) = prev {
            if is_cluster_continuation(p, ch) {
                prev = Some(ch);
                continue;
            }
            if is_ri && in_ri_pair {
                in_ri_pair = false;
                prev = Some(ch);
                continue;
            }
        }
        count += 1;
        in_ri_pair = is_ri;
        prev = Some(ch);
    }
    count
}

/// Normalizes a companion name by stripping non-whitespace control characters,
/// collapsing internal whitespace runs to single spaces, trimming, and clamping to 24 clusters.
pub fn sanitize_companion_name(raw: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut prev_space = true;
    for ch in raw.chars() {
        if ch == '\r' || ch == '\n' || ch == '\t' || ch.is_whitespace() {
            if !prev_space {
                cleaned.push(' ');
                prev_space = true;
            }
            continue;
        }
        if ch.is_control() {
            continue;
        }
        cleaned.push(ch);
        prev_space = false;
    }
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if companion_grapheme_len(trimmed) <= COMPANION_NAME_MAX_GRAPHEMES {
        return trimmed.to_string();
    }
    let mut out = String::new();
    let mut clusters = 0usize;
    let mut prev: Option<char> = None;
    let mut in_ri_pair = false;
    for ch in trimmed.chars() {
        let is_ri = matches!(ch as u32, 0x1F1E6..=0x1F1FF);
        let cont = prev.is_some_and(|p| is_cluster_continuation(p, ch) || (is_ri && in_ri_pair));
        if !cont {
            if clusters >= COMPANION_NAME_MAX_GRAPHEMES {
                break;
            }
            clusters += 1;
            in_ri_pair = is_ri;
        } else if is_ri && in_ri_pair {
            in_ri_pair = false;
        }
        out.push(ch);
        prev = Some(ch);
    }
    out.trim_end().to_string()
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn validate_companion_name(raw: &str) -> Result<String, &'static str> {
    let mut cleaned = String::with_capacity(raw.len());
    let mut prev_space = true;
    for ch in raw.chars() {
        if ch == '\r' || ch == '\n' || ch == '\t' || ch.is_whitespace() {
            if !prev_space {
                cleaned.push(' ');
                prev_space = true;
            }
            continue;
        }
        if ch.is_control() {
            continue;
        }
        cleaned.push(ch);
        prev_space = false;
    }
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Err("Please enter a name for your companion.");
    }
    if companion_grapheme_len(trimmed) > COMPANION_NAME_MAX_GRAPHEMES {
        return Err("Companion name must be 24 characters or fewer.");
    }
    Ok(trimmed.to_string())
}

pub fn set_active_companion_name(name: &str) {
    let clean = sanitize_companion_name(name);
    let resolved = if clean.is_empty() {
        DEFAULT_COMPANION_NAME.to_string()
    } else {
        clean
    };
    if let Ok(mut guard) = active_companion_lock().write() {
        *guard = resolved;
    }
}

pub fn active_companion_name() -> String {
    active_companion_lock()
        .read()
        .map(|s| {
            if s.trim().is_empty() {
                DEFAULT_COMPANION_NAME.to_string()
            } else {
                s.clone()
            }
        })
        .unwrap_or_else(|_| DEFAULT_COMPANION_NAME.to_string())
}

impl Settings {
    pub fn resolved_companion_name(&self) -> String {
        let clean = sanitize_companion_name(&self.companion_name);
        if clean.is_empty() {
            DEFAULT_COMPANION_NAME.to_string()
        } else {
            clean
        }
    }

    pub fn needs_companion_onboarding(&self) -> bool {
        !self.companion_setup_completed && sanitize_companion_name(&self.companion_name).is_empty()
    }

    /// Canonical OK Coucou provider ("local", "claude", or "codex"). Unknown
    /// values fall back to "local".
    pub fn resolved_voice_provider(&self) -> &'static str {
        match self.voice_provider.trim() {
            "claude" => "claude",
            "codex" => "codex",
            _ => "local",
        }
    }

    /// Canonical preferred local runtime ("", "ollama", "lmstudio", or "custom").
    pub fn resolved_voice_local_runtime(&self) -> &'static str {
        match self.voice_local_runtime.trim() {
            "ollama" => "ollama",
            "lmstudio" => "lmstudio",
            "custom" => "custom",
            _ => "",
        }
    }

    pub fn is_full_pc_access_active_at(&self, now_ms: u64) -> bool {
        if !self.full_pc_access.enabled {
            return false;
        }
        if let Some(exp) = self.full_pc_access.expires_at_ms {
            if now_ms >= exp {
                return false;
            }
        }
        true
    }

    pub fn is_full_pc_access_active(&self) -> bool {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        self.is_full_pc_access_active_at(now_ms)
    }

    pub fn revoke_full_pc_access(&mut self) {
        self.full_pc_access.enabled = false;
        self.full_pc_access.expires_at_ms = None;
    }

    pub fn expire_full_pc_access_if_needed(&mut self, now_ms: u64, on_cold_boot: bool) -> bool {
        if !self.full_pc_access.enabled {
            return false;
        }
        let session_expired = on_cold_boot && self.full_pc_access.duration_mode.trim() == "session";
        let time_expired = self
            .full_pc_access
            .expires_at_ms
            .is_some_and(|exp| now_ms >= exp);
        if session_expired || time_expired {
            self.revoke_full_pc_access();
            return true;
        }
        false
    }
}

static VOICE_PROVIDER_EXPLICIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn voice_provider_was_explicit() -> bool {
    VOICE_PROVIDER_EXPLICIT.load(std::sync::atomic::Ordering::Relaxed)
}

pub use crate::platform::{config_dir, local_dir};

pub fn hook_exe_path() -> PathBuf {
    local_dir().join("bin").join(crate::platform::HOOK_EXE)
}

fn settings_path() -> PathBuf {
    config_dir().join("settings.json")
}

pub fn load() -> Settings {
    let path = settings_path();
    let explicit = std::fs::read(&path)
        .ok()
        .and_then(|bytes| {
            let text = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
            serde_json::from_slice::<Value>(text).ok()
        })
        .and_then(|v| v.as_object().map(|m| m.contains_key("voiceProvider")))
        .unwrap_or(false);
    VOICE_PROVIDER_EXPLICIT.store(explicit, std::sync::atomic::Ordering::Relaxed);
    let settings = load_with_migration(&path);
    set_active_companion_name(&settings.companion_name);
    settings
}

pub fn save(settings: &Settings) -> std::io::Result<()> {
    let dir = config_dir();
    crate::platform::ensure_private_dir(&dir)?;
    let mut clean = settings.clone();
    clean.companion_name = sanitize_companion_name(&clean.companion_name);
    set_active_companion_name(&clean.companion_name);
    save_to(&settings_path(), &clean)
}

/// How many copies `set_aside` can make within one second before it gives up.
const MAX_COPIES_PER_SECOND: u32 = 100;

/// settings.json files that are there but whose contents never made it into
/// memory: they could not be read, or could not be used and could not be copied
/// aside either. What is in memory for them is the defaults, so the next save
/// must not quietly replace them — see `keep_what_was_not_loaded`.
static NOT_LOADED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn not_loaded() -> MutexGuard<'static, Vec<PathBuf>> {
    NOT_LOADED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Serializes saves across all threads so concurrent writes do not collide on
/// the temporary file or interleave file renames.
static SAVE_LOCK: Mutex<()> = Mutex::new(());

fn save_lock() -> MutexGuard<'static, ()> {
    SAVE_LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One line in coucou.log. Tests must never write to the real one.
fn note(message: String) {
    #[cfg(not(test))]
    crate::log::line(message);
    #[cfg(test)]
    eprintln!("{message}");
}

/// The settings held in the bytes of a settings.json, or `None` when there is
/// nothing usable in them. Split from `load_from` so it can be tested without a
/// file.
fn parse(bytes: &[u8]) -> Option<Settings> {
    // PowerShell 5 and Notepad write a UTF-8 BOM, and serde_json refuses it.
    let text = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if text.iter().all(u8::is_ascii_whitespace) {
        return Some(Settings::default());
    }
    let Value::Object(fields) = serde_json::from_slice(text).ok()? else {
        return None;
    };
    let whole = serde_json::from_value(Value::Object(fields.clone()));
    Some(whole.unwrap_or_else(|_| salvage(fields)))
}

/// Settings from the fields of a settings.json that does not load as a whole.
/// Each field is taken on its own: one that is not the kind of value expected
/// falls back to its default instead of costing every other setting.
fn salvage(fields: Map<String, Value>) -> Settings {
    let Ok(Value::Object(mut kept)) = serde_json::to_value(Settings::default()) else {
        return Settings::default();
    };
    for (key, value) in fields {
        let mut candidate = kept.clone();
        candidate.insert(key.clone(), value);
        if serde_json::from_value::<Settings>(Value::Object(candidate.clone())).is_ok() {
            kept = candidate;
        } else {
            note(unusable_field(&key));
        }
    }
    serde_json::from_value(Value::Object(kept)).unwrap_or_default()
}

/// The log line for a field `salvage` had to drop. The name comes straight from
/// the file, so it is written escaped: a line break in it must not be able to
/// start what looks like another line of coucou.log.
fn unusable_field(key: &str) -> String {
    format!("settings.json: {key:?} is not usable — its default is used instead")
}

/// `load`, for the file at `path`: tests point it at a temporary directory.
///
/// Only a file that is not there means "start from the defaults" with nothing
/// more to do. One that cannot be read, or cannot be used, also gives the
/// defaults, but it still holds what the user had: it is kept, not written over.
fn load_from(path: &Path) -> Settings {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Settings::default(),
        Err(err) => {
            note(format!("can't read {}: {err} — using the defaults", path.display()));
            protect(path);
            return Settings::default();
        }
    };
    parse(&bytes).unwrap_or_else(|| {
        match set_aside(path, "corrupt", &bytes) {
            Ok(copy) => note(format!(
                "{} is not usable — kept as {}, using the defaults",
                path.display(),
                copy.display()
            )),
            Err(err) => {
                note(format!("{} is not usable and could not be copied: {err}", path.display()));
                protect(path);
            }
        }
        Settings::default()
    })
}

/// Loads `path` with backward-compatible migration for existing installations:
/// - Missing or unreadable/empty files do not mark onboarding complete.
/// - Any pre-existing non-empty JSON settings object lacking `companionSetupCompleted`
///   is treated as an upgrade from an earlier release: all preferences are preserved,
///   `companion_setup_completed` is marked `true`, and `companion_name` defaults to
///   `DEFAULT_COMPANION_NAME` ("Mochi") when empty.
fn load_with_migration(path: &Path) -> Settings {
    let raw_bytes = std::fs::read(path).ok();
    let mut settings = load_from(path);
    settings.companion_name = sanitize_companion_name(&settings.companion_name);
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    settings.expire_full_pc_access_if_needed(now_ms, true);

    if let Some(bytes) = raw_bytes {
        let text = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
        if !text.iter().all(u8::is_ascii_whitespace) {
            if let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(text) {
                if !map.is_empty() && !map.contains_key("companionSetupCompleted") {
                    settings.companion_setup_completed = true;
                    if settings.companion_name.is_empty() {
                        settings.companion_name = DEFAULT_COMPANION_NAME.to_string();
                    }
                }
            }
        }
    }

    settings
}

/// Marks `path` as holding something the next save must not write over.
fn protect(path: &Path) {
    let mut pending = not_loaded();
    if !pending.iter().any(|p| p == path) {
        pending.push(path.to_path_buf());
    }
}

/// Before the first save over a file `load_from` could not load: copies it
/// aside if it can be read by now, and refuses the save if it still cannot.
fn keep_what_was_not_loaded(path: &Path) -> std::io::Result<()> {
    let mut pending = not_loaded();
    let Some(index) = pending.iter().position(|p| p == path) else {
        return Ok(());
    };
    match std::fs::read(path) {
        Ok(bytes) => {
            let copy = set_aside(path, "unread", &bytes)?;
            note(format!("{} was never loaded — kept as {}", path.display(), copy.display()));
        }
        // Gone since: nothing is left to protect.
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => {
            return Err(std::io::Error::new(
                err.kind(),
                format!("{} still can't be read, so it is left as it is: {err}", path.display()),
            ));
        }
    }
    pending.swap_remove(index);
    Ok(())
}

/// Keeps `bytes`, the contents of `path`, in a file beside it named after it
/// with `.<kind>-YYYYMMDD-HHMMSS` appended. Contents an earlier copy of that
/// kind already holds are not copied again: a file nobody repairs would
/// otherwise leave one more copy behind at every launch.
fn set_aside(path: &Path, kind: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    if let Some(copy) = same_copy(path, kind, bytes) {
        return Ok(copy);
    }
    let t = crate::platform::local_time();
    let stamp = format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        t.year, t.month, t.day, t.hour, t.minute, t.second
    );
    set_aside_as(path, kind, &stamp, bytes, write_whole)
}

/// The copy of `path` of this `kind` that already holds exactly `bytes`.
fn same_copy(path: &Path, kind: &str, bytes: &[u8]) -> Option<PathBuf> {
    let prefix = format!("{}.{kind}-", path.file_name()?.to_string_lossy());
    std::fs::read_dir(path.parent()?)
        .ok()?
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(&prefix))
        .filter(|entry| entry.metadata().is_ok_and(|m| m.len() == bytes.len() as u64))
        .map(|entry| entry.path())
        .find(|copy| std::fs::read(copy).is_ok_and(|held| held == bytes))
}

/// `set_aside` for a given time stamp, writing through `write`. `-1`, `-2`… are
/// appended while the name is taken, so a copy that is already there is never
/// written over; and a copy that could not be written whole is removed, never
/// left looking like a faithful one.
fn set_aside_as(
    path: &Path,
    kind: &str,
    stamp: &str,
    bytes: &[u8],
    write: fn(&mut std::fs::File, &[u8]) -> std::io::Result<()>,
) -> std::io::Result<PathBuf> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let base = format!("{name}.{kind}-{stamp}");
    for attempt in 0..MAX_COPIES_PER_SECOND {
        let copy = match attempt {
            0 => path.with_file_name(&base),
            n => path.with_file_name(format!("{base}-{n}")),
        };
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&copy) {
            Ok(mut file) => {
                let written = write(&mut file, bytes);
                drop(file);
                if written.is_err() {
                    let _ = std::fs::remove_file(&copy);
                }
                return written.map(|()| copy);
            }
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    Err(std::io::Error::new(ErrorKind::AlreadyExists, format!("too many copies named {base}")))
}

/// Writes `bytes` to `file` and waits until they are on the disk.
fn write_whole(file: &mut std::fs::File, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    file.write_all(bytes)?;
    file.sync_all()
}

/// `save`, for the file at `path`, whose directory already exists.
fn save_to(path: &Path, settings: &Settings) -> std::io::Result<()> {
    let _lock = save_lock();
    keep_what_was_not_loaded(path)?;
    let json = serde_json::to_vec_pretty(settings)
        .map_err(|e| std::io::Error::new(ErrorKind::InvalidData, e))?;

    // A dotfiles setup can make settings.json a symlink: write to the file it
    // points at, so the link survives the rename below.
    #[cfg(unix)]
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    #[cfg(unix)]
    let path = resolved.as_path();

    // Write beside the target and rename over it: a crash, a full disk or a
    // power cut leaves the previous settings.json intact rather than half a file.
    let temp = path.with_extension(format!("json.coucou-{}", std::process::id()));
    let written = std::fs::File::create(&temp)
        .and_then(|mut file| write_whole(&mut file, &json))
        .and_then(|()| std::fs::rename(&temp, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    /// A settings.json in which no value is the default one.
    // Two #: the colours in it are written "#RRGGBB".
    const CUSTOM: &str = r##"{
  "soundEnabled": false,
  "soundVolume": 0.5,
  "autoCloseInterval": 30.0,
  "openOnHover": true,
  "alertsFromAllPills": true,
  "absenceInterval": 60.0,
  "activeIntegrations": ["integration_notion"],
  "mainPill": "agent_cursor",
  "screen": "cursor",
  "autostart": true,
  "hooksInstalled": true,
  "model": "some-model",
  "showPlanInNotch": true,
  "showPlanInCompactIsland": true,
  "planRelayInstalled": true,
  "showCodexPlanInNotch": true,
  "chatProvider": "ollama",
  "chatModels": { "ollama": "llama3.2", "openai": "gpt-x" },
  "chatSubscriptions": { "google": true, "anthropic": false },
  "ollamaUrl": "http://127.0.0.1:11434",
  "lmstudioUrl": "http://127.0.0.1:1234",
  "customUrl": "https://llm.example.com",
  "shortcuts": { "openChat": { "keys": "Ctrl+Shift+K", "enabled": false } },
  "mochiOutfit": "witchHat",
  "pillColors": { "integration_claude": "#2DD4BF" },
  "language": "pt-BR",
  "desktopMochi": { "onDesktop": true, "spot": { "x": 1500.5, "y": -300.0, "space": "screen" } },
  "phoneLink": true,
  "phoneChat": true,
  "phoneChatModels": ["openai/gpt-x"],
  "phoneDetails": true,
  "phoneAnswers": true,
  "phoneDiffs": true,
  "phoneUsage": true,
  "phoneRecap": true,
  "phoneLaunch": true,
  "phoneServices": ["integration_stripe"],
  "phoneRelay": true,
  "phoneRelayUrl": "wss://relay.example.workers.dev",
  "showClock": true,
  "clickOpensWindow": true,
  "closedIsland": "music",
  "smartNotch": false,
  "visibility": "minimal",
  "notchStyle": "island",
  "notchScale": 1.2,
  "showBattery": false,
  "showBatteryPercentage": false,
  "showTabChat": false,
  "showTabShelf": false,
  "showTabDrop": false,
  "showTabLaunch": false,
  "agyApprovalsEnabled": true,
  "coudropDownloadDir": "D:\\Downloads\\Custom",
  "companionName": "Nova",
  "companionSetupCompleted": true,
  "voiceProvider": "claude",
  "voiceLocalRuntime": "ollama",
  "voiceLocalModel": "qwen3.5:4b",
  "voiceCapabilities": {
    "filesGit": true,
    "webFetch": true,
    "browser": true,
    "desktopUia": true,
    "officeCom": true
  },
  "voiceWorkspaceRoots": ["D:\\Work\\project"],
  "voiceBrowserAllowedDomains": ["github.com"],
  "voiceLocalAllowWeb": true,
  "voiceSidecarPython": "C:\\Python312\\python.exe",
  "voiceExecutionMode": "autonomous",
  "fullPcAccess": {
    "enabled": true,
    "durationMode": "permanent",
    "expiresAtMs": 4102444800000,
    "categories": {
      "drives": false,
      "userFolders": false,
      "projects": false,
      "customDirs": false,
      "removableMedia": false,
      "apps": false,
      "documents": false
    },
    "customRoots": ["D:\\Archive"],
    "confirmExternalWrites": false,
    "confirmDestructive": false,
    "allowCodeOutsideWorkspace": false
  }
}"##;

    fn custom() -> Value {
        serde_json::from_str(CUSTOM).unwrap()
    }

    /// `CUSTOM` with one key replaced, or removed when `value` is `None`.
    fn custom_with(key: &str, value: Option<Value>) -> Vec<u8> {
        let mut object = custom().as_object().unwrap().clone();
        match value {
            Some(value) => object.insert(key.to_string(), value),
            None => object.remove(key),
        };
        serde_json::to_vec(&object).unwrap()
    }

    /// Settings compare through their JSON: the struct has no `PartialEq`.
    fn shown(settings: &Settings) -> Value {
        serde_json::to_value(settings).unwrap()
    }

    fn defaults() -> Value {
        shown(&Settings::default())
    }

    /// A fresh directory of our own, and the settings.json it will hold.
    fn scratch(name: &str) -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir()
            .join(format!("coucou-settings-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        (dir, file)
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        names
    }

    /// What was set aside under `settings.json.<kind>-…`.
    fn kept(dir: &Path, kind: &str) -> Vec<Vec<u8>> {
        let prefix = format!("settings.json.{kind}-");
        names(dir)
            .iter()
            .filter(|name| name.starts_with(&prefix))
            .map(|name| std::fs::read(dir.join(name)).unwrap())
            .collect()
    }

    // ── Reading ───────────────────────────────────────────────────────────────

    #[test]
    fn a_missing_file_is_the_defaults_and_is_not_created() {
        let (dir, file) = scratch("missing");
        assert_eq!(shown(&load_from(&file)), defaults());
        assert!(names(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_empty_file_is_the_defaults_and_nothing_is_set_aside() {
        let (dir, file) = scratch("empty");
        for nothing in [&b""[..], &b" \r\n\t "[..]] {
            std::fs::write(&file, nothing).unwrap();
            assert_eq!(shown(&load_from(&file)), defaults());
        }
        assert_eq!(names(&dir), ["settings.json"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unknown_fields_are_ignored_and_the_known_ones_kept() {
        let bytes = custom_with("somethingFromALaterVersion", Some(json!({ "a": [1, 2] })));
        assert_eq!(shown(&parse(&bytes).unwrap()), custom());
    }

    #[test]
    fn a_file_from_before_the_model_setting_keeps_everything_else() {
        let loaded = shown(&parse(&custom_with("model", None)).unwrap());
        let mut expected = custom();
        expected["model"] = json!(crate::claude::DEFAULT_MODEL);
        assert_eq!(loaded, expected);
    }

    #[test]
    fn a_file_from_before_the_wardrobe_dresses_mochi_for_the_seasons() {
        let loaded = parse(&custom_with("mochiOutfit", None)).unwrap();
        assert_eq!(loaded.mochi_outfit, "auto");
        assert_eq!(loaded.model, "some-model");
        assert!(!loaded.sound_enabled);
    }

    #[test]
    fn a_file_from_before_the_desktop_mochi_keeps_him_in_the_island() {
        let loaded = parse(&custom_with("desktopMochi", None)).unwrap();
        assert_eq!(loaded.desktop_mochi, DesktopMochiPref::default());
        assert!(!loaded.desktop_mochi.on_desktop);
        assert_eq!(loaded.mochi_outfit, "witchHat");
    }

    #[test]
    fn a_file_from_before_the_phone_link_keeps_it_off() {
        // The link opens a port on the local network: it is never on by default,
        // and an older file must not be read as consent.
        assert!(!Settings::default().phone_link);
        let loaded = parse(&custom_with("phoneLink", None)).unwrap();
        assert!(!loaded.phone_link);
        assert_eq!(loaded.mochi_outfit, "witchHat");
        assert!(parse(&custom_with("phoneLink", Some(serde_json::json!(true)))).unwrap().phone_link);

        // A value of the wrong type does not switch it on either, and costs nothing else.
        let (dir, file) = scratch("phone-link");
        std::fs::write(&file, custom_with("phoneLink", Some(serde_json::json!("yes")))).unwrap();
        let odd = load_from(&file);
        assert!(!odd.phone_link);
        assert_eq!(odd.mochi_outfit, "witchHat");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_from_before_phone_chat_keeps_it_off_and_empty() {
        // Chat spends the user's API credit: never on by default, and an older file is not consent.
        let d = Settings::default();
        assert!(!d.phone_chat);
        assert!(d.phone_chat_models.is_empty());
        let loaded = parse(&custom_with("phoneChat", None)).unwrap();
        assert!(!loaded.phone_chat);
        assert!(parse(&custom_with("phoneChat", Some(serde_json::json!(true)))).unwrap().phone_chat);
        let odd = parse(&custom_with("phoneChat", Some(serde_json::json!("yes")))).unwrap();
        assert!(!odd.phone_chat, "a wrong type does not switch it on");
        assert_eq!(odd.mochi_outfit, "witchHat");
        let models = parse(&custom_with("phoneChatModels", Some(serde_json::json!(["openai/gpt-x"])))).unwrap();
        assert_eq!(models.phone_chat_models, vec!["openai/gpt-x".to_string()]);
        let bad = parse(&custom_with("phoneChatModels", Some(serde_json::json!("openai/gpt-x")))).unwrap();
        assert!(bad.phone_chat_models.is_empty());
    }

    #[test]
    fn a_file_from_before_phone_answers_keeps_it_off() {
        // Answering for the agent from the phone is never on by default; an older file is not consent.
        assert!(!Settings::default().phone_answers);
        assert!(!parse(&custom_with("phoneAnswers", None)).unwrap().phone_answers);
        assert!(parse(&custom_with("phoneAnswers", Some(serde_json::json!(true)))).unwrap().phone_answers);
        assert!(!parse(&custom_with("phoneAnswers", Some(serde_json::json!("yes")))).unwrap().phone_answers, "a wrong type does not switch it on");
    }

    #[test]
    fn a_file_from_before_phone_diffs_keeps_it_off() {
        // Showing what an agent changed on the phone is never on by default; an older file is not consent.
        assert!(!Settings::default().phone_diffs);
        assert!(!parse(&custom_with("phoneDiffs", None)).unwrap().phone_diffs);
        assert!(parse(&custom_with("phoneDiffs", Some(serde_json::json!(true)))).unwrap().phone_diffs);
        assert!(!parse(&custom_with("phoneDiffs", Some(serde_json::json!("yes")))).unwrap().phone_diffs, "a wrong type does not switch it on");
    }

    #[test]
    fn a_file_from_before_phone_usage_keeps_it_off() {
        assert!(!Settings::default().phone_usage);
        assert!(!parse(&custom_with("phoneUsage", None)).unwrap().phone_usage);
        assert!(parse(&custom_with("phoneUsage", Some(serde_json::json!(true)))).unwrap().phone_usage);
        assert!(!parse(&custom_with("phoneUsage", Some(serde_json::json!("yes")))).unwrap().phone_usage, "a wrong type does not switch it on");
    }

    #[test]
    fn a_file_from_before_the_weekly_recap_on_the_phone_keeps_it_off() {
        // Sending last week's numbers to the phone is never on by default; an older file is not consent.
        assert!(!Settings::default().phone_recap);
        assert!(!parse(&custom_with("phoneRecap", None)).unwrap().phone_recap);
        assert!(parse(&custom_with("phoneRecap", Some(serde_json::json!(true)))).unwrap().phone_recap);
        assert!(!parse(&custom_with("phoneRecap", Some(serde_json::json!("yes")))).unwrap().phone_recap, "a wrong type does not switch it on");
    }

    #[test]
    fn a_file_from_before_sessions_from_the_phone_keeps_it_off() {
        // Starting a session from the phone is never on by default; an older file is not consent.
        assert!(!Settings::default().phone_launch);
        assert!(!parse(&custom_with("phoneLaunch", None)).unwrap().phone_launch);
        assert!(parse(&custom_with("phoneLaunch", Some(serde_json::json!(true)))).unwrap().phone_launch);
        assert!(!parse(&custom_with("phoneLaunch", Some(serde_json::json!("yes")))).unwrap().phone_launch, "a wrong type does not switch it on");
    }

    #[test]
    fn a_file_from_before_the_relay_keeps_it_off_and_empty() {
        assert!(!Settings::default().phone_relay);
        assert!(Settings::default().phone_relay_url.is_empty());
        let old = parse(&custom_with("phoneRelay", None)).unwrap();
        assert!(!old.phone_relay);
        assert!(parse(&custom_with("phoneRelay", Some(serde_json::json!(true)))).unwrap().phone_relay);
        assert!(!parse(&custom_with("phoneRelay", Some(serde_json::json!("yes")))).unwrap().phone_relay, "a wrong type does not switch it on");
        assert!(parse(&custom_with("phoneRelayUrl", Some(serde_json::json!(5)))).unwrap().phone_relay_url.is_empty());
    }

    #[test]
    fn a_file_from_before_phone_services_shows_none() {
        // Showing a service on the phone is never on by default; an older file is not consent.
        assert!(Settings::default().phone_services.is_empty());
        assert!(parse(&custom_with("phoneServices", None)).unwrap().phone_services.is_empty());
        assert_eq!(parse(&custom_with("phoneServices", Some(serde_json::json!(["integration_stripe"])))).unwrap().phone_services, vec!["integration_stripe".to_string()]);
        assert!(parse(&custom_with("phoneServices", Some(serde_json::json!("integration_stripe")))).unwrap().phone_services.is_empty(), "a wrong type shows none");
    }

    #[test]
    fn a_file_from_before_phone_details_keeps_them_off() {
        // Details can include commands and folder names: never on by default, an older file is not consent.
        assert!(!Settings::default().phone_details);
        assert!(!parse(&custom_with("phoneDetails", None)).unwrap().phone_details);
        assert!(parse(&custom_with("phoneDetails", Some(serde_json::json!(true)))).unwrap().phone_details);
        let odd = parse(&custom_with("phoneDetails", Some(serde_json::json!("yes")))).unwrap();
        assert!(!odd.phone_details, "a wrong type does not switch it on");
        assert_eq!(odd.mochi_outfit, "witchHat");
    }

    #[test]
    fn a_half_written_desktop_spot_costs_only_the_spot() {
        let loaded = parse(&custom_with(
            "desktopMochi",
            Some(json!({ "onDesktop": true, "spot": { "x": "left" } })),
        ))
        .unwrap();
        // The whole field falls back, and nothing else does.
        assert_eq!(loaded.desktop_mochi, DesktopMochiPref::default());
        assert_eq!(loaded.model, "some-model");

        let loaded = parse(&custom_with("desktopMochi", Some(json!({ "onDesktop": true })))).unwrap();
        assert!(loaded.desktop_mochi.on_desktop);
        assert_eq!(loaded.desktop_mochi.spot, None);
    }

    #[test]
    fn a_file_from_before_the_colours_paints_every_pill_as_the_catalog_says() {
        let loaded = parse(&custom_with("pillColors", None)).unwrap();
        assert!(loaded.pill_colors.is_empty());
        assert_eq!(loaded.mochi_outfit, "witchHat");
    }

    #[test]
    fn pill_colours_are_kept_as_written_and_cost_nothing_else_when_unusable() {
        // A pill a newer build added keeps its colour through a save by this one.
        let loaded = parse(&custom_with("pillColors", Some(json!({ "agent_new": "#abcdef" })))).unwrap();
        assert_eq!(loaded.pill_colors.get("agent_new").map(String::as_str), Some("#abcdef"));
        // Not a map of strings: the colours fall back, and nothing else does.
        let loaded = parse(&custom_with("pillColors", Some(json!(["#2DD4BF"])))).unwrap();
        assert!(loaded.pill_colors.is_empty());
        assert_eq!(loaded.model, "some-model");
    }

    #[test]
    fn an_outfit_this_build_does_not_know_is_kept_as_written() {
        // A newer build may add outfits: the island shows "auto" for it, but
        // the choice must survive a save made by this one.
        let loaded = parse(&custom_with("mochiOutfit", Some(json!("topHat")))).unwrap();
        assert_eq!(loaded.mochi_outfit, "topHat");
        // The language too: "" (follow the system) when absent, as it comes otherwise.
        assert_eq!(parse(&custom_with("language", None)).unwrap().language, "");
        assert_eq!(parse(&custom_with("language", Some(json!("xx")))).unwrap().language, "xx");
    }

    #[test]
    fn a_missing_field_takes_its_default_and_the_rest_are_kept() {
        for key in custom().as_object().unwrap().keys() {
            let loaded = parse(&custom_with(key, None))
                .unwrap_or_else(|| panic!("a file without {key} was thrown away"));
            let mut expected = custom();
            expected[key] = defaults()[key].clone();
            assert_eq!(shown(&loaded), expected, "without {key}");
        }
    }

    #[test]
    fn a_field_of_the_wrong_type_takes_its_default_and_the_rest_are_kept() {
        for (key, wrong) in [
            ("soundVolume", json!("loud")),
            ("soundEnabled", json!(1)),
            ("activeIntegrations", json!("integration_n8n")),
            ("mainPill", json!(["agent_cursor"])),
            ("screen", Value::Null),
            ("shortcuts", json!("Ctrl+Alt+A")),
        ] {
            let loaded = parse(&custom_with(key, Some(wrong)))
                .unwrap_or_else(|| panic!("a file with a bad {key} was thrown away"));
            let mut expected = custom();
            expected[key] = defaults()[key].clone();
            assert_eq!(shown(&loaded), expected, "bad {key}");
        }
    }

    #[test]
    fn a_utf8_bom_is_not_corruption() {
        // What PowerShell 5's `Set-Content -Encoding utf8` and Notepad write.
        let (dir, file) = scratch("bom");
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(CUSTOM.as_bytes());
        std::fs::write(&file, &bytes).unwrap();
        assert_eq!(shown(&load_from(&file)), custom());
        assert_eq!(names(&dir), ["settings.json"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unusable_file_is_the_defaults_and_is_set_aside_byte_for_byte() {
        for (name, bad) in [
            ("invalid", &b"{ \"soundVolume\": 0.5, \xff oops"[..]),
            ("not-an-object", &b"[1, 2, 3]"[..]),
        ] {
            let (dir, file) = scratch(name);
            std::fs::write(&file, bad).unwrap();
            assert_eq!(shown(&load_from(&file)), defaults());
            assert_eq!(kept(&dir, "corrupt"), [bad.to_vec()], "{name}");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_second_unusable_file_never_replaces_the_copy_of_the_first() {
        // Both within the same second: the names must still differ.
        let (dir, file) = scratch("twice");
        let (first, second) = (&b"{ first"[..], &b"{ second"[..]);
        std::fs::write(&file, first).unwrap();
        load_from(&file);
        std::fs::write(&file, second).unwrap();
        load_from(&file);
        let mut copies = kept(&dir, "corrupt");
        copies.sort();
        assert_eq!(copies, [first.to_vec(), second.to_vec()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn something_that_is_not_a_readable_file_is_the_defaults_and_is_left_alone() {
        // A directory in the file's place: a read error that is not "not found".
        let (dir, file) = scratch("unreadable");
        std::fs::create_dir(&file).unwrap();
        assert_eq!(shown(&load_from(&file)), defaults());
        assert_eq!(names(&dir), ["settings.json"]);
        assert!(file.is_dir());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Opens `path` the way a process that shares nothing does: nobody else can
    /// read or write it until the handle is dropped.
    #[cfg(windows)]
    fn locked(path: &Path) -> std::fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).share_mode(0).open(path).unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_could_not_be_read_is_set_aside_before_it_is_saved_over() {
        let (dir, file) = scratch("locked-then-free");
        std::fs::write(&file, CUSTOM).unwrap();
        let lock = locked(&file);
        let loaded = load_from(&file);
        assert_eq!(shown(&loaded), defaults());
        drop(lock);

        save_to(&file, &loaded).unwrap();
        assert_eq!(kept(&dir, "unread"), [CUSTOM.as_bytes().to_vec()]);
        assert_eq!(shown(&load_from(&file)), defaults());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_still_cannot_be_read_is_not_saved_over() {
        let (dir, file) = scratch("locked");
        std::fs::write(&file, CUSTOM).unwrap();
        let lock = locked(&file);
        let loaded = load_from(&file);
        assert!(save_to(&file, &loaded).is_err());
        drop(lock);
        assert_eq!(std::fs::read(&file).unwrap(), CUSTOM.as_bytes());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn what_could_not_be_read_is_never_saved_over_unseen() {
        // The same as the two locked-file tests above, on every platform: a
        // directory in the file's place cannot be read either.
        let (dir, file) = scratch("unread");
        std::fs::create_dir(&file).unwrap();
        let loaded = load_from(&file);

        // Still unreadable: the save is refused and nothing is touched.
        assert!(save_to(&file, &loaded).is_err());
        assert!(file.is_dir());
        assert_eq!(names(&dir), ["settings.json"]);

        // Readable by now: kept aside first, and only then saved over.
        std::fs::remove_dir(&file).unwrap();
        std::fs::write(&file, CUSTOM).unwrap();
        save_to(&file, &loaded).unwrap();
        assert_eq!(kept(&dir, "unread"), [CUSTOM.as_bytes().to_vec()]);
        assert_eq!(shown(&load_from(&file)), defaults());
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── Copies set aside ──────────────────────────────────────────────────────

    #[test]
    fn an_unusable_file_is_set_aside_once_however_often_it_is_loaded() {
        let (dir, file) = scratch("once");
        std::fs::write(&file, b"{ broken").unwrap();
        for _ in 0..3 {
            load_from(&file);
        }
        assert_eq!(kept(&dir, "corrupt"), [b"{ broken".to_vec()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn copies_made_within_the_same_second_are_numbered_and_none_is_written_over() {
        let (dir, file) = scratch("numbered");
        let stamp = "20260102-030405";
        let contents = [&b"one"[..], &b"two"[..], &b"three"[..]];
        let copies: Vec<PathBuf> = contents
            .iter()
            .map(|bytes| set_aside_as(&file, "corrupt", stamp, bytes, write_whole).unwrap())
            .collect();

        let named = |suffix: &str| dir.join(format!("settings.json.corrupt-{stamp}{suffix}"));
        assert_eq!(copies, [named(""), named("-1"), named("-2")]);
        for (copy, bytes) in copies.iter().zip(contents) {
            assert_eq!(std::fs::read(copy).unwrap(), bytes);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_copy_that_could_not_be_written_whole_is_removed() {
        fn half_then_fail(file: &mut std::fs::File, bytes: &[u8]) -> std::io::Result<()> {
            use std::io::Write;
            file.write_all(&bytes[..bytes.len() / 2])?;
            Err(std::io::Error::other("the disk is full"))
        }
        let (dir, file) = scratch("half");
        let copy = set_aside_as(&file, "corrupt", "20260102-030405", b"all of it", half_then_fail);
        assert!(copy.is_err());
        assert!(names(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_field_name_cannot_start_a_line_of_its_own_in_the_log() {
        let forged = "volume\r\n2026-01-02 03:04:05 hook id=1 answered allow";
        let line = unusable_field(forged);
        assert!(!line.contains(['\r', '\n']));
        assert!(line.contains(r"volume\r\n2026-01-02"));
    }

    // ── Writing ───────────────────────────────────────────────────────────────

    /// A dotfiles setup keeps the real file elsewhere and links to it.
    #[cfg(unix)]
    #[test]
    fn a_save_through_a_symlink_keeps_the_link_and_writes_its_target() {
        let (dir, file) = scratch("symlink");
        let real = dir.join("dotfiles-settings.json");
        std::fs::write(&real, CUSTOM).unwrap();
        std::os::unix::fs::symlink(&real, &file).unwrap();

        save_to(&file, &Settings::default()).unwrap();
        assert!(std::fs::symlink_metadata(&file).unwrap().file_type().is_symlink());
        assert_eq!(shown(&parse(&std::fs::read(&real).unwrap()).unwrap()), defaults());
        assert_eq!(names(&dir), ["dotfiles-settings.json", "settings.json"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn every_field_survives_a_save_and_a_load() {
        let (dir, file) = scratch("round-trip");
        let settings: Settings = serde_json::from_str(CUSTOM).unwrap();
        save_to(&file, &settings).unwrap();
        assert_eq!(shown(&load_from(&file)), custom());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_file_holds_the_camel_case_keys_the_front_end_uses() {
        let (dir, file) = scratch("keys");
        save_to(&file, &Settings::default()).unwrap();
        let written: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let keys: Vec<&str> = written.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "soundEnabled",
                "soundVolume",
                "autoCloseInterval",
                "openOnHover",
                "alertsFromAllPills",
                "absenceInterval",
                "activeIntegrations",
                "mainPill",
                "screen",
                "autostart",
                "hooksInstalled",
                "model",
                "showPlanInNotch",
                "showPlanInCompactIsland",
                "planRelayInstalled",
                "showCodexPlanInNotch",
                "chatProvider",
                "chatModels",
                "chatSubscriptions",
                "ollamaUrl",
                "lmstudioUrl",
                "customUrl",
                "shortcuts",
                "mochiOutfit",
                "pillColors",
                "language",
                "desktopMochi",
                "phoneLink",
                "phoneChat",
                "phoneChatModels",
                "phoneDetails",
                "phoneAnswers",
                "phoneDiffs",
                "phoneUsage",
                "phoneRecap",
                "phoneLaunch",
                "phoneServices",
                "phoneRelay",
                "phoneRelayUrl",
                "showClock",
                "clickOpensWindow",
                "closedIsland",
                "smartNotch",
                "visibility",
                "notchStyle",
                "notchScale",
                "showBattery",
                "showBatteryPercentage",
                "showTabChat",
                "showTabShelf",
                "showTabDrop",
                "showTabLaunch",
                "agyApprovalsEnabled",
                "coudropDownloadDir",
                "companionName",
                "companionSetupCompleted",
                "voiceProvider",
                "voiceLocalRuntime",
                "voiceLocalModel",
                "voiceCapabilities",
                "voiceWorkspaceRoots",
                "voiceBrowserAllowedDomains",
                "voiceLocalAllowWeb",
                "voiceSidecarPython",
                "voiceExecutionMode",
                "fullPcAccess",
            ]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn full_pc_access_session_and_timed_grants_expire_on_launch() {
        let mut s = Settings::default();
        s.full_pc_access.enabled = true;
        s.full_pc_access.duration_mode = "session".into();
        assert!(s.expire_full_pc_access_if_needed(1_000_000, true));
        assert!(!s.full_pc_access.enabled);

        s.full_pc_access.enabled = true;
        s.full_pc_access.duration_mode = "timed_15m".into();
        s.full_pc_access.expires_at_ms = Some(500_000);
        assert!(s.expire_full_pc_access_if_needed(1_000_000, false));
        assert!(!s.is_full_pc_access_active_at(1_000_000));
    }

    #[test]
    fn a_save_replaces_the_file_that_was_there() {
        let (dir, file) = scratch("replace");
        std::fs::write(&file, CUSTOM).unwrap();
        save_to(&file, &Settings::default()).unwrap();
        assert_eq!(shown(&load_from(&file)), defaults());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_leaves_nothing_but_settings_json_behind() {
        let (dir, file) = scratch("tidy");
        save_to(&file, &Settings::default()).unwrap();
        save_to(&file, &Settings::default()).unwrap();
        assert_eq!(names(&dir), ["settings.json"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_temporary_file_that_cannot_be_written_leaves_the_original_alone() {
        // The new contents go to a file beside the target first. With a
        // directory squatting on that name, the write cannot even start.
        let (dir, file) = scratch("blocked");
        std::fs::write(&file, CUSTOM).unwrap();
        let temp = dir.join(format!("settings.json.coucou-{}", std::process::id()));
        std::fs::create_dir(&temp).unwrap();

        assert!(save_to(&file, &Settings::default()).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), CUSTOM.as_bytes());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_saves_never_collide() {
        let (dir, file) = scratch("concurrent");
        let handles: Vec<_> = (0..20)
            .map(|i| {
                let path = file.clone();
                std::thread::spawn(move || {
                    let mut s = Settings::default();
                    s.sound_volume = (i as f64) * 0.05;
                    save_to(&path, &s)
                })
            })
            .collect();

        for h in handles {
            assert!(h.join().unwrap().is_ok());
        }

        // Must still be valid settings that load cleanly without corruption
        let loaded = load_from(&file);
        assert!(loaded.sound_volume >= 0.0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── Companion identity, validation & migration ────────────────────────────

    #[test]
    fn companion_name_validation_accepts_unicode_and_emoji_and_rejects_invalid() {
        assert_eq!(validate_companion_name("Nova").unwrap(), "Nova");
        assert_eq!(validate_companion_name("  Kira   🦊 \n\t ").unwrap(), "Kira 🦊");
        assert_eq!(validate_companion_name("ひかり").unwrap(), "ひかり");
        assert_eq!(validate_companion_name("José-María").unwrap(), "José-María");
        assert_eq!(validate_companion_name("नव्या").unwrap(), "नव्या");
        assert_eq!(validate_companion_name("نور").unwrap(), "نور");

        // Control chars are stripped safely; empty/whitespace fails.
        assert!(validate_companion_name("").is_err());
        assert!(validate_companion_name("   \t\r\n  ").is_err());
        assert!(validate_companion_name("\u{0007}\u{001B}").is_err());
        assert_eq!(validate_companion_name("No\u{0007}va").unwrap(), "Nova");

        // Max grapheme limit (24 clusters): multi-codepoint emoji counts as 1 cluster.
        let exactly_24 = "👨‍🚀".repeat(24);
        assert_eq!(companion_grapheme_len(&exactly_24), 24);
        assert!(validate_companion_name(&exactly_24).is_ok());

        let too_long = "a".repeat(COMPANION_NAME_MAX_GRAPHEMES + 1);
        assert!(validate_companion_name(&too_long).is_err());
        assert_eq!(companion_grapheme_len(&sanitize_companion_name(&too_long)), 24);
    }

    #[test]
    fn fresh_install_requires_onboarding_and_persists_chosen_name() {
        let (dir, file) = scratch("companion-fresh");
        let initial = load_with_migration(&file);
        assert!(initial.needs_companion_onboarding());
        assert_eq!(initial.companion_name, "");
        assert_eq!(initial.resolved_companion_name(), DEFAULT_COMPANION_NAME);

        let mut updated = initial.clone();
        updated.companion_name = validate_companion_name("  Aurora ✨ ").unwrap();
        updated.companion_setup_completed = true;
        save_to(&file, &updated).unwrap();

        let reloaded = load_with_migration(&file);
        assert!(!reloaded.needs_companion_onboarding());
        assert_eq!(reloaded.companion_name, "Aurora ✨");
        assert_eq!(reloaded.resolved_companion_name(), "Aurora ✨");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn existing_install_without_companion_fields_migrates_without_onboarding_or_loss() {
        let (dir, file) = scratch("companion-legacy");
        let legacy = json!({
            "soundEnabled": false,
            "language": "fr",
            "hooksInstalled": true,
            "mochiOutfit": "crown"
        });
        std::fs::write(&file, serde_json::to_vec(&legacy).unwrap()).unwrap();

        let migrated = load_with_migration(&file);
        assert!(!migrated.needs_companion_onboarding(), "existing users must not be forced into onboarding");
        assert!(migrated.companion_setup_completed);
        assert_eq!(migrated.companion_name, DEFAULT_COMPANION_NAME);
        assert_eq!(migrated.resolved_companion_name(), DEFAULT_COMPANION_NAME);
        // Existing settings preserved intact
        assert!(!migrated.sound_enabled);
        assert_eq!(migrated.language, "fr");
        assert!(migrated.hooks_installed);
        assert_eq!(migrated.mochi_outfit, "crown");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_companion_fields_recover_safely_without_losing_preferences() {
        let (dir, file) = scratch("companion-corrupt");
        let payload = json!({
            "soundEnabled": false,
            "companionName": 12345,
            "companionSetupCompleted": "yes",
            "model": "claude-haiku-4-5"
        });
        std::fs::write(&file, serde_json::to_vec(&payload).unwrap()).unwrap();

        let recovered = load_with_migration(&file);
        assert!(!recovered.sound_enabled);
        assert_eq!(recovered.model, "claude-haiku-4-5");
        assert_eq!(recovered.companion_name, "");
        assert_eq!(recovered.resolved_companion_name(), DEFAULT_COMPANION_NAME);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
