// Memory → Copies: the texts you copy, to keep the ones worth keeping. Port of ClipKeeper.swift.
//
// The last copies stay in memory only (never on disk) and go when Coucou quits; Keep saves one in
// Coucou's folder (clips/kept.json). What password managers mark as not to be watched and Coucou's
// own pastes (Flow) are left out. A kept text can be summed up or corrected by Claude, the way
// Flow cleans up a dictation (your key, or your own Claude Code).
//
// The clipboard is glanced at once a second, only while the watch is on: on Windows its sequence
// number, nothing read until it changes; on Linux its text, compared with the last one.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::platform::config_dir;

pub const RECENT_LIMIT: usize = 30;
/// Longer than this, it's a file or a log, not something to keep here.
pub const MAX_LENGTH: usize = 50_000;
const REWORK_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: String,
    pub text: String,
    /// Milliseconds since 1970.
    pub date: u64,
    /// The app in front when it was copied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// Claude's corrected version, waiting to replace the text or be copied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrected: Option<String>,
}

#[derive(Default)]
struct Keeper {
    recent: Vec<Clip>,
    kept: Vec<Clip>,
    working: HashSet<String>,
    failed: HashSet<String>,
    loaded: bool,
}

/// What the Copies page shows.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub watching: bool,
    pub recent: Vec<Clip>,
    pub kept: Vec<Clip>,
    pub working: Vec<String>,
    pub failed: Vec<String>,
    /// Claude can sum up and correct (a key, or Claude Code).
    pub ai: bool,
}

static KEEPER: Mutex<Option<Keeper>> = Mutex::new(None);
static WATCHER: AtomicBool = AtomicBool::new(false);
static APP: OnceLock<AppHandle> = OnceLock::new();

fn with<T>(f: impl FnOnce(&mut Keeper) -> T) -> T {
    let mut slot = KEEPER.lock().unwrap();
    let keeper = slot.get_or_insert_with(Keeper::default);
    if !keeper.loaded {
        keeper.kept = load_kept();
        keeper.loaded = true;
    }
    f(keeper)
}

fn dir() -> PathBuf {
    config_dir().join("clips")
}

fn kept_file() -> PathBuf {
    dir().join("kept.json")
}

