// Memory: the Coucou window's Search, Graph, Patterns, Usage and Sources pages
// read coucou-brain, the Node tool in brain/ (`npm install -g coucou-brain`,
// then `brain index`). Port of BrainRunner in FlowHubMemory.swift.
//
// brain runs with the Node that built it (dist/node-path), as on the Mac: its
// native module (better-sqlite3) only loads in that Node. It is always started
// directly, never through a shell, and only with the subcommands and flags the
// pages use (`allowed`): the webview cannot make it run anything else.
//
// Everything stays on this computer: brain reads ~/.claude/projects and writes
// ~/CoucouBrain. The three things that reach outside Coucou all wait for a
// click: the hourly scheduled task, the two hooks in ~/.claude/settings.json
// (dated backup, diff, fingerprint, through config_file.rs), and the MCP
// server, registered with Claude Code's own `claude mcp add`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::config_file::{self, FileEdit};
use crate::i18n::{t, tf};
use crate::platform;

/// The name of the MCP server in Claude Code, as on the Mac.
pub const MCP_NAME: &str = "coucou-brain";
/// brain's two hooks in settings.json: the event, the script (which marks the
/// entry as brain's), the timeout.
const HOOK_SCRIPTS: [(&str, &str, u64); 2] = [
    ("SessionStart", "brain-session-start", 8),
    ("UserPromptSubmit", "brain-prompt", 5),
];

// ── Where brain is ────────────────────────────────────────────────────────────

/// brain as installed: its cli.js and the Node that runs it.
#[derive(Clone, Debug, PartialEq)]
pub struct Install {
    pub cli: PathBuf,
    pub node: PathBuf,
}

impl Install {
    /// <package>/hooks, next to dist/.
    pub fn hooks_dir(&self) -> PathBuf {
        self.cli.parent().and_then(Path::parent).map(|p| p.join("hooks")).unwrap_or_default()
    }
}

/// cli.js from what `brain` on the PATH is: npm's `brain.cmd` shim on Windows
/// (the package sits in node_modules next to it), a symlink to dist/cli.js on
/// Linux (npm's global bin).
pub fn cli_from_launcher(launcher: &Path) -> Option<PathBuf> {
    let shim = launcher.parent()?.join("node_modules").join("coucou-brain").join("dist").join("cli.js");
    if shim.is_file() {
        return Some(shim);
    }
    let real = std::fs::canonicalize(launcher).ok()?;
    (real.extension().and_then(|e| e.to_str()) == Some("js") && real.is_file()).then_some(real)
}

/// The Node written next to cli.js by `npm run build` (dist/node-path), when it is still there.
pub fn pinned_node(text: &str) -> Option<PathBuf> {
    let path = PathBuf::from(text.trim());
    (path.is_absolute() && path.is_file()).then_some(path)
}

/// brain on this computer, or None when it is not installed.
/// `COUCOU_BRAIN_CLI` (a path to dist/cli.js) wins, for running a checkout.
pub fn locate() -> Option<Install> {
    let cli = std::env::var_os("COUCOU_BRAIN_CLI")
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| platform::cli_candidates("brain").iter().find_map(|l| cli_from_launcher(l)))?;
    let node = std::fs::read_to_string(cli.with_file_name("node-path"))
        .ok()
        .and_then(|text| pinned_node(&text))
        .or_else(|| platform::cli_candidates("node").into_iter().next())?;
    Some(Install { cli, node })
}

// ── Running it ────────────────────────────────────────────────────────────────

/// The subcommands the Memory pages use, and the flags they pass. Anything
/// else is refused before brain starts.
const COMMANDS: &[&str] = &[
    "search", "suggest", "show", "status", "graph", "page", "usage", "patterns", "recurrences",
    "archive", "restore", "index", "config", "wipe", "skill", "install-skill",
];
const FLAGS: &[&str] = &["--json", "--limit", "--offset", "--source", "--cached", "--yes"];

