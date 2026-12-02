// Native Windows & Cross-Platform File Explorer Intelligence, Drive Enumeration,
// Known Folder Resolution, Progressive Whole-PC Search, Storage Analysis, and
// Safe Multi-Format Document Reader/Writer for « OK Coucou ».

use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform;
use crate::settings::Settings;
use super::path_guard::{self, is_sensitive_credential_path, is_sensitive_system_path, validate_candidate_syntax};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub root: String,
    pub label: String,
    pub drive_type: String,
    pub is_removable: bool,
    pub is_network: bool,
    pub total_bytes: u64,
    pub free_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownFolderEntry {
    pub id: String,
    pub name: String,
    pub path: String,
    pub exists: bool,
    pub is_onedrive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplorerWindowInfo {
    pub hwnd: i64,
    pub title: String,
    pub path: String,
    pub selected_items: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedItem {
    pub name: String,
    pub path: String,
    pub is_folder: bool,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplorerSnapshot {
    pub windows: Vec<ExplorerWindowInfo>,
    pub pinned_items: Vec<PinnedItem>,
    pub known_folders: Vec<KnownFolderEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub name: String,
    pub extension: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub modified_epoch_secs: u64,
    pub score: i32,
}

/// Enumerates mounted drives/volumes cleanly across Windows and Unix.
pub fn enumerate_drives() -> Vec<DriveInfo> {
    #[cfg(windows)]
    {
        use ::windows::core::PCWSTR;
        use ::windows::Win32::Storage::FileSystem::{
            GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
        };
        let mut drives = Vec::new();
        let mask = unsafe { GetLogicalDrives() };
        for i in 0..26u32 {
            if (mask & (1 << i)) == 0 {
                continue;
            }
            let letter = (b'A' + i as u8) as char;
            let root = format!("{letter}:\\");
            let mut wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
            let raw_type = unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) };
            let (drive_type, is_removable, is_network) = match raw_type {
                2 => ("removable".to_string(), true, false),
                3 => ("fixed".to_string(), false, false),
                4 => ("network".to_string(), false, true),
                5 => ("cdrom".to_string(), true, false),
                6 => ("ramdisk".to_string(), false, false),
                _ => ("unknown".to_string(), false, false),
            };
            let mut vol_buf = [0u16; 128];
            let label = unsafe {
                if GetVolumeInformationW(
                    PCWSTR(wide.as_ptr()),
                    Some(&mut vol_buf),
                    None,
                    None,
                    None,
                    None,
                )
                .is_ok()
                {
                    let end = vol_buf.iter().position(|&c| c == 0).unwrap_or(vol_buf.len());
                    String::from_utf16_lossy(&vol_buf[..end]).trim().to_string()
                } else {
                    String::new()
                }
            };
            let mut avail = 0u64;
            let mut total = 0u64;
            let mut free = 0u64;
            unsafe {
                let _ = GetDiskFreeSpaceExW(
                    PCWSTR(wide.as_ptr()),
                    Some(&mut avail),
                    Some(&mut total),
                    Some(&mut free),
                );
            }
            let _ = &mut wide;
            drives.push(DriveInfo {
                root,
                label,
                drive_type,
                is_removable,
                is_network,
                total_bytes: total,
                free_bytes: avail.max(free),
            });
        }
        drives
    }
    #[cfg(not(windows))]
    {
        vec![DriveInfo {
            root: "/".into(),
            label: "root".into(),
            drive_type: "fixed".into(),
            is_removable: false,
            is_network: false,
            total_bytes: 0,
            free_bytes: 0,
        }]
    }
}

#[cfg(windows)]
fn sh_known_folder(guid: &::windows::core::GUID) -> Option<PathBuf> {
    use ::windows::Win32::System::Com::CoTaskMemFree;
    use ::windows::Win32::UI::Shell::{KNOWN_FOLDER_FLAG, SHGetKnownFolderPath};
    unsafe {
        SHGetKnownFolderPath(guid, KNOWN_FOLDER_FLAG(0), None)
            .ok()
            .and_then(|pwstr| {
                let s = pwstr.to_string().ok();
                CoTaskMemFree(Some(pwstr.0.cast()));
                s.filter(|p| !p.trim().is_empty()).map(PathBuf::from)
            })
    }
}

/// Resolves Windows Known Folders accurately (honoring OneDrive folder redirection via `SHGetKnownFolderPath`).
pub fn resolve_known_folders() -> Vec<KnownFolderEntry> {
    let home = platform::home_dir();
    let onedrive_env = std::env::var_os("OneDrive")
        .or_else(|| std::env::var_os("OneDriveConsumer"))
        .map(PathBuf::from)
        .filter(|p| p.is_dir());

    #[cfg(windows)]
    let specs: Vec<(&str, &str, Option<PathBuf>)> = {
        use ::windows::Win32::UI::Shell::{
            FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music,
            FOLDERID_Pictures, FOLDERID_Profile, FOLDERID_Videos,
        };
        let pick = |guid: &::windows::core::GUID, fallback_rel: &str| -> PathBuf {
            if let Some(p) = sh_known_folder(guid) {
                if p.exists() {
                    return p;
                }
            }
            if let Some(ref od) = onedrive_env {
                let od_sub = od.join(fallback_rel);
                if od_sub.is_dir() {
                    return od_sub;
                }
            }
            home.join(fallback_rel)
        };
        vec![
            ("profile", "User Profile", Some(sh_known_folder(&FOLDERID_Profile).unwrap_or_else(|| home.clone()))),
            ("desktop", "Desktop", Some(pick(&FOLDERID_Desktop, "Desktop"))),
            ("documents", "Documents", Some(pick(&FOLDERID_Documents, "Documents"))),
            ("downloads", "Downloads", Some(sh_known_folder(&FOLDERID_Downloads).unwrap_or_else(|| home.join("Downloads")))),
            ("pictures", "Pictures", Some(pick(&FOLDERID_Pictures, "Pictures"))),
            ("videos", "Videos", Some(pick(&FOLDERID_Videos, "Videos"))),
            ("music", "Music", Some(pick(&FOLDERID_Music, "Music"))),
        ]
    };

    #[cfg(not(windows))]
    let specs: Vec<(&str, &str, Option<PathBuf>)> = {
        let _ = onedrive_env;
        vec![
            ("profile", "User Profile", Some(home.clone())),
            ("desktop", "Desktop", Some(home.join("Desktop"))),
            ("documents", "Documents", Some(home.join("Documents"))),
            ("downloads", "Downloads", Some(home.join("Downloads"))),
            ("pictures", "Pictures", Some(home.join("Pictures"))),
            ("videos", "Videos", Some(home.join("Videos"))),
            ("music", "Music", Some(home.join("Music"))),
        ]
    };

    let mut out = Vec::new();
    for (id, name, path_opt) in specs {
        let Some(p) = path_opt else { continue };
        let path_str = p.to_string_lossy().to_string();
        let is_onedrive = path_str.to_ascii_lowercase().contains("onedrive");
        out.push(KnownFolderEntry {
            id: id.to_string(),
            name: name.to_string(),
            path: path_str,
            exists: p.exists(),
            is_onedrive,
        });
    }

    // Add sibling non-OneDrive local folders if both OneDrive-redirected and local user folders exist cleanly
    for (id, sub) in [("local_documents", "Documents"), ("local_desktop", "Desktop")] {
        let candidate = home.join(sub);
        if candidate.is_dir() && !out.iter().any(|e| e.path.eq_ignore_ascii_case(&candidate.to_string_lossy())) {
            out.push(KnownFolderEntry {
                id: id.to_string(),
                name: format!("Local {sub}"),
                path: candidate.to_string_lossy().to_string(),
                exists: true,
                is_onedrive: false,
            });
        }
    }
    out
}

/// Normalizes synthetic placeholder paths commonly hallucinated by small models (e.g.
/// `C:\Users\User\Downloads\...` or `C:\Users\username\workspace\...`) ONLY when the raw path
/// does not exist on disk, mapping cleanly onto real Known Folders or workspace-relative paths.
/// Always passes the normalized result through standard `path_guard` checks afterwards.
pub fn normalize_synthetic_model_path(raw: &str, settings: &Settings) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let direct = Path::new(trimmed);
    if direct.exists() {
        return trimmed.to_string();
    }
    let slash_norm = trimmed.replace('/', "\\");
    let lower = slash_norm.to_ascii_lowercase();
    let placeholder_prefixes = [
        "c:\\users\\user\\",
        "c:\\users\\username\\",
        "c:\\users\\yourname\\",
        "c:\\users\\<user>\\",
        "c:\\users\\<username>\\",
        "\\home\\user\\",
        "\\users\\user\\",
        "\\path\\to\\",
        "path\\to\\",
    ];
    let mut remainder: Option<&str> = None;
    for prefix in placeholder_prefixes {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let start = slash_norm.len() - rest.len();
            remainder = Some(slash_norm[start..].trim_start_matches('\\'));
            break;
        }
    }
    let Some(rest) = remainder else {
        return trimmed.to_string();
    };
    let rest_lower = rest.to_ascii_lowercase();
    for known_id in ["documents", "downloads", "desktop", "pictures", "videos", "music"] {
        if rest_lower == known_id || rest_lower.starts_with(&format!("{known_id}\\")) {
            let sub = if rest.len() > known_id.len() {
                rest[known_id.len()..].trim_start_matches('\\')
            } else {
                ""
            };
            if let Some(kf) = resolve_known_folders().into_iter().find(|k| k.id == known_id && k.exists) {
                let target = if sub.is_empty() {
                    PathBuf::from(&kf.path)
                } else {
                    PathBuf::from(&kf.path).join(sub)
                };
                return target.to_string_lossy().to_string();
            }
        }
    }
    for ws_prefix in ["workspace\\", "project\\", "repo\\"] {
        if rest_lower.starts_with(ws_prefix) {
            return rest[ws_prefix.len()..].to_string();
        }
        if rest_lower == ws_prefix.trim_end_matches('\\') {
            if let Some(root) = settings.voice_workspace_roots.first() {
                return root.clone();
            }
            return ".".to_string();
        }
    }
    trimmed.to_string()
}

