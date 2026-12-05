// Coucou for Windows — app wiring and the commands the island calls.

mod agent_hooks;
mod agents;
mod agy_approvals;
mod agy_rules;
mod chat;
mod claude;
mod claude_code;
mod cli_relay;
mod codex_plan;
mod companion_ai;
mod config_file;
mod desktop;
mod files;
mod fileshelf;
mod flow;
mod github;
mod herdr;
mod hooks;
mod i18n;
mod identity;
mod integrations;
mod calcom;
mod clipboard;
mod coudrop;
mod island;
mod launch;
mod local_chat;
mod log;
mod mail;
mod net;
mod notes;
mod notifications;
mod openai_compat;
mod phone_link;
mod pipe;
mod platform;
mod power;
#[cfg(target_os = "linux")]
mod portal;
mod presence;
mod recap;
mod secrets;
mod session_window;
mod settings;
mod shortcuts;
mod single_instance;
mod smart_notch;
mod sounds;
mod speech;
mod spotify;
mod startup;
mod tray;
mod update;
mod voice;
#[cfg(windows)]
mod webview_drop;
mod webview_memory;
mod whatsapp;
mod yandex_music;

use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
#[cfg(not(windows))]
use tauri_plugin_autostart::{MacosLauncher};

use chat::{Chat, ChatContext, ChatReply, ModelInfo};
use files::DroppedFile;
use hooks::{HookPreview, HookStatus};
use island::{PollGate, ScreenInfo};
use pipe::Pending;
use settings::Settings;

