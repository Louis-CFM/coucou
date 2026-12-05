// The first-launch onboarding (port of the Mac's OnboardingCenter.swift): Mochi
// wakes up in the island, then the Coucou window opens on his story — your
// name, the agents on this PC, plugging them in, the pills and their keys.
// The page is src/onboarding; this side decides when it opens, keeps where it
// stopped and your name, and says which agents live on this computer.
//
// Only a real first launch opens it on its own: someone who already used
// Coucou never sees it unless they ask (Settings → General → See the
// onboarding again). A first onboarding left halfway is offered once more at
// the next launch, where it stopped.
//
// Nothing here writes an agent's config: plugging one in goes through the same
// preview, click and fingerprint as Settings → Agents (hooks.rs, agents.rs).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::settings::{self, Settings};
use crate::{platform, Shared};

// ── When it opens ─────────────────────────────────────────────────────────────

/// What the launch decided.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opening {
    /// Picks up where a first onboarding left off.
    pub resume: bool,
}

/// The onboarding to open once the island's greeting is over, if any.
static AT_LAUNCH: Mutex<Option<Opening>> = Mutex::new(None);
/// Asked for by the island and not yet picked up by the Coucou window.
static PENDING: Mutex<Option<Opening>> = Mutex::new(None);

/// Decides at launch, before anything saves the settings: a first launch (no
/// settings.json yet) opens it; an install that already has settings never
/// does on its own; one left halfway is offered once more. Returns what to
/// open, and changes `s` where the decision has to be remembered.
pub fn decide(file_existed: bool, s: &mut Settings) -> Option<Opening> {
    match s.onboarding_done {
        Some(true) => None,
        Some(false) => {
            // started, not finished: offered once more, where it stopped
            if !s.onboarding_step.is_empty() && !s.onboarding_resume_offered {
                s.onboarding_resume_offered = true;
                Some(Opening { resume: true })
            } else {
                None
            }
        }
        None if !file_existed => {
            s.onboarding_done = Some(false);
            Some(Opening { resume: false })
        }
        None => {
            // someone who already uses Coucou: never on its own
            s.onboarding_done = Some(true);
            None
        }
    }
}

/// Called once at startup with what `decide` returned.
pub fn set_at_launch(opening: Option<Opening>) {
    *AT_LAUNCH.lock().unwrap_or_else(|e| e.into_inner()) = opening;
}

/// The page's steps, as src/onboarding/flow.ts names them. Anything else
/// stored is read as the first one.
const STEPS: [&str; 6] = ["wake", "agents", "hooks", "pills", "services", "done"];

fn clean_step(step: &str) -> String {
    if STEPS.contains(&step) { step.to_string() } else { String::new() }
}

/// What Mochi calls you: one line, at most 40 characters.
pub fn clean_name(name: &str) -> String {
    let kept: String = name.chars().filter(|c| !c.is_control()).collect();
    kept.trim().chars().take(40).collect::<String>().trim().to_string()
}

// ── Which agents live here ────────────────────────────────────────────────────

/// One agent, as the onboarding shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundAgent {
    /// "claude", or the `--agent` name of agents.rs ("codex"…).
    pub id: String,
    pub name: String,
    /// Its command or its app is on this computer.
    pub found: bool,
    /// Coucou is already plugged into it.
    pub installed: bool,
    /// The file (or files, one per line) Coucou writes for it.
    pub path: String,
}

/// Where installers put commands that the PATH an app sees may not have.
fn extra_bin_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![
        home.join(".local").join("bin"),
        home.join(".claude").join("local"),
        home.join(".bun").join("bin"),
        home.join(".volta").join("bin"),
        home.join(".npm-global").join("bin"),
        home.join(".cargo").join("bin"),
    ];
    if cfg!(windows) {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(appdata).join("npm"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local).join("pnpm"));
        }
    } else {
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/usr/bin"));
    }
    dirs
}

/// What a command can be called on disk.
fn command_files(name: &str, windows: bool) -> Vec<String> {
    if windows {
        [".exe", ".cmd", ".bat", ".ps1"].iter().map(|ext| format!("{name}{ext}")).collect()
    } else {
        vec![name.to_string()]
    }
}

/// The commands and the files (under the home folder, or the apps folder
/// given) that mean an agent is on this computer. Only the agent itself: never
/// a folder Coucou's own hooks create (~/.codex, ~/.copilot…), as on the Mac.
fn signs(id: &str, home: &Path, apps: Option<&Path>, windows: bool) -> (Vec<&'static str>, Vec<PathBuf>) {
    let app = |rel: &[&str]| -> Vec<PathBuf> {
        match apps {
            Some(dir) if windows => vec![rel.iter().fold(dir.to_path_buf(), |p, part| p.join(part))],
            _ => Vec::new(),
        }
    };
    match id {
        "claude" => (vec!["claude"], vec![home.join(".claude.json"), home.join(".claude").join("projects")]),
        "codex" => (vec!["codex"], Vec::new()),
        "copilot" => (vec!["copilot"], Vec::new()),
        "muse" => (vec!["muse"], Vec::new()),
        "gemini" => (vec!["gemini"], Vec::new()),
        "antigravity" => {
            let mut files = app(&["Antigravity", "Antigravity.exe"]);
            if !windows {
                files.push(PathBuf::from("/usr/share/antigravity"));
                files.push(PathBuf::from("/opt/Antigravity"));
            }
            (vec!["antigravity"], files)
        }
        "cursor" => (vec!["cursor-agent"], app(&["cursor", "Cursor.exe"])),
        "opencode" => (vec!["opencode"], Vec::new()),
        "amp" => (vec!["amp"], Vec::new()),
        "hermes" => (vec!["hermes"], Vec::new()),
        _ => (Vec::new(), Vec::new()),
    }
}

