// Scoped Workspace Filesystem & Git tools for « OK Coucou ».
// Enforces path confinement via voice/path_guard.rs (NTFS ADS, DOS device names,
// UNC root blocking, junction containment) and Git flag-injection checks adapted
// from modelcontextprotocol/servers (`src/git/server.py`, MIT).

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::platform;
use crate::settings::Settings;

use super::desktop_native;
use super::explorer_fs;
use super::path_guard::{
    is_sensitive_credential_path, is_sensitive_system_path, record_full_pc_audit,
    resolve_confined_existing, resolve_confined_for_write, resolve_path_with_settings,
    validate_candidate_syntax,
};
use super::policy::{self, scrubbed_child_env, workspace_roots, PolicyDecision};

const MAX_LIST_ENTRIES: usize = 60;
const MAX_READ_CHARS: usize = 12_000;
const MAX_DIFF_CHARS: usize = 8_000;

fn resolve_existing_or_full_pc(settings: &Settings, raw: &str) -> Result<PathBuf, String> {
    let normalized = explorer_fs::normalize_synthetic_model_path(raw, settings);
    if settings.is_full_pc_access_active() {
        return resolve_path_with_settings(&normalized, settings, false);
    }
    let roots = workspace_roots(settings);
    resolve_confined_existing(&normalized, &roots)
}

fn resolve_write_or_full_pc(settings: &Settings, raw: &str) -> Result<PathBuf, String> {
    if settings.is_full_pc_access_active() {
        return resolve_path_with_settings(raw, settings, true);
    }
    let roots = workspace_roots(settings);
    resolve_confined_for_write(raw, &roots)
}

pub fn execute_fs_list(settings: &Settings, input: &Value) -> (String, bool) {
    let roots = workspace_roots(settings);
    let rel = input["path"].as_str().unwrap_or("").trim();
    let dir = if rel.is_empty() {
        if let Some(d) = roots.first().and_then(|r| fs::canonicalize(r).ok()) {
            d
        } else if settings.is_full_pc_access_active() {
            explorer_fs::resolve_known_or_explorer_folder("documents", None, settings)
                .unwrap_or_else(platform::home_dir)
        } else {
            return ("No workspace folder granted yet. Add one or enable Full PC Access in Settings.".into(), false);
        }
    } else {
        match resolve_existing_or_full_pc(settings, rel) {
            Ok(d) => d,
            Err(e) => {
                // Also support Known Folder names when Full PC Access is active
                if settings.is_full_pc_access_active() {
                    if let Some(kf) = explorer_fs::resolve_known_or_explorer_folder(rel, None, settings) {
                        kf
                    } else {
                        return (e, false);
                    }
                } else {
                    return (e, false);
                }
            }
        }
    };
    if !dir.is_dir() {
        return ("Target path is not a directory.".into(), false);
    }

    let mut entries = Vec::new();
    let Ok(rd) = fs::read_dir(&dir) else {
        return ("Could not read directory.".into(), false);
    };
    for item in rd.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        if name == ".git" || name == "node_modules" || name == "target" {
            continue;
        }
        let kind = if item.path().is_dir() { "dir" } else { "file" };
        let size = item.metadata().map(|m| m.len()).unwrap_or(0);
        entries.push(json!({ "name": name, "kind": kind, "size": size }));
        if entries.len() >= MAX_LIST_ENTRIES {
            break;
        }
    }
    (json!({ "dir": dir.to_string_lossy(), "entries": entries }).to_string(), false)
}

pub fn execute_fs_read(settings: &Settings, input: &Value) -> (String, bool) {
    let raw_path = input["path"].as_str().unwrap_or("").trim();
    if raw_path.is_empty() {
        return ("Missing required 'path' parameter.".into(), false);
    }
    let path = match resolve_existing_or_full_pc(settings, raw_path) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    record_full_pc_audit("fs_read", &path.to_string_lossy(), true, "read", "ok");
    match explorer_fs::read_document_text(&path, MAX_READ_CHARS) {
        Ok(val) => {
            let disp = val["path"].as_str().unwrap_or(raw_path);
            let fmt = val["format"].as_str().unwrap_or("text");
            let truncated = val["truncated"].as_bool().unwrap_or(false);
            let total = val["totalChars"].as_u64().unwrap_or(0);
            let content = val["content"].as_str().unwrap_or("");
            if fmt == "text" && !truncated {
                (format!("File: {disp}\n\n{content}"), false)
            } else {
                (
                    format!(
                        "File: {disp} [format={fmt}, {total} chars{}]\n\n{content}",
                        if truncated { ", truncated" } else { "" }
                    ),
                    false,
                )
            }
        }
        Err(e) => (e, false),
    }
}