pub struct Shared {
    pub settings: Mutex<Settings>,
    pub gate: Arc<PollGate>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootInfo {
    settings: Settings,
    screen: ScreenInfo,
    version: String,
    hook_path: String,
    /// False where the OS has no global cursor (Wayland): the page then reports
    /// the cursor from its own mouse events.
    cursor_poll: bool,
    /// GNOME's top panel height (logical px), 0 elsewhere: see island::top_panel.
    top_panel: f64,
    battery: power::BatteryStatusDto,
}

#[tauri::command]
fn boot(app: AppHandle, shared: State<Shared>) -> BootInfo {
    let mut settings = shared.settings.lock().unwrap().clone();
    // The real state of ~/.claude/settings.json wins over whatever we stored.
    let hooks_status = hooks::status();
    settings.hooks_installed = hooks_status.installed;
    settings.plan_relay_installed = hooks_status.plan_relay_installed;
    let screen = island::screen_info(&app, &settings.screen);
    let top_panel = island::top_panel(&app, &settings.screen);
    let battery = power::get_authoritative_status();
    log::line(format!(
        "[coucou] boot() providing initial battery snapshot: {}% (charging: {}, has_battery: {})",
        battery.percent, battery.charging, battery.has_battery
    ));
    BootInfo {
        settings,
        screen,
        version: env!("CARGO_PKG_VERSION").to_string(),
        hook_path: settings::hook_exe_path().to_string_lossy().to_string(),
        cursor_poll: platform::CURSOR_POLL,
        top_panel,
        battery,
    }
}

#[tauri::command]
fn save_settings(app: AppHandle, shared: State<Shared>, settings: Settings) {
    let (settings, screen_changed, autostart_changed, shortcuts_changed, voice_changed) = {
        let mut current = shared.settings.lock().unwrap();
        let screen_changed = current.screen != settings.screen;
        let autostart_changed = current.autostart != settings.autostart;
        let shortcuts_changed = current.shortcuts != settings.shortcuts;
        let full_pc_changed = current.full_pc_access != settings.full_pc_access;
        let voice_changed = current.voice_provider != settings.voice_provider
            || current.voice_execution_mode != settings.voice_execution_mode
            || current.voice_local_runtime != settings.voice_local_runtime
            || current.voice_local_model != settings.voice_local_model
            || current.ollama_url != settings.ollama_url
            || current.lmstudio_url != settings.lmstudio_url
            || current.custom_url != settings.custom_url
            || current.chat_models != settings.chat_models
            || current.model != settings.model
            || current.language != settings.language
            || current.voice_capabilities != settings.voice_capabilities
            || current.voice_workspace_roots != settings.voice_workspace_roots
            || current.voice_browser_allowed_domains != settings.voice_browser_allowed_domains
            || current.voice_local_allow_web != settings.voice_local_allow_web
            || current.voice_sidecar_python != settings.voice_sidecar_python
            || full_pc_changed;
        // Where Mochi sits on the desktop is desktop.rs's to say, not a webview's.
        let mut settings = settings.clone();
        settings.desktop_mochi = current.desktop_mochi.clone();
        // Same for the phone link: only its own commands turn it on or off.
        settings.phone_link = current.phone_link;
        settings.phone_chat = current.phone_chat;
        settings.phone_details = current.phone_details;
        settings.phone_answers = current.phone_answers;
        settings.phone_diffs = current.phone_diffs;
        settings.phone_usage = current.phone_usage;
        settings.phone_recap = current.phone_recap;
        settings.phone_launch = current.phone_launch;
        settings.phone_services = current.phone_services.clone();
        settings.phone_relay = current.phone_relay;
        settings.phone_relay_url = current.phone_relay_url.clone();
        settings.phone_chat_models = current.phone_chat_models.clone();
        // Antigravity approvals: only their own switch changes them (agy_approvals.rs).
        settings.agy_approvals_enabled = current.agy_approvals_enabled;
        settings.companion_name = settings::sanitize_companion_name(&settings.companion_name);
        if !settings.companion_name.is_empty() {
            settings.companion_setup_completed = true;
        }
        if full_pc_changed {
            let active = settings.is_full_pc_access_active();
            voice::path_guard::record_full_pc_audit(
                if active { "full_pc_enabled" } else { "full_pc_disabled" },
                &settings.full_pc_access.duration_mode,
                true,
                "settings",
                &format!(
                    "drives={} user_folders={} projects={} custom_dirs={} removable={}",
                    settings.full_pc_access.categories.drives,
                    settings.full_pc_access.categories.user_folders,
                    settings.full_pc_access.categories.projects,
                    settings.full_pc_access.categories.custom_dirs,
                    settings.full_pc_access.categories.removable_media,
                ),
            );
        }
        *current = settings;
        (current.clone(), screen_changed, autostart_changed, shortcuts_changed, voice_changed)
    };
    if let Err(err) = settings::save(&settings) {
        log::line(format!("could not save settings: {err}"));
    }
    if autostart_changed {
        if let Err(err) = startup::set_enabled(&app, settings.autostart) {
            log::line(format!("[startup] failed to apply autostart setting: {err}"));
        }
    }
    if screen_changed {
        let collapsed = shared.gate.collapsed.load(Ordering::Relaxed);
        let size = *shared.gate.collapsed_size.lock().unwrap();
        island::apply_geometry(&app, &settings.screen, collapsed.then_some(size));
    }
    integrations::settings_saved(&app, &settings.active_integrations);
    spotify::sync(&app, &settings.active_integrations);
    whatsapp::sync(&settings.active_integrations);
    yandex_music::sync(&app, &settings.active_integrations);
    if shortcuts_changed {
        shortcuts::apply(&app, &settings.shortcuts);
    }
    if i18n::set_picked(&settings.language) {
        language_changed(&app);
    }
    if let Some(win) = app.get_webview_window(desktop::LABEL) {
        let _ = win.set_title(&settings.resolved_companion_name());
    }
    if voice_changed {
        voice::sync(&app);
    }
    // Keep the other window in step (island ⇄ settings window).
    let _ = app.emit("settings-changed", settings);
}

/// The island reports the system's languages at launch, for "System" in
/// Settings → Language (WebView2 and WebKitGTK know them best).
#[tauri::command]
fn set_system_languages(app: AppHandle, languages: Vec<String>) {
    if i18n::set_system(languages) {
        language_changed(&app);
    }
}

/// What Rust labels itself follows the new language: the tray menu and the
/// settings window's title. The webviews switch on their own.
fn language_changed(app: &AppHandle) {
    tray::retitle(app);
    if let Some(window) = app.get_webview_window(HUB_LABEL) {
        let _ = window.set_title("Coucou");
    }
}

/// Hidden island → shrink the window to the invisible wake strip and park the
/// cursor poll; anything else → full panel and 60 Hz polling.
#[tauri::command]
fn set_collapsed(app: AppHandle, shared: State<Shared>, collapsed: bool, width: Option<f64>, height: Option<f64>) {
    let pref = shared.settings.lock().unwrap().screen.clone();
    shared.gate.collapsed.store(collapsed, Ordering::Relaxed);
    // An older page sends no size: the wake strip, as before.
    let raw_w = width.unwrap_or(island::STRIP_W);
    let raw_h = height.unwrap_or(island::STRIP_H);
    let is_strip = width.is_none() || height.is_none() || island::is_wake_strip_size(raw_w, raw_h);
    let size = island::clamp_collapsed((raw_w, raw_h));
    shared.gate.collapsed_interactive.store(collapsed && !is_strip, Ordering::Relaxed);
    *shared.gate.collapsed_size.lock().unwrap() = size;
    // The poll stops first: a tick of it after this could make the closed
    // island click-through again (see spawn_cursor_poll).
    if collapsed {
        shared.gate.set_active(false);
    }
    island::apply_geometry(&app, &pref, collapsed.then_some(size));
    // The closed island must always take the mouse, and a resize invalidates the flag.
    island::refresh_click_through(&app, &shared.gate);
    shared.gate.set_active(!collapsed);
    platform::set_pointer_watch(!collapsed);
}

/// The front end pushes the island shape; Rust decides click-through from it.
#[tauri::command]
fn set_island_rect(app: AppHandle, shared: State<Shared>, x: f64, y: f64, width: f64, height: f64) {
    shared.gate.set_rect(island::IslandRect { x, y, w: width, h: height });
    // Without the cursor poll the input region is the click-through: it follows the island.
    // On Windows, also immediately restore click-through when the visible rect clears.
    if !platform::CURSOR_POLL || width <= 0.0 {
        island::refresh_click_through(&app, &shared.gate);
    }
}

#[tauri::command]
fn focus_window(app: AppHandle, focused: bool) {
    let Some(win) = island::window(&app) else { return };
    platform::set_activating(&win, focused);
    if focused {
        let _ = win.set_focus();
    }
}

/// A keyboard shortcut opened the island: it keeps the keyboard until it folds.
#[tauri::command]
fn grab_keyboard(app: AppHandle) {
    let Some(win) = island::window(&app) else { return };
    platform::grab_keyboard(&win);
    let _ = win.set_focus();
}

#[tauri::command]
fn reposition(app: AppHandle, shared: State<Shared>) {
    let pref = shared.settings.lock().unwrap().screen.clone();
    let collapsed = shared.gate.collapsed.load(Ordering::Relaxed);
    let size = *shared.gate.collapsed_size.lock().unwrap();
    island::apply_geometry(&app, &pref, collapsed.then_some(size));
}

/// Notifies Rust that the island webview has mounted, its intro/assets are ready,
/// and the transparent composition frame is drawn. This allows showing the native
/// window smoothly with zero black flashes or un-hydrated clipping.
#[tauri::command]
fn island_ready(app: AppHandle, shared: State<Shared>) {
    if let Some(win) = island::window(&app) {
        let pref = shared.settings.lock().unwrap().screen.clone();
        let collapsed = shared.gate.collapsed.load(Ordering::Relaxed);
        let size = *shared.gate.collapsed_size.lock().unwrap();
        island::apply_geometry(&app, &pref, collapsed.then_some(size));
        island::refresh_click_through(&app, &shared.gate);
        platform::set_overlay_visible(&win, true);
        log::line("[coucou] island_ready received — native window shown smoothly");
    }
}

/// The panel is laid out in CSS px against the window's own scale. If the webview
/// reports a different devicePixelRatio (it ends up bigger than the window and gets
/// cut), correct its zoom so one CSS px is one logical px again.
#[tauri::command]
fn fit_zoom(app: AppHandle, dpr: f64) -> bool {
    let Some(win) = island::window(&app) else { return false };
    let scale = win.scale_factor().unwrap_or(1.0);
    static ZOOM: std::sync::Mutex<f64> = std::sync::Mutex::new(1.0);
    let mut zoom = ZOOM.lock().unwrap();
    if let Some(new_zoom) = island::calculate_zoom_correction(*zoom, scale, dpr) {
        *zoom = new_zoom;
        log::line(format!("webview dpr {dpr} != window scale {scale} — setting zoom {new_zoom:.3}"));
        let _ = win.set_zoom(new_zoom);
        true
    } else {
        false
    }
}


/// The displays the island can be pinned to, for Settings.
#[tauri::command]
fn list_monitors(app: AppHandle) -> Vec<island::MonitorChoice> {
    island::monitor_choices(&app)
}

/// The user's own skins: every `*.json` in <config>/skins, as text for the page to
/// check. The folder is made on first use, so there is somewhere to drop a file.
/// Capped, so a stray folder of thousands of files costs nothing.
#[tauri::command]
fn user_skins() -> Vec<String> {
    let dir = settings::config_dir().join("skins");
    let _ = std::fs::create_dir_all(&dir);
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
        .collect();
    files.sort();
    files
        .into_iter()
        .take(64)
        .filter(|p| std::fs::metadata(p).map(|m| m.len() <= 64 * 1024).unwrap_or(false))
        .filter_map(|p| std::fs::read_to_string(p).ok())
        .collect()
}

/// Opens the user's skins folder in the file manager.
#[tauri::command]
fn open_skins_folder() {
    let dir = settings::config_dir().join("skins");
    let _ = std::fs::create_dir_all(&dir);
    platform::reveal_folder(&dir.to_string_lossy());
}

#[tauri::command]
fn open_url(url: String) {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    platform::open_url(&url);
}

/// Opens a GitLab link only when it belongs to the configured instance. This
/// also covers self-hosted installations without exposing their token.
#[tauri::command]
fn open_gitlab_url(url: String) {
    let base = secrets::get("gitlab-url").unwrap_or_else(|| "https://gitlab.com".into());
    let (Ok(target), Ok(instance)) = (reqwest::Url::parse(&url), reqwest::Url::parse(base.trim())) else { return };
    if is_forge_instance_url(&target, &instance) {
        open_url(url);
    }
}

fn is_forge_instance_url(target: &reqwest::Url, instance: &reqwest::Url) -> bool {
    if !matches!(target.scheme(), "http" | "https")
        || target.scheme() != instance.scheme()
        || target.host_str() != instance.host_str()
        || target.port_or_known_default() != instance.port_or_known_default()
    {
        return false;
    }
    let base = instance.path().trim_end_matches('/');
    base.is_empty() || target.path() == base || target.path().starts_with(&format!("{base}/"))
}

/// The configured Gitea address is a credential-store value, so the island
/// asks Rust to open it instead of ever receiving it.
#[tauri::command]
fn open_gitea() {
    if let Some(url) = secrets::get("gitea-url") {
        open_url(url);
    }
}

#[tauri::command]
fn open_gitea_url(url: String) {
    let (Ok(target), Some(base)) = (reqwest::Url::parse(&url), secrets::get("gitea-url")) else { return };
    let Ok(instance) = reqwest::Url::parse(&base) else { return };
    if is_forge_instance_url(&target, &instance) {
        open_url(url);
    }
}

/// The editor "Open terminal" and the diff card's ↗ hand a folder or a file to:
/// `code` when it is on PATH, else Zed. Zed's launcher is `zeditor` on NixOS,
/// Arch and most packages, and `zed` from its own installer, which puts it in
/// the user's home. A bare `zed` elsewhere is not taken: ZFS ships a daemon of
/// that name.
fn editor_launcher() -> Option<std::path::PathBuf> {
    platform::find_on_path("code")
        .or_else(|| platform::find_on_path("zeditor"))
        .or_else(|| platform::find_on_path("zed").filter(|p| zed_is_the_users_own(p, &platform::home_dir())))
}

fn zed_is_the_users_own(launcher: &std::path::Path, home: &std::path::Path) -> bool {
    launcher.starts_with(home)
}

/// "Open terminal" opens the working folder in VS Code (or Zed) when `code` (or
/// `zeditor`) is on PATH, and falls back to the file manager otherwise.
#[tauri::command]
fn open_in_vscode(path: Option<String>) -> bool {
    // No shell anywhere near this. The path is a project folder chosen by
    // whoever is using Claude Code, and a shell would happily read `&`, `^`, `%`
    // or `$` in a folder name as syntax. Finding the launcher ourselves and
    // handing the path over as a separate argument keeps it a path.
    let path = path.filter(|p| !p.is_empty());
    // It arrives in a hook payload: only an existing folder, given by its full
    // path, goes any further. `code` would read `--something` as an option, and
    // xdg-open would launch a file with whatever handles its type.
    if let Some(p) = path.as_deref() {
        let p = std::path::Path::new(p);
        if !(p.is_absolute() && p.is_dir()) {
            return false;
        }
    }
    if let Some(code) = editor_launcher() {
        let mut cmd = Command::new(code);
        if let Some(p) = path.as_deref() {
            cmd.arg(p);
        }
        if platform::no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    if let Some(p) = path.as_deref() {
        platform::reveal_folder(p);
    }
    false
}

/// "Open terminal": brings forward the terminal or editor window the session
/// runs in, when it was found (see session_window.rs); otherwise opens the
/// folder in VS Code, as before. A session in herdr also gets its pane selected,
/// and never falls back to VS Code.
#[tauri::command]
fn open_session(session_id: Option<String>, path: Option<String>) -> bool {
    let in_herdr = session_id.as_deref().is_some_and(herdr::focus);
    let Some(owners) = session_id.as_deref().and_then(session_window::lookup) else {
        return in_herdr || open_in_vscode(path);
    };
    let folder = path.as_deref().map(session_window::folder_name).unwrap_or_default().to_string();
    #[cfg(windows)]
    {
        if platform::focus_session_window(&owners, &folder) || in_herdr {
            return true;
        }
        open_in_vscode(path)
    }
    // Linux asks the display server, KWin or the terminal, which can take a
    // moment: never on the UI thread a sync command runs on. VS Code still
    // opens when none of them could bring the window forward.
    #[cfg(target_os = "linux")]
    {
        std::thread::spawn(move || {
            if !platform::focus_session_window(&owners, &folder) && !in_herdr {
                open_in_vscode(path);
            }
        });
        true
    }
}

/// The Claude Desktop pill's target: the Claude app (Windows, and Linux with
/// Anthropic's .deb).
#[tauri::command]
fn open_claude_desktop() -> bool {
    platform::open_claude_desktop()
}

/// The file behind a live diff, if it may be handed to the editor: an existing
/// regular file given by its full path. Anything else — a relative path, a
/// folder, a path `code` could read as an option — goes no further.
fn diff_file(path: &str) -> Option<&std::path::Path> {
    let p = std::path::Path::new(path);
    (p.is_absolute() && p.is_file()).then_some(p)
}

/// The diff card's ↗: opens the edited file in VS Code (or Zed) when `code` is on PATH,
/// otherwise shows its folder. The file itself is never opened by its type —
/// xdg-open or Explorer would run a script that Claude just wrote.
#[tauri::command]
fn open_file_in_vscode(path: String) -> bool {
    let Some(file) = diff_file(&path) else { return false };
    if let Some(code) = editor_launcher() {
        let mut cmd = Command::new(code);
        cmd.arg(file);
        if platform::no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    if let Some(folder) = file.parent().filter(|d| d.is_dir()) {
        platform::reveal_folder(&folder.to_string_lossy());
    }
    false
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Tray → Pause. Paused means paused: the pollers stop talking to the network,
/// not just the island stopping showing things.
#[tauri::command]
fn set_paused(paused: bool) {
    integrations::set_paused(paused);
}

// ── Claude Code hooks ─────────────────────────────────────────────────────────

#[tauri::command]
fn hooks_status() -> HookStatus {
    hooks::status()
}

/// Pill ID → whether that agent's hooks reach Coucou. Read-only.
#[tauri::command]
fn agent_hooks_status() -> std::collections::HashMap<String, bool> {
    agent_hooks::status()
}

/// Returns the diff the user has to look at before anything is written.
#[tauri::command]
fn hooks_preview(install: bool) -> Result<HookPreview, String> {
    hooks::preview(install)
}

/// Only ever called from an explicit click in the settings window.
#[tauri::command]
fn hooks_apply(
    app: AppHandle,
    shared: State<Shared>,
    install: bool,
    fingerprint: String,
) -> Result<String, String> {
    // The fingerprint comes from the preview the user actually looked at, so a
    // settings.json that changed in between is refused rather than overwritten.
    let backup = hooks::write(install, &fingerprint)?;
    let updated = {
        let mut current = shared.settings.lock().unwrap();
        current.hooks_installed = install;
        if let Err(err) = settings::save(&current) {
            log::line(format!("could not save settings: {err}"));
        }
        current.clone()
    };
    let _ = app.emit("settings-changed", updated);
    Ok(backup)
}

// ── Other agents' hooks and plugins ──────────────────────────────────────────

#[tauri::command]
fn agent_hooks_list() -> Vec<agents::AgentStatus> {
    agents::list()
}

/// The diff the user has to look at before anything is written.
#[tauri::command]
fn agent_hooks_preview(agent: String, install: bool) -> Result<config_file::Plan, String> {
    agents::preview(&agent, install)
}

/// Only ever called from an explicit click in the settings window, with the
/// fingerprint of the preview the user looked at.
#[tauri::command]
fn agent_hooks_apply(agent: String, install: bool, fingerprint: String) -> Result<String, String> {
    let backups = agents::apply(&agent, install, &fingerprint)?;
    let done = if install { "installed" } else { "removed" };
    log::line(format!("agent hooks {done} for {agent}"));
    Ok(backups)
}

// ── Plan usage ────────────────────────────────────────────────────────────────

/// The diff of putting the plan usage relay into (or taking it out of) the
/// status line, before anything is written.
#[tauri::command]
fn status_line_preview(install: bool) -> Result<HookPreview, String> {
    hooks::status_line_preview(install)
}

/// Only ever called from an explicit click in the settings window.
#[tauri::command]
fn status_line_apply(
    app: AppHandle,
    shared: State<Shared>,
    install: bool,
    fingerprint: String,
) -> Result<String, String> {
    let backup = hooks::status_line_write(install, &fingerprint)?;
    let updated = {
        let mut current = shared.settings.lock().unwrap();
        current.plan_relay_installed = install;
        // As on the Mac: taking the relay out turns the pill off with it.
        if !install {
            current.show_plan_in_notch = false;
            current.show_plan_in_compact_island = false;
        }
        if let Err(err) = settings::save(&current) {
            log::line(format!("could not save settings: {err}"));
        }
        current.clone()
    };
    let _ = app.emit("settings-changed", updated);
    Ok(backup)
}

/// Codex plan usage, asked of the Codex CLI (`codex app-server`) when its pill
/// shows. Off the main thread: it can take a few seconds.
#[tauri::command]
async fn codex_plan_usage() -> Option<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(codex_plan::read).await.ok().flatten()
}

#[tauri::command]
fn approval_decision(app: AppHandle, request_id: String, decision: String) {
    recap::record_decision(&app, &request_id, &decision);
    pipe::answer(&app, &request_id, &decision);
}

/// An option picked on the island for a question Claude Code asked.
#[tauri::command]
fn approval_answer(
    app: AppHandle,
    request_id: String,
    answers: std::collections::HashMap<String, serde_json::Value>,
) {
    // An answered question is not an Allow / Deny: nothing for the recap.
    recap::forget_request(&app, &request_id);
    pipe::answer_question(&app, &request_id, &answers);
}

/// The island has the card on screen, so the long wait for a human may begin.
/// Until this arrives the relay only waits a few hundred milliseconds, which is
/// what stops a paused or unresponsive island from freezing Claude Code.
#[tauri::command]
fn approval_ack(app: AppHandle, request_id: String) {
    pipe::acknowledge(&app, &request_id);
}

/// Nobody can act on this request — the island is paused, or another card is
/// already up. Claude Code falls back to asking in the terminal immediately.
#[tauri::command]
fn approval_decline(app: AppHandle, request_id: String) {
    recap::forget_request(&app, &request_id);
    pipe::decline(&app, &request_id);
}

// ── Chat, files and secrets ───────────────────────────────────────────────────

/// One chat turn with the provider picked in the chat view. API keys and any
/// file bytes stay on the Rust side.
#[tauri::command]
async fn chat_send(
    app: AppHandle,
    shared: State<'_, Shared>,
    chat: State<'_, Chat>,
    query: String,
    context: Option<ChatContext>,
    mail: Option<bool>,
) -> Result<ChatReply, String> {
    let settings = shared.settings.lock().unwrap().clone();
    // The chat's Mail switch: the latest Outlook messages ride under the request, and the
    // system prompt says how to write a plan (mail/plan.rs) that runs only after a click.
    if mail == Some(true) {
        let query = mail::decorate(&query).await;
        mail::MAIL_TURN.store(true, std::sync::atomic::Ordering::Relaxed);
        let reply = chat::send(&app, &chat, &settings, query, context).await;
        mail::MAIL_TURN.store(false, std::sync::atomic::Ordering::Relaxed);
        return reply;
    }
    chat::send(&app, &chat, &settings, query, context).await
}

/// The models a provider offers, for the picker in the chat view. Only asked
/// once the user picked that provider, and only with its key or address.
#[tauri::command]
async fn chat_models(shared: State<'_, Shared>, provider: String) -> Result<Vec<ModelInfo>, String> {
    let settings = shared.settings.lock().unwrap().clone();
    chat::models(&settings, &provider).await
}

/// The Claude API settings use their own key even when chat uses a CLI plan.
#[tauri::command]
async fn claude_api_models() -> Result<Vec<ModelInfo>, String> {
    claude::available_models().await
}

/// Settings → Local models → Connect: does the server answer, and with which models?
#[tauri::command]
async fn local_connect(app: AppHandle, provider: String, url: String) -> Result<local_chat::Connected, String> {
    let connected = local_chat::connect(&provider, &url).await?;
    voice::sync(&app);
    Ok(connected)
}

/// Stores the custom server's key for the address typed next to it; it is only
/// ever sent to that address.
#[tauri::command]
fn local_set_key(app: AppHandle, url: String, key: String) -> Result<(), String> {
    local_chat::set_custom_key(&url, &key)?;
    voice::sync(&app);
    Ok(())
}

#[tauri::command]
fn chat_reset(chat: State<Chat>) {
    chat.reset();
}

/// Copies a dropped file into the inbox and reports its name back.
#[tauri::command]
fn ingest_file(path: String) -> Result<DroppedFile, String> {
    files::ingest(&path)
}

/// The island may only ask whether a key exists — never read it.
#[tauri::command]
fn secret_present(key: String) -> bool {
    secrets::present(&key)
}

/// Whether Claude can answer: an API key, or else the user's own Claude Code.
#[tauri::command]
fn claude_ready() -> bool {
    claude::ready()
}

/// Settings → Chat → Your AI subscriptions: each provider's switch and
/// whether its terminal tool is installed (looked up again on every call).
#[tauri::command]
fn subscription_status(shared: State<Shared>) -> Vec<cli_relay::Status> {
    let settings = shared.settings.lock().unwrap().clone();
    cli_relay::status(&settings)
}

/// A switch under "Your AI subscriptions" moved: saved, and both windows told.
#[tauri::command]
fn subscription_set(app: AppHandle, shared: State<Shared>, provider: String, on: bool) -> Vec<cli_relay::Status> {
    let settings = {
        let mut current = shared.settings.lock().unwrap();
        cli_relay::set(&mut current, &provider, on);
        current.clone()
    };
    if let Err(err) = settings::save(&settings) {
        log::line(format!("could not save settings: {err}"));
    }
    let status = cli_relay::status(&settings);
    let _ = app.emit("settings-changed", settings);
    status
}

#[tauri::command]
fn secret_set(app: AppHandle, key: String, value: String) -> Result<(), String> {
    // Bound to its server's address: only local_set_key may store it.
    if key == local_chat::CUSTOM_KEY {
        return Err("use local_set_key".into());
    }
    let before = (key == "github-token").then(|| secrets::get(&key));
    secrets::set(&key, &value)?;
    if key == claude::KEY {
        voice::sync(&app);
    }
    if let Some(before) = before {
        if secrets::get(&key) != before {
            integrations::github_token_changed(&app);
        }
    }
    if key == "gitea-token" || key == "gitea-url" {
        integrations::gitea_credentials_changed(&app);
    }
    if key == "n8n-api-key" || key == "n8n-url" {
        integrations::n8n_credentials_changed(&app);
    }
    let _ = app.emit("secrets-changed", &key);
    Ok(())
}

#[tauri::command]
fn secret_clear(app: AppHandle, key: String) -> Result<(), String> {
    let had = key == "github-token" && secrets::present(&key);
    secrets::clear(&key)?;
    if key == claude::KEY {
        voice::sync(&app);
    }
    if had {
        integrations::github_token_changed(&app);
    }
    if key == "gitea-token" || key == "gitea-url" {
        integrations::gitea_credentials_changed(&app);
    }
    if key == "n8n-api-key" || key == "n8n-url" {
        integrations::n8n_credentials_changed(&app);
    }
    let _ = app.emit("secrets-changed", &key);
    Ok(())
}

/// Opens the configured n8n instance — the URL lives in the Credential Manager.
#[tauri::command]
fn open_n8n() {
    if let Some(url) = secrets::get("n8n-url") {
        open_url(url);
    }
}

/// Refresh buttons in the integration cards.
#[tauri::command]
async fn refresh_integration(app: AppHandle, id: String) {
    integrations::poll_once(app, &id).await;
}

/// The GitHub card was opened: refetch its `section` ("pulse" or "activity")
/// if it is stale. The pollers still decline while the pill is off or paused.
#[tauri::command]
fn github_refresh(section: String) {
    integrations::github_refresh_if_stale(&section);
}

/// Lets the island write to the same log as the Rust side.
#[tauri::command]
fn log_line(message: String) {
    log::line(format!("ui  {message}"));
}

// ── Global shortcuts ──────────────────────────────────────────────────────────

/// How each global shortcut went: registered, taken by another app, and so on.
#[tauri::command]
fn shortcuts_status(app: AppHandle) -> shortcuts::Report {
    shortcuts::status(&app)
}

/// Settings is recording a new combination: let go of ours meanwhile, so the
/// keys reach the recorder instead of running an action. `false` takes them back.
#[tauri::command]
fn shortcuts_suspend(app: AppHandle, shared: State<Shared>, suspended: bool) {
    if suspended {
        shortcuts::suspend(&app);
    } else {
        let stored = shared.settings.lock().unwrap().shortcuts.clone();
        shortcuts::apply(&app, &stored);
    }
}

/// Takes a whole-screen screenshot, copied to clipboard.
#[tauri::command]
fn quick_screenshot() -> Result<(), String> {
    platform::take_screenshot()
}

// ── Settings window ───────────────────────────────────────────────────────────

/// WebView2 allows exactly one browser environment per app, and its options are
/// fixed by whichever webview is created first. Every window must therefore ask
/// for the *same* arguments as the island (see `additionalBrowserArgs` in
/// tauri.conf.json) — a mismatch makes the second window come up blank, with no
/// error anywhere.
pub(crate) const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// In a dev build the pages are served by Vite, so the second window needs the
/// absolute dev URL; a bundled build resolves it inside the app bundle.
fn settings_page_url(app: &AppHandle) -> WebviewUrl {
    #[cfg(dev)]
    if let Some(mut base) = app.config().build.dev_url.clone() {
        base.set_path("/settings.html");
        return WebviewUrl::External(base);
    }
    let _ = app;
    WebviewUrl::App("settings.html".into())
}

/// The Coucou window (Flow dictation, the Notetaker and every setting of the
/// island), labelled "settings" since it grew out of the settings window.
pub const HUB_LABEL: &str = "settings";

/// The Coucou window is created hidden at launch and only ever shown and
/// hidden afterwards. A WebView2 window created later — on the main thread or
/// not — silently comes up blank in this app, so the window that works is the
/// one that exists before the island's webview does.
fn create_settings_window(app: &AppHandle) {
    let url = settings_page_url(app);
    match WebviewWindowBuilder::new(app, HUB_LABEL, url)
        .additional_browser_args(BROWSER_ARGS)
        .title("Coucou")
        .inner_size(1100.0, 720.0)
        .min_inner_size(820.0, 560.0)
        .resizable(true)
        .visible(false)
        .center()
        .build()
    {
        Ok(win) => {
            let this = win.clone();
            win.on_window_event(move |event| match event {
                // Closing it must only hide it, or it could never be reopened.
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = this.hide();
                    set_hub_shown(&this, false);
                    webview_memory::set_low(&this, true);
                }
                // Minimised (a 0×0 resize on Windows) or back from it.
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true) => {
                    let on = this.is_visible().unwrap_or(false) && !this.is_minimized().unwrap_or(false);
                    set_hub_shown(&this, on);
                }
                _ => {}
            });
            webview_memory::set_low(&win, true); // created hidden
        }
        Err(err) => log::line(format!("Coucou window failed: {err}")),
    }
}

/// Whether the Coucou window is on screen (shown and not minimised). Its page
/// animates its canvases only then (hub/hero.ts): WebKitGTK can keep
/// `document.visibilityState` at "visible" for a hidden window, and its
/// animation loop then kept a core busy with the window closed (#792).
static HUB_SHOWN: AtomicBool = AtomicBool::new(false);

fn set_hub_shown(win: &tauri::WebviewWindow, shown: bool) {
    if HUB_SHOWN.swap(shown, Ordering::Relaxed) != shown {
        let _ = win.emit_to(HUB_LABEL, "hub-visible", shown);
    }
}

/// Whether the Coucou window is on screen, for what only it shows.
pub(crate) fn hub_is_shown() -> bool {
    HUB_SHOWN.load(Ordering::Relaxed)
}

/// The page asks once at load, in case it missed the event.
#[tauri::command]
fn hub_shown() -> bool {
    HUB_SHOWN.load(Ordering::Relaxed)
}

static TARGET_HUB_PAGE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[tauri::command]
fn target_hub_page() -> Option<String> {
    TARGET_HUB_PAGE.lock().ok().and_then(|mut g| g.take())
}

pub fn show_settings_window(app: &AppHandle) {
    show_hub(app, Some("general"));
}

/// Shows the Coucou window, on `page` when given ("dictation", "notes",
/// "settings", "general", "shortcuts"…).
pub fn show_hub(app: &AppHandle, page: Option<&str>) {
    if let Some(target) = page {
        if let Ok(mut g) = TARGET_HUB_PAGE.lock() {
            *g = Some(target.to_string());
        }
    }
    let Some(win) = app.get_webview_window(HUB_LABEL) else {
        // Creating it at startup can fail on some machines (WebView2
        // 0x80070578, #775): try again now, on the main thread, where
        // window creation can't deadlock a command.
        log::line("Coucou window missing, creating it again");
        let handle = app.clone();
        let target_page = page.map(str::to_string);
        let _ = app.run_on_main_thread(move || {
            create_settings_window(&handle);
            if let Some(win) = handle.get_webview_window(HUB_LABEL) {
                if let Some(p) = target_page {
                    let _ = handle.emit("hub-page", p.clone());
                    let _ = win.emit_to(HUB_LABEL, "hub-page", p.clone());
                    let _ = win.emit("hub-page", p);
                }
                webview_memory::set_low(&win, false);
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
                #[cfg(windows)]
                if let Ok(hwnd) = win.hwnd() {
                    platform::bring_forward(hwnd.0 as isize);
                }
                set_hub_shown(&win, true);
            }
        });
        return;
    };
    if let Some(page) = page {
        let _ = app.emit("hub-page", page.to_string());
        let _ = win.emit_to(HUB_LABEL, "hub-page", page.to_string());
        let _ = win.emit("hub-page", page.to_string());
    }
    webview_memory::set_low(&win, false);
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        platform::bring_forward(hwnd.0 as isize);
    }
    set_hub_shown(&win, true);
}