/// True when `args` is a call the pages make: a known subcommand, known flags,
/// and values that are not options in disguise. `config` only sets the depth,
/// `wipe` only runs confirmed.
pub fn allowed(args: &[String]) -> bool {
    let Some(first) = args.first() else { return false };
    if !COMMANDS.contains(&first.as_str()) {
        return false;
    }
    let arg = |i: usize| args.get(i).map(String::as_str);
    if first == "config" && !(arg(1) == Some("set") && arg(2) == Some("depth")) {
        return false;
    }
    if first == "wipe" && !args.iter().any(|a| a == "--yes") {
        return false;
    }
    args[1..].iter().all(|a| !a.starts_with('-') || FLAGS.contains(&a.as_str()))
}

/// PATH for brain: its Node's folder first (brain's own `node` calls), then
/// where `claude` is installed, then the app's own.
fn path_env(node: &Path) -> std::ffi::OsString {
    let mut dirs: Vec<PathBuf> = node.parent().map(Path::to_path_buf).into_iter().collect();
    dirs.extend(platform::cli_candidates("claude").iter().filter_map(|p| p.parent().map(Path::to_path_buf)));
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    std::env::join_paths(dirs).unwrap_or_default()
}

/// `brain <args>`, its standard output when it succeeds. Blocking: call it
/// from a blocking thread.
pub fn run(args: &[String]) -> Result<String, String> {
    if !allowed(args) {
        return Err(t("This Memory action isn't allowed."));
    }
    run_unchecked(args)
}

fn run_unchecked(args: &[String]) -> Result<String, String> {
    let install = locate().ok_or_else(|| t("brain is not installed."))?;
    let mut cmd = Command::new(&install.node);
    cmd.arg(&install.cli)
        .args(args)
        .env("PATH", path_env(&install.node))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let out = platform::no_console(&mut cmd)
        .output()
        .map_err(|e| tf("Could not start brain: {error}", &[("error", &e.to_string())]))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() {
        return Ok(stdout);
    }
    // brain prints `{"error": …}` on stdout for the pages; else the end of stderr.
    let said = if stdout.trim_start().starts_with('{') { stdout } else { String::from_utf8_lossy(&out.stderr).to_string() };
    Err(tail(&said, 400))
}

fn tail(s: &str, max: usize) -> String {
    let s = s.trim();
    let start = s.char_indices().rev().nth(max.saturating_sub(1)).map(|(i, _)| i).unwrap_or(0);
    s[start..].to_string()
}

// ── Status ────────────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryInfo {
    pub installed: bool,
    pub cli: String,
    pub node: String,
    /// ~/CoucouBrain, where the memory lives.
    pub folder: String,
    pub hooks: bool,
    pub mcp: bool,
    /// None where there is no scheduled task to offer (Linux).
    pub schedule: Option<bool>,
}

pub fn brain_folder() -> PathBuf {
    platform::home_dir().join("CoucouBrain")
}

pub fn info() -> MemoryInfo {
    let install = locate();
    MemoryInfo {
        installed: install.is_some(),
        cli: install.as_ref().map(|i| i.cli.display().to_string()).unwrap_or_default(),
        node: install.as_ref().map(|i| i.node.display().to_string()).unwrap_or_default(),
        folder: brain_folder().display().to_string(),
        hooks: hooks_installed(&read_json_lossy(&crate::hooks::settings_path())),
        mcp: mcp_registered(&read_json_lossy(&claude_json_path())),
        schedule: schedule_status(),
    }
}

fn read_json_lossy(path: &Path) -> Value {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

// ── The hooks: what Claude Code receives at the start of a session ────────────

fn hook_is_brains(entry: &Value, script: &str) -> bool {
    entry.get("hooks").and_then(Value::as_array).is_some_and(|hooks| {
        hooks.iter().any(|h| h.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(script)))
    })
}

pub fn hooks_installed(settings: &Value) -> bool {
    let hooks = settings.get("hooks");
    HOOK_SCRIPTS.iter().all(|(event, script, _)| {
        hooks
            .and_then(|h| h.get(*event))
            .and_then(Value::as_array)
            .is_some_and(|list| list.iter().any(|e| hook_is_brains(e, script)))
    })
}

/// The command Claude Code runs: through Git Bash on Windows (forward slashes,
/// each path one quoted word), through sh on Linux.
pub fn hook_command(node: &Path, script: &Path, windows: bool) -> String {
    let word = |p: &Path| {
        let s = p.display().to_string();
        if windows {
            format!("\"{}\"", s.replace('\\', "/"))
        } else {
            format!("'{}'", s.replace('\'', r"'\''"))
        }
    };
    format!("{} {}", word(node), word(script))
}