fn watch_file() -> PathBuf {
    dir().join("watch-off")
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn new_id() -> String {
    static N: Mutex<u64> = Mutex::new(0);
    let mut n = N.lock().unwrap();
    *n += 1;
    format!("{:x}-{:x}", now_ms(), *n)
}

/// On unless turned off (as on the Mac).
pub fn watching() -> bool {
    !watch_file().exists()
}

fn load_kept() -> Vec<Clip> {
    std::fs::read(kept_file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save_kept(kept: &[Clip]) {
    let _ = std::fs::create_dir_all(dir());
    if let Ok(data) = serde_json::to_vec_pretty(kept) {
        let tmp = kept_file().with_extension("json.tmp");
        if std::fs::write(&tmp, data).is_ok() {
            let _ = std::fs::rename(&tmp, kept_file());
        }
    }
}

pub fn view() -> View {
    let ai = crate::flow::cleanup::has_key();
    with(|k| View {
        watching: watching(),
        recent: k.recent.clone(),
        kept: k.kept.clone(),
        working: k.working.iter().cloned().collect(),
        failed: k.failed.iter().cloned().collect(),
        ai,
    })
}

fn changed() {
    if let Some(app) = APP.get() {
        let _ = app.emit("clips-changed", ());
    }
}

/// A copy worth listing: trimmed, not empty, not a whole file.
pub fn usable(raw: &str) -> Option<String> {
    let text = raw.trim();
    (!text.is_empty() && text.chars().count() <= MAX_LENGTH).then(|| text.to_string())
}

/// Newest first, no twice the same text, at most RECENT_LIMIT.
pub fn push_recent(recent: &mut Vec<Clip>, clip: Clip) {
    recent.retain(|c| c.text != clip.text);
    recent.insert(0, clip);
    recent.truncate(RECENT_LIMIT);
}

fn add(text: String) {
    let app = crate::flow::os::foreground_app().map(|(_, name)| name);
    let clip = Clip { id: new_id(), text, date: now_ms(), app, summary: None, corrected: None };
    with(|k| push_recent(&mut k.recent, clip));
    changed();
}

// ── Watching ────────────────────────────────────────────────────────────────

/// Starts the glance once a second (once per run; it does nothing while the watch is off).
pub fn start(app: AppHandle) {
    let _ = APP.set(app);
    if WATCHER.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        let mut last = Glance::default();
        loop {
            std::thread::sleep(Duration::from_secs(1));
            if !watching() {
                last = Glance::default();
                continue;
            }
            if let Some(text) = last.next() {
                add(text);
            }
        }
    });
}

#[derive(Default)]
struct Glance {
    #[cfg(windows)]
    seq: u32,
    #[cfg(not(windows))]
    text: Option<String>,
    started: bool,
}

impl Glance {
    /// The new copy since the last glance, if there is one to list. The first glance only
    /// takes note of what is there: a copy made before Coucou watched isn't one.
    #[cfg(windows)]
    fn next(&mut self) -> Option<String> {
        let seq = clipboard_win::seq_num().map(|n| n.get()).unwrap_or(0);
        if seq == self.seq {
            return None;
        }
        self.seq = seq;
        if !std::mem::replace(&mut self.started, true) || secret_on_clipboard() {
            return None;
        }
        let text = crate::flow::paste::read_text()?;
        if crate::flow::paste::is_own(&text) {
            return None;
        }
        usable(&text)
    }

    #[cfg(not(windows))]
    fn next(&mut self) -> Option<String> {
        let text = crate::flow::paste::read_text();
        if text == self.text {
            return None;
        }
        self.text = text.clone();
        if !std::mem::replace(&mut self.started, true) {
            return None;
        }
        let text = text?;
        if crate::flow::paste::is_own(&text) {
            return None;
        }
        usable(&text)
    }
}

/// Password managers (and Coucou's own pastes) mark what no clipboard watcher should see.
#[cfg(windows)]
fn secret_on_clipboard() -> bool {
    ["ExcludeClipboardContentFromMonitorProcessing", "Clipboard Viewer Ignore", "CanIncludeInClipboardHistory"]
        .iter()
        .any(|name| clipboard_win::register_format(name).is_some_and(|f| clipboard_win::is_format_avail(f.get())))
}

// ── Keeping ─────────────────────────────────────────────────────────────────

pub fn set_watching(on: bool) -> Result<(), String> {
    let _ = std::fs::create_dir_all(dir());
    if on {
        match std::fs::remove_file(watch_file()) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    } else {
        std::fs::write(watch_file(), b"").map_err(|e| e.to_string())?;
        with(|k| k.recent.clear());
    }
    changed();
    Ok(())
}

pub fn keep(id: &str) {
    with(|k| {
        let Some(i) = k.recent.iter().position(|c| c.id == id) else { return };
        let clip = k.recent.remove(i);
        if !k.kept.iter().any(|c| c.text == clip.text) {
            k.kept.insert(0, clip);
            save_kept(&k.kept);
        }
    });
    changed();
}

/// What's on the clipboard now, kept even when the clipboard isn't watched. False when it holds no text.
pub fn keep_clipboard() -> bool {
    let Some(text) = crate::flow::paste::read_text().as_deref().and_then(usable) else { return false };
    let app = crate::flow::os::foreground_app().map(|(_, name)| name);
    with(|k| {
        k.recent.retain(|c| c.text != text);
        if !k.kept.iter().any(|c| c.text == text) {
            k.kept.insert(0, Clip { id: new_id(), text, date: now_ms(), app, summary: None, corrected: None });
            save_kept(&k.kept);
        }
    });
    changed();
    true
}

pub fn remove(id: &str) {
    with(|k| {
        k.recent.retain(|c| c.id != id);
        let before = k.kept.len();
        k.kept.retain(|c| c.id != id);
        if k.kept.len() != before {
            save_kept(&k.kept);
        }
    });
    changed();
}

/// Back on the clipboard; not counted as a new copy (Coucou's own text is left out).
pub fn copy(text: &str) -> bool {
    crate::flow::paste::copy(text)
}

fn update(id: &str, change: impl FnOnce(&mut Clip)) {
    with(|k| {
        if let Some(c) = k.kept.iter_mut().find(|c| c.id == id) {
            change(c);
            save_kept(&k.kept);
        }
    });
    changed();
}

pub fn apply_correction(id: &str) {
    update(id, |c| {
        if let Some(fixed) = c.corrected.take() {
            c.text = fixed;
        }
    });
}

pub fn drop_correction(id: &str) {
    update(id, |c| c.corrected = None);
}

const SUMMARY: &str = "The text to work on is between <dictation> tags: something the user copied and kept. \
Sum it up in one to three short sentences, in the text's own language. Keep names, numbers and dates exactly. \
Answer with the summary only, no introduction, no tags.";

const CORRECTION: &str = "The text to work on is between <dictation> tags: something the user copied and kept. \
Correct its spelling, grammar and punctuation, in its own language. Keep its meaning, its tone, its line breaks, \
its Markdown, its code and its links exactly. Answer with the corrected text only, no introduction, no tags. \
If nothing needs correcting, answer with the text as it is.";

/// Claude sums the kept text up ("summary") or corrects it ("correction"); the page hears
/// `clips-changed` when it's done.
pub async fn rework(id: String, kind: String) -> Result<(), String> {
    let system = match kind.as_str() {
        "summary" => SUMMARY,
        "correction" => CORRECTION,
        _ => return Err("unknown".into()),
    };
    let text = with(|k| {
        let text = k.kept.iter().find(|c| c.id == id).map(|c| c.text.clone())?;
        if !k.working.insert(id.clone()) {
            return None;
        }
        k.failed.remove(&id);
        Some(text)
    });
    let Some(text) = text else { return Ok(()) };
    changed();
    let user = format!("<dictation>\n{text}\n</dictation>");
    let reply = crate::claude::complete(crate::flow::cleanup::MODEL, system, &user, 4096, REWORK_TIMEOUT).await;
    with(|k| {
        k.working.remove(&id);
    });
    match reply {
        Ok(out) => {
            let out = out.replace("<dictation>", "").replace("</dictation>", "").trim().to_string();
            if out.is_empty() {
                with(|k| k.failed.insert(id.clone()));
                changed();
                return Ok(());
            }
            update(&id, |c| {
                if kind == "summary" {
                    c.summary = Some(out);
                } else {
                    c.corrected = Some(out);
                }
            });
            Ok(())
        }
        Err(err) => {
            crate::log::line(format!("clips: {kind} failed: {err}"));
            with(|k| k.failed.insert(id.clone()));
            changed();
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clip(text: &str) -> Clip {
        Clip { id: text.into(), text: text.into(), date: 0, app: None, summary: None, corrected: None }
    }

    #[test]
    fn the_newest_copy_comes_first_once_and_the_list_stays_short() {
        let mut recent = Vec::new();
        for i in 0..40 {
            push_recent(&mut recent, clip(&format!("copy {i}")));
        }
        assert_eq!(recent.len(), RECENT_LIMIT);
        assert_eq!(recent[0].text, "copy 39");
        push_recent(&mut recent, clip("copy 30"));
        assert_eq!(recent[0].text, "copy 30");
        assert_eq!(recent.iter().filter(|c| c.text == "copy 30").count(), 1);
    }

    #[test]
    fn blank_and_huge_copies_are_left_out() {
        assert_eq!(usable("  \n\t "), None);
        assert_eq!(usable("  hello \n"), Some("hello".into()));
        assert_eq!(usable(&"x".repeat(MAX_LENGTH + 1)), None);
    }

    #[test]
    fn a_kept_file_from_an_older_build_still_reads() {
        let kept: Vec<Clip> = serde_json::from_str(r#"[{"id":"a","text":"hi","date":1}]"#).unwrap();
        assert_eq!(kept[0].summary, None);
        let back = serde_json::to_string(&kept).unwrap();
        assert!(!back.contains("summary"), "{back}");
    }
}
