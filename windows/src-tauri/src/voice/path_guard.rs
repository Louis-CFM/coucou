// Cross-platform filesystem path guard for OK Coucou workspace & sidecar tools.
// Combines security validations adapted from:
//   - modelcontextprotocol/servers (src/filesystem/path-validation.ts, MIT/Apache-2.0):
//     NTFS alternate data stream rejection, Windows reserved device names
//     (CON..LPT9 including COM1..3 superscripts), trailing dot/space checks,
//     UNC root blocking, and canonical root confinement.
//   - microsoft/UFO (ufo/automator/path_validator.py, MIT):
//     sensitive system directory protection on Windows and Linux.

use std::fs;
use std::path::{Component, Path, PathBuf};

/// Checks if a normalized Windows path references an NTFS Alternate Data Stream
/// (any `:` outside the `X:` / `\\?\X:` / `\\.\X:` drive-letter prefix).
pub fn is_ads_stream(path_str: &str) -> bool {
    #[cfg(not(windows))]
    {
        let _ = path_str;
        return false;
    }
    #[cfg(windows)]
    {
        let s = path_str.trim();
        let after_drive = strip_windows_drive_prefix(s);
        // Allow UNC `\\?\UNC\server\share\...` or `\\server\share\...` prefix without `:` inside it
        after_drive.contains(':')
    }
}