pub fn execute_fs_write(settings: &Settings, input: &Value) -> (String, bool) {
    let raw_path = input["path"].as_str().unwrap_or("").trim();
    let content = input["content"].as_str().unwrap_or("");
    let append = input["append"].as_bool().unwrap_or(false);
    if raw_path.is_empty() {
        return ("Missing required 'path' parameter.".into(), false);
    }
    let target = match resolve_write_or_full_pc(settings, raw_path) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    let prev = fs::read_to_string(&target).unwrap_or_default();
    let external = !folder_is_within_granted_roots(settings, &target);
    match explorer_fs::write_text_atomic(&target, content, append, external) {
        Ok(mut res) => {
            let (added, removed) = line_diff_counts(&prev, content);
            res["addedLines"] = json!(added);
            res["removedLines"] = json!(removed);
            record_full_pc_audit("fs_write", &target.to_string_lossy(), true, "write", "ok");
            (res.to_string(), true)
        }
        Err(e) => (e, false),
    }
}

pub fn execute_fs_edit_patch(settings: &Settings, input: &Value) -> (String, bool) {
    let raw_path = input["path"].as_str().unwrap_or("").trim();
    let search = input["search"].as_str().unwrap_or("");
    let replace = input["replace"].as_str().unwrap_or("");
    if raw_path.is_empty() || search.is_empty() {
        return ("'path' and non-empty 'search' are required.".into(), false);
    }
    let target = match resolve_existing_or_full_pc(settings, raw_path) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    let Ok(existing) = fs::read_to_string(&target) else {
        return ("Cannot read target file as UTF-8 text.".into(), false);
    };
    let matches = existing.match_indices(search).count();
    if matches == 0 {
        return ("Search snippet was not found in target file; no changes made.".into(), false);
    }
    if matches > 1 {
        return (
            format!("Search snippet matched {matches} times; provide more surrounding context."),
            false,
        );
    }
    let updated = existing.replacen(search, replace, 1);
    if let Err(e) = fs::write(&target, &updated) {
        return (format!("Failed writing patched file: {e}"), false);
    }
    let (added, removed) = line_diff_counts(search, replace);
    (
        json!({
            "patched": true,
            "path": target.to_string_lossy(),
            "addedLines": added,
            "removedLines": removed
        })
        .to_string(),
        true,
    )
}

pub fn execute_fs_stat(settings: &Settings, input: &Value) -> (String, bool) {
    let raw_path = input["path"].as_str().unwrap_or("").trim();
    if raw_path.is_empty() {
        return ("Missing required 'path' parameter.".into(), false);
    }
    let path = match resolve_existing_or_full_pc(settings, raw_path) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    let meta = match fs::metadata(&path) {
        Ok(m) => m,
        Err(e) => return (format!("Failed reading metadata: {e}"), false),
    };
    let modified_unix_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    (
        json!({
            "exists": true,
            "path": path.to_string_lossy(),
            "isFile": meta.is_file(),
            "isDir": meta.is_dir(),
            "sizeBytes": meta.len(),
            "readonly": meta.permissions().readonly(),
            "modifiedUnixMs": modified_unix_ms
        })
        .to_string(),
        false,
    )
}

fn is_workspace_root_dir(candidate: &Path, roots: &[PathBuf]) -> bool {
    let cand_norm = candidate.to_string_lossy().trim_end_matches(['\\', '/']).to_ascii_lowercase();
    roots.iter().any(|r| {
        let canon = fs::canonicalize(r).unwrap_or_else(|_| r.clone());
        canon.to_string_lossy().trim_end_matches(['\\', '/']).to_ascii_lowercase() == cand_norm
    })
}

pub fn execute_fs_move(settings: &Settings, input: &Value) -> (String, bool) {
    let roots = workspace_roots(settings);
    let from_raw = input["from_path"].as_str().or_else(|| input["from"].as_str()).unwrap_or("").trim();
    let to_raw = input["to_path"].as_str().or_else(|| input["to"].as_str()).unwrap_or("").trim();
    let overwrite = input["overwrite"].as_bool().unwrap_or(false);
    if from_raw.is_empty() || to_raw.is_empty() {
        return ("Both 'from_path' and 'to_path' are required.".into(), false);
    }
    let src = match resolve_existing_or_full_pc(settings, from_raw) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    if is_workspace_root_dir(&src, &roots) {
        return ("Refusing to move a granted workspace root directory.".into(), false);
    }
    let dst = match resolve_write_or_full_pc(settings, to_raw) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    if dst.exists() && !overwrite {
        return ("Destination already exists (set overwrite=true to replace).".into(), false);
    }
    if let Some(parent) = dst.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Err(e) = fs::rename(&src, &dst) {
        if src.is_file() {
            if let Err(ce) = fs::copy(&src, &dst).and_then(|_| fs::remove_file(&src)) {
                return (format!("Failed moving file: {ce}"), false);
            }
        } else {
            return (format!("Failed moving entry: {e}"), false);
        }
    }
    (
        json!({
            "moved": true,
            "from": src.to_string_lossy(),
            "to": dst.to_string_lossy(),
        })
        .to_string(),
        true,
    )
}

