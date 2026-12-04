// Rotating append-only diagnostic log at %LOCALAPPDATA%\Coucou\coucou.log (Windows)
// or ~/.local/share/coucou/coucou.log (Linux). Nothing leaves the machine.

use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use crate::{platform, settings};

const MAX_LOG_BYTES: u64 = 1_000_000;
const MAX_LINE_CHARS: usize = 2000;
static LOG_LOCK: Mutex<()> = Mutex::new(());

/// Path to the active Coucou diagnostic log file.
pub fn log_path() -> PathBuf {
    settings::local_dir().join("coucou.log")
}

/// Masks tokens, passwords, bearer headers, and URL query secrets before writing diagnostics.
pub fn sanitize(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_LINE_CHARS));
    for word in raw.split_inclusive(char::is_whitespace) {
        let lower = word.to_ascii_lowercase();
        let sensitive = lower.contains("bearer")
            || lower.starts_with("sk-")
            || lower.starts_with("ghp_")
            || lower.starts_with("gho_")
            || lower.starts_with("xoxb-")
            || lower.starts_with("xoxp-")
            || lower.contains("token=")
            || lower.contains("apikey=")
            || lower.contains("api_key=")
            || lower.contains("password=")
            || lower.contains("secret=");
        if sensitive {
            let ws_len = word.chars().rev().take_while(|c| c.is_whitespace()).map(|c| c.len_utf8()).sum::<usize>();
            let (body, suffix) = word.split_at(word.len().saturating_sub(ws_len));
            if let Some(eq) = body.find('=') {
                out.push_str(&body[..=eq]);
                out.push_str("[REDACTED]");
            } else {
                out.push_str("[REDACTED]");
            }
            out.push_str(suffix);
        } else {
            out.push_str(word);
        }
        if out.chars().count() >= MAX_LINE_CHARS {
            break;
        }
    }
    let trimmed: String = out.chars().take(MAX_LINE_CHARS).collect();
    trimmed.replace(['\r', '\n'], " ")
}

fn rotate_if_needed(path: &PathBuf) {
    if std::fs::metadata(path).map(|m| m.len() >= MAX_LOG_BYTES).unwrap_or(false) {
        let backup = path.with_extension("log.1");
        let _ = std::fs::remove_file(&backup);
        if std::fs::rename(path, &backup).is_err() {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub fn line(message: impl AsRef<str>) {
    let t = platform::local_time();
    let stamp = format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        t.year, t.month, t.day, t.hour, t.minute, t.second
    );
    let clean = sanitize(message.as_ref());
    let dir = settings::local_dir();
    if platform::ensure_private_dir(&dir).is_err() && std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let path = dir.join("coucou.log");
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    rotate_if_needed(&path);
    let mut options = std::fs::OpenOptions::new();
    options.create(true).append(true);
    // Readable by us only, like the macOS log.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    if let Ok(mut file) = options.open(path) {
        let _ = writeln!(file, "{stamp} {clean}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_redacts_secrets_and_newlines() {
        let raw = "auth failed token=abc123 sk-secretkey999\npassword=hunter2 ok";
        let clean = sanitize(raw);
        assert!(!clean.contains("abc123"));
        assert!(!clean.contains("sk-secretkey999"));
        assert!(!clean.contains("hunter2"));
        assert!(clean.contains("token=[REDACTED]"));
        assert!(clean.contains("password=[REDACTED]"));
        assert!(!clean.contains('\n'));
    }

    #[test]
    fn rotation_preserves_previous_log() {
        let dir = std::env::temp_dir().join(format!("coucou-log-rot-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let active = dir.join("coucou.log");
        std::fs::write(&active, vec![b'x'; (MAX_LOG_BYTES as usize) + 10]).unwrap();
        rotate_if_needed(&active);
        assert!(!active.exists());
        assert!(dir.join("coucou.log.1").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