fn unexpected(what: &str) -> String {
    tf("settings.json: {what} has an unexpected type — Coucou has not touched it.", &[("what", what)])
}

/// settings.json with brain's two hooks added (first in their events, as on the
/// Mac) or, with no install, removed; nothing else changes.
pub fn hooks_settings(current: &Value, install: Option<&Install>, windows: bool) -> Result<Value, String> {
    let mut root = current.as_object().cloned().unwrap_or_default();
    let mut hooks = match root.get("hooks") {
        None => Map::new(),
        Some(Value::Object(h)) => h.clone(),
        Some(_) => return Err(unexpected("\"hooks\"")),
    };
    for (event, script, timeout) in HOOK_SCRIPTS {
        let mut list = match hooks.get(event) {
            None => Vec::new(),
            Some(Value::Array(list)) => list.clone(),
            Some(_) => return Err(unexpected(&format!("\"hooks\".\"{event}\""))),
        };
        list.retain(|e| !hook_is_brains(e, script));
        if let Some(install) = install {
            let file = install.hooks_dir().join(format!("{script}.js"));
            let mut hook = json!({ "type": "command", "command": hook_command(&install.node, &file, windows), "timeout": timeout });
            if event == "SessionStart" {
                hook["statusMessage"] = json!("Loading brain context...");
            }
            list.insert(0, json!({ "hooks": [hook] }));
        }
        if list.is_empty() {
            hooks.remove(event);
        } else {
            hooks.insert(event.to_string(), Value::Array(list));
        }
    }
    if hooks.is_empty() {
        root.remove("hooks");
    } else {
        root.insert("hooks".into(), Value::Object(hooks));
    }
    Ok(Value::Object(root))
}

fn installed_or_err(install: bool) -> Result<Option<Install>, String> {
    if install { locate().map(Some).ok_or_else(|| t("brain is not installed.")) } else { Ok(None) }
}

fn hooks_edits(install: bool) -> Result<Vec<FileEdit<'static>>, String> {
    let brain = installed_or_err(install)?;
    Ok(vec![FileEdit {
        path: crate::hooks::settings_path(),
        edit: config_file::json_edit("settings.json".into(), move |current| {
            hooks_settings(current, brain.as_ref(), cfg!(windows)).map(Some)
        }),
    }])
}

pub fn hooks_preview(install: bool) -> Result<config_file::Plan, String> {
    config_file::preview(&hooks_edits(install)?)
}

/// Writes after a dated backup, only if settings.json is still what the diff
/// showed. Returns the backup ("" when there was no file).
pub fn hooks_apply(install: bool, fingerprint: &str) -> Result<String, String> {
    let backups = config_file::apply(&hooks_edits(install)?, fingerprint)?;
    Ok(backups.first().map(|p| p.display().to_string()).unwrap_or_default())
}

// ── The MCP server ────────────────────────────────────────────────────────────
//
// Claude Code keeps its user MCP servers in ~/.claude.json, a file it rewrites
// all the time: Coucou never writes it, it asks `claude mcp add` to.

/// ~/.claude.json (inside CLAUDE_CONFIG_DIR when the user moved Claude Code's folder).
pub fn claude_json_path() -> PathBuf {
    match std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        Some(dir) => PathBuf::from(dir).join(".claude.json"),
        None => platform::home_dir().join(".claude.json"),
    }
}

pub fn mcp_registered(claude_json: &Value) -> bool {
    claude_json.get("mcpServers").and_then(|m| m.get(MCP_NAME)).is_some()
}

/// The arguments of `claude mcp …` that add or remove the server. It runs
/// brain's cli.js with its Node directly: a `.cmd` shim can't be an MCP command.
pub fn mcp_args(install: Option<&Install>) -> Vec<String> {
    match install {
        Some(i) => vec![
            "mcp".into(), "add".into(), "--scope".into(), "user".into(), MCP_NAME.into(), "--".into(),
            i.node.display().to_string(), i.cli.display().to_string(), "mcp".into(),
        ],
        None => vec!["mcp".into(), "remove".into(), "--scope".into(), "user".into(), MCP_NAME.into()],
    }
}