pub fn execute_fs_copy(settings: &Settings, input: &Value) -> (String, bool) {
    let from_raw = input["from_path"].as_str().or_else(|| input["from"].as_str()).unwrap_or("").trim();
    let to_raw = input["to_path"].as_str().or_else(|| input["to"].as_str()).unwrap_or("").trim();
    let overwrite = input["overwrite"].as_bool().unwrap_or(false);
    if from_raw.is_empty() || to_raw.is_empty() {
        return ("Both 'from_path' and 'to_path' are required.".into(), false);
    }
    let src = match resolve_existing_or_full_pc(settings, from_raw) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    if !src.is_file() {
        return ("fs_copy only copies regular files inside authorized folders.".into(), false);
    }
    let dst = match resolve_write_or_full_pc(settings, to_raw) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    if dst.exists() && !overwrite {
        return ("Destination file already exists (set overwrite=true to replace).".into(), false);
    }
    if let Some(parent) = dst.parent() {
        let _ = fs::create_dir_all(parent);
    }
    match fs::copy(&src, &dst) {
        Ok(bytes) => (
            json!({
                "copied": true,
                "from": src.to_string_lossy(),
                "to": dst.to_string_lossy(),
                "bytes": bytes,
            })
            .to_string(),
            true,
        ),
        Err(e) => (format!("Failed copying file: {e}"), false),
    }
}

pub fn execute_fs_delete(settings: &Settings, input: &Value) -> (String, bool) {
    let roots = workspace_roots(settings);
    let raw = input["path"].as_str().unwrap_or("").trim();
    let recursive = input["recursive"].as_bool().unwrap_or(false);
    if raw.is_empty() {
        return ("Missing required 'path' parameter.".into(), false);
    }
    let target = match resolve_existing_or_full_pc(settings, raw) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    if is_sensitive_credential_path(&target) || is_sensitive_system_path(&target) {
        return ("Access denied: protected path cannot be deleted.".into(), false);
    }
    if is_workspace_root_dir(&target, &roots) {
        return ("Refusing to delete a granted workspace root directory.".into(), false);
    }
    let res = if target.is_dir() {
        if recursive {
            fs::remove_dir_all(&target)
        } else {
            fs::remove_dir(&target)
        }
    } else {
        fs::remove_file(&target)
    };
    match res {
        Ok(()) => (
            json!({
                "deleted": true,
                "path": target.to_string_lossy(),
                "recursive": recursive,
            })
            .to_string(),
            true,
        ),
        Err(e) => (format!("Failed deleting entry: {e}"), false),
    }
}

fn line_diff_counts(before: &str, after: &str) -> (usize, usize) {
    let b: Vec<&str> = before.lines().collect();
    let a: Vec<&str> = after.lines().collect();
    let prefix = b.iter().zip(a.iter()).take_while(|(x, y)| x == y).count();
    let b_rem = &b[prefix..];
    let a_rem = &a[prefix..];
    let suffix = b_rem
        .iter()
        .rev()
        .zip(a_rem.iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let removed = b_rem.len().saturating_sub(suffix);
    let added = a_rem.len().saturating_sub(suffix);
    (added, removed)
}

// ── Git Tools (mcp-server-git FlagInjectionError + repo confinement) ──────────

pub fn validate_git_arg(val: &str, label: &str) -> Result<(), String> {
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return Err(format!("Git argument '{label}' cannot be empty."));
    }
    if trimmed.starts_with('-') {
        return Err(format!(
            "FlagInjectionError: '{label}' cannot begin with '-' ('{trimmed}')."
        ));
    }
    if trimmed.contains('\0') {
        return Err("Invalid null byte in git argument.".into());
    }
    Ok(())
}

fn resolve_repo_root(settings: &Settings, input: &Value) -> Result<PathBuf, String> {
    let roots = workspace_roots(settings);
    let raw_repo = input["repo_path"].as_str().unwrap_or("").trim();
    let norm_repo = explorer_fs::normalize_synthetic_model_path(raw_repo, settings);
    let repo_arg = norm_repo.trim();
    let dir = if repo_arg.is_empty() || repo_arg == "." {
        roots
            .first()
            .and_then(|r| fs::canonicalize(r).ok())
            .ok_or_else(|| "No authorized workspace folder configured.".to_string())?
    } else {
        resolve_existing_or_full_pc(settings, repo_arg)?
    };
    if !dir.join(".git").exists() {
        return Err("Target workspace folder is not a Git repository.".into());
    }
    Ok(dir)
}

