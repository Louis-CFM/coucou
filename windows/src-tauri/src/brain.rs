// coucou-brain from the Coucou window: Memory, Mochis and Plans run on it, as on the Mac
// (BrainRunner.swift). brain is an npm package (`npm install -g coucou-brain`); Coucou finds
// Node, installs brain on a click, and runs `node cli.js <args> --json` hidden, with the two
// secrets brain may need (the Mochis' API key, the Cloud token) passed in its environment from
// the system keystore, never written anywhere.
//
// On the Mac, launchd wakes brain. Here Coucou does, while it runs: the Mochis every 15 minutes
// (`brain mochi due`), the memory every hour (`brain ingest --background`: nothing until the user
// chose a depth, then at most the daily limit; Stop and closing Coucou end it).

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

use crate::{log, platform, secrets, settings};

/// The keystore entries brain gets in its environment (secrets.rs INTERNAL_KEYS).
pub const MOCHI_KEY: &str = "brain-mochi-api-key";
pub const CLOUD_TOKEN: &str = "brain-cloud-token";

const RUN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(10 * 60);

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Node's version ("v22.11.0"), when Node is installed.
    pub node: Option<String>,
    pub npm: bool,
    /// brain's version, when it is installed.
    pub brain: Option<String>,
    /// Where its cli.js is.
    pub cli: Option<String>,
    /// The memory folder exists (brain has been set up once).
    pub memory: bool,
    pub mochi_key: bool,
    pub cloud_token: bool,
    /// Coucou wakes brain every 15 minutes (Memory › Sources).
    pub wake: bool,
}

fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// node.exe: on PATH, or where its installers put it.
fn node() -> Option<PathBuf> {
    if let Some(p) = platform::find_on_path("node") {
        return Some(p);
    }
    node_candidates(cfg!(windows), |v| std::env::var_os(v).map(PathBuf::from), &home())
        .into_iter()
        .find(|p| p.is_file())
}

/// Where Node's installers put it, in order. Pure, so it can be tested.
/// fnm only edits PATH inside a shell, so an app started from the Start menu
/// never sees its Node: its `default` alias is looked up here instead.
fn node_candidates(
    windows: bool,
    var: impl Fn(&str) -> Option<PathBuf>,
    home: &Path,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if windows {
        for name in ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"] {
            if let Some(base) = var(name) {
                candidates.push(base.join("nodejs").join("node.exe"));
                candidates.push(base.join("Programs").join("nodejs").join("node.exe"));
            }
        }
        if let Some(link) = var("NVM_SYMLINK") {
            candidates.push(link.join("node.exe"));
        }
        if let Some(local) = var("LOCALAPPDATA") {
            candidates.push(local.join("Volta").join("bin").join("node.exe"));
        }
        let fnm = var("FNM_DIR").or_else(|| var("APPDATA").map(|a| a.join("fnm")));
        if let Some(fnm) = fnm {
            candidates.push(fnm.join("aliases").join("default").join("node.exe"));
        }
    } else {
        for dir in ["/usr/local/bin", "/usr/bin", "/opt/homebrew/bin"] {
            candidates.push(PathBuf::from(dir).join("node"));
        }
        candidates.push(home.join(".volta").join("bin").join("node"));
        let fnm = var("FNM_DIR")
            .or_else(|| var("XDG_DATA_HOME").map(|d| d.join("fnm")))
            .unwrap_or_else(|| home.join(".local").join("share").join("fnm"));
        candidates.push(fnm.join("aliases").join("default").join("bin").join("node"));
        candidates.push(home.join(".fnm").join("aliases").join("default").join("bin").join("node"));
    }
    candidates
}

/// npm next to Node (npm.cmd on Windows), or on PATH.
fn npm(node: &Path) -> Option<PathBuf> {
    let dir = node.parent()?;
    let beside = dir.join(if cfg!(windows) { "npm.cmd" } else { "npm" });
    if beside.is_file() {
        return Some(beside);
    }
    platform::find_on_path("npm")
}

/// A command that never opens a console window, with Node's folder first on PATH.
fn command(program: &Path, node: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    let mut dirs: Vec<PathBuf> = node.parent().map(|d| vec![d.to_path_buf()]).unwrap_or_default();
    // npm's global folder: where `claude.cmd`, `brain.cmd` and co. land.
    if cfg!(windows) {
        if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
            dirs.push(appdata.join("npm"));
        }
        dirs.push(home().join(".local").join("bin"));
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    if let Ok(joined) = std::env::join_paths(dirs) {
        cmd.env("PATH", joined);
    }
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    platform::no_console(cmd.as_std_mut());
    cmd
}