/// The command as the user reads it before confirming.
pub fn shown_command(args: &[String]) -> String {
    let quote = |a: &String| if a.contains(' ') { format!("\"{a}\"") } else { a.clone() };
    std::iter::once("claude".to_string()).chain(args.iter().map(quote)).collect::<Vec<_>>().join(" ")
}

pub fn mcp_preview(install: bool) -> Result<String, String> {
    Ok(shown_command(&mcp_args(installed_or_err(install)?.as_ref())))
}

/// Runs `claude mcp add|remove`. Only ever after an explicit click.
pub fn mcp_apply(install: bool) -> Result<(), String> {
    let brain = installed_or_err(install)?;
    let claude = platform::cli_candidates("claude").into_iter().next().ok_or_else(|| t("Claude Code is not installed."))?;
    let mut cmd = Command::new(claude);
    cmd.args(mcp_args(brain.as_ref())).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let out = platform::no_console(&mut cmd).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        let said = format!("{} {}", String::from_utf8_lossy(&out.stderr), String::from_utf8_lossy(&out.stdout));
        Err(tail(&said, 300))
    }
}

// ── The scheduled task: `brain index` every hour ──────────────────────────────
//
// The Mac's launchd agent (brain/launchd/) becomes a task of the Task
// Scheduler, created only from Memory → Sources. It runs `brain index` (raw
// text, no AI, a few seconds) through `conhost --headless`, so no console
// window ever flashes.

pub const TASK_NAME: &str = r"Coucou\Memory index";

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The task, as `schtasks /Create /XML` reads it: hourly, as the user, only
/// while they are logged on, never two at once, on battery too.
pub fn task_xml(install: &Install, user: &str) -> String {
    let args = format!("--headless \"{}\" \"{}\" index", install.node.display(), install.cli.display());
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>Coucou</Author>
    <Description>Coucou Memory: keeps the search index of your Claude Code sessions up to date (brain index). Everything stays on this computer.</Description>
  </RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <StartBoundary>2026-01-01T00:05:00</StartBoundary>
      <Repetition><Interval>PT1H</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>{user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <ExecutionTimeLimit>PT30M</ExecutionTimeLimit>
    <Priority>7</Priority>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>conhost.exe</Command>
      <Arguments>{args}</Arguments>
    </Exec>
  </Actions>
</Task>
"#,
        user = xml_escape(user),
        args = xml_escape(&args),
    )
}

