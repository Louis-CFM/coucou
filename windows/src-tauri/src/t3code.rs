// "Open terminal" for a session run by T3 Code. T3 runs every agent inside its
// own window, one thread per session, so raising that window (session_window.rs)
// shows whichever thread was open last. T3's `t3` command gives the session's
// thread link, opened as a t3code:// link to switch the window to that thread.
//
// The relay forwards T3CODE_THREAD_ID and T3CODE_CLI_PATH, which T3 Code sets
// for the agents it starts.

use serde_json::Value;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

#[derive(Debug, Clone, PartialEq)]
pub struct Thread {
    id: String,
    cli: String,
}

/// Sessions run by T3 Code, by session ID. In memory only, like session_window.rs.
static THREADS: Mutex<Vec<(String, Thread)>> = Mutex::new(Vec::new());

/// `t3 thread show` answers in well under a second; past this it is stuck.
const CLI_TIMEOUT: Duration = Duration::from_secs(5);

/// The names T3 Code gives its command.
const CLI_NAMES: &[&str] = if cfg!(windows) { &["t3.cmd", "t3.exe"] } else { &["t3"] };

/// T3's thread and environment IDs are UUIDs: never one an argument parser
/// would read as an option, nor anything else a link could carry.
fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && !value.starts_with('-')
        && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// An absolute path to a program named t3: Coucou runs it, so nothing else.
fn valid_cli(value: &str) -> bool {
    let path = Path::new(value);
    value.len() <= 512
        && !value.chars().any(char::is_control)
        && path.is_absolute()
        && path.file_name().and_then(|n| n.to_str()).is_some_and(|n| CLI_NAMES.contains(&n))
}

pub fn from_payload(payload: &Value) -> Option<Thread> {
    let field = |key: &str| payload.get(key).and_then(Value::as_str).unwrap_or_default();
    let (id, cli) = (field("t3_thread"), field("t3_cli"));
    if !valid_id(id) || !valid_cli(cli) {
        return None;
    }
    Some(Thread { id: id.to_string(), cli: cli.to_string() })
}

/// Keeps or drops a session's thread from its hook events.
pub fn observe(payload: &Value, event: &str) {
    let Some(session) = payload.get("session_id").and_then(Value::as_str) else { return };
    if event == "SessionEnd" {
        forget(session);
    } else if let Some(thread) = from_payload(payload) {
        remember(session, thread);
    }
}

fn remember(session: &str, thread: Thread) {
    if !crate::session_window::valid_session(session) {
        return;
    }
    let mut list = THREADS.lock().unwrap_or_else(|e| e.into_inner());
    list.retain(|(s, _)| s != session);
    list.push((session.to_string(), thread));
    let excess = list.len().saturating_sub(crate::session_window::MAX_SESSIONS);
    list.drain(..excess);
}

fn forget(session: &str) {
    THREADS.lock().unwrap_or_else(|e| e.into_inner()).retain(|(s, _)| s != session);
}

fn lookup(session: &str) -> Option<Thread> {
    let list = THREADS.lock().unwrap_or_else(|e| e.into_inner());
    list.iter().find(|(s, _)| s == session).map(|(_, thread)| thread.clone())
}

/// The deep link to the thread, from `t3 thread show --json`: its `link` is
/// `https://…/threads/<environment>/<thread>`, the same path T3 Code opens
/// from `t3code://threads/<environment>/<thread>`.
fn deep_link(output: &[u8], thread: &str) -> Option<String> {
    let json: Value = serde_json::from_slice(output).ok()?;
    let link = json.get("thread")?.get("link")?.as_str()?;
    let mut parts = link.split_once("/threads/")?.1.split('/');
    let (env, id) = (parts.next()?, parts.next()?);
    if parts.next().is_some() || !valid_id(env) || id != thread {
        return None;
    }
    Some(format!("t3code://threads/{env}/{id}"))
}

/// Asks T3's command for the thread's link. Its output is read on its own
/// thread so a stuck command can be given up on.
fn thread_link(thread: &Thread) -> Option<String> {
    let mut cmd = Command::new(&thread.cli);
    cmd.args(["thread", "show", &thread.id, "--json", "--messages", "0"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = match crate::platform::no_console(&mut cmd).spawn() {
        Ok(child) => child,
        Err(e) => {
            crate::log::line(format!("t3 thread show failed: {e}"));
            return None;
        }
    };
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        let _ = tx.send(out);
    });
    match rx.recv_timeout(CLI_TIMEOUT) {
        Ok(out) => {
            let _ = child.wait();
            deep_link(&out, &thread.id)
        }
        Err(_) => {
            let _ = child.kill();
            crate::log::line("t3 thread show timed out");
            None
        }
    }
}

/// Switches T3 Code to the session's thread. False for a session T3 Code did
/// not start. The window itself comes forward as for any session, at once; the
/// thread switch follows when T3's command answers.
pub fn focus(session: &str) -> bool {
    let Some(thread) = lookup(session) else { return false };
    if !Path::new(&thread.cli).is_file() {
        return false;
    }
    std::thread::spawn(move || {
        if !crate::platform::handles_scheme("t3code") {
            crate::log::line("t3code: links not registered");
            return;
        }
        match thread_link(&thread) {
            Some(link) => crate::platform::open_url(&link),
            None => crate::log::line("t3code: no link for the thread"),
        }
    });
    true
}