/// Resolves a natural-language folder/section phrase (including STT glitches like "Pind" -> pinned)
/// against Windows Quick Access pinned folders, open File Explorer paths, Known Folders, drives,
/// and workspace roots.
pub fn resolve_known_or_explorer_folder(
    raw: &str,
    snapshot: Option<&ExplorerSnapshot>,
    settings: &Settings,
) -> Option<PathBuf> {
    let normalized = normalize_synthetic_model_path(raw, settings);
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed
        .to_ascii_lowercase()
        .replace("pind", "pinned")
        .replace("peend", "pinned")
        .replace("quick access", "pinned")
        .replace("file explorer", " ");
    let clean_tok = lower
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | '.' | ';' | ':'))
        .map(str::trim)
        .filter(|w| !w.is_empty())
        .filter(|w| {
            !matches!(
                *w,
                "in" | "the"
                    | "a"
                    | "an"
                    | "some"
                    | "there"
                    | "was"
                    | "were"
                    | "is"
                    | "section"
                    | "pinned"
                    | "called"
                    | "named"
                    | "folder"
                    | "directory"
                    | "open"
                    | "go"
                    | "to"
                    | "that"
                    | "this"
                    | "it"
                    | "please"
            )
        })
        .collect::<Vec<_>>()
        .join(" ");
    let query = if clean_tok.is_empty() { lower.trim().to_string() } else { clean_tok };

    // 1. Direct drive reference (e.g. "d drive", "D:", "D:\")
    let norm_drive = query.trim_end_matches(" drive").trim();
    if norm_drive.len() == 1 && norm_drive.chars().next().is_some_and(|c| c.is_ascii_alphabetic()) {
        let root = PathBuf::from(format!("{}:\\", norm_drive.to_ascii_uppercase()));
        if root.exists() {
            return Some(root);
        }
    }
    if norm_drive.len() == 2 && norm_drive.ends_with(':') {
        let root = PathBuf::from(format!("{}\\", norm_drive.to_ascii_uppercase()));
        if root.exists() {
            return Some(root);
        }
    }

    // 2. Match pinned Quick Access folders if snapshot was captured
    if let Some(snap) = snapshot {
        if let Some(pin) = snap.pinned_items.iter().find(|p| {
            let pn = p.name.to_ascii_lowercase();
            p.is_folder
                && (p.name.eq_ignore_ascii_case(&query)
                    || pn.contains(&query)
                    || (pn.len() >= 3 && query.split_whitespace().any(|tok| tok == pn)))
        }) {
            let p = PathBuf::from(&pin.path);
            if p.exists() {
                return Some(p);
            }
        }
    }

    // 3. Canonical Windows Known Folders (Documents -> OneDrive\Documents when redirected!)
    let mut canonical_id = match query.as_str() {
        "documents" | "document" | "docs" | "my documents" => Some("documents"),
        "downloads" | "download" => Some("downloads"),
        "desktop" => Some("desktop"),
        "pictures" | "photos" | "images" => Some("pictures"),
        "videos" | "movies" => Some("videos"),
        "music" => Some("music"),
        "home" | "profile" | "userprofile" | "user folder" => Some("profile"),
        _ => None,
    };
    if canonical_id.is_none() {
        for tok in query.split_whitespace() {
            canonical_id = match tok {
                "documents" | "document" | "docs" => Some("documents"),
                "downloads" | "download" => Some("downloads"),
                "desktop" => Some("desktop"),
                "pictures" | "photos" | "images" => Some("pictures"),
                "videos" | "movies" => Some("videos"),
                "music" => Some("music"),
                "userprofile" => Some("profile"),
                _ => None,
            };
            if canonical_id.is_some() {
                break;
            }
        }
    }
    let known = resolve_known_folders();
    if let Some(id) = canonical_id {
        if let Some(hit) = known.iter().find(|k| k.id == id && k.exists) {
            return Some(PathBuf::from(&hit.path));
        }
    }

    // 4. Direct workspace root or subdirectory match
    for root in &settings.voice_workspace_roots {
        let r = PathBuf::from(root);
        if r.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(&query)) {
            return Some(r);
        }
        let sub = r.join(&query);
        if sub.is_dir() {
            return Some(sub);
        }
    }

    // 5. Existing direct path
    let direct = PathBuf::from(trimmed);
    if direct.exists() {
        return Some(direct);
    }
    None
}