fn run_hardened_git(repo: &Path, sub_args: &[&str]) -> Result<String, String> {
    let git_exe = platform::find_on_path("git").ok_or_else(|| "Git CLI is not installed.".to_string())?;
    let mut cmd = std::process::Command::new(git_exe);
    // Neutralize untrusted repo config hooks/fsmonitor mirrors `mcp_server_git::harden_repo`
    cmd.current_dir(repo)
        .arg("-c")
        .arg("core.quotepath=false")
        .arg("-c")
        .arg("core.fsmonitor=false")
        .arg("-c")
        .arg("core.pager=cat")
        .arg("-c")
        .arg("commit.gpgSign=false")
        .args(sub_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    platform::no_console(&mut cmd);

    let out = cmd.output().map_err(|e| format!("Failed launching git: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if !out.status.success() {
        let msg = if stderr.trim().is_empty() { stdout } else { stderr };
        return Err(format!("Git failed: {}", msg.trim()));
    }
    let mut text = if stdout.trim().is_empty() { stderr } else { stdout };
    if text.chars().count() > MAX_DIFF_CHARS {
        text = text.chars().take(MAX_DIFF_CHARS).collect();
        text.push_str("\n... [truncated]");
    }
    Ok(text)
}

pub fn execute_git_status(settings: &Settings, input: &Value) -> (String, bool) {
    let repo = match resolve_repo_root(settings, input) {
        Ok(r) => r,
        Err(e) => return (e, false),
    };
    match run_hardened_git(&repo, &["status", "--short", "--branch"]) {
        Ok(s) => (if s.trim().is_empty() { "Working tree clean.".into() } else { s }, false),
        Err(e) => (e, false),
    }
}

pub fn execute_git_diff(settings: &Settings, input: &Value) -> (String, bool) {
    let repo = match resolve_repo_root(settings, input) {
        Ok(r) => r,
        Err(e) => return (e, false),
    };
    let staged = input["staged"].as_bool().unwrap_or(false);
    let target = input["target"].as_str().unwrap_or("").trim();
    if !target.is_empty() {
        if let Err(e) = validate_git_arg(target, "target") {
            return (e, false);
        }
    }
    let mut args = vec!["diff", "--no-ext-diff"];
    if staged {
        args.push("--cached");
    }
    if !target.is_empty() {
        args.push(target);
    }
    match run_hardened_git(&repo, &args) {
        Ok(s) => (if s.trim().is_empty() { "No differences.".into() } else { s }, false),
        Err(e) => (e, false),
    }
}

pub fn execute_git_log(settings: &Settings, input: &Value) -> (String, bool) {
    let repo = match resolve_repo_root(settings, input) {
        Ok(r) => r,
        Err(e) => return (e, false),
    };
    let count = input["max_count"].as_u64().unwrap_or(8).clamp(1, 20);
    let max_arg = format!("-n{count}");
    match run_hardened_git(&repo, &["log", &max_arg, "--oneline", "--decorate=short"]) {
        Ok(s) => (s, false),
        Err(e) => (e, false),
    }
}

pub fn execute_git_commit(settings: &Settings, input: &Value) -> (String, bool) {
    let repo = match resolve_repo_root(settings, input) {
        Ok(r) => r,
        Err(e) => return (e, false),
    };
    let message = input["message"].as_str().unwrap_or("").trim();
    if message.is_empty() || message.len() > 500 {
        return ("Commit message must be non-empty and concise.".into(), false);
    }
    let add_all = input["stage_all"].as_bool().unwrap_or(false);
    if add_all {
        if let Err(e) = run_hardened_git(&repo, &["add", "-u"]) {
            return (e, false);
        }
    }
    match run_hardened_git(&repo, &["commit", "-m", message]) {
        Ok(s) => (s, true),
        Err(e) => (e, false),
    }
}

pub fn execute_fs_mkdir(settings: &Settings, input: &Value) -> (String, bool) {
    let raw_path = input["path"].as_str().unwrap_or("").trim();
    if raw_path.is_empty() {
        return ("Missing required 'path' parameter.".into(), false);
    }
    let target = match resolve_write_or_full_pc(settings, raw_path) {
        Ok(p) => p,
        Err(e) => return (e, false),
    };
    if let Err(e) = fs::create_dir_all(&target) {
        return (format!("Could not create folder: {e}"), false);
    }
    (
        json!({
            "created": target.is_dir(),
            "path": target.to_string_lossy()
        })
        .to_string(),
        target.is_dir(),
    )
}

pub fn execute_fs_search(settings: &Settings, input: &Value) -> (String, bool) {
    let roots = workspace_roots(settings);
    let rel = input["path"].as_str().unwrap_or("").trim();
    if roots.is_empty() && !settings.is_full_pc_access_active() && rel.is_empty() {
        return (
            "No workspace folder granted yet. Add one or enable Full PC Access in Settings.".into(),
            false,
        );
    }
    let query = input["query"].as_str().unwrap_or("").trim();
    if query.is_empty() {
        return ("Missing required 'query' parameter.".into(), false);
    }
    let case_sensitive = input["case_sensitive"].as_bool().unwrap_or(false);
    let ext_filter = input["extension"]
        .as_str()
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let max_results = input["max_results"].as_u64().unwrap_or(25).clamp(1, 60) as usize;

    let start_dirs: Vec<PathBuf> = if rel.is_empty() {
        let mut dirs: Vec<PathBuf> = roots.iter().filter_map(|r| fs::canonicalize(r).ok()).collect();
        if dirs.is_empty() && settings.is_full_pc_access_active() {
            for kf in explorer_fs::resolve_known_folders() {
                if matches!(kf.id.as_str(), "documents" | "downloads" | "desktop") && kf.exists {
                    dirs.push(PathBuf::from(kf.path));
                }
            }
        }
        dirs
    } else {
        match resolve_existing_or_full_pc(settings, rel) {
            Ok(d) => vec![d],
            Err(e) => return (e, false),
        }
    };

    if start_dirs.is_empty() {
        return ("Granted workspace folder does not exist.".into(), false);
    }

    let needle = if case_sensitive {
        query.to_string()
    } else {
        query.to_ascii_lowercase()
    };

    let mut matches = Vec::new();
    let mut files_scanned = 0usize;
    let mut truncated = false;
    let mut stack = start_dirs.clone();

    while let Some(path) = stack.pop() {
        if matches.len() >= max_results || files_scanned >= 1500 {
            truncated = true;
            break;
        }
        if path.is_dir() {
            let Ok(rd) = fs::read_dir(&path) else {
                continue;
            };
            for entry in rd.flatten() {
                let p = entry.path();
                let name = p
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                if matches!(
                    name.as_str(),
                    ".git" | "node_modules" | "target" | ".venv" | "dist" | "build" | ".next"
                ) {
                    continue;
                }
                if fs::symlink_metadata(&p).is_ok_and(|m| m.file_type().is_symlink()) {
                    continue;
                }
                stack.push(p);
            }
            continue;
        }

        if let Some(ref ext) = ext_filter {
            let cur_ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if &cur_ext != ext {
                continue;
            }
        }
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if !meta.is_file() || meta.len() > 1024 * 1024 {
            continue;
        }
        files_scanned += 1;
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        if bytes.contains(&0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        for (idx, line) in text.lines().enumerate() {
            let hit = if case_sensitive {
                line.contains(&needle)
            } else {
                line.to_ascii_lowercase().contains(&needle)
            };
            if hit {
                let snippet: String = line.trim().chars().take(180).collect();
                let disp = path.to_string_lossy();
                let clean = disp.strip_prefix(r"\\?\").unwrap_or(&disp).to_string();
                matches.push(json!({
                    "path": clean,
                    "line": idx + 1,
                    "text": snippet
                }));
                if matches.len() >= max_results {
                    truncated = true;
                    break;
                }
            }
        }
    }

    (
        json!({
            "query": query,
            "filesScanned": files_scanned,
            "matches": matches,
            "truncated": truncated
        })
        .to_string(),
        false,
    )
}

pub fn is_known_safe_user_folder(canon_dir: &Path) -> bool {
    explorer_fs::resolve_known_folders().iter().any(|k| {
        if !matches!(k.id.as_str(), "desktop" | "documents" | "downloads" | "pictures" | "videos" | "music" | "local_documents" | "local_desktop") {
            return false;
        }
        fs::canonicalize(&k.path).is_ok_and(|kp| canon_dir == kp || canon_dir.starts_with(&kp))
    })
}

/// Resolves a folder requested by name (`"project"`, `"desktop"`, `"documents"`,
/// `"downloads"`, pinned Quick Access items, drive letters, or explicit path).
/// Honors Windows Known Folder OneDrive redirection and never opens protected OS paths.
pub fn resolve_folder_target(settings: &Settings, raw_path: &str) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    let lower = trimmed.to_ascii_lowercase();
    let roots = workspace_roots(settings);

    if trimmed.is_empty()
        || lower.starts_with("/path/to/")
        || lower.starts_with("path/to/")
        || lower.contains("your/project")
        || lower.contains("your_project")
        || lower.contains("<project")
        || matches!(
            lower.as_str(),
            "project" | "my project" | "my project folder" | "workspace" | "repo" | "current"
        )
    {
        if let Some(first) = roots.first().and_then(|r| fs::canonicalize(r).ok()) {
            if first.is_dir() && !is_sensitive_system_path(&first) {
                return Ok(first);
            }
        }
        if let Some(recent) = crate::session_window::recent_cwds().into_iter().next() {
            if let Ok(canon) = fs::canonicalize(recent) {
                if canon.is_dir() && !is_sensitive_system_path(&canon) {
                    return Ok(canon);
                }
            }
        }
        return Err("No workspace project folder is configured or active yet.".into());
    }

    if let Some(resolved) = explorer_fs::resolve_known_or_explorer_folder(trimmed, None, settings) {
        if let Ok(canon) = fs::canonicalize(&resolved) {
            if canon.is_dir() && !is_sensitive_system_path(&canon) && !is_sensitive_credential_path(&canon) {
                return Ok(canon);
            }
        }
    }

    validate_candidate_syntax(trimmed)?;
    if !roots.is_empty() {
        if let Ok(canon) = resolve_confined_existing(trimmed, &roots) {
            if canon.is_dir() {
                return Ok(canon);
            }
        }
    }

    let direct = PathBuf::from(trimmed);
    if direct.is_absolute() {
        let canon = fs::canonicalize(&direct)
            .map_err(|_| format!("Folder '{trimmed}' does not exist."))?;
        if !canon.is_dir() {
            return Err(format!("'{trimmed}' is not a directory."));
        }
        if is_sensitive_system_path(&canon) || is_sensitive_credential_path(&canon) {
            return Err("Access denied: protected system folder.".into());
        }
        return Ok(canon);
    }

    Err(format!("Could not resolve folder '{trimmed}'."))
}

pub fn folder_is_within_granted_roots(settings: &Settings, canon_dir: &Path) -> bool {
    let roots = super::path_guard::canonicalize_roots(&workspace_roots(settings));
    !roots.is_empty() && roots.iter().any(|r| canon_dir.starts_with(r))
}

pub fn execute_open_folder(settings: &Settings, input: &Value) -> (String, bool) {
    let raw_path = input["path"].as_str().unwrap_or("");
    let editor = input["with"].as_str();
    match resolve_folder_target(settings, raw_path) {
        Ok(canon) => {
            if editor.is_none() || editor == Some("explorer") {
                match explorer_fs::open_and_verify_folder(&canon, settings) {
                    Ok(v) => (v.to_string(), true),
                    Err(e) => (json!({ "opened": false, "error": e }).to_string(), false),
                }
            } else {
                desktop_native::open_folder_verified(&canon, editor)
            }
        }
        Err(e) => (json!({ "opened": false, "error": e }).to_string(), false),
    }
}

struct ManagedBgProc {
    child: Child,
    command: String,
    cwd: String,
    output_tail: Arc<Mutex<String>>,
}

fn background_procs() -> &'static Mutex<HashMap<u32, ManagedBgProc>> {
    static MAP: OnceLock<Mutex<HashMap<u32, ManagedBgProc>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(windows)]
fn kill_pid_tree(pid: u32) {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    platform::no_console(&mut cmd);
    let _ = cmd.status();
}

#[cfg(not(windows))]
fn kill_pid_tree(_pid: u32) {}

fn append_tail(buf: &Arc<Mutex<String>>, chunk: &[u8]) {
    let text = String::from_utf8_lossy(chunk);
    if let Ok(mut g) = buf.lock() {
        g.push_str(&text);
        if g.chars().count() > 6_000 {
            let count = g.chars().count();
            let trimmed: String = g.chars().skip(count.saturating_sub(5_000)).collect();
            *g = trimmed;
        }
    }
}

fn spawn_pipe_collector<R: Read + Send + 'static>(mut reader: R, buf: Arc<Mutex<String>>) {
    std::thread::spawn(move || {
        let mut tmp = [0u8; 2048];
        while let Ok(n) = reader.read(&mut tmp) {
            if n == 0 {
                break;
            }
            append_tail(&buf, &tmp[..n]);
        }
    });
}

pub fn shutdown_background_processes() {
    let mut map = background_procs().lock().unwrap_or_else(|e| e.into_inner());
    for (pid, mut proc_entry) in map.drain() {
        kill_pid_tree(pid);
        let _ = proc_entry.child.kill();
        let _ = proc_entry.child.wait();
    }
}

pub fn execute_run_command(settings: &Settings, input: &Value) -> (String, bool) {
    let command_str = input["command"].as_str().unwrap_or("").trim();
    if command_str.is_empty() {
        return ("Missing required 'command' parameter.".into(), false);
    }
    if matches!(command_str.to_ascii_lowercase().as_str(), "dev" | "server" | "dev server") {
        return (
            json!({
                "ok": false,
                "error": format!("'{command_str}' is not a concrete shell command. Read package.json or Cargo.toml first and run a real command such as 'npm run dev' or 'cargo tauri dev'.")
            })
            .to_string(),
            false,
        );
    }
    if let PolicyDecision::Deny(reason) = policy::evaluate_command(command_str, settings) {
        return (reason, false);
    }

    let roots = workspace_roots(settings);
    let cwd_raw = input["cwd"].as_str().unwrap_or("").trim();
    if roots.is_empty() && !settings.is_full_pc_access_active() && cwd_raw.is_empty() {
        return (
            "No authorized workspace folder configured and Full PC Access is off.".into(),
            false,
        );
    }
    let cwd = if cwd_raw.is_empty() {
        if let Some(c) = roots.first().and_then(|r| fs::canonicalize(r).ok()).filter(|c| c.is_dir()) {
            c
        } else if settings.is_full_pc_access_active() {
            explorer_fs::resolve_known_or_explorer_folder("documents", None, settings)
                .unwrap_or_else(platform::home_dir)
        } else {
            return ("Granted workspace folder does not exist.".into(), false);
        }
    } else {
        match resolve_existing_or_full_pc(settings, cwd_raw) {
            Ok(c) if c.is_dir() => c,
            Ok(_) => return ("Target cwd is not a directory.".into(), false),
            Err(e) => return (e, false),
        }
    };

    let background = input["background"].as_bool().unwrap_or(false);
    let timeout_secs = input["timeout_secs"].as_u64().unwrap_or(30).clamp(5, 60);

    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/C", command_str]);
        platform::no_console(&mut c);
        c
    } else {
        let mut c = Command::new("sh");
        c.args(["-c", command_str]);
        c
    };

    cmd.current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_clear();
    for (k, v) in scrubbed_child_env() {
        cmd.env(k, v);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return (format!("Failed spawning command: {e}"), false),
    };
    let pid = child.id();
    let output_buf = Arc::new(Mutex::new(String::new()));
    if let Some(stdout) = child.stdout.take() {
        spawn_pipe_collector(stdout, Arc::clone(&output_buf));
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_pipe_collector(stderr, Arc::clone(&output_buf));
    }

    let clean_cwd = cwd.to_string_lossy();
    let clean_cwd = clean_cwd.strip_prefix(r"\\?\").unwrap_or(&clean_cwd).to_string();

    if background {
        std::thread::sleep(Duration::from_millis(1600));
        match child.try_wait() {
            Ok(Some(status)) => {
                let code = status.code().unwrap_or(-1);
                let out = output_buf.lock().map(|g| g.clone()).unwrap_or_default();
                let ok = status.success();
                return (
                    json!({
                        "started": ok,
                        "running": false,
                        "pid": pid,
                        "exitCode": code,
                        "cwd": clean_cwd,
                        "output": out.trim(),
                    })
                    .to_string(),
                    ok,
                );
            }
            Ok(None) => {
                let startup_output = output_buf.lock().map(|g| g.clone()).unwrap_or_default();
                let mut map = background_procs().lock().unwrap_or_else(|e| e.into_inner());
                // Evict finished entries and bound total background servers
                map.retain(|_, v| matches!(v.child.try_wait(), Ok(None)));
                if map.len() >= 8 {
                    if let Some((&oldest_pid, _)) = map.iter().next() {
                        if let Some(mut old) = map.remove(&oldest_pid) {
                            kill_pid_tree(oldest_pid);
                            let _ = old.child.kill();
                        }
                    }
                }
                map.insert(
                    pid,
                    ManagedBgProc {
                        child,
                        command: command_str.to_string(),
                        cwd: clean_cwd.clone(),
                        output_tail: output_buf,
                    },
                );
                return (
                    json!({
                        "started": true,
                        "running": true,
                        "pid": pid,
                        "cwd": clean_cwd,
                        "startupOutput": startup_output.trim(),
                        "verifiedBy": "process_alive"
                    })
                    .to_string(),
                    true,
                );
            }
            Err(e) => return (format!("Failed checking background command status: {e}"), false),
        }
    }

    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                std::thread::sleep(Duration::from_millis(40));
                let out = output_buf.lock().map(|g| g.clone()).unwrap_or_default();
                let code = status.code().unwrap_or(-1);
                return (
                    json!({
                        "ok": status.success(),
                        "exitCode": code,
                        "cwd": clean_cwd,
                        "output": out.trim(),
                    })
                    .to_string(),
                    status.success(),
                );
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    kill_pid_tree(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    let out = output_buf.lock().map(|g| g.clone()).unwrap_or_default();
                    return (
                        json!({
                            "ok": false,
                            "timedOut": true,
                            "timeoutSecs": timeout_secs,
                            "cwd": clean_cwd,
                            "partialOutput": out.trim()
                        })
                        .to_string(),
                        false,
                    );
                }
                std::thread::sleep(Duration::from_millis(60));
            }
            Err(e) => return (format!("Failed waiting for command: {e}"), false),
        }
    }
}