/// Whether the agent `id` is on this computer: one of its commands in one of
/// `bins`, or one of its files. `exists` is the file system (tests give their own).
pub fn is_found(
    id: &str,
    home: &Path,
    apps: Option<&Path>,
    bins: &[PathBuf],
    windows: bool,
    exists: &dyn Fn(&Path) -> bool,
) -> bool {
    let (commands, files) = signs(id, home, apps, windows);
    files.iter().any(|f| exists(f))
        || commands.iter().any(|name| {
            command_files(name, windows)
                .iter()
                .any(|file| bins.iter().any(|dir| exists(&dir.join(file))))
        })
}

/// The agents in the order they are shown: found first, then the others, each
/// group in the Settings order (Claude Code first).
pub fn order(mut list: Vec<FoundAgent>) -> Vec<FoundAgent> {
    // stable: keeps the order within each group
    list.sort_by_key(|a| !a.found);
    list
}

pub fn detect() -> Vec<FoundAgent> {
    let home = platform::home_dir();
    let mut bins: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    bins.extend(extra_bin_dirs(&home));
    let apps = std::env::var_os("LOCALAPPDATA").map(|l| PathBuf::from(l).join("Programs"));
    let exists = |p: &Path| p.exists();
    let windows = cfg!(windows);

    let claude = crate::hooks::status();
    let mut list = vec![FoundAgent {
        id: "claude".into(),
        name: "Claude Code".into(),
        found: is_found("claude", &home, apps.as_deref(), &bins, windows, &exists),
        installed: claude.installed,
        path: crate::hooks::settings_path().display().to_string(),
    }];
    for status in crate::agents::list() {
        let found = is_found(status.id, &home, apps.as_deref(), &bins, windows, &exists);
        list.push(FoundAgent {
            id: status.id.to_string(),
            name: status.name.to_string(),
            found,
            installed: status.installed,
            path: status.path,
        });
    }
    order(list)
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Where the page starts: the step a first onboarding stopped at and your name.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingState {
    pub step: String,
    pub name: String,
}

/// The island's greeting is over: the onboarding decided at launch opens in
/// the Coucou window, at most once per launch.
#[tauri::command]
pub fn onboarding_launch(app: AppHandle) {
    let Some(opening) = AT_LAUNCH.lock().unwrap_or_else(|e| e.into_inner()).take() else {
        return;
    };
    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(opening);
    crate::show_hub(&app, None);
    let _ = app.emit_to(crate::HUB_LABEL, "onboarding-open", opening);
}

/// The Coucou window asks at load, in case it missed the event.
#[tauri::command]
pub fn onboarding_take_pending() -> Option<Opening> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[tauri::command]
pub fn onboarding_state(shared: State<Shared>) -> OnboardingState {
    let s = shared.settings.lock().unwrap();
    OnboardingState { step: clean_step(&s.onboarding_step), name: s.user_name.clone() }
}

fn save(s: &Settings) {
    if let Err(err) = settings::save(s) {
        crate::log::line(format!("could not save settings: {err}"));
    }
}

/// A page was reached: kept so a first onboarding can resume there.
#[tauri::command]
pub fn onboarding_save_step(shared: State<Shared>, step: String) {
    let copy = {
        let mut s = shared.settings.lock().unwrap();
        let step = clean_step(&step);
        if s.onboarding_step == step {
            return;
        }
        s.onboarding_step = step;
        s.clone()
    };
    save(&copy);
}

/// Screen 1: the name typed, or none ("you"). Returns it as kept.
#[tauri::command]
pub fn onboarding_set_name(shared: State<Shared>, name: String) -> String {
    let (copy, name) = {
        let mut s = shared.settings.lock().unwrap();
        s.user_name = clean_name(&name);
        (s.clone(), s.user_name.clone())
    };
    save(&copy);
    name
}

/// The end, or a replay closed: never offered on its own again.
#[tauri::command]
pub fn onboarding_finish(shared: State<Shared>) {
    let copy = {
        let mut s = shared.settings.lock().unwrap();
        s.onboarding_done = Some(true);
        s.onboarding_step.clear();
        s.clone()
    };
    save(&copy);
}

#[tauri::command]
pub fn onboarding_agents() -> Vec<FoundAgent> {
    detect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::Agent;
    use std::collections::HashSet;

    #[test]
    fn a_first_launch_opens_it_and_an_existing_install_never_does() {
        let mut fresh = Settings::default();
        assert_eq!(decide(false, &mut fresh), Some(Opening { resume: false }));
        assert_eq!(fresh.onboarding_done, Some(false));

        let mut existing = Settings::default();
        assert_eq!(decide(true, &mut existing), None);
        assert_eq!(existing.onboarding_done, Some(true));
        // and the next launches stay quiet
        assert_eq!(decide(true, &mut existing), None);
    }

    #[test]
    fn one_left_halfway_is_offered_once_more_where_it_stopped() {
        let mut s = Settings { onboarding_done: Some(false), onboarding_step: "pills".into(), ..Settings::default() };
        assert_eq!(decide(true, &mut s), Some(Opening { resume: true }));
        assert!(s.onboarding_resume_offered);
        assert_eq!(decide(true, &mut s), None);
    }

    #[test]
    fn one_quit_before_it_showed_or_finished_is_not_offered_again() {
        let mut never_shown = Settings { onboarding_done: Some(false), ..Settings::default() };
        assert_eq!(decide(true, &mut never_shown), None);
        let mut finished = Settings { onboarding_done: Some(true), onboarding_step: "pills".into(), ..Settings::default() };
        assert_eq!(decide(true, &mut finished), None);
    }

    #[test]
    fn an_older_settings_file_reads_as_undecided() {
        let s: Settings = serde_json::from_str(r#"{"soundEnabled":false}"#).unwrap();
        assert_eq!(s.onboarding_done, None);
        assert!(s.user_name.is_empty());
    }

    #[test]
    fn only_known_steps_are_kept() {
        assert_eq!(clean_step("pills"), "pills");
        assert_eq!(clean_step("cloud"), "");
        assert_eq!(clean_step("../x"), "");
    }

    #[test]
    fn a_name_is_one_short_line() {
        assert_eq!(clean_name("  Alex \n"), "Alex");
        assert_eq!(clean_name("a\u{0007}b"), "ab");
        assert_eq!(clean_name(&"x".repeat(80)).chars().count(), 40);
        assert_eq!(clean_name("   "), "");
    }

    fn fs(files: &[&str]) -> impl Fn(&Path) -> bool {
        let set: HashSet<PathBuf> = files.iter().map(PathBuf::from).collect();
        move |p: &Path| set.contains(p)
    }

    #[test]
    fn a_command_on_the_path_finds_its_agent_with_any_windows_extension() {
        let home = Path::new("/h");
        let bins = vec![PathBuf::from("/bin1"), PathBuf::from("/npm")];
        let exists = fs(&["/npm/codex.cmd", "/bin1/gemini.exe", "/bin1/amp.ps1"]);
        for id in ["codex", "gemini", "amp"] {
            assert!(is_found(id, home, None, &bins, true, &exists), "{id}");
        }
        assert!(!is_found("copilot", home, None, &bins, true, &exists));
        // Linux runs a command without an extension only
        assert!(!is_found("codex", home, None, &bins, false, &exists));
        assert!(is_found("codex", home, None, &bins, false, &fs(&["/npm/codex"])));
    }

    #[test]
    fn claude_code_is_found_by_its_own_files_too_but_never_by_coucous() {
        let home = Path::new("/h");
        assert!(is_found("claude", home, None, &[], true, &fs(&["/h/.claude.json"])));
        assert!(is_found("claude", home, None, &[], true, &fs(&["/h/.claude/projects"])));
        // ~/.claude/settings.json is where Coucou writes: it means nothing
        assert!(!is_found("claude", home, None, &[], true, &fs(&["/h/.claude/settings.json"])));
        // nor do the folders Coucou's hooks create
        assert!(!is_found("codex", home, None, &[], true, &fs(&["/h/.codex/hooks.json"])));
    }

    #[test]
    fn desktop_apps_are_found_in_the_programs_folder_on_windows() {
        let home = Path::new("/h");
        let apps = Path::new("/apps");
        let exists = fs(&["/apps/Antigravity/Antigravity.exe", "/apps/cursor/Cursor.exe"]);
        assert!(is_found("antigravity", home, Some(apps), &[], true, &exists));
        assert!(is_found("cursor", home, Some(apps), &[], true, &exists));
    }

    #[test]
    fn found_agents_come_first_in_their_own_order() {
        let a = |id: &str, found: bool| FoundAgent {
            id: id.into(), name: id.into(), found, installed: false, path: String::new(),
        };
        let ids: Vec<String> = order(vec![a("claude", false), a("codex", true), a("gemini", false), a("amp", true)])
            .into_iter()
            .map(|x| x.id)
            .collect();
        assert_eq!(ids, ["codex", "amp", "claude", "gemini"]);
    }

    #[test]
    fn every_agent_of_settings_has_its_signs() {
        for agent in Agent::ALL {
            let (commands, _) = signs(agent.id(), Path::new("/h"), None, true);
            assert!(!commands.is_empty(), "{}", agent.id());
        }
    }
}