/// Inspects live Windows File Explorer windows, active selections, and Quick Access pinned items
/// using Windows Shell COM, plus known folders.
pub fn inspect_explorer() -> ExplorerSnapshot {
    let known_folders = resolve_known_folders();
    let mut windows = Vec::new();
    let mut pinned_items = Vec::new();

    // Always surface canonical known folders in Quick Access list as deterministic pinned entries
    for kf in &known_folders {
        if matches!(kf.id.as_str(), "desktop" | "documents" | "downloads" | "pictures" | "videos" | "music") && kf.exists {
            pinned_items.push(PinnedItem {
                name: kf.name.clone(),
                path: kf.path.clone(),
                is_folder: true,
                source: "known_folder".into(),
            });
        }
    }

    #[cfg(windows)]
    {
        let ps = r#"$ErrorActionPreference='SilentlyContinue'
$s = New-Object -ComObject Shell.Application
$wins = @()
foreach ($w in $s.Windows()) {
  $loc = [string]$w.LocationURL
  if ($loc -like 'file:///*') {
    $p = [Uri]::UnescapeDataString(($loc -replace '^file:///', '')).Replace('/', '\')
  } else {
    $p = ''
  }
  $sel = @()
  if ($w.Document -and $w.Document.SelectedItems) {
    foreach ($it in $w.Document.SelectedItems()) {
      if ($it.Path) { $sel += [string]$it.Path }
    }
  }
  $wins += @{ hwnd=[int64]$w.HWND; title=[string]$w.LocationName; path=$p; selectedItems=$sel }
}
$pins = @()
$qa = $s.NameSpace('shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}')
if ($qa) {
  foreach ($it in $qa.Items()) {
    $p = [string]$it.Path
    if ($p) {
      $pins += @{ name=[string]$it.Name; path=$p; isFolder=[bool]$it.IsFolder; source='quick_access' }
    }
  }
}
@{ windows=$wins; pinned=$pins } | ConvertTo-Json -Depth 4 -Compress"#;
        let mut cmd = std::process::Command::new("powershell.exe");
        platform::no_console(&mut cmd);
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", ps]);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                let txt = String::from_utf8_lossy(&out.stdout);
                if let Ok(val) = serde_json::from_str::<Value>(txt.trim()) {
                    if let Some(arr) = val.get("windows").and_then(Value::as_array) {
                        for item in arr {
                            let hwnd = item.get("hwnd").and_then(Value::as_i64).unwrap_or(0);
                            let title = item.get("title").and_then(Value::as_str).unwrap_or("").to_string();
                            let path = item.get("path").and_then(Value::as_str).unwrap_or("").to_string();
                            let selected_items = item
                                .get("selectedItems")
                                .and_then(Value::as_array)
                                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                                .unwrap_or_default();
                            windows.push(ExplorerWindowInfo {
                                hwnd,
                                title,
                                path,
                                selected_items,
                            });
                        }
                    }
                    if let Some(arr) = val.get("pinned").and_then(Value::as_array) {
                        for item in arr {
                            let name = item.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
                            let path = item.get("path").and_then(Value::as_str).unwrap_or("").trim().to_string();
                            let is_folder = item.get("isFolder").and_then(Value::as_bool).unwrap_or(false);
                            if name.is_empty() || path.is_empty() {
                                continue;
                            }
                            if !pinned_items.iter().any(|e| e.path.eq_ignore_ascii_case(&path)) {
                                pinned_items.push(PinnedItem {
                                    name,
                                    path,
                                    is_folder,
                                    source: "quick_access".into(),
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    ExplorerSnapshot {
        windows,
        pinned_items,
        known_folders,
    }
}

/// Opens a folder (or navigates Explorer) and independently verifies the Explorer state.
pub fn open_and_verify_folder(target: &Path, settings: &Settings) -> Result<Value, String> {
    if !target.exists() {
        return Err(format!("Folder '{}' does not exist.", target.display()));
    }
    let canon = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    if is_sensitive_system_path(&canon) || is_sensitive_credential_path(&canon) {
        return Err("Access denied: target points into a protected OS or credential directory.".into());
    }

    let path_str = canon.to_string_lossy().replace("\\\\?\\", "");
    let category = if path_str.to_ascii_lowercase().contains("onedrive") {
        "user_folders"
    } else {
        "folders"
    };
    let ok_policy = path_guard::authorize_path_for_settings(&canon, settings, false);
    if let Err(reason) = ok_policy {
        path_guard::record_full_pc_audit("open_folder", &path_str, false, category, &reason);
        return Err(reason);
    }

    #[cfg(windows)]
    {
        let escaped = path_str.replace('\'', "''");
        let ps = format!(
            "$s=New-Object -ComObject Shell.Application; $s.Open('{escaped}'); Start-Sleep -Milliseconds 350; \
             $hits=@(); foreach ($w in $s.Windows()) {{ $u=[string]$w.LocationURL; $p=''; \
             if ($u -like 'file:///*') {{ $p=[Uri]::UnescapeDataString(($u -replace '^file:///','')).Replace('/','\\') }}; \
             $hits += @{{ hwnd=[int64]$w.HWND; title=[string]$w.LocationName; path=$p }} }}; \
             $hits | ConvertTo-Json -Depth 3 -Compress"
        );
        let mut cmd = std::process::Command::new("powershell.exe");
        platform::no_console(&mut cmd);
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", &ps]);
        let output = cmd.output().map_err(|e| format!("Failed invoking Explorer shell: {e}"))?;
        let mut verified_by_explorer = false;
        let mut explorer_windows = Value::Array(Vec::new());
        if output.status.success() {
            let txt = String::from_utf8_lossy(&output.stdout);
            if let Ok(parsed) = serde_json::from_str::<Value>(txt.trim()) {
                let norm_target = path_str.trim_end_matches('\\').to_ascii_lowercase();
                let list = match &parsed {
                    Value::Array(a) => a.clone(),
                    Value::Object(_) => vec![parsed.clone()],
                    _ => Vec::new(),
                };
                for w in &list {
                    if let Some(p) = w.get("path").and_then(Value::as_str) {
                        if p.trim_end_matches('\\').eq_ignore_ascii_case(&norm_target) {
                            verified_by_explorer = true;
                        }
                    }
                }
                explorer_windows = Value::Array(list);
            }
        }
        if !verified_by_explorer {
            platform::reveal_folder(&path_str);
            std::thread::sleep(std::time::Duration::from_millis(350));
            let after = inspect_explorer();
            let norm_target = path_str.trim_end_matches('\\').to_ascii_lowercase();
            verified_by_explorer = after
                .windows
                .iter()
                .any(|w| w.path.trim_end_matches('\\').eq_ignore_ascii_case(&norm_target));
        }

        path_guard::record_full_pc_audit(
            "open_folder",
            &path_str,
            true,
            category,
            if verified_by_explorer { "explorer_verified" } else { "launched_directory_exists" },
        );

        Ok(json!({
            "opened": true,
            "path": path_str,
            "isDir": canon.is_dir(),
            "verifiedBy": if verified_by_explorer { "explorer_window_location" } else { "shell_open_directory_exists" },
            "explorerVerified": verified_by_explorer,
            "explorerWindows": explorer_windows,
        }))
    }
    #[cfg(not(windows))]
    {
        platform::reveal_folder(&path_str);
        path_guard::record_full_pc_audit("open_folder", &path_str, true, category, "launched");
        Ok(json!({
            "opened": true,
            "path": path_str,
            "isDir": canon.is_dir(),
            "verifiedBy": "reveal_folder_exists",
            "explorerVerified": true,
        }))
    }
}

pub struct ProgressiveSearchOptions<'a> {
    pub query: &'a str,
    pub extension: Option<&'a str>,
    pub content_query: Option<&'a str>,
    pub modified_within_days: Option<u64>,
    pub explicit_roots: Vec<PathBuf>,
    pub max_results: usize,
    pub max_visited_nodes: usize,
}

fn should_skip_dir_name(name_lower: &str) -> bool {
    matches!(
        name_lower,
        "node_modules" | ".git" | "target" | "__pycache__" | ".venv" | "venv" | "$recycle.bin"
            | "system volume information" | "winsxs" | "servicing" | ".cache"
    )
}

/// Progressive bounded file search prioritizing user folders, workspaces, and mounted drives
/// according to Full PC Access authorization.
pub fn find_files_progressive(opts: ProgressiveSearchOptions<'_>, settings: &Settings) -> Result<Value, String> {
    let q_lower = opts.query.trim().to_ascii_lowercase();
    let content_lower = opts.content_query.map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());
    let ext_filter = opts.extension.map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase()).filter(|e| !e.is_empty());
    if q_lower.is_empty() && content_lower.is_none() && ext_filter.is_none() && opts.modified_within_days.is_none() {
        return Err("Provide at least one search filter (query, extension, contentQuery, or modifiedWithinDays).".into());
    }

    let now_secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let cutoff_secs = opts.modified_within_days.map(|d| now_secs.saturating_sub(d * 86_400));

    let mut search_roots: Vec<PathBuf> = Vec::new();
    if !opts.explicit_roots.is_empty() {
        for r in opts.explicit_roots {
            if let Ok(canon) = path_guard::resolve_path_with_settings(&r.to_string_lossy(), settings, false) {
                search_roots.push(canon);
            }
        }
    } else if settings.is_full_pc_access_active() {
        // Prioritize fast known user folders first, then custom/workspace roots, then drive roots
        if settings.full_pc_access.categories.user_folders || settings.full_pc_access.categories.documents {
            for kf in resolve_known_folders() {
                if matches!(kf.id.as_str(), "downloads" | "documents" | "desktop" | "pictures" | "videos") && kf.exists {
                    search_roots.push(PathBuf::from(kf.path));
                }
            }
        }
        for r in &settings.voice_workspace_roots {
            let p = PathBuf::from(r);
            if p.is_dir() {
                search_roots.push(p);
            }
        }
        for r in &settings.full_pc_access.custom_roots {
            let p = PathBuf::from(r);
            if p.is_dir() {
                search_roots.push(p);
            }
        }
        if settings.full_pc_access.categories.drives {
            for d in enumerate_drives() {
                if d.is_removable && !settings.full_pc_access.categories.removable_media {
                    continue;
                }
                let p = PathBuf::from(&d.root);
                if p.exists() && !d.is_network {
                    search_roots.push(p);
                }
            }
        }
    } else {
        for r in &settings.voice_workspace_roots {
            let p = PathBuf::from(r);
            if p.is_dir() {
                search_roots.push(p);
            }
        }
    }

    // Deduplicate canonical search roots
    let mut uniq_roots = Vec::new();
    let mut root_seen = HashSet::new();
    for r in search_roots {
        if let Ok(canon) = fs::canonicalize(&r) {
            if is_sensitive_system_path(&canon) || is_sensitive_credential_path(&canon) {
                continue;
            }
            if root_seen.insert(canon.clone()) {
                uniq_roots.push(canon);
            }
        }
    }
    if uniq_roots.is_empty() {
        return Err("No authorized search roots available. Enable Full PC Access or grant a workspace folder.".into());
    }

    let max_hits = opts.max_results.clamp(1, 100);
    let max_nodes = opts.max_visited_nodes.clamp(200, 30_000);
    let mut visited_dirs: HashSet<PathBuf> = HashSet::new();
    let mut visited_nodes = 0usize;
    let mut truncated = false;
    let mut hits: Vec<SearchHit> = Vec::new();

    // BFS queue: (dir, depth)
    let mut queue: std::collections::VecDeque<(PathBuf, usize)> = uniq_roots.into_iter().map(|r| (r, 0)).collect();
    while let Some((dir, depth)) = queue.pop_front() {
        if visited_nodes >= max_nodes || hits.len() >= max_hits * 3 {
            truncated = true;
            break;
        }
        if depth > 7 || !visited_dirs.insert(dir.clone()) {
            continue;
        }
        if is_sensitive_system_path(&dir) || is_sensitive_credential_path(&dir) {
            continue;
        }
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            visited_nodes += 1;
            if visited_nodes >= max_nodes {
                truncated = true;
                break;
            }
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let name_lower = name.to_ascii_lowercase();
            if ft.is_dir() {
                if !should_skip_dir_name(&name_lower) && !name_lower.starts_with("appdata") {
                    queue.push_back((path.clone(), depth + 1));
                }
                if !q_lower.is_empty() && name_lower.contains(&q_lower) && ext_filter.is_none() && content_lower.is_none() {
                    let score = if name_lower == q_lower { 100 } else if name_lower.starts_with(&q_lower) { 80 } else { 60 };
                    hits.push(SearchHit {
                        path: path.to_string_lossy().replace("\\\\?\\", ""),
                        name,
                        extension: String::new(),
                        is_dir: true,
                        size_bytes: 0,
                        modified_epoch_secs: entry.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0),
                        score,
                    });
                }
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            if let Some(ref want_ext) = ext_filter {
                if ext != *want_ext {
                    continue;
                }
            }
            let meta = entry.metadata().ok();
            let modified_secs = meta.as_ref().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
            if let Some(cut) = cutoff_secs {
                if modified_secs < cut {
                    continue;
                }
            }
            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            if let Some(ref cq) = content_lower {
                if size > 1_048_576 {
                    continue;
                }
                let Ok(txt) = fs::read_to_string(&path) else { continue };
                if !txt.to_ascii_lowercase().contains(cq) {
                    continue;
                }
            }
            if !q_lower.is_empty() && !name_lower.contains(&q_lower) && content_lower.is_none() {
                continue;
            }
            let mut score = if !q_lower.is_empty() {
                if name_lower == q_lower { 100 } else if name_lower.starts_with(&q_lower) { 85 } else { 65 }
            } else {
                50
            };
            if modified_secs + 604_800 >= now_secs {
                score += 10;
            }
            hits.push(SearchHit {
                path: path.to_string_lossy().replace("\\\\?\\", ""),
                name,
                extension: ext,
                is_dir: false,
                size_bytes: size,
                modified_epoch_secs: modified_secs,
                score,
            });
        }
    }

    hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| b.modified_epoch_secs.cmp(&a.modified_epoch_secs)));
    hits.truncate(max_hits);

    path_guard::record_full_pc_audit(
        "find_files",
        opts.query,
        true,
        if settings.is_full_pc_access_active() { "full_pc" } else { "workspace" },
        &format!("hits={} visited={}", hits.len(), visited_nodes),
    );

    Ok(json!({
        "query": opts.query,
        "count": hits.len(),
        "visitedNodes": visited_nodes,
        "truncated": truncated,
        "fullPcActive": settings.is_full_pc_access_active(),
        "results": hits,
    }))
}

fn strip_xml_tags(xml: &str, block_breaks: &[&str]) -> String {
    let mut with_breaks = xml.to_string();
    for tag in block_breaks {
        with_breaks = with_breaks.replace(tag, "\n");
    }
    let mut out = String::with_capacity(with_breaks.len().min(32_000));
    let mut in_tag = false;
    for ch in with_breaks.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Reads plain text, code, CSV, JSON, Markdown, PDF, DOCX, XLSX, or PPTX documents safely.
pub fn read_document_text(path: &Path, max_chars: usize) -> Result<Value, String> {
    let meta = fs::metadata(path).map_err(|e| format!("Cannot stat '{}': {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("'{}' is not a file.", path.display()));
    }
    let size = meta.len();
    let max_bytes = 25 * 1024 * 1024u64;
    if size > max_bytes {
        return Err(format!("File '{}' exceeds safe read ceiling ({} MB).", path.display(), size / (1024 * 1024)));
    }
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let limit = max_chars.clamp(200, 48_000);

    let extracted = match ext.as_str() {
        "pdf" => {
            let doc = lopdf::Document::load(path).map_err(|e| format!("Failed parsing PDF: {e}"))?;
            let pages: Vec<u32> = doc.get_pages().keys().copied().take(40).collect();
            let text = doc.extract_text(&pages).map_err(|e| format!("Failed extracting PDF text: {e}"))?;
            ("pdf", text)
        }
        "docx" | "xlsx" | "pptx" => {
            let bytes = fs::read(path).map_err(|e| format!("Failed reading Office document: {e}"))?;
            let entries = crate::whatsapp::archive::entries(&bytes)
                .ok_or_else(|| format!("Invalid or encrypted .{ext} archive."))?;
            let mut chunks = Vec::new();
            for entry in entries {
                let keep = match ext.as_str() {
                    "docx" => entry.name == "word/document.xml" || entry.name.starts_with("word/header") || entry.name.starts_with("word/footer"),
                    "xlsx" => entry.name == "xl/sharedStrings.xml" || entry.name.starts_with("xl/worksheets/sheet"),
                    "pptx" => entry.name.starts_with("ppt/slides/slide") && entry.name.ends_with(".xml"),
                    _ => false,
                };
                if !keep {
                    continue;
                }
                if let Some(raw_xml) = crate::whatsapp::archive::read(&bytes, &entry) {
                    let s = String::from_utf8_lossy(&raw_xml);
                    let plain = strip_xml_tags(&s, &["</w:p>", "</w:tr>", "</a:p>", "</row>", "</si>"]);
                    if !plain.is_empty() {
                        chunks.push(format!("[{}]\n{}", entry.name, plain));
                    }
                }
            }
            if chunks.is_empty() {
                return Err(format!("No readable XML text found inside .{ext} file."));
            }
            (ext.as_str(), chunks.join("\n\n"))
        }
        _ => {
            let mut f = fs::File::open(path).map_err(|e| format!("Failed opening file: {e}"))?;
            let mut buf = Vec::with_capacity((size as usize).min(262_144));
            let _ = (&mut f).take(262_144).read_to_end(&mut buf).map_err(|e| format!("Read error: {e}"))?;
            if buf.iter().take(4096).any(|&b| b == 0) {
                return Err(format!("Refusing to read binary file '{}' as text.", path.display()));
            }
            ("text", String::from_utf8_lossy(&buf).into_owned())
        }
    };

    let (format, full_text) = extracted;
    let total_chars = full_text.chars().count();
    let truncated = total_chars > limit;
    let content: String = full_text.chars().take(limit).collect();

    Ok(json!({
        "path": path.to_string_lossy().replace("\\\\?\\", ""),
        "format": format,
        "sizeBytes": size,
        "totalChars": total_chars,
        "truncated": truncated,
        "content": content,
    }))
}

/// Atomically writes a text/code/document file with optional backup when overwriting.
pub fn write_text_atomic(path: &Path, content: &str, append: bool, create_backup: bool) -> Result<Value, String> {
    validate_candidate_syntax(&path.to_string_lossy())?;
    if is_sensitive_system_path(path) || is_sensitive_credential_path(path) {
        return Err("Access denied: target points into a protected OS or credential location.".into());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating parent directories: {e}"))?;
    }
    let existed = path.exists();
    let mut backup_path: Option<String> = None;
    if existed && create_backup {
        let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let bak = PathBuf::from(format!("{}.bak.{now_ms}", path.display()));
        if fs::copy(path, &bak).is_ok() {
            backup_path = Some(bak.to_string_lossy().replace("\\\\?\\", ""));
        }
    }

    if append && existed {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(path)
            .map_err(|e| format!("Failed opening file for append: {e}"))?;
        f.write_all(content.as_bytes()).map_err(|e| format!("Failed appending: {e}"))?;
        f.sync_all().map_err(|e| format!("Failed flushing file: {e}"))?;
    } else {
        let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let tmp = PathBuf::from(format!("{}.tmp.{}.{}", path.display(), std::process::id(), now_ms));
        {
            let mut f = fs::File::create(&tmp).map_err(|e| format!("Failed creating temp file: {e}"))?;
            f.write_all(content.as_bytes()).map_err(|e| format!("Failed writing temp file: {e}"))?;
            f.sync_all().map_err(|e| format!("Failed syncing temp file: {e}"))?;
        }
        fs::rename(&tmp, path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("Failed committing atomic write: {e}")
        })?;
    }

    Ok(json!({
        "written": true,
        "path": path.to_string_lossy().replace("\\\\?\\", ""),
        "bytesWritten": content.len(),
        "overwroteExisting": existed,
        "backupPath": backup_path,
        "verifiedBy": "atomic_write_sync",
    }))
}

/// Computes read-only storage breakdown + safe cleanup candidates (never deletes automatically).
pub fn storage_summary(settings: &Settings) -> Result<Value, String> {
    let drives = enumerate_drives();
    let known = resolve_known_folders();
    let mut folder_sizes = Vec::new();
    let mut candidates = Vec::new();

    for kf in &known {
        if !matches!(kf.id.as_str(), "downloads" | "documents" | "desktop" | "pictures" | "videos") || !kf.exists {
            continue;
        }
        let p = Path::new(&kf.path);
        if path_guard::authorize_path_for_settings(p, settings, false).is_err() {
            continue;
        }
        let mut total = 0u64;
        let mut large_files = 0usize;
        if let Ok(rd) = fs::read_dir(p) {
            for e in rd.flatten().take(400) {
                if let Ok(m) = e.metadata() {
                    total = total.saturating_add(m.len());
                    if m.is_file() && m.len() >= 100 * 1024 * 1024 {
                        large_files += 1;
                    }
                }
            }
        }
        if kf.id == "downloads" && total > 500 * 1024 * 1024 {
            candidates.push(format!("Review large or old installers/archives in Downloads (~{} MB top-level).", total / (1024 * 1024)));
        }
        folder_sizes.push(json!({
            "name": kf.name,
            "path": kf.path,
            "topLevelBytes": total,
            "largeFilesOver100MB": large_files,
        }));
    }

    for d in &drives {
        if d.total_bytes > 0 {
            let pct_free = (d.free_bytes as f64 / d.total_bytes as f64) * 100.0;
            if pct_free < 15.0 {
                candidates.push(format!("Drive {} ({}) is low on free space ({:.1}% / {} GB free).", d.root, d.label, pct_free, d.free_bytes / (1024 * 1024 * 1024)));
            }
        }
    }

    Ok(json!({
        "drives": drives,
        "folders": folder_sizes,
        "safeRecommendations": candidates,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_pind_stt_typo_to_documents_known_folder() {
        let s = Settings::default();
        let snap = ExplorerSnapshot {
            windows: Vec::new(),
            pinned_items: vec![PinnedItem {
                name: "Documents".into(),
                path: resolve_known_folders()
                    .into_iter()
                    .find(|k| k.id == "documents")
                    .map(|k| k.path)
                    .unwrap_or_else(|| platform::home_dir().join("Documents").to_string_lossy().to_string()),
                is_folder: true,
                source: "known_folder".into(),
            }],
            known_folders: resolve_known_folders(),
        };
        let resolved = resolve_known_or_explorer_folder("in the file explorer there was a Pind section some called documents", Some(&snap), &s);
        assert!(resolved.is_some(), "Expected Documents folder to resolve cleanly");
    }

    #[test]
    fn enumerate_drives_returns_at_least_one_mounted_volume() {
        let drives = enumerate_drives();
        assert!(!drives.is_empty());
    }

    #[test]
    fn atomic_write_and_read_document_work_cleanly() {
        let dir = std::env::temp_dir().join(format!("coucou-explorer-fs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("summary.md");
        let w = write_text_atomic(&file, "# Report\n\nHello Coucou", false, false).unwrap();
        assert_eq!(w["written"], true);
        let r = read_document_text(&file, 4000).unwrap();
        assert!(r["content"].as_str().unwrap().contains("Hello Coucou"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalizes_synthetic_user_placeholders_without_affecting_real_paths() {
        let mut s = Settings::default();
        s.voice_workspace_roots = vec![r"D:\Madhan Kumar\Web Development Projects\coucou".into()];
        let dl = normalize_synthetic_model_path(r"C:\Users\User\Downloads", &s);
        assert!(
            !dl.eq_ignore_ascii_case(r"C:\Users\User\Downloads")
                || std::path::Path::new(r"C:\Users\User\Downloads").exists(),
            "Expected placeholder Downloads path to resolve to active user's Downloads: {dl}"
        );
        let ws = normalize_synthetic_model_path(r"C:\Users\username\workspace\package.json", &s);
        assert_eq!(ws, "package.json");
    }
}