/// npm's global node_modules, asked once (`npm root -g`), then remembered.
fn global_root(node: &Path) -> Option<PathBuf> {
    static ROOT: OnceLock<Option<PathBuf>> = OnceLock::new();
    ROOT.get_or_init(|| {
        let mut guesses = Vec::new();
        if cfg!(windows) {
            if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
                guesses.push(appdata.join("npm").join("node_modules"));
            }
        }
        if let Some(found) = guesses.iter().find(|p| p.join("coucou-brain").is_dir()) {
            return Some(found.clone());
        }
        let npm = npm(node)?;
        let mut cmd = std::process::Command::new(npm);
        cmd.args(["root", "-g"]).stdin(Stdio::null()).stderr(Stdio::null());
        platform::no_console(&mut cmd);
        let out = cmd.output().ok()?;
        let root = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if root.is_empty() { guesses.into_iter().next() } else { Some(PathBuf::from(root)) }
    })
    .clone()
}

fn cli(node: &Path) -> Option<PathBuf> {
    let cli = global_root(node)?.join("coucou-brain").join("dist").join("cli.js");
    cli.is_file().then_some(cli)
}

fn brain_version(cli: &Path) -> Option<String> {
    let pkg = cli.parent()?.parent()?.join("package.json");
    let text = std::fs::read_to_string(pkg).ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    json.get("version")?.as_str().map(String::from)
}

fn node_version(node: &Path) -> Option<String> {
    let mut cmd = std::process::Command::new(node);
    cmd.arg("--version").stdin(Stdio::null()).stderr(Stdio::null());
    platform::no_console(&mut cmd);
    let out = cmd.output().ok()?;
    let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!v.is_empty()).then_some(v)
}

pub fn status() -> Status {
    let node_path = node();
    let cli_path = node_path.as_deref().and_then(cli);
    Status {
        node: node_path.as_deref().and_then(node_version),
        npm: node_path.as_deref().and_then(npm).is_some(),
        brain: cli_path.as_deref().and_then(brain_version),
        cli: cli_path.map(|p| p.to_string_lossy().to_string()),
        memory: home().join("CoucouBrain").is_dir(),
        mochi_key: secrets::get_internal(MOCHI_KEY).is_some(),
        cloud_token: secrets::get_internal(CLOUD_TOKEN).is_some(),
        wake: settings::load().brain_wake,
    }
}

/// Node 20 or later (brain's native module needs it).
fn node_ok(version: &str) -> bool {
    version.trim_start_matches('v').split('.').next().and_then(|m| m.parse::<u32>().ok()).is_some_and(|m| m >= 20)
}

/// `npm install -g coucou-brain@latest`: the install, and every update.
pub async fn install() -> Result<Status, String> {
    let node = node().ok_or("node")?;
    if !node_version(&node).is_some_and(|v| node_ok(&v)) {
        return Err("node".into());
    }
    let npm = npm(&node).ok_or("npm")?;
    let mut cmd = command(&npm, &node);
    cmd.args(["install", "-g", "coucou-brain@latest", "--no-fund", "--no-audit"]);
    let child = cmd.spawn().map_err(|e| e.to_string())?;
    let out = tokio::time::timeout(INSTALL_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| "npm took too long".to_string())?
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let tail: String = err.lines().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
        log::line(format!("brain: npm install failed: {tail}"));
        return Err(tail);
    }
    log::line("brain: installed");
    Ok(status())
}