pub fn execute_stop_process(input: &Value) -> (String, bool) {
    let target_pid = input["pid"].as_u64().map(|n| n as u32);
    let mut map = background_procs().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(pid) = target_pid {
        if let Some(mut entry) = map.remove(&pid) {
            kill_pid_tree(pid);
            let _ = entry.child.kill();
            let _ = entry.child.wait();
            return (
                json!({ "stopped": true, "pid": pid, "command": entry.command }).to_string(),
                true,
            );
        }
        return (
            json!({ "stopped": false, "error": format!("No managed background process with pid {pid}.") })
                .to_string(),
            false,
        );
    }
    // If pid omitted, return running list
    let running: Vec<Value> = map
        .iter_mut()
        .filter_map(|(&pid, p)| {
            if matches!(p.child.try_wait(), Ok(None)) {
                let tail = p.output_tail.lock().map(|g| g.clone()).unwrap_or_default();
                Some(json!({ "pid": pid, "command": p.command, "cwd": p.cwd, "outputTail": tail.trim() }))
            } else {
                None
            }
        })
        .collect();
    (json!({ "processes": running }).to_string(), false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_flag_injection_is_rejected() {
        assert!(validate_git_arg("--upload-pack=evil", "target").is_err());
        assert!(validate_git_arg("-c", "branch").is_err());
        assert!(validate_git_arg("main", "target").is_ok());
    }

    #[test]
    fn workspace_read_write_and_patch_enforce_roots() {
        let base = std::env::temp_dir().join(format!("coucou-ws-tools-{}", std::process::id()));
        let ws = base.join("project");
        let outside = base.join("outside");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret.txt"), "top secret").unwrap();

        let mut settings = Settings::default();
        settings.voice_workspace_roots = vec![ws.to_string_lossy().to_string()];

        let (w_res, acted) = execute_fs_write(&settings, &json!({ "path": "notes.txt", "content": "alpha\nbeta\n" }));
        assert!(acted);
        assert!(w_res.contains("\"written\":true"));

        let (p_res, p_acted) = execute_fs_edit_patch(&settings, &json!({ "path": "notes.txt", "search": "beta", "replace": "gamma" }));
        assert!(p_acted);
        assert!(p_res.contains("\"patched\":true"));

        let (r_res, _) = execute_fs_read(&settings, &json!({ "path": "notes.txt" }));
        assert!(r_res.contains("alpha\ngamma"));

        let (escape_res, escape_acted) = execute_fs_read(&settings, &json!({ "path": "../outside/secret.txt" }));
        assert!(!escape_acted);
        assert!(escape_res.contains("Access denied"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn search_mkdir_and_scoped_commands_work_with_security_and_verification() {
        let base = std::env::temp_dir().join(format!("coucou-ws-dev-{}", std::process::id()));
        let ws = base.join("project");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&ws).unwrap();

        let mut settings = Settings::default();
        settings.voice_workspace_roots = vec![ws.to_string_lossy().to_string()];

        let (mk_res, mk_acted) = execute_fs_mkdir(&settings, &json!({ "path": "src/components" }));
        assert!(mk_acted);
        assert!(mk_res.contains("\"created\":true"));

        let (_w, wrote) = execute_fs_write(
            &settings,
            &json!({ "path": "src/components/App.tsx", "content": "export const App = () => {\n  const bug = TODO_FIX_ME;\n  return bug;\n};\n" }),
        );
        assert!(wrote);

        let (srch, s_acted) = execute_fs_search(&settings, &json!({ "query": "TODO_FIX_ME", "extension": "tsx" }));
        assert!(!s_acted);
        assert!(srch.contains("App.tsx"));
        assert!(srch.contains("\"line\":2"));

        // Run a real scoped verification command inside workspace
        let ok_cmd = if cfg!(windows) { "echo coucou_verified" } else { "printf coucou_verified" };
        let (cmd_res, cmd_acted) = execute_run_command(&settings, &json!({ "command": ok_cmd }));
        assert!(cmd_acted);
        let cmd_json: Value = serde_json::from_str(&cmd_res).unwrap();
        assert_eq!(cmd_json["ok"], true);
        assert!(cmd_json["output"].as_str().unwrap_or("").contains("coucou_verified"));

        // Failing command must report ok:false and acted:false
        let fail_cmd = if cfg!(windows) { "cmd /C exit 1" } else { "false" };
        let (fail_res, fail_acted) = execute_run_command(&settings, &json!({ "command": fail_cmd }));
        assert!(!fail_acted);
        let fail_json: Value = serde_json::from_str(&fail_res).unwrap();
        assert_eq!(fail_json["ok"], false);

        // Background command verification & clean termination
        let bg_cmd = if cfg!(windows) { "ping -n 6 127.0.0.1 >NUL" } else { "sleep 5" };
        let (bg_res, bg_acted) = execute_run_command(&settings, &json!({ "command": bg_cmd, "background": true }));
        assert!(bg_acted);
        let bg_json: Value = serde_json::from_str(&bg_res).unwrap();
        assert_eq!(bg_json["started"], true);
        assert_eq!(bg_json["running"], true);
        let pid = bg_json["pid"].as_u64().unwrap();
        let (list_res, _) = execute_stop_process(&json!({}));
        assert!(list_res.contains(&pid.to_string()));
        let (stop_res, stop_acted) = execute_stop_process(&json!({ "pid": pid }));
        assert!(stop_acted);
        assert!(stop_res.contains("\"stopped\":true"));

        // Destructive commands rejected
        let (blocked_res, blocked_acted) = execute_run_command(&settings, &json!({ "command": "rm -rf /" }));
        assert!(!blocked_acted);
        assert!(blocked_res.contains("Blocked"));

        // Resolve folder refuses traversal & OS paths, accepts granted "project" and LLM placeholders
        assert!(resolve_folder_target(&settings, "project").is_ok());
        assert!(resolve_folder_target(&settings, "/path/to/your/project/folder").is_ok());
        assert!(resolve_folder_target(&settings, "../outside").is_err());

        // Bare "dev" shortcut asks model to inspect package.json instead of blind failure
        let (dev_res, dev_acted) = execute_run_command(&settings, &json!({ "command": "dev" }));
        assert!(!dev_acted);
        assert!(dev_res.contains("package.json"));

        let _ = fs::remove_dir_all(&base);
    }
}