/// UTF-16 LE with its BOM: what schtasks reads without guessing.
pub fn utf16_with_bom(text: &str) -> Vec<u8> {
    let mut out = vec![0xFF, 0xFE];
    for unit in text.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

#[cfg(windows)]
fn schtasks(args: &[&str]) -> std::io::Result<std::process::Output> {
    let mut cmd = Command::new("schtasks.exe");
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    platform::no_console(&mut cmd).output()
}

/// Some(true) when the task exists; None where there is none to offer.
pub fn schedule_status() -> Option<bool> {
    #[cfg(windows)]
    {
        Some(schtasks(&["/Query", "/TN", TASK_NAME]).map(|o| o.status.success()).unwrap_or(false))
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Creates or deletes the task. Only ever after an explicit click.
pub fn schedule_set(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let out = if on {
            let install = locate().ok_or_else(|| t("brain is not installed."))?;
            let user = match (std::env::var("USERDOMAIN"), std::env::var("USERNAME")) {
                (Ok(d), Ok(u)) if !d.is_empty() => format!("{d}\\{u}"),
                (_, Ok(u)) => u,
                _ => return Err(t("Could not create the scheduled task.")),
            };
            let file = std::env::temp_dir().join("coucou-memory-index.xml");
            std::fs::write(&file, utf16_with_bom(&task_xml(&install, &user))).map_err(|e| e.to_string())?;
            let out = schtasks(&["/Create", "/TN", TASK_NAME, "/XML", &file.display().to_string(), "/F"]);
            let _ = std::fs::remove_file(&file);
            out
        } else {
            schtasks(&["/Delete", "/TN", TASK_NAME, "/F"])
        }
        .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(tail(&String::from_utf8_lossy(&out.stderr), 300))
        }
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err(t("Not available on this system."))
    }
}

// ── Claude.ai import ──────────────────────────────────────────────────────────

/// `brain import <file>`: the Claude.ai export the user picked in Windows' own
/// Open dialog. The page never passes a path itself.
pub fn import(file: &Path) -> Result<String, String> {
    run_unchecked(&["import".to_string(), file.to_string_lossy().into_owned(), "--json".to_string()])
}

#[cfg(windows)]
pub mod pick {
    //! Windows' Open dialog on its own COM apartment, as notes/export.rs does
    //! for Save As, so the window keeps answering while the user chooses.
    use std::path::PathBuf;
    use windows::{core::{w, HSTRING, HRESULT}, Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED},
        UI::Shell::{Common::COMDLG_FILTERSPEC, FileOpenDialog, IFileOpenDialog,
            FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, SIGDN_FILESYSPATH},
    }};

    struct Apartment;
    impl Apartment {
        fn enter() -> windows::core::Result<Self> {
            unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?; }
            Ok(Self)
        }
    }
    impl Drop for Apartment { fn drop(&mut self) { unsafe { CoUninitialize(); } } }

    fn show(owner: isize) -> windows::core::Result<Option<PathBuf>> {
        let _apartment = Apartment::enter()?;
        unsafe {
            let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(dialog.GetOptions()? | FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST)?;
            dialog.SetFileTypes(&[COMDLG_FILTERSPEC { pszName: w!("Claude.ai export"), pszSpec: w!("*.zip;*.json") }])?;
            dialog.SetTitle(&HSTRING::from(crate::i18n::t("Import Claude.ai export")))?;
            if let Err(error) = dialog.Show(Some(HWND(owner as *mut _))) {
                return if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) { Ok(None) } else { Err(error) };
            }
            let raw = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = raw.to_string();
            CoTaskMemFree(Some(raw.0.cast()));
            Ok(Some(PathBuf::from(path?)))
        }
    }

    pub async fn choose(owner: isize) -> Result<Option<PathBuf>, String> {
        let (send, receive) = tokio::sync::oneshot::channel();
        std::thread::Builder::new().name("coucou-memory-import".into()).spawn(move || {
            let _ = send.send(show(owner).map_err(|error| error.to_string()));
        }).map_err(|error| error.to_string())?;
        receive.await.map_err(|error| error.to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    fn install() -> Install {
        Install {
            cli: PathBuf::from(r"C:\Users\a b\AppData\Roaming\npm\node_modules\coucou-brain\dist\cli.js"),
            node: PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
        }
    }

    #[test]
    fn only_the_pages_calls_are_allowed() {
        assert!(allowed(&s(&["search", "login loop", "--json", "--limit", "20", "--offset", "0", "--source", "code"])));
        assert!(allowed(&s(&["config", "set", "depth", "live", "--json"])));
        assert!(allowed(&s(&["archive", "--json", "e1", "e2"])));
        assert!(allowed(&s(&["wipe", "--yes", "--json"])));
        assert!(!allowed(&s(&[])));
        assert!(!allowed(&s(&["cloud", "login"])));
        assert!(!allowed(&s(&["mochi", "apply", "x", "1"])));
        assert!(!allowed(&s(&["config", "set", "brainPath", "C:\\"])));
        assert!(!allowed(&s(&["wipe", "--json"])));
        assert!(!allowed(&s(&["search", "x", "--claude-export", "C:\\x.zip"])));
        assert!(!allowed(&s(&["search", "-x"])));
    }

    #[test]
    fn hooks_go_first_and_leave_the_users_alone() {
        let current = json!({
            "model": "opus",
            "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "command": "mine.sh" }] }] }
        });
        let i = install();
        let on = hooks_settings(&current, Some(&i), true).unwrap();
        let ss = on["hooks"]["SessionStart"].as_array().unwrap();
        assert_eq!(ss.len(), 2);
        assert!(ss[0]["hooks"][0]["command"].as_str().unwrap().contains("brain-session-start.js"));
        assert_eq!(ss[1]["hooks"][0]["command"], "mine.sh");
        assert_eq!(on["model"], "opus");
        assert!(hooks_installed(&on));
        // installing twice keeps one entry each
        let again = hooks_settings(&on, Some(&i), true).unwrap();
        assert_eq!(again["hooks"]["SessionStart"].as_array().unwrap().len(), 2);
        assert_eq!(again["hooks"]["UserPromptSubmit"].as_array().unwrap().len(), 1);
        // removing takes only brain's, and drops the event it emptied
        let off = hooks_settings(&again, None, true).unwrap();
        assert!(!hooks_installed(&off));
        assert_eq!(off["hooks"]["SessionStart"].as_array().unwrap().len(), 1);
        assert!(off["hooks"].get("UserPromptSubmit").is_none());
    }

    #[test]
    fn an_odd_hooks_value_is_refused() {
        assert!(hooks_settings(&json!({ "hooks": [] }), Some(&install()), true).is_err());
        assert!(hooks_settings(&json!({ "hooks": { "SessionStart": "x" } }), None, true).is_err());
    }

    #[test]
    fn the_hook_command_suits_git_bash_and_sh() {
        let i = install();
        assert_eq!(
            hook_command(&i.node, &i.hooks_dir().join("brain-prompt.js"), true),
            "\"C:/Program Files/nodejs/node.exe\" \"C:/Users/a b/AppData/Roaming/npm/node_modules/coucou-brain/hooks/brain-prompt.js\""
        );
        assert_eq!(
            hook_command(Path::new("/usr/bin/node"), Path::new("/home/o'k/hooks/x.js"), false),
            r"'/usr/bin/node' '/home/o'\''k/hooks/x.js'"
        );
    }

    #[test]
    fn the_mcp_server_runs_brain_with_its_node() {
        let i = install();
        let add = mcp_args(Some(&i));
        assert_eq!(&add[..6], &s(&["mcp", "add", "--scope", "user", "coucou-brain", "--"])[..]);
        assert_eq!(add.last().unwrap(), "mcp");
        assert!(shown_command(&add).starts_with("claude mcp add --scope user coucou-brain -- \"C:\\Program Files\\nodejs\\node.exe\""));
        assert_eq!(mcp_args(None), s(&["mcp", "remove", "--scope", "user", "coucou-brain"]));
        assert!(mcp_registered(&json!({ "mcpServers": { "coucou-brain": { "command": "node" } } })));
        assert!(!mcp_registered(&json!({ "mcpServers": {} })));
        assert!(!mcp_registered(&Value::Null));
    }

    #[test]
    fn the_task_runs_brain_index_hidden_every_hour() {
        let xml = task_xml(&install(), "PC\\a&b");
        assert!(xml.contains("<Interval>PT1H</Interval>"));
        assert!(xml.contains("<Command>conhost.exe</Command>"));
        assert!(xml.contains("<Arguments>--headless &quot;C:\\Program Files\\nodejs\\node.exe&quot; &quot;C:\\Users\\a b\\AppData\\Roaming\\npm\\node_modules\\coucou-brain\\dist\\cli.js&quot; index</Arguments>"));
        assert!(xml.contains("<UserId>PC\\a&amp;b</UserId>"));
        assert!(xml.contains("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>"));
        let bytes = utf16_with_bom("<a/>");
        assert_eq!(&bytes[..4], &[0xFF, 0xFE, b'<', 0]);
    }

    #[test]
    fn cli_js_is_found_next_to_npms_shim() {
        let dir = std::env::temp_dir().join(format!("coucou-brain-shim-{}", std::process::id()));
        let dist = dir.join("node_modules").join("coucou-brain").join("dist");
        std::fs::create_dir_all(&dist).unwrap();
        std::fs::write(dist.join("cli.js"), "").unwrap();
        assert_eq!(cli_from_launcher(&dir.join("brain.cmd")), Some(dist.join("cli.js")));
        assert_eq!(cli_from_launcher(&dir.join("elsewhere").join("brain.cmd")), None);
        assert_eq!(pinned_node("relative/node\n"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tail_keeps_the_end() {
        assert_eq!(tail("  abcdef  ", 3), "def");
        assert_eq!(tail("é", 5), "é");
    }
}