/// Runs `brain <args>` and gives what it wrote on stdout (JSON for `--json` commands).
/// `stdin`: what brain reads on its standard input (a key, never in the arguments).
pub async fn run(args: Vec<String>, stdin: Option<String>) -> Result<String, String> {
    let node = node().ok_or("node")?;
    let cli = cli(&node).ok_or("brain")?;
    let mut cmd = command(&node, &node);
    cmd.arg(&cli).args(&args).current_dir(home());
    if let Some(key) = secrets::get_internal(MOCHI_KEY) {
        cmd.env("COUCOU_MOCHI_API_KEY", key);
    }
    if let Some(token) = secrets::get_internal(CLOUD_TOKEN) {
        cmd.env("COUCOU_CLOUD_TOKEN", token);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let pid = child.id();
    if let Some(pid) = pid {
        RUNNING.lock().unwrap().push(pid);
    }
    if let Some(mut pipe) = child.stdin.take() {
        if let Some(input) = stdin {
            let _ = pipe.write_all(input.as_bytes()).await;
        }
        drop(pipe);
    }
    let waited = tokio::time::timeout(RUN_TIMEOUT, child.wait_with_output()).await;
    if let Some(pid) = pid {
        RUNNING.lock().unwrap().retain(|p| *p != pid);
        // Out of time: stop brain and the `claude` calls it started, not only brain itself.
        if waited.is_err() {
            kill_tree(pid);
        }
    }
    let out = waited
        .map_err(|_| "brain took too long".to_string())?
        .map_err(|e| e.to_string())?;
    let stderr = String::from_utf8_lossy(&out.stderr);
    // `brain cloud login-finish` hands the Cloud token over this way off macOS: into the keystore.
    if let Some(token) = cloud_token_in(&stderr) {
        if let Err(err) = secrets::set_internal(CLOUD_TOKEN, &token) {
            log::line(format!("brain: could not keep the Cloud token: {err}"));
        }
    }
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if !out.status.success() && stdout.trim().is_empty() {
        let said = stderr.lines().filter(|l| !l.contains("COUCOU_CLOUD_TOKEN")).last().unwrap_or("").trim().to_string();
        return Err(if said.is_empty() { format!("brain exited with {}", out.status) } else { said });
    }
    Ok(stdout)
}

/// The brain processes Coucou started and that are still running.
static RUNNING: Mutex<Vec<u32>> = Mutex::new(Vec::new());

/// Stops a process and everything it started: brain, and the `claude` calls it makes. On Windows a
/// child outlives its parent, so killing brain alone would leave a digest running.
fn kill_tree(pid: u32) {
    let mut cmd = std::process::Command::new(if cfg!(windows) { "taskkill" } else { "pkill" });
    if cfg!(windows) {
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
    } else {
        // Its children first, then itself.
        cmd.args(["-TERM", "-P", &pid.to_string()]);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    platform::no_console(&mut cmd);
    let _ = cmd.status();
    #[cfg(unix)]
    {
        let mut me = std::process::Command::new("kill");
        me.args(["-TERM", &pid.to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let _ = me.status();
    }
}

/// Stops what brain is digesting now: the Stop button, the switch turned off, Coucou closing.
/// Returns how many runs it stopped.
pub fn stop_all() -> usize {
    let pids: Vec<u32> = std::mem::take(&mut *RUNNING.lock().unwrap());
    for pid in &pids {
        kill_tree(*pid);
    }
    // A run started by hand in a terminal is the user's own; only ours are stopped.
    pids.len()
}

/// A file brain wrote (a Mochi's result), read for the Coucou window: only inside the memory
/// folder, and at most 512 KB.
pub fn read(path: &str) -> Result<String, String> {
    let base = home().join("CoucouBrain").canonicalize().map_err(|_| "no memory folder".to_string())?;
    let file = PathBuf::from(path).canonicalize().map_err(|e| e.to_string())?;
    if !file.starts_with(&base) {
        return Err("outside the memory folder".into());
    }
    let meta = std::fs::metadata(&file).map_err(|e| e.to_string())?;
    if meta.len() > 512 * 1024 {
        return Err("too large".into());
    }
    std::fs::read_to_string(&file).map_err(|e| e.to_string())
}

fn cloud_token_in(stderr: &str) -> Option<String> {
    let at = stderr.find("COUCOU_CLOUD_TOKEN=")? + "COUCOU_CLOUD_TOKEN=".len();
    let token: String = stderr[at..].chars().take_while(|c| c.is_ascii_hexdigit()).collect();
    (token.len() == 64).then_some(token)
}

/// The Mochis' API key, or the Cloud token: kept in the keystore, or forgotten (empty).
pub fn set_secret(which: &str, value: &str) -> Result<(), String> {
    let key = match which {
        "mochi" => MOCHI_KEY,
        "cloud" => CLOUD_TOKEN,
        _ => return Err(format!("unknown secret {which}")),
    };
    secrets::set_internal(key, value.trim())
}

static WAKING: AtomicBool = AtomicBool::new(false);

/// Wakes brain while Coucou runs: the Mochis every 15 minutes, the memory every hour.
/// Nothing happens until brain is installed and its memory folder exists.
pub fn start(app: AppHandle) {
    if WAKING.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        // Let the app settle first.
        tokio::time::sleep(Duration::from_secs(90)).await;
        let mut tick: u64 = 0;
        loop {
            let st = status();
            if st.brain.is_some() && st.memory && settings::load().brain_wake {
                if let Err(err) = run(vec!["mochi".into(), "due".into()], None).await {
                    log::line(format!("brain: mochi due: {err}"));
                }
                if tick % 4 == 0 {
                    // `--background`: at the default depth it reads nothing, and it keeps to the daily limit.
                    match run(vec!["ingest".into(), "--background".into()], None).await {
                        Ok(_) => {
                            let _ = app.emit("brain-changed", "ingest");
                        }
                        Err(err) => log::line(format!("brain: ingest: {err}")),
                    }
                }
                let _ = app.emit("brain-changed", "mochis");
            }
            tick += 1;
            tokio::time::sleep(Duration::from_secs(15 * 60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_node_managed_by_fnm() {
        let env = |v: &str| match v {
            "APPDATA" => Some(PathBuf::from("C:/Users/me/AppData/Roaming")),
            "FNM_DIR" => None,
            _ => None,
        };
        let win = node_candidates(true, env, Path::new("C:/Users/me"));
        assert!(win.contains(&PathBuf::from("C:/Users/me/AppData/Roaming/fnm/aliases/default/node.exe")));
        // FNM_DIR wins over the default folder.
        let env = |v: &str| (v == "FNM_DIR").then(|| PathBuf::from("D:/fnm"));
        let win = node_candidates(true, env, Path::new("C:/Users/me"));
        assert!(win.contains(&PathBuf::from("D:/fnm/aliases/default/node.exe")));

        let none = |_: &str| None;
        let lin = node_candidates(false, none, Path::new("/home/me"));
        assert!(lin.contains(&PathBuf::from("/home/me/.local/share/fnm/aliases/default/bin/node")));
        assert!(lin.contains(&PathBuf::from("/home/me/.fnm/aliases/default/bin/node")));
    }
    use super::*;

    /// The keystore refuses keys it doesn't list ("unknown key").
    #[test]
    fn its_keys_are_in_the_keystores_list() {
        for key in [MOCHI_KEY, CLOUD_TOKEN] {
            assert!(secrets::INTERNAL_KEYS.contains(&key), "{key} is not in secrets::INTERNAL_KEYS");
        }
        let brain = secrets::INTERNAL_KEYS.iter().filter(|k| k.starts_with("brain-")).count();
        assert_eq!(brain, 2);
    }

    #[test]
    fn node_versions() {
        assert!(node_ok("v22.11.0"));
        assert!(node_ok("v20.0.0"));
        assert!(!node_ok("v18.19.1"));
        assert!(!node_ok(""));
    }

    /// Stop and closing Coucou must end what brain is doing, not only forget about it.
    #[test]
    fn stopping_ends_the_running_process() {
        let mut cmd = std::process::Command::new(if cfg!(windows) { "ping" } else { "sleep" });
        if cfg!(windows) {
            cmd.args(["-n", "60", "127.0.0.1"]);
        } else {
            cmd.arg("60");
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        platform::no_console(&mut cmd);
        let mut child = cmd.spawn().expect("a long-running process");
        RUNNING.lock().unwrap().push(child.id());
        assert!(child.try_wait().unwrap().is_none(), "still running");
        assert!(stop_all() >= 1);
        let mut ended = false;
        for _ in 0..50 {
            if child.try_wait().unwrap().is_some() {
                ended = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if !ended {
            let _ = child.kill();
        }
        assert!(ended, "the process should have been stopped");
        assert_eq!(stop_all(), 0, "nothing left to stop");
    }

    #[test]
    fn cloud_token_from_stderr() {
        let t = "a".repeat(64);
        assert_eq!(cloud_token_in(&format!("export COUCOU_CLOUD_TOKEN={t}\n")), Some(t));
        assert_eq!(cloud_token_in("export COUCOU_CLOUD_TOKEN=short\n"), None);
        assert_eq!(cloud_token_in("nothing"), None);
    }
}