#[cfg(windows)]
fn strip_windows_drive_prefix(s: &str) -> &str {
    let bytes = s.as_bytes();
    // Match `\\?\C:` or `\\.\C:`
    if bytes.len() >= 6
        && (s.starts_with(r"\\?\") || s.starts_with(r"\\.\"))
        && bytes[4].is_ascii_alphabetic()
        && bytes[5] == b':'
    {
        return &s[6..];
    }
    // Match `C:`
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return &s[2..];
    }
    s
}

/// Checks whether `path_str` is a bare UNC share root (`\\server\share` or `\\?\UNC\server\share`).
pub fn is_unc_root(path_str: &str) -> bool {
    #[cfg(not(windows))]
    {
        let _ = path_str;
        return false;
    }
    #[cfg(windows)]
    {
        let normalized = path_str.trim().replace('/', "\\");
        let rest = if let Some(r) = normalized.strip_prefix(r"\\?\UNC\") {
            r
        } else if let Some(r) = normalized.strip_prefix(r"\\.\UNC\") {
            r
        } else if normalized.starts_with(r"\\")
            && !normalized.starts_with(r"\\?\")
            && !normalized.starts_with(r"\\.\")
        {
            &normalized[2..]
        } else {
            return false;
        };
        let parts: Vec<&str> = rest.split('\\').filter(|p| !p.is_empty()).collect();
        parts.len() <= 2
    }
}

fn split_windows_components(path_str: &str) -> Vec<String> {
    let s = path_str.trim().replace('/', "\\");
    let without_unc = if let Some(r) = s
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| s.strip_prefix(r"\\.\UNC\"))
    {
        let mut iter = r.splitn(3, '\\');
        let _server = iter.next();
        let _share = iter.next();
        iter.next().unwrap_or("")
    } else if s.starts_with(r"\\") && !s.starts_with(r"\\?\") && !s.starts_with(r"\\.\") {
        let mut iter = s[2..].splitn(3, '\\');
        let _server = iter.next();
        let _share = iter.next();
        iter.next().unwrap_or("")
    } else if let Some(r) = s.strip_prefix(r"\\?\").or_else(|| s.strip_prefix(r"\\.\")) {
        r
    } else {
        s.as_str()
    };

    without_unc
        .split('\\')
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .filter(|part| {
            !(part.len() == 2 && part.as_bytes()[0].is_ascii_alphabetic() && part.as_bytes()[1] == b':')
        })
        .map(str::to_string)
        .collect()
}

/// True when any path segment is a reserved DOS/Windows device name (`CON`, `PRN`,
/// `AUX`, `NUL`, `COM1`–`COM9`, `COM¹`/`²`/`³`, `LPT1`–`LPT9`, `LPT¹`/`²`/`³`,
/// with or without extensions like `NUL.txt`).
pub fn is_windows_reserved_device(path_str: &str) -> bool {
    #[cfg(not(windows))]
    {
        let _ = path_str;
        return false;
    }
    #[cfg(windows)]
    {
        for comp in split_windows_components(path_str) {
            let base = comp.split('.').next().unwrap_or("").trim_end();
            let upper = base.to_ascii_uppercase();
            if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
                return true;
            }
            if let Some(rest) = upper.strip_prefix("COM").or_else(|| upper.strip_prefix("LPT")) {
                let mut chars = rest.chars();
                if let (Some(ch), None) = (chars.next(), chars.next()) {
                    if matches!(ch, '1'..='9' | '\u{00B9}' | '\u{00B2}' | '\u{00B3}') {
                        return true;
                    }
                }
            }
        }
        false
    }
}

/// True when any component ends with a trailing `.` or ASCII space, which Win32
/// silently strips unless bypassed with `\\?\` (creating alias confusion).
pub fn has_trailing_dot_or_space(path_str: &str) -> bool {
    #[cfg(not(windows))]
    {
        let _ = path_str;
        return false;
    }
    #[cfg(windows)]
    {
        for comp in split_windows_components(path_str) {
            if comp.ends_with('.') || comp.ends_with(' ') {
                return true;
            }
        }
        false
    }
}

/// Validates syntactic safety of any candidate filesystem path string prior to OS access.
pub fn validate_candidate_syntax(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Path cannot be empty.".into());
    }
    if trimmed.contains('\0') {
        return Err("Path contains invalid null byte.".into());
    }
    if is_ads_stream(trimmed) {
        return Err("Access denied: NTFS alternate data streams (':') are blocked.".into());
    }
    if is_windows_reserved_device(trimmed) {
        return Err("Access denied: reserved Windows device names are blocked.".into());
    }
    if has_trailing_dot_or_space(trimmed) {
        return Err("Access denied: path components ending in '.' or space are blocked.".into());
    }
    if is_unc_root(trimmed) {
        return Err("Access denied: bare UNC network share roots are not permitted.".into());
    }
    if Path::new(trimmed)
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("Access denied: '..' path traversal components are not allowed.".into());
    }
    Ok(())
}

/// Returns true if `canon_target` hits a protected OS system directory.
pub fn is_sensitive_system_path(canon_target: &Path) -> bool {
    let s = canon_target.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
    #[cfg(windows)]
    {
        let blocked_prefixes = [
            "c:\\windows",
            "c:\\program files",
            "c:\\program files (x86)",
            "c:\\programdata\\microsoft\\windows\\start menu\\programs\\startup",
            "c:\\system volume information",
            "c:\\$recycle.bin",
        ];
        if blocked_prefixes.iter().any(|p| stripped == *p || stripped.starts_with(&format!("{p}\\"))) {
            return true;
        }
    }
    #[cfg(not(windows))]
    {
        let s_unix = canon_target.to_string_lossy();
        for prefix in ["/etc", "/bin", "/sbin", "/usr/bin", "/usr/sbin", "/boot", "/dev", "/proc", "/sys"] {
            if s_unix == prefix || s_unix.starts_with(&format!("{prefix}/")) {
                return true;
            }
        }
    }
    false
}

/// Returns true if `canon_target` hits a sensitive credential store or internal Coucou secret/config.
pub fn is_sensitive_credential_path(canon_target: &Path) -> bool {
    let s = canon_target.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
    let sensitive_markers = [
        "\\.ssh\\",
        "\\.aws\\",
        "\\.gnupg\\",
        "\\.kube\\",
        "\\.docker\\config.json",
        "\\appdata\\roaming\\coucou",
        "\\appdata\\local\\coucou",
        "\\user data\\default\\login data",
        "\\user data\\default\\cookies",
        "\\user data\\default\\network\\cookies",
        "\\user data\\local state",
        "\\mozilla\\firefox\\profiles\\",
        "\\system32\\config",
        "\\ntuser.dat",
    ];
    if sensitive_markers.iter().any(|m| stripped.contains(m)) {
        return true;
    }
    let trimmed = stripped.trim_end_matches('\\');
    matches!(
        Path::new(trimmed).file_name().and_then(|n| n.to_str()).unwrap_or(""),
        ".ssh" | ".aws" | ".gnupg" | ".kube" | "logins.json" | "key4.db" | "ntuser.dat"
    )
}

/// Evaluates whether a canonical existing/ancestor path is permitted under either workspace confinement
/// or active Full PC Access (always blocking OS system dirs and credential stores).
pub fn authorize_path_for_settings(
    canon_path: &Path,
    settings: &crate::settings::Settings,
    write_mode: bool,
) -> Result<(), String> {
    if is_sensitive_system_path(canon_path) {
        return Err("Access denied: protected operating-system directory.".into());
    }
    if is_sensitive_credential_path(canon_path) {
        return Err("Access denied: credential stores and browser secrets are always protected.".into());
    }
    let canon_roots = canonicalize_roots(
        &settings
            .voice_workspace_roots
            .iter()
            .map(PathBuf::from)
            .collect::<Vec<_>>(),
    );
    if canon_roots.iter().any(|root| canon_path.starts_with(root)) {
        return Ok(());
    }
    let custom_roots = canonicalize_roots(
        &settings
            .full_pc_access
            .custom_roots
            .iter()
            .map(PathBuf::from)
            .collect::<Vec<_>>(),
    );
    if settings.is_full_pc_access_active() {
        let cats = &settings.full_pc_access.categories;
        if custom_roots.iter().any(|root| canon_path.starts_with(root)) {
            if !cats.custom_dirs && write_mode {
                return Err("Access denied: Custom Directories category is disabled in Full PC Access.".into());
            }
            return Ok(());
        }
        let s = canon_path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
        let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
        let in_user_known = ["\\documents", "\\downloads", "\\desktop", "\\pictures", "\\videos", "\\music"]
            .iter()
            .any(|seg| stripped.contains(seg));
        if in_user_known && !(cats.user_folders || cats.documents) {
            return Err("Access denied: User Folders / Documents category is disabled in Full PC Access.".into());
        }
        if !in_user_known && !cats.drives && !cats.projects {
            return Err("Access denied: Drives and Projects categories are disabled in Full PC Access.".into());
        }
        return Ok(());
    }
    let _ = write_mode;
    Err("Path lies outside granted workspace roots and Full PC Access is disabled.".into())
}

/// Resolves an existing path under either workspace confinement or active Full PC Access.
pub fn resolve_path_with_settings(
    raw: &str,
    settings: &crate::settings::Settings,
    write_mode: bool,
) -> Result<PathBuf, String> {
    let roots: Vec<PathBuf> = settings
        .voice_workspace_roots
        .iter()
        .chain(settings.full_pc_access.custom_roots.iter())
        .map(PathBuf::from)
        .collect();
    if !settings.is_full_pc_access_active() {
        return if write_mode {
            resolve_confined_for_write(raw, &roots)
        } else {
            resolve_confined_existing(raw, &roots)
        };
    }
    validate_candidate_syntax(raw)?;
    let trimmed = raw.trim();
    let candidate = Path::new(trimmed);
    let attempts = if candidate.is_absolute() {
        vec![candidate.to_path_buf()]
    } else {
        let mut list: Vec<PathBuf> = roots.iter().map(|r| r.join(candidate)).collect();
        list.push(crate::platform::home_dir().join(candidate));
        list
    };

    if write_mode {
        for attempt in attempts {
            if let Ok(meta) = fs::symlink_metadata(&attempt) {
                if meta.file_type().is_symlink() {
                    return Err("Access denied: refusing to write through a symbolic link.".into());
                }
                let canon = fs::canonicalize(&attempt).map_err(|e| format!("Cannot resolve path: {e}"))?;
                authorize_path_for_settings(&canon, settings, true)?;
                return Ok(canon);
            }
            let mut cur = attempt.as_path();
            let mut missing_tail = Vec::new();
            while !cur.exists() {
                let Some(name) = cur.file_name() else { break };
                missing_tail.push(name.to_os_string());
                let Some(parent) = cur.parent() else { break };
                cur = parent;
            }
            if cur.exists() {
                let canon_anc = fs::canonicalize(cur).map_err(|e| format!("Cannot resolve ancestor: {e}"))?;
                authorize_path_for_settings(&canon_anc, settings, true)?;
                let mut resolved = canon_anc;
                for part in missing_tail.into_iter().rev() {
                    resolved.push(part);
                }
                return Ok(resolved);
            }
        }
        return Err(format!("Cannot resolve destination path '{trimmed}'."));
    }

    for attempt in attempts {
        if let Ok(canon) = fs::canonicalize(&attempt) {
            authorize_path_for_settings(&canon, settings, false)?;
            return Ok(canon);
        }
    }
    Err(format!("Path '{trimmed}' does not exist."))
}

/// Appends a sanitized Full PC Access security/audit event without secrets or file contents.
pub fn record_full_pc_audit(action: &str, target: &str, allowed: bool, category: &str, detail: &str) {
    #[cfg(not(test))]
    {
        use std::io::Write;
        let path = crate::settings::local_dir().join("full_pc_audit.jsonl");
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let entry = serde_json::json!({
            "timestampMs": now_ms,
            "action": action,
            "target": target,
            "allowed": allowed,
            "category": category,
            "detail": detail,
        });
        if let Ok(line) = serde_json::to_string(&entry) {
            if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
                let _ = writeln!(f, "{line}");
            }
        }
    }
    #[cfg(test)]
    {
        let _ = (action, target, allowed, category, detail);
    }
}