/// The argument the login item starts Coucou with.
pub(crate) const AUTOSTART_ARG: &str = "--autostart";
static STARTUP_FINISHED: AtomicBool = AtomicBool::new(false);

/// Coucou started with the computer, not opened by the user: the window stays hidden.
pub fn launched_at_login() -> bool {
    std::env::args().any(|a| a == AUTOSTART_ARG)
}

#[tauri::command]
fn open_settings_window(app: AppHandle, page: Option<String>) {
    show_hub(&app, Some(page.as_deref().unwrap_or("general")));
}

#[tauri::command]
fn log_client_error(source: String, detail: String) {
    log::line(format!("[webview:{source}] {detail}"));
}

fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let thread_name = thread.name().unwrap_or("unnamed");
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown location".to_string());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".to_string()
        };
        let summary = format!(
            "[crash] thread='{thread_name}' panicked at {location}: {payload}"
        );
        log::line(&summary);
        #[cfg(windows)]
        {
            let during_startup = !STARTUP_FINISHED.load(Ordering::Acquire);
            if during_startup && (thread_name == "main" || !launched_at_login()) {
                platform::show_fatal_dialog(
                    "Coucou — Startup Crash",
                    &format!(
                        "Coucou encountered an unexpected error during startup and had to close.\r\n\r\n{}\r\n\r\nDiagnostics log: {}",
                        log::sanitize(&summary),
                        log::log_path().display()
                    ),
                );
            }
        }
        default_hook(info);
    }));
}

pub fn run() {
    install_panic_hook();

    let exe_str = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "<unknown>".into());
    log::line(format!(
        "--- Coucou {} booting (os={}, arch={}, autostart={}, config_dir={}, local_dir={}, exe={}) ---",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
        launched_at_login(),
        settings::config_dir().display(),
        settings::local_dir().display(),
        exe_str,
    ));

    #[cfg(windows)]
    let _single_instance_guard = match single_instance::acquire_or_forward() {
        Some(guard) => guard,
        None => return,
    };

    #[cfg(windows)]
    match tauri::webview_version() {
        Ok(ver) if !ver.trim().is_empty() => {
            log::line(format!("[boot] WebView2 runtime detected: {ver}"));
        }
        Ok(_) => {
            log::line("[boot] fatal: WebView2 version string is empty");
            platform::prompt_webview2_missing(&log::log_path());
            std::process::exit(1);
        }
        Err(err) => {
            log::line(format!("[boot] fatal: Microsoft Edge WebView2 Runtime unavailable: {err}"));
            platform::prompt_webview2_missing(&log::log_path());
            std::process::exit(1);
        }
    }

    platform::prepare_environment();
    let loaded = settings::load();
    i18n::set_picked(&loaded.language);
    log::line(format!(
        "[boot] settings loaded (autostart={}, onboarding_pending={})",
        loaded.autostart,
        loaded.needs_companion_onboarding()
    ));
    let gate = Arc::new(PollGate::new());

    let mut builder = tauri::Builder::default();
    #[cfg(not(windows))]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
                // `coucou --shortcut <action>`: what a desktop's own keyboard
                // settings run where we can't listen for keys ourselves (Wayland).
                match shortcuts::from_args(&argv) {
                    Some(action) => shortcuts::dispatch(app, action),
                    None if argv.iter().any(|a| a == AUTOSTART_ARG) => {
                        log::line("[single-instance] ignored duplicate --autostart activation");
                    }
                    // Opening Coucou again (its shortcut, the Start menu) shows its window.
                    None => show_hub(app, None),
                }
            }))
            .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![AUTOSTART_ARG])));
    }
    // Where no global shortcut can work, the plugin isn't even started.
    if platform::global_shortcuts_blocked().is_none() {
        builder = builder.plugin(shortcuts::plugin());
    }

    let builder = builder
        .manage(Shared {
            settings: Mutex::new(loaded.clone()),
            gate: gate.clone(),
        })
        .manage(Pending::default())
        .manage(Chat::default())
        .manage(shortcuts::Registry::default())
        .manage(recap::load())
        .manage(coudrop::CoudropManager::default())
        .manage(companion_ai::CompanionAiState::default())
        .invoke_handler(tauri::generate_handler![
            boot,
            mail::mail_refresh,
            mail::mail_more,
            mail::mail_search,
            mail::mail_detail,
            mail::mail_open,
            mail::mail_act,
            mail::mail_triage,
            mail::mail_triage_set,
            mail::mail_journal_clear,
            mail::mail_undo,
            mail::mail_plan_show,
            mail::mail_plan_test,
            mail::mail_plan_start,
            mail::mail_plan_cancel,
            save_settings,
            set_system_languages,
            set_collapsed,
            set_island_rect,
            island_ready,
            focus_window,
            grab_keyboard,
            reposition,
            fit_zoom,
            hub_shown,
            list_monitors,
            open_url,
            open_gitlab_url,
            open_gitea,
            open_gitea_url,
            open_in_vscode,
            open_session,
            launch::launch_session,
            launch::pick_folder,
            launch::drop_into_session,
            open_claude_desktop,
            open_file_in_vscode,
            quit_app,
            hooks_status,
            agent_hooks_status,
            hooks_preview,
            hooks_apply,
            agent_hooks_list,
            agent_hooks_preview,
            agent_hooks_apply,
            status_line_preview,
            status_line_apply,
            codex_plan_usage,
            approval_decision,
            approval_answer,
            approval_ack,
            approval_decline,
            agy_approvals::agy_approvals_status,
            agy_approvals::agy_approvals_set_enabled,
            log_line,
            chat_send,
            chat_models,
            claude_api_models,
            local_connect,
            local_set_key,
            chat_reset,
            ingest_file,
            secret_present,
            claude_ready,
            subscription_status,
            subscription_set,
            secret_set,
            secret_clear,
            refresh_integration,
            github_refresh,
            open_n8n,
            open_settings_window,
            user_skins,
            open_skins_folder,
            target_hub_page,
            set_paused,
            shortcuts_status,
            shortcuts_suspend,
            quick_screenshot,
            phone_link::phone_link_status,
            phone_link::phone_link_set_enabled,
            phone_link::phone_link_pairing,
            phone_link::phone_link_new_pairing,
            phone_link::phone_link_publish,
            phone_link::phone_link_publish_question,
            phone_link::phone_link_publish_prefs,
            phone_link::phone_link_publish_room,
            phone_link::phone_answers_status,
            phone_link::phone_answers_set_enabled,
            phone_link::phone_diffs_status,
            phone_link::phone_diffs_set_enabled,
            phone_link::phone_link_send_diff,
            phone_link::phone_usage_status,
            phone_link::phone_usage_set_enabled,
            phone_link::phone_recap_status,
            phone_link::phone_recap_set_enabled,
            phone_link::phone_launch_status,
            phone_link::phone_launch_set_enabled,
            phone_link::phone_link_publish_projects,
            phone_link::phone_relay_status,
            phone_link::phone_relay_set,
            phone_link::phone_relay_set_access,
            phone_link::phone_link_publish_usage,
            phone_link::phone_link_publish_recap,
            phone_link::phone_services_status,
            phone_link::phone_services_set,
            phone_link::phone_link_publish_services,
            phone_link::phone_details_status,
            phone_link::phone_details_set_enabled,
            phone_link::phone_chat_status,
            phone_link::phone_chat_set_enabled,
            phone_link::phone_chat_set_models,
            recap::recap_history,
            recap::recap_prefs,
            recap::recap_set_enabled,
            recap::recap_set_hide_projects,
            recap::recap_mark_shown,
            recap::recap_clear,
            recap::recap_save_png,
            recap::recap_reveal_saved,
            desktop::desktop_mochi_info,
            desktop::desktop_mochi_pick_up,
            desktop::desktop_mochi_carry,
            desktop::desktop_mochi_carry_end,
            desktop::desktop_mochi_drag_begin,
            desktop::desktop_mochi_drag_move,
            desktop::desktop_mochi_drag_end,
            desktop::desktop_mochi_fly_out,
            desktop::desktop_mochi_fly_home,
            desktop::desktop_mochi_set_asleep,
            sounds::custom_sounds,
            sounds::custom_sound,
            sounds::reveal_sounds_folder,
            sounds::reload_sounds,
            spotify::spotify_refresh,
            spotify::spotify_control,
            spotify::spotify_open,
            spotify::spotify_installed,
            whatsapp::whatsapp_island,
            whatsapp::whatsapp_open,
            whatsapp::whatsapp_close,
            whatsapp::whatsapp_open_app,
            whatsapp::whatsapp_accept_call,
            whatsapp::whatsapp_decline_call,
            whatsapp::whatsapp_send,
            whatsapp::whatsapp_ignore,
            whatsapp::whatsapp_unignore,
            whatsapp::whatsapp_settings,
            whatsapp::whatsapp_set_options,
            whatsapp::whatsapp_save_gateway,
            whatsapp::whatsapp_test,
            whatsapp::whatsapp_install,
            yandex_music::yandex_music_refresh,
            yandex_music::yandex_music_control,
            yandex_music::yandex_music_open,
            yandex_music::yandex_music_installed,
            flow::flow_status,
            flow::flow_set_prefs,
            flow::flow_history,
            flow::flow_delete,
            flow::flow_clear,
            flow::flow_stats,
            flow::flow_words,
            flow::flow_set_words,
            flow::flow_snippets,
            flow::flow_set_snippets,
            flow::flow_styles,
            flow::flow_set_styles,
            flow::flow_running_apps,
            flow::flow_copy,
            flow::flow_paste_again,
            flow::flow_models_download,
            flow::flow_models_remove,
            flow::pill_state,
            flow::pill_hot,
            flow::pill_hover,
            flow::pill_action,
            notes::notes_state,
            notes::notes_start,
            notes::notes_stop,
            notes::notes_rename,
            notes::notes_rename_speaker,
            notes::notes_toggle_todo,
            notes::notes_delete,
            notes::notes_summarize,
            notes::notes_retry,
            notes::notes_markdown,
            notes::notes_export,
            voice::voice_done,
            voice::voice_say_native,
            voice::voice_status,
            voice::voice_test_connection,
            voice::voice_local_models,
            voice::voice_cancel,
            voice::voice_emergency_stop,
            voice::voice_capabilities_diagnostics,
            voice::voice_revoke_full_pc_access,
            voice::voice_full_pc_audit,
            update::update_status,
            update::update_set_consent,
            update::update_check,
            update::update_shown,
            update::update_show,
            update::update_later,
            tray::tray_update_hint,
            update::update_dismiss,
            update::update_install,
            update::update_open_page,
            notifications::check_notification_access,
            notifications::request_notification_access,
            presence::get_system_presence,
            identity::get_user_identity,
            smart_notch::get_foreground_window_state,
            power::get_battery_status,
            power::refresh_battery_status,
            coudrop::coudrop_start_receive,
            coudrop::coudrop_cancel,
            coudrop::coudrop_status,
            coudrop::coudrop_get_device,
            coudrop::coudrop_send_files,
            coudrop::coudrop_cancel_send,
            coudrop::coudrop_cancel_batch,
            coudrop::coudrop_get_active_batch,
            coudrop::coudrop_pause_transfer,
            coudrop::coudrop_resume_transfer,
            coudrop::coudrop_cancel_transfer,
            coudrop::coudrop_get_active_transfer,
            coudrop::coudrop_get_history,
            coudrop::coudrop_open_folder,
            coudrop::coudrop_open_file,
            coudrop::coudrop_stage_send_files,
            coudrop::coudrop_pick_download_dir,
            coudrop::coudrop_set_download_dir,
            coudrop::coudrop_get_download_dir,
            coudrop::coudrop_pick_files,
            fileshelf::fileshelf_pick_files,
            fileshelf::fileshelf_open_file,
            fileshelf::fileshelf_reveal_file,
            fileshelf::fileshelf_get_file_info,
            companion_ai::companion_ai_generate,
            companion_ai::companion_ai_cancel,
            companion_ai::companion_probe_health,
            clipboard::clipboard_get_history,
            clipboard::clipboard_copy_item,
            clipboard::clipboard_pin_item,
            clipboard::clipboard_delete_item,
            clipboard::clipboard_clear_history,
            clipboard::clipboard_set_monitoring,
            clipboard::clipboard_is_monitoring,
            clipboard::clipboard_get_image_data,
            log_client_error,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            log::line("[boot] setup starting");
            secrets::warm_up();
            clipboard::start(&handle);
            app.manage(phone_link::PhoneLink::new(handle.clone()));
            if let Err(err) = tray::build(&handle) {
                log::line(format!("[tray] initial tray creation failed (will retry): {err}"));
                let retry_handle = handle.clone();
                std::thread::Builder::new()
                    .name("coucou-tray-retry".into())
                    .spawn(move || {
                        for delay_secs in [2u64, 4, 8, 12] {
                            std::thread::sleep(std::time::Duration::from_secs(delay_secs));
                            let h = retry_handle.clone();
                            let (tx, rx) = std::sync::mpsc::channel();
                            let _ = retry_handle.run_on_main_thread(move || {
                                let ok = tray::build(&h).is_ok();
                                let _ = tx.send(ok);
                            });
                            if rx.recv().unwrap_or(false) {
                                log::line("[tray] tray icon created on retry");
                                break;
                            }
                        }
                    })
                    .ok();
            }
            // Before the island: see create_settings_window.
            create_settings_window(&handle);
            // Same rule for Mochi's desktop window and the dictation pill.
            desktop::setup(&handle);
            flow::setup(&handle);
            notes::setup(&handle);
            power::setup(&handle);

            if let Some(win) = island::window(&handle) {
                // Where Tauri takes the drop itself (Linux), its paths are the
                // ones ingest_file may copy (files.rs).
                win.on_window_event(|event| {
                    if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                        files::allow_dropped(paths.iter().map(|p| p.to_string_lossy().to_string()));
                    }
                });
                platform::make_non_activating(&win);
                platform::set_click_through(&win, true);
                #[cfg(windows)]
                webview_drop::install(&handle);
                island::apply_geometry(&handle, &loaded.screen, None);

                // Do not show the window immediately while WebView2 initializes transparent DirectComposition.
                // The webview signals `island_ready` once the intro and canvas are painted.
                // Failsafe: if the renderer does not signal within 4 seconds, reveal anyway.
                let win_fallback = win.clone();
                let handle_fallback = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(4000));
                    if let Ok(is_vis) = win_fallback.is_visible() {
                        if !is_vis {
                            if let Some(s) = handle_fallback.try_state::<Shared>() {
                                island::refresh_click_through(&handle_fallback, &s.gate);
                            } else {
                                platform::set_click_through(&win_fallback, true);
                            }
                            platform::set_overlay_visible(&win_fallback, true);
                            crate::log::line("[coucou] window shown by startup fallback timer");
                        }
                    }
                });
            }
            gate.collapsed.store(false, Ordering::Relaxed);
            // Nothing drawn yet, so nothing takes the mouse until the page
            // reports the island's shape.
            island::refresh_click_through(&handle, &gate);
            gate.set_active(true);
            island::spawn_cursor_poll(handle.clone(), gate.clone());

            log::line(format!("--- Coucou {} started ---", env!("CARGO_PKG_VERSION")));
            hooks::ensure_hook_exe(&handle);
            pipe::start(handle.clone());
            phone_link::start_if_enabled(&handle);
            integrations::start(handle.clone());
            mail::start(handle.clone());
            spotify::sync(&handle, &loaded.active_integrations);
            // WhatsApp (experimental): nothing runs unless it is turned on and its pill is active.
            whatsapp::start(&handle, &loaded.active_integrations);
            yandex_music::sync(&handle, &loaded.active_integrations);
            notifications::start(&handle);
            whatsapp::call_window::start_call_window_detector(&handle);
            presence::start(&handle);
            smart_notch::start(&handle);
            shortcuts::apply(&handle, &loaded.shortcuts);
            // New versions: nothing goes to GitHub until the user agrees (update.rs).
            update::start(handle.clone());
            if let Some(os_autostart) = startup::sync_at_launch(&handle, loaded.autostart) {
                let shared_state = handle.state::<Shared>();
                let mut settings = shared_state.settings.lock().unwrap_or_else(|e| e.into_inner());
                if settings.autostart != os_autostart {
                    settings.autostart = os_autostart;
                    if let Err(err) = settings::save(&settings) {
                        log::line(format!("[startup] failed to sync OS autostart state to settings: {err}"));
                    }
                }
            }
            #[cfg(windows)]
            single_instance::attach(&handle);
            let open_window = flow::get(&handle).map(|f| f.store.lock().unwrap().prefs.open_at_launch).unwrap_or(true);
            let needs_onboarding = handle.state::<Shared>().settings.lock().unwrap().needs_companion_onboarding();
            if open_window && !needs_onboarding && !launched_at_login() {
                show_hub(&handle, None);
            }
            STARTUP_FINISHED.store(true, Ordering::Release);
            log::line("[boot] setup completed");
            Ok(())
        });

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(err) => {
            let detail = format!("Failed to initialize Coucou window/WebView2 runtime: {err}");
            log::line(format!("[boot] fatal build error: {detail}"));
            #[cfg(windows)]
            platform::show_fatal_dialog(
                "Coucou — Startup Failed",
                &format!(
                    "{detail}\r\n\r\nMake sure Microsoft Edge WebView2 Runtime is installed and restart Coucou.\r\n\r\nDiagnostics log: {}",
                    log::log_path().display()
                ),
            );
            std::process::exit(1);
        }
    };
    app.run(|app, event| {
            // Withdraw the phone link's announcement on the local network before the process ends.
            if let tauri::RunEvent::Exit = event {
                voice::shutdown(app);
                phone_link::stop_on_exit(app);
                notes::shutdown(app);
                // GOWA started by Coucou stops with it; the conversations were only in memory.
                whatsapp::shutdown();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{diff_file, is_forge_instance_url, zed_is_the_users_own};

    #[test]
    fn forge_links_stay_on_the_configured_instance() {
        let instance = reqwest::Url::parse("https://git.example.com/team/").unwrap();
        assert!(is_forge_instance_url(
            &reqwest::Url::parse("https://git.example.com/team/me/project").unwrap(),
            &instance,
        ));
        assert!(!is_forge_instance_url(
            &reqwest::Url::parse("https://git.example.com/other/project").unwrap(),
            &instance,
        ));
        assert!(!is_forge_instance_url(
            &reqwest::Url::parse("https://evil.example/team/me/project").unwrap(),
            &instance,
        ));
    }

    #[test]
    fn a_bare_zed_is_only_taken_from_the_users_own_folders() {
        let home = std::path::Path::new("/home/me");
        assert!(zed_is_the_users_own(std::path::Path::new("/home/me/.local/bin/zed"), home));
        // ZFS ships a daemon called zed.
        assert!(!zed_is_the_users_own(std::path::Path::new("/run/current-system/sw/bin/zed"), home));
        assert!(!zed_is_the_users_own(std::path::Path::new("/home/mellow/bin/zed"), home));
    }

    #[test]
    fn only_an_existing_file_by_its_full_path_reaches_the_editor() {
        let dir = std::env::temp_dir().join(format!("coucou-diff-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("edited.ts");
        std::fs::write(&file, "x").unwrap();

        assert!(diff_file(&file.to_string_lossy()).is_some());
        // A folder, a missing file, a relative path or an option never pass.
        assert!(diff_file(&dir.to_string_lossy()).is_none());
        assert!(diff_file(&dir.join("missing.ts").to_string_lossy()).is_none());
        assert!(diff_file("edited.ts").is_none());
        assert!(diff_file("--help").is_none());
        assert!(diff_file("").is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