/// Canonicalizes allowed roots safely, skipping non-existent or invalid directories.
pub fn canonicalize_roots(roots: &[PathBuf]) -> Vec<PathBuf> {
    roots
        .iter()
        .filter_map(|r| fs::canonicalize(r).ok())
        .filter(|r| !is_sensitive_system_path(r))
        .collect()
}

/// Resolves an existing file or directory and guarantees its canonical target lies strictly
/// inside one of `allowed_roots` (blocking symlinks/junctions escaping the sandbox root).
pub fn resolve_confined_existing(raw: &str, allowed_roots: &[PathBuf]) -> Result<PathBuf, String> {
    validate_candidate_syntax(raw)?;
    if allowed_roots.is_empty() {
        return Err("No authorized workspace folder configured in Notch → OK Coucou.".into());
    }
    let canon_roots = canonicalize_roots(allowed_roots);
    if canon_roots.is_empty() {
        return Err("Configured workspace folders do not exist or are protected system folders.".into());
    }

    let candidate = Path::new(raw.trim());
    let attempts: Vec<PathBuf> = if candidate.is_absolute() {
        vec![candidate.to_path_buf()]
    } else {
        canon_roots.iter().map(|r| r.join(candidate)).collect()
    };

    for attempt in attempts {
        // Ensure no intermediate symlink/junction walks out of root before canonicalizing
        let Ok(canon) = fs::canonicalize(&attempt) else {
            continue;
        };
        if is_sensitive_system_path(&canon) {
            return Err("Access denied: target points into a protected OS directory.".into());
        }
        if canon_roots.iter().any(|root| canon.starts_with(root)) {
            return Ok(canon);
        }
        return Err("Access denied: resolved path escapes allowed workspace folders.".into());
    }

    Err(format!("Path '{}' does not exist inside granted workspace folders.", raw.trim()))
}

/// Resolves a target path for creating or updating a file inside `allowed_roots`.
/// Validates the nearest existing ancestor via canonicalization to prevent symlink escapes
/// when the final file/parent does not yet exist.
pub fn resolve_confined_for_write(raw: &str, allowed_roots: &[PathBuf]) -> Result<PathBuf, String> {
    validate_candidate_syntax(raw)?;
    if allowed_roots.is_empty() {
        return Err("No authorized workspace folder configured for writing.".into());
    }
    let canon_roots = canonicalize_roots(allowed_roots);
    if canon_roots.is_empty() {
        return Err("Configured workspace folders are unavailable or restricted.".into());
    }

    let candidate = Path::new(raw.trim());
    let full = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        canon_roots[0].join(candidate)
    };

    // Refuse direct symlink target replacement
    if let Ok(meta) = fs::symlink_metadata(&full) {
        if meta.file_type().is_symlink() {
            return Err("Access denied: refusing to write through a symbolic link.".into());
        }
        let canon = fs::canonicalize(&full).map_err(|e| format!("Cannot resolve path: {e}"))?;
        if is_sensitive_system_path(&canon) {
            return Err("Access denied: protected system path.".into());
        }
        if !canon_roots.iter().any(|root| canon.starts_with(root)) {
            return Err("Access denied: target escapes allowed workspace folders.".into());
        }
        return Ok(canon);
    }

    // Walk up until existing ancestor, canonicalize it, and verify containment
    let mut cur = full.as_path();
    let mut missing_tail: Vec<std::ffi::OsString> = Vec::new();
    while !cur.exists() {
        let Some(name) = cur.file_name() else {
            return Err("Invalid destination path.".into());
        };
        missing_tail.push(name.to_os_string());
        cur = cur.parent().ok_or_else(|| "Invalid destination path.".to_string())?;
    }

    let canon_ancestor = fs::canonicalize(cur).map_err(|e| format!("Cannot resolve ancestor: {e}"))?;
    if is_sensitive_system_path(&canon_ancestor) {
        return Err("Access denied: target parent is a protected system directory.".into());
    }
    if !canon_roots.iter().any(|root| canon_ancestor.starts_with(root)) {
        return Err("Access denied: destination lies outside authorized workspace folders.".into());
    }

    let mut resolved = canon_ancestor;
    for part in missing_tail.into_iter().rev() {
        resolved.push(part);
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_traversal_and_null_bytes() {
        assert!(validate_candidate_syntax("").is_err());
        assert!(validate_candidate_syntax("foo\0bar").is_err());
        assert!(validate_candidate_syntax("../secret.txt").is_err());
        assert!(validate_candidate_syntax(r"sub\..\outside.txt").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn blocks_ntfs_ads_reserved_devices_trailing_dots_and_unc_roots() {
        assert!(is_ads_stream(r"C:\work\note.txt:hidden"));
        assert!(is_ads_stream(r"C:\work\note.txt::$DATA"));
        assert!(is_ads_stream(r"\\?\C:\work\a:b"));
        assert!(!is_ads_stream(r"C:\work\note.txt"));
        assert!(!is_ads_stream(r"\\?\C:\work\note.txt"));

        assert!(is_windows_reserved_device(r"C:\work\CON"));
        assert!(is_windows_reserved_device(r"C:\work\nul.txt"));
        assert!(is_windows_reserved_device("com1"));
        assert!(is_windows_reserved_device("LPT²"));
        assert!(!is_windows_reserved_device(r"C:\work\console.rs"));

        assert!(has_trailing_dot_or_space(r"C:\work\file.txt."));
        assert!(has_trailing_dot_or_space(r"C:\work\dir \file.txt"));
        assert!(!has_trailing_dot_or_space(r"C:\work\file.txt"));

        assert!(is_unc_root(r"\\server\share"));
        assert!(is_unc_root(r"\\?\UNC\server\share\"));
        assert!(!is_unc_root(r"\\server\share\folder\file.txt"));
    }

    #[test]
    fn enforces_workspace_confinement_for_read_and_write() {
        let base = std::env::temp_dir().join(format!("coucou-path-guard-{}", std::process::id()));
        let ws = base.join("ws");
        let outside = base.join("outside");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(ws.join("sub")).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let inside_file = ws.join("sub").join("hello.txt");
        let outside_file = outside.join("secret.txt");
        fs::write(&inside_file, "ok").unwrap();
        fs::write(&outside_file, "nope").unwrap();

        let roots = vec![ws.clone()];
        assert!(resolve_confined_existing("sub/hello.txt", &roots).is_ok());
        assert!(resolve_confined_existing(inside_file.to_str().unwrap(), &roots).is_ok());
        assert!(resolve_confined_existing(outside_file.to_str().unwrap(), &roots).is_err());
        assert!(resolve_confined_existing("../outside/secret.txt", &roots).is_err());

        let new_file = ws.join("new_dir").join("draft.md");
        assert!(resolve_confined_for_write(new_file.to_str().unwrap(), &roots).is_ok());
        assert!(resolve_confined_for_write(outside.join("pwn.txt").to_str().unwrap(), &roots).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn full_pc_access_enforces_consent_expiry_and_credential_boundaries() {
        let base = std::env::temp_dir().join(format!("coucou-full-pc-guard-{}", std::process::id()));
        let ws = base.join("ws");
        let ext = base.join("external_proj");
        let docs = base.join("Documents");
        let ssh_dir = base.join(".ssh");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&ext).unwrap();
        fs::create_dir_all(&docs).unwrap();
        fs::create_dir_all(&ssh_dir).unwrap();
        fs::write(ext.join("readme.md"), "ext").unwrap();
        fs::write(docs.join("note.txt"), "doc").unwrap();
        fs::write(ssh_dir.join("id_ed25519"), "PRIVATE").unwrap();

        let mut s = crate::settings::Settings::default();
        s.voice_workspace_roots = vec![ws.to_string_lossy().to_string()];

        // 1. Default OFF blocks external reads/writes
        assert!(!s.is_full_pc_access_active());
        assert!(resolve_path_with_settings(ext.join("readme.md").to_str().unwrap(), &s, false).is_err());

        // 2. Enabled Full PC Access allows authorized external & Documents access
        s.full_pc_access.enabled = true;
        s.full_pc_access.duration_mode = "permanent".into();
        assert!(s.is_full_pc_access_active());
        assert!(resolve_path_with_settings(ext.join("readme.md").to_str().unwrap(), &s, false).is_ok());
        assert!(resolve_path_with_settings(docs.join("note.txt").to_str().unwrap(), &s, false).is_ok());

        // 3. Credential stores & protected Windows dirs ALWAYS blocked even when Full PC Access is ON
        assert!(resolve_path_with_settings(ssh_dir.join("id_ed25519").to_str().unwrap(), &s, false).is_err());
        #[cfg(windows)]
        {
            assert!(is_sensitive_system_path(Path::new(r"C:\Windows\System32")));
            assert!(is_sensitive_credential_path(Path::new(r"C:\Users\alice\AppData\Local\Google\Chrome\User Data\Default\Login Data")));
        }

        // 4. Category narrowing blocks Documents when user_folders + documents are disabled
        s.full_pc_access.categories.documents = false;
        s.full_pc_access.categories.user_folders = false;
        assert!(resolve_path_with_settings(docs.join("note.txt").to_str().unwrap(), &s, false).is_err());

        // 5. Expired or revoked Full PC Access blocks external paths again
        s.full_pc_access.duration_mode = "timed_15m".into();
        s.full_pc_access.expires_at_ms = Some(1); // far in the past
        assert!(!s.is_full_pc_access_active());
        assert!(resolve_path_with_settings(ext.join("readme.md").to_str().unwrap(), &s, false).is_err());

        s.full_pc_access.enabled = true;
        s.full_pc_access.duration_mode = "permanent".into();
        s.full_pc_access.expires_at_ms = None;
        s.revoke_full_pc_access();
        assert!(!s.is_full_pc_access_active());

        let _ = fs::remove_dir_all(&base);
    }
}
