// Native cross-platform Desktop Automation & Verified App/Folder Launcher for « OK Coucou ».
// Works out-of-the-box on Windows using Win32 APIs (`IUIAutomation`, `EnumWindows`,
// `SetForegroundWindow`, `ShellExecuteExW`, `SendInput`, and Coucou's clipboard-preserving
// paste) without requiring Python `pywinauto` packages.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform;
use crate::voice::{policy, wake};

const MAX_WINDOWS_LIST: usize = 35;
const MAX_CONTROLS_LIST: usize = 85;
const MAX_TEXT_PREVIEW: usize = 400;
const APP_WAIT_MS: u64 = 1800;

/// Global serializer so competing mouse/keyboard operations never interleave on desktop.
fn input_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWindowInfo {
    pub window_id: String,
    pub hwnd: isize,
    pub pid: u32,
    pub process_name: String,
    pub process_stem: String,
    pub title: String,
    pub class_name: String,
    pub is_foreground: bool,
    pub minimized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveWindowContext {
    pub hwnd: isize,
    pub pid: u32,
    pub process_name: String,
    pub title: String,
    pub class_name: String,
    pub focused_name: Option<String>,
    pub focused_control_type: Option<String>,
    pub selected_text: Option<String>,
    pub value_preview: Option<String>,
    pub is_password: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopControlInfo {
    pub control_id: String,
    pub name: String,
    pub control_type: String,
    pub automation_id: String,
    pub center_x: i32,
    pub center_y: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_preview: Option<String>,
    #[serde(default)]
    pub has_focus: bool,
}

#[derive(Default)]
struct DesktopCache {
    /// Window ID (`w1`) -> HWND
    windows: HashMap<String, isize>,
    /// Control ID (`c1`) -> cached control metadata + parent HWND
    controls: HashMap<String, CachedControl>,
    /// Last non-Coucou foreground HWND observed before or during a voice turn
    last_target_hwnd: Option<isize>,
}

#[derive(Clone)]
struct CachedControl {
    hwnd: isize,
    name: String,
    control_type: String,
    automation_id: String,
    center_x: i32,
    center_y: i32,
}

fn cache() -> &'static Mutex<DesktopCache> {
    static CACHE: OnceLock<Mutex<DesktopCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(DesktopCache::default()))
}

/// Captures the current non-Coucou foreground window right when a turn begins,
/// so Coucou knows what active editor/browser/IDE the user is looking at even if
/// an Island approval card appears afterward.
pub fn capture_preferred_target() -> Option<ActiveWindowContext> {
    let ctx = foreground_window_context();
    if let Some(ref c) = ctx {
        if let Ok(mut g) = cache().lock() {
            g.last_target_hwnd = Some(c.hwnd);
        }
    }
    ctx
}

pub fn preferred_target_hwnd() -> Option<isize> {
    cache().lock().ok().and_then(|g| g.last_target_hwnd)
}

pub fn normalize_app_query(raw: &str) -> String {
    let mut norm = wake::normalize(raw);
    for prefix in [
        "open ",
        "launch ",
        "start ",
        "focus ",
        "switch to ",
        "bring up ",
        "show ",
    ] {
        if let Some(rest) = norm.strip_prefix(prefix) {
            norm = rest.trim().to_string();
        }
    }
    for suffix in [" app", " application", " program", " browser", " window"] {
        if let Some(rest) = norm.strip_suffix(suffix) {
            norm = rest.trim().to_string();
        }
    }
    norm
}

pub fn app_aliases(query: &str) -> Vec<String> {
    let norm = normalize_app_query(query);
    if norm.is_empty() {
        return Vec::new();
    }
    let mut out = vec![norm.clone()];
    let extras: &[&str] = match norm.as_str() {
        "vscode" | "vs code" | "visual studio code" | "code" => {
            &["visual studio code", "vscode", "vs code", "code"]
        }
        "visual studio" | "vs" => &["visual studio 2022", "visual studio 2019", "devenv"],
        "chrome" | "google chrome" => &["google chrome", "chrome"],
        "brave" | "brave browser" => &["brave browser", "brave", "brave-browser"],
        "edge" | "microsoft edge" | "msedge" => &["microsoft edge", "msedge", "edge"],
        "antigravity" | "antigravity ide" | "agy" => &["antigravity ide", "antigravity", "agy"],
        "explorer" | "file explorer" | "files" => &["file explorer", "explorer"],
        "terminal" | "windows terminal" | "wt" => {
            &["windows terminal", "terminal", "wt", "powershell"]
        }
        "powershell" | "pwsh" => &["powershell 7", "windows powershell", "powershell", "pwsh"],
        "cmd" | "command prompt" => &["command prompt", "cmd"],
        "word" | "microsoft word" => &["word", "winword", "microsoft word"],
        "excel" | "microsoft excel" => &["excel", "microsoft excel"],
        "powerpoint" | "microsoft powerpoint" => &["powerpoint", "powerpnt", "microsoft powerpoint"],
        "outlook" | "microsoft outlook" => &["outlook", "olk", "microsoft outlook"],
        "notepad" => &["notepad", "windows notepad"],
        "cursor" => &["cursor"],
        "whatsapp" => &["whatsapp"],
        "spotify" => &["spotify"],
        _ => &[],
    };
    for e in extras {
        let s = e.to_string();
        if !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

fn score_candidate(stem: &str, aliases: &[String]) -> Option<usize> {
    let norm_stem = wake::normalize(stem);
    if norm_stem.is_empty() {
        return None;
    }
    // Never match uninstallers/manuals/docs ahead of actual executables/apps
    let noisy = norm_stem.starts_with("uninstall ")
        || norm_stem.contains(" uninstall")
        || norm_stem.contains("documentation")
        || norm_stem.contains("manual")
        || norm_stem.contains("release notes");
    let penalty = if noisy { 50 } else { 0 };

    let mut best: Option<usize> = None;
    for (idx, alias) in aliases.iter().enumerate() {
        let base = if norm_stem == *alias {
            Some(0)
        } else if norm_stem.starts_with(alias.as_str()) {
            Some(2 + idx)
        } else if norm_stem
            .split_whitespace()
            .any(|w| w == alias.as_str())
        {
            Some(5 + idx)
        } else if alias.len() >= 3 && norm_stem.contains(alias.as_str()) {
            Some(10 + idx)
        } else {
            None
        };
        if let Some(score) = base {
            let total = score + penalty + idx;
            if best.is_none_or(|b| total < b) {
                best = Some(total);
            }
        }
    }
    best
}

pub fn window_matches_query(w: &DesktopWindowInfo, aliases: &[String]) -> bool {
    let proc_norm = wake::normalize(w.process_stem.trim());
    let title_norm = wake::normalize(w.title.trim());
    aliases.iter().any(|a| {
        if a.is_empty() {
            return false;
        }
        proc_norm == *a
            || proc_norm.contains(a.as_str())
            || title_norm == *a
            || title_norm.contains(a.as_str())
    })
}

pub fn parse_shortcut_combo(combo: &str) -> Result<(Vec<String>, String), String> {
    let parts: Vec<String> = combo
        .split('+')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return Err("Empty shortcut combo.".into());
    }
    let key = parts.last().cloned().unwrap_or_default();
    let mods = parts[..parts.len().saturating_sub(1)].to_vec();
    // Block risky OS-wide traps unless explicitly typed inside approved context
    let joined = parts.join("+");
    if matches!(joined.as_str(), "ctrl+alt+delete" | "alt+f4" | "win+l") {
        return Err(format!("Blocked system-disruptive shortcut '{combo}'."));
    }
    Ok((mods, key))
}

pub fn list_windows() -> Vec<DesktopWindowInfo> {
    imp::list_windows()
}

pub fn foreground_window_context() -> Option<ActiveWindowContext> {
    imp::foreground_window_context()
}

pub fn inspect_controls(window_query: Option<&str>) -> Result<(DesktopWindowInfo, Vec<DesktopControlInfo>), String> {
    imp::inspect_controls(window_query)
}

pub fn focus_window(target: &str) -> Result<DesktopWindowInfo, String> {
    imp::focus_window(target)
}

pub fn insert_text(
    text: &str,
    target_window: Option<&str>,
    mode: &str,
    press_enter: bool,
) -> Result<Value, String> {
    imp::insert_text(text, target_window, mode, press_enter)
}

pub fn click_control(control_id: &str, double_click: bool) -> Result<Value, String> {
    imp::click_control(control_id, double_click)
}

pub fn send_shortcut(combo: &str, target_window: Option<&str>) -> Result<Value, String> {
    imp::send_shortcut(combo, target_window)
}

pub fn open_app_verified(name: &str) -> (String, bool) {
    imp::open_app_verified(name)
}

pub fn open_folder_verified(canon_dir: &Path, editor: Option<&str>) -> (String, bool) {
    imp::open_folder_verified(canon_dir, editor)
}

pub fn window_control(target_window: Option<&str>, action: &str) -> Result<Value, String> {
    imp::window_control(target_window, action)
}

pub fn scroll_window(
    target_window: Option<&str>,
    direction: &str,
    amount: i32,
) -> Result<Value, String> {
    imp::scroll_window(target_window, direction, amount)
}

pub fn list_installed_apps(filter: Option<&str>) -> Value {
    imp::list_installed_apps(filter)
}

pub fn mouse_action(
    action: &str,
    x: i32,
    y: i32,
    end_x: Option<i32>,
    end_y: Option<i32>,
    target_window: Option<&str>,
) -> Result<Value, String> {
    imp::mouse_action(action, x, y, end_x, end_y, target_window)
}

pub fn capture_screen(
    target: &str,
    include_image: bool,
    run_ocr: bool,
) -> Result<Value, String> {
    imp::capture_screen(target, include_image, run_ocr)
}

#[cfg(windows)]
mod imp {
    use super::*;
    use ::windows::core::{w, BSTR, HSTRING, PCWSTR, PWSTR};
    use ::windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
    use ::windows::Media::Ocr::OcrEngine;
    use ::windows::Storage::Streams::DataWriter;
    use ::windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, RPC_E_CHANGED_MODE, WPARAM};
    use ::windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, GetDeviceCaps, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS, LOGPIXELSX, SRCCOPY,
    };
    use ::windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use ::windows::Win32::System::Registry::{
        RegEnumKeyExW, RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
    };
    use ::windows::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, QueryFullProcessImageNameW, WaitForInputIdle,
        WaitForSingleObject, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use ::windows::Win32::UI::Accessibility::*;
    use ::windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
        MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL,
        MOUSEINPUT, VIRTUAL_KEY, VK_BACK, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE,
        VK_HOME, VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SHIFT,
        VK_SPACE, VK_TAB, VK_UP,
    };
    use ::windows::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS,
        SHELLEXECUTEINFOW,
    };
    use ::windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetForegroundWindow, GetSystemMetrics, GetWindow,
        GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow,
        IsWindowVisible, IsZoomed, PostMessageW, SetCursorPos, ShowWindow, GW_OWNER, SM_CXSCREEN,
        SM_CXVIRTUALSCREEN, SM_CYSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE, SW_SHOWNORMAL, WM_CLOSE,
    };

    const WAIT_TIMEOUT_CODE: u32 = 0x0000_0102;
    const STILL_ACTIVE_CODE: u32 = 259;

    struct ComGuard {
        should_uninit: bool,
    }

    impl ComGuard {
        fn enter() -> Option<Self> {
            let hr = unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
            };
            if hr.is_ok() {
                Some(Self { should_uninit: true })
            } else if hr == RPC_E_CHANGED_MODE {
                Some(Self {
                    should_uninit: false,
                })
            } else {
                None
            }
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.should_uninit {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn window_text(hwnd: HWND) -> String {
        let mut buf = [0u16; 512];
        let len = unsafe { GetWindowTextW(hwnd, &mut buf) };
        if len > 0 {
            String::from_utf16_lossy(&buf[..len as usize])
                .trim()
                .to_string()
        } else {
            String::new()
        }
    }

    fn window_class(hwnd: HWND) -> String {
        let mut buf = [0u16; 256];
        let len = unsafe { GetClassNameW(hwnd, &mut buf) };
        if len > 0 {
            String::from_utf16_lossy(&buf[..len as usize])
                .trim()
                .to_string()
        } else {
            String::new()
        }
    }

    fn process_name_for_pid(pid: u32) -> String {
        if pid == 0 {
            return String::new();
        }
        unsafe {
            let Ok(proc_handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return String::new();
            };
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                proc_handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .is_ok();
            let _ = CloseHandle(proc_handle);
            if !ok {
                return String::new();
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default()
        }
    }

    fn should_skip_shell_window(process_name: &str, class_name: &str, title: &str) -> bool {
        if title.is_empty() {
            return true;
        }
        let proc_lower = process_name.to_ascii_lowercase();
        let class_lower = class_name.to_ascii_lowercase();
        if proc_lower == "textinputhost.exe"
            || proc_lower == "searchhost.exe"
            || proc_lower == "startmenuexperiencehost.exe"
            || class_lower == "progman"
            || class_lower == "shell_traywnd"
            || class_lower == "windows.ui.core.corewindow"
        {
            return true;
        }
        false
    }

    pub fn list_windows() -> Vec<DesktopWindowInfo> {
        let current_pid = std::process::id();
        let fg_hwnd = unsafe { GetForegroundWindow() }.0 as isize;
        struct CollectCtx {
            current_pid: u32,
            fg_hwnd: isize,
            raw: Vec<(isize, u32, String, String, String, bool, bool)>,
        }
        unsafe extern "system" fn enum_cb(
            hwnd: HWND,
            lparam: LPARAM,
        ) -> ::windows::core::BOOL {
            let ctx = unsafe { &mut *(lparam.0 as *mut CollectCtx) };
            unsafe {
                if !IsWindowVisible(hwnd).as_bool() || GetWindow(hwnd, GW_OWNER).is_ok() {
                    return true.into();
                }
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32));
                if pid == 0 || pid == ctx.current_pid {
                    return true.into();
                }
                let title = window_text(hwnd);
                if title.is_empty() {
                    return true.into();
                }
                let class_name = window_class(hwnd);
                let proc_name = process_name_for_pid(pid);
                if should_skip_shell_window(&proc_name, &class_name, &title) {
                    return true.into();
                }
                let raw_hwnd = hwnd.0 as isize;
                let minimized = IsIconic(hwnd).as_bool();
                ctx.raw.push((
                    raw_hwnd,
                    pid,
                    proc_name,
                    title,
                    class_name,
                    raw_hwnd == ctx.fg_hwnd,
                    minimized,
                ));
                if ctx.raw.len() >= MAX_WINDOWS_LIST {
                    return false.into();
                }
            }
            true.into()
        }

        let mut ctx = CollectCtx {
            current_pid,
            fg_hwnd,
            raw: Vec::new(),
        };
        unsafe {
            let _ = EnumWindows(Some(enum_cb), LPARAM(&mut ctx as *mut _ as isize));
        }

        let mut out = Vec::with_capacity(ctx.raw.len());
        let mut cache_guard = cache().lock().ok();
        if let Some(ref mut g) = cache_guard {
            g.windows.clear();
        }
        for (i, (hwnd, pid, proc_name, title, class_name, is_foreground, minimized)) in
            ctx.raw.into_iter().enumerate()
        {
            let window_id = format!("w{}", i + 1);
            let process_stem = Path::new(&proc_name)
                .file_stem()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            if let Some(ref mut g) = cache_guard {
                g.windows.insert(window_id.clone(), hwnd);
            }
            out.push(DesktopWindowInfo {
                window_id,
                hwnd,
                pid,
                process_name: proc_name,
                process_stem,
                title,
                class_name,
                is_foreground,
                minimized,
            });
        }
        out
    }

    fn window_info_from_hwnd(hwnd: HWND) -> Option<DesktopWindowInfo> {
        if hwnd.0.is_null() || unsafe { !IsWindow(Some(hwnd)).as_bool() } {
            return None;
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32)) };
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        let title = window_text(hwnd);
        let class_name = window_class(hwnd);
        let process_name = process_name_for_pid(pid);
        let process_stem = Path::new(&process_name)
            .file_stem()
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let fg = unsafe { GetForegroundWindow() };
        Some(DesktopWindowInfo {
            window_id: String::new(),
            hwnd: hwnd.0 as isize,
            pid,
            process_name,
            process_stem,
            title,
            class_name,
            is_foreground: fg == hwnd,
            minimized: unsafe { IsIconic(hwnd).as_bool() },
        })
    }

    fn uia_control_type_name(id: UIA_CONTROLTYPE_ID) -> &'static str {
        if id == UIA_EditControlTypeId {
            "Edit"
        } else if id == UIA_DocumentControlTypeId {
            "Document"
        } else if id == UIA_ButtonControlTypeId {
            "Button"
        } else if id == UIA_ComboBoxControlTypeId {
            "ComboBox"
        } else if id == UIA_CheckBoxControlTypeId {
            "CheckBox"
        } else if id == UIA_TabItemControlTypeId {
            "TabItem"
        } else if id == UIA_MenuItemControlTypeId {
            "MenuItem"
        } else if id == UIA_ListItemControlTypeId {
            "ListItem"
        } else if id == UIA_TextControlTypeId {
            "Text"
        } else if id == UIA_PaneControlTypeId {
            "Pane"
        } else {
            "Control"
        }
    }

    fn read_uia_focus_snapshot() -> (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        bool,
    ) {
        let Some(_com) = ComGuard::enter() else {
            return (None, None, None, None, false);
        };
        unsafe {
            let Ok(uia): Result<IUIAutomation, _> =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            else {
                return (None, None, None, None, false);
            };
            let Ok(focused) = uia.GetFocusedElement() else {
                return (None, None, None, None, false);
            };
            let is_password = focused
                .CurrentIsPassword()
                .map(|b| b.as_bool())
                .unwrap_or(false);
            let name = focused
                .CurrentName()
                .ok()
                .map(|b: BSTR| b.to_string().trim().to_string())
                .filter(|s| !s.is_empty());
            let ctrl_type = focused
                .CurrentControlType()
                .ok()
                .map(|id| uia_control_type_name(id).to_string());
            if is_password {
                return (name, ctrl_type, None, None, true);
            }

            let value_preview = focused
                .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .ok()
                .and_then(|vp| vp.CurrentValue().ok())
                .map(|b| b.to_string())
                .filter(|s| !s.trim().is_empty())
                .map(|s| clamp_preview(&s));

            let selected_text = focused
                .GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                .ok()
                .and_then(|tp| tp.GetSelection().ok())
                .and_then(|ranges| {
                    let len = ranges.Length().ok()?;
                    if len <= 0 {
                        return None;
                    }
                    let range = ranges.GetElement(0).ok()?;
                    let txt = range.GetText(MAX_TEXT_PREVIEW as i32).ok()?.to_string();
                    let trimmed = txt.trim().to_string();
                    (!trimmed.is_empty()).then_some(trimmed)
                });

            (name, ctrl_type, selected_text, value_preview, false)
        }
    }

    fn clamp_preview(s: &str) -> String {
        let count = s.chars().count();
        if count <= MAX_TEXT_PREVIEW {
            s.to_string()
        } else {
            let skip = count.saturating_sub(MAX_TEXT_PREVIEW);
            s.chars().skip(skip).collect()
        }
    }

    pub fn foreground_window_context() -> Option<ActiveWindowContext> {
        let fg = unsafe { GetForegroundWindow() };
        let info = window_info_from_hwnd(fg)?;
        if info.process_stem == "coucou" {
            return None;
        }
        let (focused_name, focused_control_type, selected_text, value_preview, is_password) =
            read_uia_focus_snapshot();
        Some(ActiveWindowContext {
            hwnd: info.hwnd,
            pid: info.pid,
            process_name: info.process_name,
            title: info.title,
            class_name: info.class_name,
            focused_name,
            focused_control_type,
            selected_text,
            value_preview,
            is_password,
        })
    }

    fn resolve_target_window(target: Option<&str>) -> Result<DesktopWindowInfo, String> {
        let windows = list_windows();
        if let Some(raw_q) = target.map(str::trim).filter(|s| !s.is_empty()) {
            // Check exact cached window_id (`w1`)
            let cached_hwnd = cache()
                .lock()
                .ok()
                .and_then(|g| g.windows.get(raw_q).copied());
            if let Some(h) = cached_hwnd {
                if let Some(w) = windows.into_iter().find(|w| w.hwnd == h) {
                    return Ok(w);
                }
            }
            let aliases = app_aliases(raw_q);
            let windows = list_windows();
            if let Some(w) = windows
                .iter()
                .find(|w| window_matches_query(w, &aliases))
                .cloned()
            {
                return Ok(w);
            }
            return Err(format!("No visible window matched '{raw_q}'."));
        }

        // Prefer active foreground window -> else pre-turn captured target -> else top non-shell window
        let fg = unsafe { GetForegroundWindow() };
        if let Some(info) = window_info_from_hwnd(fg) {
            if !info.process_stem.is_empty() && info.process_stem != "coucou" {
                return Ok(info);
            }
        }
        if let Some(last) = preferred_target_hwnd() {
            if let Some(info) = window_info_from_hwnd(HWND(last as *mut _)) {
                return Ok(info);
            }
        }
        windows
            .into_iter()
            .next()
            .ok_or_else(|| "No active non-Coucou application window found.".into())
    }

    fn check_window_allowed(win: &DesktopWindowInfo, mutates: bool) -> Result<(), String> {
        let combined = format!("{} {}", win.process_name, win.title);
        if let policy::PolicyDecision::Deny(reason) =
            policy::evaluate_desktop_target(&combined, mutates)
        {
            return Err(reason);
        }
        Ok(())
    }

    fn bring_forward_verified(hwnd: isize) -> bool {
        if platform::bring_forward(hwnd) {
            std::thread::sleep(Duration::from_millis(60));
            return unsafe { GetForegroundWindow() }.0 as isize == hwnd;
        }
        std::thread::sleep(Duration::from_millis(120));
        if platform::bring_forward(hwnd) {
            std::thread::sleep(Duration::from_millis(60));
            return unsafe { GetForegroundWindow() }.0 as isize == hwnd;
        }
        false
    }

    pub fn focus_window(target: &str) -> Result<DesktopWindowInfo, String> {
        let win = resolve_target_window(Some(target))?;
        check_window_allowed(&win, true)?;
        let focused = bring_forward_verified(win.hwnd);
        if !focused {
            return Err(format!(
                "Could not bring window '{}' ({}) to the foreground.",
                win.title, win.process_name
            ));
        }
        let mut updated = window_info_from_hwnd(HWND(win.hwnd as *mut _)).unwrap_or(win);
        updated.is_foreground = true;
        Ok(updated)
    }

    pub fn inspect_controls(
        window_query: Option<&str>,
    ) -> Result<(DesktopWindowInfo, Vec<DesktopControlInfo>), String> {
        let win = resolve_target_window(window_query)?;
        check_window_allowed(&win, false)?;

        let Some(_com) = ComGuard::enter() else {
            return Err("Failed initializing Windows COM for UIA inspection.".into());
        };
        let mut out = Vec::new();
        let mut next_cached = HashMap::new();
        unsafe {
            let uia: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("UIA init failed: {e}"))?;
            let root = uia
                .ElementFromHandle(HWND(win.hwnd as *mut _))
                .map_err(|e| format!("UIA ElementFromHandle failed: {e}"))?;
            let cond = uia
                .ControlViewCondition()
                .map_err(|e| format!("UIA condition failed: {e}"))?;
            let found = root
                .FindAll(TreeScope_Descendants, &cond)
                .map_err(|e| format!("UIA traversal failed: {e}"))?;
            let total = found.Length().unwrap_or(0).min(750);
            let deadline = Instant::now() + Duration::from_millis(2400);
            for idx in 0..total {
                if out.len() >= MAX_CONTROLS_LIST || Instant::now() > deadline {
                    break;
                }
                let Ok(el) = found.GetElement(idx) else {
                    continue;
                };
                let ctrl_id_type = match el.CurrentControlType() {
                    Ok(t) => t,
                    Err(_) => continue,
                };
                let ctype = uia_control_type_name(ctrl_id_type);
                if matches!(ctype, "Pane" | "Control") {
                    continue;
                }
                if !el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(false)
                    || el.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(true)
                {
                    continue;
                }
                let name = el
                    .CurrentName()
                    .ok()
                    .map(|b| b.to_string().trim().to_string())
                    .unwrap_or_default();
                let is_pw = matches!(ctype, "Edit" | "Document")
                    && el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false);
                let value_preview = if !is_pw && matches!(ctype, "Edit" | "Document" | "ComboBox") {
                    el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                        .ok()
                        .and_then(|vp| vp.CurrentValue().ok())
                        .map(|b| b.to_string())
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| clamp_preview(&s))
                } else {
                    None
                };
                if name.is_empty()
                    && value_preview.is_none()
                    && !matches!(ctype, "Edit" | "Document" | "Button" | "ComboBox" | "CheckBox" | "ListItem")
                {
                    continue;
                }
                let automation_id = el
                    .CurrentAutomationId()
                    .ok()
                    .map(|b| b.to_string().trim().to_string())
                    .unwrap_or_default();
                let has_focus = if matches!(ctype, "Edit" | "Document" | "ComboBox" | "ListItem" | "Button") {
                    el.CurrentHasKeyboardFocus().map(|b| b.as_bool()).unwrap_or(false)
                } else {
                    false
                };
                let rect: RECT = el.CurrentBoundingRectangle().unwrap_or_default();
                let width = rect.right - rect.left;
                let height = rect.bottom - rect.top;
                if width <= 0 || height <= 0 {
                    continue;
                }
                let cx = rect.left + width / 2;
                let cy = rect.top + height / 2;
                let control_id = format!("c{}", out.len() + 1);
                let name_clamped: String = name.chars().take(80).collect();
                next_cached.insert(
                    control_id.clone(),
                    CachedControl {
                        hwnd: win.hwnd,
                        name: name_clamped.clone(),
                        control_type: ctype.to_string(),
                        automation_id: automation_id.clone(),
                        center_x: cx,
                        center_y: cy,
                    },
                );
                out.push(DesktopControlInfo {
                    control_id,
                    name: name_clamped,
                    control_type: ctype.to_string(),
                    automation_id,
                    center_x: cx,
                    center_y: cy,
                    value_preview,
                    has_focus,
                });
            }
        }
        if let Ok(mut g) = cache().lock() {
            g.controls = next_cached;
        }
        Ok((win, out))
    }

    fn is_terminal_process(stem: &str) -> bool {
        matches!(
            stem,
            "windowsterminal" | "wt" | "powershell" | "pwsh" | "cmd" | "conhost"
        )
    }

    fn send_unicode_text(text: &str) -> Result<(), String> {
        let mut inputs: Vec<INPUT> = Vec::new();
        for ch in text.chars() {
            if ch == '\r' {
                continue;
            }
            if ch == '\n' {
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_RETURN,
                            wScan: 0,
                            dwFlags: KEYBD_EVENT_FLAGS(0),
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_RETURN,
                            wScan: 0,
                            dwFlags: KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
                continue;
            }
            let mut utf16 = [0u16; 2];
            for unit in ch.encode_utf16(&mut utf16).iter().copied() {
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VIRTUAL_KEY(0),
                            wScan: unit,
                            dwFlags: KEYEVENTF_UNICODE,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VIRTUAL_KEY(0),
                            wScan: unit,
                            dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
            }
        }
        if inputs.is_empty() {
            return Ok(());
        }
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize == inputs.len() {
            Ok(())
        } else {
            Err("Windows SendInput refused part of the unicode text.".into())
        }
    }

    fn send_vk(vk: VIRTUAL_KEY, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: if up {
                        KEYEVENTF_KEYUP
                    } else {
                        KEYBD_EVENT_FLAGS(0)
                    },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    fn key_token_to_vk(token: &str) -> Option<VIRTUAL_KEY> {
        let vk = match token {
            "ctrl" | "control" => VK_CONTROL,
            "shift" => VK_SHIFT,
            "alt" => VK_MENU,
            "win" | "meta" | "super" => VK_LWIN,
            "enter" | "return" => VK_RETURN,
            "tab" => VK_TAB,
            "esc" | "escape" => VK_ESCAPE,
            "space" => VK_SPACE,
            "backspace" => VK_BACK,
            "delete" | "del" => VK_DELETE,
            "up" => VK_UP,
            "down" => VK_DOWN,
            "left" => VK_LEFT,
            "right" => VK_RIGHT,
            "home" => VK_HOME,
            "end" => VK_END,
            "pageup" | "pgup" => VK_PRIOR,
            "pagedown" | "pgdn" => VK_NEXT,
            _ => {
                if token.len() == 1 {
                    let b = token.as_bytes()[0].to_ascii_uppercase();
                    if b.is_ascii_alphanumeric() {
                        return Some(VIRTUAL_KEY(b as u16));
                    }
                }
                if let Some(num) = token.strip_prefix('f').and_then(|s| s.parse::<u16>().ok()) {
                    if (1..=12).contains(&num) {
                        return Some(VIRTUAL_KEY(0x70 + num - 1));
                    }
                }
                return None;
            }
        };
        Some(vk)
    }

    pub fn send_shortcut(combo: &str, target_window: Option<&str>) -> Result<Value, String> {
        let start_epoch = crate::voice::planner::current_emergency_epoch();
        let _guard = input_lock().lock().unwrap_or_else(|e| e.into_inner());
        if crate::voice::planner::current_emergency_epoch() != start_epoch {
            return Err("Shortcut aborted by emergency stop.".into());
        }
        let (mods, key) = parse_shortcut_combo(combo)?;
        let mut vks = Vec::new();
        for m in &mods {
            vks.push(
                key_token_to_vk(m)
                    .ok_or_else(|| format!("Unsupported modifier key '{m}'."))?,
            );
        }
        let main_vk =
            key_token_to_vk(&key).ok_or_else(|| format!("Unsupported key '{key}'."))?;

        let win = resolve_target_window(target_window)?;
        check_window_allowed(&win, true)?;
        if !bring_forward_verified(win.hwnd) {
            return Err(format!(
                "Could not focus '{}' before sending shortcut.",
                win.title
            ));
        }

        let mut inputs = Vec::new();
        for &m in &vks {
            inputs.push(send_vk(m, false));
        }
        inputs.push(send_vk(main_vk, false));
        inputs.push(send_vk(main_vk, true));
        for &m in vks.iter().rev() {
            inputs.push(send_vk(m, true));
        }
        if crate::voice::planner::current_emergency_epoch() != start_epoch {
            return Err("Shortcut aborted by emergency stop.".into());
        }
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize != inputs.len() {
            return Err("Windows SendInput refused the shortcut.".into());
        }
        Ok(json!({
            "sent": true,
            "combo": combo,
            "window": win.title,
            "process": win.process_name,
        }))
    }

    pub fn insert_text(
        text: &str,
        target_window: Option<&str>,
        mode: &str,
        press_enter: bool,
    ) -> Result<Value, String> {
        let start_epoch = crate::voice::planner::current_emergency_epoch();
        let _guard = input_lock().lock().unwrap_or_else(|e| e.into_inner());
        if crate::voice::planner::current_emergency_epoch() != start_epoch {
            return Err("Text insertion aborted by emergency stop.".into());
        }
        if text.is_empty() {
            return Err("Refusing to insert empty text.".into());
        }
        let win = resolve_target_window(target_window)?;
        check_window_allowed(&win, true)?;

        if !bring_forward_verified(win.hwnd) {
            return Err(format!(
                "Could not bring target window '{}' ({}) to the foreground.",
                win.title, win.process_name
            ));
        }

        // Check active element password flag before sending keystrokes
        let (_, _, _, _, is_pw) = read_uia_focus_snapshot();
        if is_pw {
            return Err("Refused typing into a protected password input field.".into());
        }
        if crate::voice::planner::current_emergency_epoch() != start_epoch {
            return Err("Text insertion aborted by emergency stop.".into());
        }

        let mode_norm = mode.trim().to_ascii_lowercase();
        let method_used = if mode_norm == "unicode" {
            send_unicode_text(text)?;
            "unicode_sendinput"
        } else {
            let shift = is_terminal_process(&win.process_stem);
            match crate::flow::paste::paste(text, shift) {
                crate::flow::paste::Outcome::Pasted => {
                    if shift {
                        "clipboard_ctrl_shift_v"
                    } else {
                        "clipboard_ctrl_v"
                    }
                }
                crate::flow::paste::Outcome::Copied => {
                    if text.chars().count() <= 300 {
                        send_unicode_text(text)?;
                        "unicode_fallback"
                    } else {
                        return Err(
                            "Paste keystroke was blocked by OS; text placed on clipboard only."
                                .into(),
                        );
                    }
                }
                crate::flow::paste::Outcome::Failed => {
                    if text.chars().count() <= 300 {
                        send_unicode_text(text)?;
                        "unicode_fallback"
                    } else {
                        return Err("Failed accessing system clipboard for text insertion.".into());
                    }
                }
            }
        };

        if press_enter {
            if crate::voice::planner::current_emergency_epoch() != start_epoch {
                return Err("Text insertion aborted before pressing Enter due to emergency stop.".into());
            }
            std::thread::sleep(Duration::from_millis(65));
            if crate::voice::planner::current_emergency_epoch() != start_epoch {
                return Err("Text insertion aborted before pressing Enter due to emergency stop.".into());
            }
            let enter_inputs = [send_vk(VK_RETURN, false), send_vk(VK_RETURN, true)];
            let _ = unsafe { SendInput(&enter_inputs, std::mem::size_of::<INPUT>() as i32) };
        }

        std::thread::sleep(Duration::from_millis(90));
        let stayed_focused = unsafe { GetForegroundWindow() }.0 as isize == win.hwnd;
        let (_, _, _, post_value, _) = read_uia_focus_snapshot();

        let mut payload = json!({
            "inserted": true,
            "window": win.title,
            "process": win.process_name,
            "method": method_used,
            "chars": text.chars().count(),
            "pressedEnter": press_enter,
            "foregroundConfirmed": stayed_focused,
            "verifiedBy": if post_value.as_ref().is_some_and(|v| !v.is_empty()) {
                "uia_readback"
            } else {
                "foreground_and_sendinput"
            }
        });
        if let Some(obs) = post_value.filter(|s| !s.is_empty()) {
            payload["observedPreview"] = Value::String(obs);
        }
        Ok(payload)
    }

    pub fn click_control(control_id: &str, double_click: bool) -> Result<Value, String> {
        let start_epoch = crate::voice::planner::current_emergency_epoch();
        let _guard = input_lock().lock().unwrap_or_else(|e| e.into_inner());
        if crate::voice::planner::current_emergency_epoch() != start_epoch {
            return Err("Click aborted by emergency stop.".into());
        }
        let cached = cache()
            .lock()
            .ok()
            .and_then(|g| g.controls.get(control_id.trim()).cloned())
            .ok_or_else(|| {
                format!("Unknown control '{control_id}'. Run desktop_inspect_controls first.")
            })?;

        let win = window_info_from_hwnd(HWND(cached.hwnd as *mut _))
            .ok_or_else(|| "Target window is no longer open.".to_string())?;
        check_window_allowed(&win, true)?;

        if !bring_forward_verified(win.hwnd) {
            return Err(format!("Could not focus window '{}' before click.", win.title));
        }

        // Prefer UIA InvokePattern when name/automationId resolves cleanly, else click bounding center
        let invoked = if !double_click {
            try_uia_invoke(
                cached.hwnd,
                &cached.name,
                &cached.automation_id,
            )
        } else {
            false
        };

        if !invoked {
            if crate::voice::planner::current_emergency_epoch() != start_epoch {
                return Err("Click aborted by emergency stop.".into());
            }
            unsafe {
                let _ = SetCursorPos(cached.center_x, cached.center_y);
            }
            let click_pair = || {
                [
                    INPUT {
                        r#type: INPUT_KEYBOARD, // overwritten below
                        Anonymous: INPUT_0 {
                            mi: MOUSEINPUT {
                                dx: 0,
                                dy: 0,
                                mouseData: 0,
                                dwFlags: MOUSEEVENTF_LEFTDOWN,
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    },
                    INPUT {
                        r#type: INPUT_MOUSE,
                        Anonymous: INPUT_0 {
                            mi: MOUSEINPUT {
                                dx: 0,
                                dy: 0,
                                mouseData: 0,
                                dwFlags: MOUSEEVENTF_LEFTUP,
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    },
                ]
            };
            let mut down_up = click_pair();
            down_up[0].r#type = INPUT_MOUSE;
            let sent = unsafe { SendInput(&down_up, std::mem::size_of::<INPUT>() as i32) };
            if sent != 2 {
                return Err("Failed clicking target control.".into());
            }
            if double_click {
                std::thread::sleep(Duration::from_millis(50));
                let _ = unsafe { SendInput(&down_up, std::mem::size_of::<INPUT>() as i32) };
            }
        }

        std::thread::sleep(Duration::from_millis(80));
        let post_fg = unsafe { GetForegroundWindow() };
        let post_title = window_text(post_fg);
        Ok(json!({
            "clicked": true,
            "controlId": control_id,
            "name": cached.name,
            "controlType": cached.control_type,
            "method": if invoked { "uia_invoke" } else { "mouse_sendinput" },
            "activeWindowAfter": post_title
        }))
    }

    fn try_uia_invoke(hwnd: isize, name: &str, automation_id: &str) -> bool {
        let Some(_com) = ComGuard::enter() else {
            return false;
        };
        unsafe {
            let Ok(uia): Result<IUIAutomation, _> =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            else {
                return false;
            };
            let Ok(root) = uia.ElementFromHandle(HWND(hwnd as *mut _)) else {
                return false;
            };
            let Ok(cond) = uia.ControlViewCondition() else {
                return false;
            };
            let Ok(found) = root.FindAll(TreeScope_Descendants, &cond) else {
                return false;
            };
            let total = found.Length().unwrap_or(0).min(500);
            let deadline = Instant::now() + Duration::from_millis(1200);
            for i in 0..total {
                if Instant::now() > deadline {
                    break;
                }
                let Ok(el) = found.GetElement(i) else {
                    continue;
                };
                let el_auto = el
                    .CurrentAutomationId()
                    .ok()
                    .map(|b| b.to_string().trim().to_string())
                    .unwrap_or_default();
                let el_name = el
                    .CurrentName()
                    .ok()
                    .map(|b| b.to_string().trim().to_string())
                    .unwrap_or_default();
                let matched = (!automation_id.is_empty() && el_auto == automation_id)
                    || (!name.is_empty() && el_name == name);
                if matched {
                    if let Ok(inv) =
                        el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                    {
                        if inv.Invoke().is_ok() {
                            return true;
                        }
                    }
                    if let Ok(sel) =
                        el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
                    {
                        if sel.Select().is_ok() {
                            return true;
                        }
                    }
                }
            }
            false
        }
    }

    // ── Verified App Discovery & Launch ──────────────────────────────────────

    #[derive(Clone)]
    enum AppTarget {
        Path(PathBuf),
        AppUserModelId(String),
    }

    struct AppCandidate {
        score: usize,
        label: String,
        target: AppTarget,
        exe_hint: Option<String>,
    }

    fn collect_app_paths_from_registry(root: HKEY, aliases: &[String], out: &mut Vec<AppCandidate>) {
        let sub = HSTRING::from("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths");
        let mut hkey = HKEY::default();
        let rc = unsafe {
            ::windows::Win32::System::Registry::RegOpenKeyExW(
                root,
                PCWSTR(sub.as_ptr()),
                Some(0),
                ::windows::Win32::System::Registry::KEY_READ,
                &mut hkey,
            )
        };
        if rc.0 != 0 {
            return;
        }
        let mut idx = 0u32;
        loop {
            let mut name_buf = [0u16; 260];
            let mut name_len = name_buf.len() as u32;
            let enum_rc = unsafe {
                RegEnumKeyExW(
                    hkey,
                    idx,
                    Some(PWSTR(name_buf.as_mut_ptr())),
                    &mut name_len,
                    None,
                    None,
                    None,
                    None,
                )
            };
            if enum_rc.0 != 0 {
                break;
            }
            idx += 1;
            let key_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            let stem = Path::new(&key_name)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| key_name.clone());
            let score = if aliases.is_empty() {
                1
            } else {
                let Some(s) = score_candidate(&stem, aliases) else {
                    continue;
                };
                s
            };
            let full_sub = HSTRING::from(format!(
                "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{key_name}"
            ));
            let mut val_buf = [0u16; 1024];
            let mut byte_len = (val_buf.len() * 2) as u32;
            let val_rc = unsafe {
                RegGetValueW(
                    root,
                    PCWSTR(full_sub.as_ptr()),
                    None,
                    RRF_RT_REG_SZ,
                    None,
                    Some(val_buf.as_mut_ptr().cast()),
                    Some(&mut byte_len),
                )
            };
            if val_rc.0 == 0 && byte_len >= 2 {
                let chars = (byte_len as usize / 2).saturating_sub(1);
                let raw = String::from_utf16_lossy(&val_buf[..chars]);
                let cleaned = raw.trim().trim_matches('"').to_string();
                let exe_path = PathBuf::from(&cleaned);
                if exe_path.is_file() {
                    let exe_hint = exe_path
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_ascii_lowercase());
                    out.push(AppCandidate {
                        score: score + 1,
                        label: stem,
                        target: AppTarget::Path(exe_path),
                        exe_hint,
                    });
                }
            }
        }
        unsafe {
            let _ = ::windows::Win32::System::Registry::RegCloseKey(hkey);
        }
    }

    fn collect_start_menu_and_desktop(aliases: &[String], out: &mut Vec<AppCandidate>) {
        let mut roots = Vec::new();
        if let Some(p) = std::env::var_os("APPDATA") {
            roots.push(PathBuf::from(p).join("Microsoft\\Windows\\Start Menu\\Programs"));
        }
        if let Some(p) = std::env::var_os("ProgramData") {
            roots.push(PathBuf::from(p).join("Microsoft\\Windows\\Start Menu\\Programs"));
        }
        if let Some(p) = std::env::var_os("USERPROFILE") {
            roots.push(PathBuf::from(p).join("Desktop"));
        }
        let mut stack = roots;
        while let Some(dir) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in rd.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    stack.push(p);
                    continue;
                }
                let ext = p
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default();
                if !matches!(ext.as_str(), "lnk" | "url" | "exe") {
                    continue;
                }
                let stem = p
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                if let Some(score) = score_candidate(&stem, aliases) {
                    if let Ok(canon) = p.canonicalize() {
                        out.push(AppCandidate {
                            score,
                            label: stem.clone(),
                            target: AppTarget::Path(canon),
                            exe_hint: Some(wake::normalize(&stem)),
                        });
                    }
                }
            }
        }
    }

    fn collect_known_install_and_path(aliases: &[String], out: &mut Vec<AppCandidate>) {
        let mut extra_exes: Vec<(&str, PathBuf, &str)> = Vec::new();
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let l = PathBuf::from(&local);
            extra_exes.push((
                "Visual Studio Code",
                l.join("Programs\\Microsoft VS Code\\Code.exe"),
                "code",
            ));
            extra_exes.push((
                "Antigravity IDE",
                l.join("Programs\\Antigravity IDE\\Antigravity IDE.exe"),
                "antigravity",
            ));
            extra_exes.push((
                "Cursor",
                l.join("Programs\\cursor\\Cursor.exe"),
                "cursor",
            ));
            extra_exes.push((
                "Google Chrome",
                l.join("Google\\Chrome\\Application\\chrome.exe"),
                "chrome",
            ));
            extra_exes.push((
                "Brave Browser",
                l.join("BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
                "brave",
            ));
            extra_exes.push((
                "Antigravity",
                l.join("Programs\\Antigravity\\Antigravity.exe"),
                "antigravity",
            ));
        }
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            let p = PathBuf::from(&pf);
            extra_exes.push((
                "Visual Studio Code",
                p.join("Microsoft VS Code\\Code.exe"),
                "code",
            ));
            extra_exes.push((
                "Google Chrome",
                p.join("Google\\Chrome\\Application\\chrome.exe"),
                "chrome",
            ));
            extra_exes.push((
                "Brave Browser",
                p.join("BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
                "brave",
            ));
            extra_exes.push((
                "Microsoft Edge",
                p.join("Microsoft\\Edge\\Application\\msedge.exe"),
                "msedge",
            ));
        }
        if let Some(pf86) = std::env::var_os("ProgramFiles(x86)") {
            let p = PathBuf::from(&pf86);
            extra_exes.push((
                "Brave Browser",
                p.join("BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
                "brave",
            ));
            extra_exes.push((
                "Microsoft Edge",
                p.join("Microsoft\\Edge\\Application\\msedge.exe"),
                "msedge",
            ));
        }
        for (label, path, hint) in extra_exes {
            if path.is_file() {
                if let Some(score) = score_candidate(label, aliases) {
                    out.push(AppCandidate {
                        score,
                        label: label.to_string(),
                        target: AppTarget::Path(path),
                        exe_hint: Some(hint.to_string()),
                    });
                }
            }
        }

        for alias in aliases {
            let token = alias.replace(' ', "");
            for probe in [alias.as_str(), token.as_str()] {
                if probe.len() < 2 {
                    continue;
                }
                if let Some(found) = platform::find_on_path(probe) {
                    // Skip WindowsApps empty store python aliases if unintended
                    out.push(AppCandidate {
                        score: 3,
                        label: probe.to_string(),
                        target: AppTarget::Path(found),
                        exe_hint: Some(probe.to_string()),
                    });
                }
            }
        }
    }

    fn query_start_apps(aliases: &[String]) -> Option<AppCandidate> {
        let mut cmd = Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
        platform::no_console(&mut cmd);
        let out = cmd.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let val: Value = serde_json::from_slice(&out.stdout).ok()?;
        let items: Vec<&Value> = if let Some(arr) = val.as_array() {
            arr.iter().collect()
        } else if val.is_object() {
            vec![&val]
        } else {
            return None;
        };

        let mut best: Option<AppCandidate> = None;
        for item in items {
            let name = item["Name"].as_str().unwrap_or("").trim();
            let app_id = item["AppID"].as_str().unwrap_or("").trim();
            if name.is_empty() || app_id.is_empty() {
                continue;
            }
            if let Some(score) = score_candidate(name, aliases) {
                if best.as_ref().is_none_or(|b| score < b.score) {
                    best = Some(AppCandidate {
                        score,
                        label: name.to_string(),
                        target: AppTarget::AppUserModelId(app_id.to_string()),
                        exe_hint: Some(wake::normalize(name)),
                    });
                }
            }
        }
        best
    }

    struct HandleWrap(pub ::windows::Win32::Foundation::HANDLE);

    impl Drop for HandleWrap {
        fn drop(&mut self) {
            if !self.0.is_invalid() && !self.0 .0.is_null() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    fn shell_open_target(target_str: &str, args: Option<&str>) -> Result<Option<HandleWrap>, String> {
        let _com = ComGuard::enter();
        let file_w = HSTRING::from(target_str);
        let args_w = args.map(HSTRING::from);
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC | SEE_MASK_NOCLOSEPROCESS,
            lpVerb: w!("open"),
            lpFile: PCWSTR(file_w.as_ptr()),
            lpParameters: args_w
                .as_ref()
                .map(|a| PCWSTR(a.as_ptr()))
                .unwrap_or(PCWSTR::null()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        unsafe { ShellExecuteExW(&mut info) }
            .map_err(|e| format!("Windows refused launching '{target_str}': {e}"))?;
        if !info.hProcess.is_invalid() && !info.hProcess.0.is_null() {
            Ok(Some(HandleWrap(info.hProcess)))
        } else {
            Ok(None)
        }
    }

    fn wait_and_verify_window(
        aliases: &[String],
        before_hwnds: &[isize],
        proc_handle: Option<HandleWrap>,
    ) -> (bool, Option<DesktopWindowInfo>) {
        let start_epoch = crate::voice::planner::current_emergency_epoch();
        if let Some(ref hw) = proc_handle {
            unsafe {
                let _ = WaitForInputIdle(hw.0, 500);
            }
        }
        let deadline = Instant::now() + Duration::from_millis(APP_WAIT_MS);
        while Instant::now() < deadline {
            if crate::voice::planner::current_emergency_epoch() != start_epoch {
                return (false, None);
            }
            let windows = list_windows();
            if let Some(new_win) = windows
                .iter()
                .find(|w| !before_hwnds.contains(&w.hwnd) && window_matches_query(w, aliases))
                .cloned()
            {
                let _ = bring_forward_verified(new_win.hwnd);
                return (true, Some(new_win));
            }
            if let Some(any_win) = windows
                .iter()
                .find(|w| window_matches_query(w, aliases))
                .cloned()
            {
                let _ = bring_forward_verified(any_win.hwnd);
                return (true, Some(any_win));
            }
            if let Some(ref hw) = proc_handle {
                let wait = unsafe { WaitForSingleObject(hw.0, 0) };
                if wait.0 != WAIT_TIMEOUT_CODE {
                    let mut code = 0u32;
                    let _ = unsafe { GetExitCodeProcess(hw.0, &mut code) };
                    if code != 0 && code != STILL_ACTIVE_CODE {
                        return (false, None);
                    }
                    // Launcher process exited cleanly (e.g. UWP / browser delegating to existing instance);
                    // keep scanning briefly for window
                }
            }
            std::thread::sleep(Duration::from_millis(120));
        }

        // If process handle is still alive cleanly after timeout even without a matched title yet
        let alive = proc_handle.as_ref().is_some_and(|hw| {
            unsafe { WaitForSingleObject(hw.0, 0) }.0 == WAIT_TIMEOUT_CODE
        });
        let matched = list_windows()
            .into_iter()
            .find(|w| window_matches_query(w, aliases));
        (alive || matched.is_some(), matched)
    }

    pub fn open_app_verified(name: &str) -> (String, bool) {
        let aliases = app_aliases(name);
        if aliases.is_empty() {
            return (
                json!({ "opened": false, "error": "Application name cannot be empty." }).to_string(),
                false,
            );
        }

        let before_windows = list_windows();
        let before_hwnds: Vec<isize> = before_windows.iter().map(|w| w.hwnd).collect();

        // Check if an obvious matching visible app window is already open; still allow launch for browser/multi-window apps if needed,
        // or focus directly if already open and exact match
        let already_open = before_windows
            .iter()
            .find(|w| window_matches_query(w, &aliases))
            .cloned();

        let mut candidates = Vec::new();
        collect_start_menu_and_desktop(&aliases, &mut candidates);
        collect_app_paths_from_registry(HKEY_CURRENT_USER, &aliases, &mut candidates);
        collect_app_paths_from_registry(HKEY_LOCAL_MACHINE, &aliases, &mut candidates);
        collect_known_install_and_path(&aliases, &mut candidates);
        candidates.sort_by_key(|c| (c.score, c.label.len()));

        let chosen = candidates
            .into_iter()
            .next()
            .or_else(|| query_start_apps(&aliases));

        let Some(candidate) = chosen else {
            if let Some(win) = already_open {
                let _ = bring_forward_verified(win.hwnd);
                return (
                    json!({
                        "opened": true,
                        "app": name,
                        "focusedExisting": true,
                        "windowTitle": win.title,
                        "process": win.process_name,
                        "verifiedBy": "existing_window_focused"
                    })
                    .to_string(),
                    true,
                );
            }
            return (
                json!({
                    "opened": false,
                    "app": name,
                    "error": format!("No installed application matching '{name}' was found on this computer.")
                })
                .to_string(),
                false,
            );
        };

        let mut verify_aliases = aliases.clone();
        if let Some(h) = &candidate.exe_hint {
            if !verify_aliases.contains(h) {
                verify_aliases.push(h.clone());
            }
        }

        let proc_res = match &candidate.target {
            AppTarget::Path(path) => {
                let s = path.to_string_lossy().to_string();
                let lower = s.to_ascii_lowercase();
                if lower.ends_with(".cmd") || lower.ends_with(".bat") {
                    let mut cmd = Command::new(path);
                    cmd.stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null());
                    platform::no_console(&mut cmd);
                    match cmd.spawn() {
                        Ok(_) => Ok(None),
                        Err(e) => Err(format!("Failed spawning '{s}': {e}")),
                    }
                } else {
                    shell_open_target(&s, None)
                }
            }
            AppTarget::AppUserModelId(aumid) => {
                let target = format!("shell:AppsFolder\\{aumid}");
                shell_open_target("explorer.exe", Some(&target))
            }
        };

        let proc_handle = match proc_res {
            Ok(h) => h,
            Err(e) => {
                return (
                    json!({ "opened": false, "app": candidate.label, "error": e }).to_string(),
                    false,
                )
            }
        };

        let (verified, win_opt) =
            wait_and_verify_window(&verify_aliases, &before_hwnds, proc_handle);
        if verified {
            (
                json!({
                    "opened": true,
                    "app": candidate.label,
                    "windowTitle": win_opt.as_ref().map(|w| w.title.as_str()).unwrap_or(""),
                    "process": win_opt.as_ref().map(|w| w.process_name.as_str()).unwrap_or(""),
                    "verifiedBy": if win_opt.is_some() { "window_visible" } else { "process_alive" }
                })
                .to_string(),
                true,
            )
        } else {
            (
                json!({
                    "opened": false,
                    "app": candidate.label,
                    "error": format!("Launched '{}' but no running process or visible window could be verified.", candidate.label)
                })
                .to_string(),
                false,
            )
        }
    }

    pub fn open_folder_verified(canon_dir: &Path, editor: Option<&str>) -> (String, bool) {
        if !canon_dir.is_dir() {
            return (
                json!({ "opened": false, "error": "Target path is not an existing folder." })
                    .to_string(),
                false,
            );
        }
        let dir_str = canon_dir.to_string_lossy().to_string();
        let clean_display = dir_str.strip_prefix(r"\\?\").unwrap_or(&dir_str).to_string();
        let folder_label = canon_dir
            .file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();

        let ed = editor.unwrap_or("explorer").trim().to_ascii_lowercase();
        let editor_spec: Option<(&str, Vec<&str>, Vec<PathBuf>)> = match ed.as_str() {
            "vscode" | "vs code" | "code" => Some((
                "vscode",
                vec!["code"],
                vec![
                    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default())
                        .join("Programs\\Microsoft VS Code\\Code.exe"),
                    PathBuf::from(std::env::var_os("ProgramFiles").unwrap_or_default())
                        .join("Microsoft VS Code\\Code.exe"),
                ],
            )),
            "antigravity" | "agy" => Some((
                "antigravity",
                vec!["agy", "antigravity"],
                vec![PathBuf::from(
                    std::env::var_os("LOCALAPPDATA").unwrap_or_default(),
                )
                .join("Programs\\Antigravity IDE\\Antigravity IDE.exe")],
            )),
            "cursor" => Some((
                "cursor",
                vec!["cursor"],
                vec![PathBuf::from(
                    std::env::var_os("LOCALAPPDATA").unwrap_or_default(),
                )
                .join("Programs\\cursor\\Cursor.exe")],
            )),
            _ => None,
        };
        if let Some((ed_name, path_stems, exe_paths)) = editor_spec {
            let exe = path_stems
                .iter()
                .find_map(|s| platform::find_on_path(s))
                .or_else(|| exe_paths.into_iter().find(|p| p.is_file()));
            if let Some(code_exe) = exe {
                let mut cmd = Command::new(&code_exe);
                cmd.arg(&clean_display);
                platform::no_console(&mut cmd);
                if cmd.spawn().is_ok() {
                    let (_, win) = wait_and_verify_window(
                        &[ed_name.into(), folder_label.clone()],
                        &[],
                        None,
                    );
                    return (
                        json!({
                            "opened": true,
                            "path": clean_display,
                            "with": ed_name,
                            "windowTitle": win.as_ref().map(|w| w.title.as_str()).unwrap_or(""),
                            "verifiedBy": if win.is_some() { "window_visible" } else { "process_spawned" }
                        })
                        .to_string(),
                        true,
                    );
                }
            }
            return (
                json!({ "opened": false, "path": clean_display, "error": format!("Editor '{ed_name}' is not installed or could not be launched.") })
                    .to_string(),
                false,
            );
        }

        // Default: File Explorer via ShellExecuteExW on the canonical folder
        let before_hwnds: Vec<isize> = list_windows().iter().map(|w| w.hwnd).collect();
        match shell_open_target(&clean_display, None) {
            Ok(hw) => {
                let aliases = if folder_label.is_empty() {
                    vec!["explorer".into()]
                } else {
                    vec![folder_label, "explorer".into()]
                };
                let (verified, win) = wait_and_verify_window(&aliases, &before_hwnds, hw);
                if verified {
                    (
                        json!({
                            "opened": true,
                            "path": clean_display,
                            "with": "explorer",
                            "windowTitle": win.as_ref().map(|w| w.title.as_str()).unwrap_or(""),
                            "verifiedBy": if win.is_some() { "window_visible" } else { "shell_open" }
                        })
                        .to_string(),
                        true,
                    )
                } else {
                    // Fallback check: Explorer handles reuse cleanly
                    let has_explorer = list_windows()
                        .into_iter()
                        .find(|w| w.process_stem == "explorer");
                    if let Some(ew) = has_explorer {
                        let _ = bring_forward_verified(ew.hwnd);
                        (
                            json!({
                                "opened": true,
                                "path": clean_display,
                                "with": "explorer",
                                "windowTitle": ew.title,
                                "verifiedBy": "explorer_active"
                            })
                            .to_string(),
                            true,
                        )
                    } else {
                        (
                            json!({
                                "opened": true,
                                "path": clean_display,
                                "with": "explorer",
                                "verifiedBy": "shell_execute_succeeded"
                            })
                            .to_string(),
                            true,
                        )
                    }
                }
            }
            Err(e) => (
                json!({ "opened": false, "path": clean_display, "error": e }).to_string(),
                false,
            ),
        }
    }

    pub fn window_control(target_window: Option<&str>, action: &str) -> Result<Value, String> {
        let act = action.trim().to_ascii_lowercase();
        if !matches!(act.as_str(), "minimize" | "maximize" | "restore" | "close") {
            return Err(format!(
                "Unsupported window action '{action}'. Use minimize, maximize, restore, or close."
            ));
        }
        let win = resolve_target_window(target_window)?;
        check_window_allowed(&win, true)?;
        let hwnd = HWND(win.hwnd as *mut _);
        match act.as_str() {
            "minimize" => unsafe {
                let _ = ShowWindow(hwnd, SW_MINIMIZE);
            },
            "maximize" => unsafe {
                let _ = ShowWindow(hwnd, SW_MAXIMIZE);
            },
            "restore" => unsafe {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            },
            "close" => unsafe {
                PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0))
                    .map_err(|e| format!("Failed sending close message to window: {e}"))?;
            },
            _ => unreachable!(),
        }
        std::thread::sleep(Duration::from_millis(120));
        let still_open = unsafe { IsWindow(Some(hwnd)).as_bool() };
        let is_min = still_open && unsafe { IsIconic(hwnd).as_bool() };
        let is_max = still_open && unsafe { IsZoomed(hwnd).as_bool() };
        Ok(json!({
            "action": act,
            "window": win.title,
            "process": win.process_name,
            "windowStillOpen": still_open,
            "minimized": is_min,
            "maximized": is_max
        }))
    }

    pub fn scroll_window(
        target_window: Option<&str>,
        direction: &str,
        amount: i32,
    ) -> Result<Value, String> {
        let win = resolve_target_window(target_window)?;
        check_window_allowed(&win, true)?;
        if !bring_forward_verified(win.hwnd) {
            return Err(format!("Could not focus '{}' before scrolling.", win.title));
        }
        let dir = direction.trim().to_ascii_lowercase();
        let ticks = amount.clamp(1, 15);
        let (flags, delta) = match dir.as_str() {
            "up" => (MOUSEEVENTF_WHEEL, (ticks * 120) as u32),
            "down" | "" => (MOUSEEVENTF_WHEEL, (-ticks * 120) as i32 as u32),
            "right" => (MOUSEEVENTF_HWHEEL, (ticks * 120) as u32),
            "left" => (MOUSEEVENTF_HWHEEL, (-ticks * 120) as i32 as u32),
            _ => {
                return Err(format!(
                    "Unsupported scroll direction '{direction}'. Use up, down, left, or right."
                ))
            }
        };
        let input = [INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: delta,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }];
        let sent = unsafe { SendInput(&input, std::mem::size_of::<INPUT>() as i32) };
        if sent != 1 {
            return Err("Windows SendInput refused scroll event.".into());
        }
        Ok(json!({
            "scrolled": true,
            "direction": if dir.is_empty() { "down" } else { dir.as_str() },
            "ticks": ticks,
            "window": win.title,
            "process": win.process_name
        }))
    }

    pub fn list_installed_apps(filter: Option<&str>) -> Value {
        let filter_norm = filter.unwrap_or("").trim().to_ascii_lowercase();
        let mut seen: HashMap<String, Value> = HashMap::new();

        let mut push_app = |name: String, source: &str, path: String| {
            let trimmed = name.trim().to_string();
            if trimmed.is_empty() {
                return;
            }
            let lower = trimmed.to_ascii_lowercase();
            if lower.contains("uninstall") || lower.contains("setup") || lower.contains("updater") {
                return;
            }
            if !filter_norm.is_empty()
                && !lower.contains(&filter_norm)
                && !path.to_ascii_lowercase().contains(&filter_norm)
            {
                return;
            }
            seen.entry(lower).or_insert_with(|| {
                json!({
                    "name": trimmed,
                    "source": source,
                    "path": path
                })
            });
        };

        let mut known: Vec<(&str, PathBuf)> = Vec::new();
        if let Some(l) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(l);
            known.push((
                "Brave Browser",
                base.join("BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
            ));
            known.push((
                "Google Chrome",
                base.join("Google\\Chrome\\Application\\chrome.exe"),
            ));
            known.push((
                "Visual Studio Code",
                base.join("Programs\\Microsoft VS Code\\Code.exe"),
            ));
            known.push((
                "Antigravity IDE",
                base.join("Programs\\Antigravity IDE\\Antigravity IDE.exe"),
            ));
            known.push((
                "Antigravity",
                base.join("Programs\\Antigravity\\Antigravity.exe"),
            ));
            known.push(("Cursor", base.join("Programs\\cursor\\Cursor.exe")));
        }
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            let base = PathBuf::from(pf);
            known.push((
                "Brave Browser",
                base.join("BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
            ));
            known.push((
                "Google Chrome",
                base.join("Google\\Chrome\\Application\\chrome.exe"),
            ));
            known.push((
                "Microsoft Edge",
                base.join("Microsoft\\Edge\\Application\\msedge.exe"),
            ));
            known.push((
                "Visual Studio Code",
                base.join("Microsoft VS Code\\Code.exe"),
            ));
        }
        if let Some(pf86) = std::env::var_os("ProgramFiles(x86)") {
            let base = PathBuf::from(pf86);
            known.push((
                "Microsoft Edge",
                base.join("Microsoft\\Edge\\Application\\msedge.exe"),
            ));
        }
        for (label, path) in known {
            if path.is_file() {
                push_app(label.to_string(), "known_path", path.to_string_lossy().to_string());
            }
        }

        let mut reg_candidates = Vec::new();
        collect_app_paths_from_registry(HKEY_CURRENT_USER, &[], &mut reg_candidates);
        collect_app_paths_from_registry(HKEY_LOCAL_MACHINE, &[], &mut reg_candidates);
        for c in reg_candidates {
            if let AppTarget::Path(p) = c.target {
                push_app(c.label, "app_paths", p.to_string_lossy().to_string());
            }
        }

        for dir_opt in [
            std::env::var_os("APPDATA")
                .map(|p| PathBuf::from(p).join("Microsoft\\Windows\\Start Menu\\Programs")),
            std::env::var_os("ProgramData")
                .map(|p| PathBuf::from(p).join("Microsoft\\Windows\\Start Menu\\Programs")),
        ] {
            if let Some(root) = dir_opt {
                let mut stack = vec![root];
                while let Some(dir) = stack.pop() {
                    let Ok(rd) = std::fs::read_dir(&dir) else {
                        continue;
                    };
                    for entry in rd.flatten() {
                        let p = entry.path();
                        if p.is_dir() {
                            stack.push(p);
                        } else if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("lnk")) {
                            if let Some(stem) = p.file_stem() {
                                push_app(
                                    stem.to_string_lossy().to_string(),
                                    "start_menu",
                                    p.to_string_lossy().to_string(),
                                );
                            }
                        }
                    }
                }
            }
        }

        let mut apps: Vec<Value> = seen.into_values().collect();
        apps.sort_by(|a, b| {
            a["name"]
                .as_str()
                .unwrap_or("")
                .to_ascii_lowercase()
                .cmp(&b["name"].as_str().unwrap_or("").to_ascii_lowercase())
        });
        apps.truncate(60);
        json!({
            "count": apps.len(),
            "apps": apps
        })
    }

    fn downsample_rgba(src_w: u32, src_h: u32, src: &[u8], max_w: u32) -> (u32, u32, Vec<u8>) {
        if src_w == 0 || src_h == 0 || src_w <= max_w {
            return (src_w, src_h, src.to_vec());
        }
        let dst_w = max_w;
        let dst_h = ((src_h as u64 * dst_w as u64) / src_w as u64).max(1) as u32;
        let mut out = vec![0u8; (dst_w * dst_h * 4) as usize];
        for y in 0..dst_h {
            let sy = ((y as u64 * src_h as u64) / dst_h as u64) as usize;
            for x in 0..dst_w {
                let sx = ((x as u64 * src_w as u64) / dst_w as u64) as usize;
                let si = (sy * src_w as usize + sx) * 4;
                let di = (y as usize * dst_w as usize + x as usize) * 4;
                out[di..di + 4].copy_from_slice(&src[si..si + 4]);
            }
        }
        (dst_w, dst_h, out)
    }

    fn run_windows_ocr(width: u32, height: u32, rgba: &[u8]) -> Option<String> {
        if width == 0 || height == 0 || rgba.len() < (width as usize * height as usize * 4) {
            return None;
        }
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().ok()?;
        let writer = DataWriter::new().ok()?;
        writer.WriteBytes(rgba).ok()?;
        let buf = writer.DetachBuffer().ok()?;
        let bmp = SoftwareBitmap::CreateWithAlpha(
            BitmapPixelFormat::Rgba8,
            width as i32,
            height as i32,
            BitmapAlphaMode::Premultiplied,
        )
        .ok()?;
        bmp.CopyFromBuffer(&buf).ok()?;
        let res = engine.RecognizeAsync(&bmp).ok()?.get().ok()?;
        let text = res.Text().ok()?.to_string_lossy().trim().to_string();
        if text.is_empty() {
            None
        } else {
            Some(text.chars().take(3200).collect())
        }
    }

    pub fn capture_screen(
        target: &str,
        include_image: bool,
        run_ocr: bool,
    ) -> Result<Value, String> {
        let tgt = target.trim();
        let is_full = tgt.eq_ignore_ascii_case("desktop")
            || tgt.eq_ignore_ascii_case("full")
            || tgt.eq_ignore_ascii_case("screen");

        let (x, y, raw_w, raw_h, win_meta) = if is_full {
            let w = unsafe { GetSystemMetrics(SM_CXSCREEN) }.max(1);
            let h = unsafe { GetSystemMetrics(SM_CYSCREEN) }.max(1);
            (0i32, 0i32, w, h, None)
        } else {
            let query = if tgt.is_empty()
                || tgt.eq_ignore_ascii_case("active")
                || tgt.eq_ignore_ascii_case("window")
            {
                None
            } else {
                Some(tgt)
            };
            let win = resolve_target_window(query)?;
            check_window_allowed(&win, false)?;
            let mut rect = RECT::default();
            let got_rect = unsafe { GetWindowRect(HWND(win.hwnd as *mut _), &mut rect).is_ok() };
            if got_rect && rect.right > rect.left && rect.bottom > rect.top {
                (
                    rect.left,
                    rect.top,
                    (rect.right - rect.left).max(1),
                    (rect.bottom - rect.top).max(1),
                    Some(win),
                )
            } else {
                let w = unsafe { GetSystemMetrics(SM_CXSCREEN) }.max(1);
                let h = unsafe { GetSystemMetrics(SM_CYSCREEN) }.max(1);
                (0, 0, w, h, Some(win))
            }
        };

        let src_w = raw_w.clamp(1, 3840);
        let src_h = raw_h.clamp(1, 2160);

        let hdc_screen = unsafe { GetDC(None) };
        if hdc_screen.is_invalid() {
            return Err("Failed acquiring desktop DC for screen capture.".into());
        }
        let hdc_mem = unsafe { CreateCompatibleDC(Some(hdc_screen)) };
        let hbmp = unsafe { CreateCompatibleBitmap(hdc_screen, src_w, src_h) };
        if hdc_mem.is_invalid() || hbmp.is_invalid() {
            if !hbmp.is_invalid() {
                unsafe {
                    let _ = DeleteObject(hbmp.into());
                }
            }
            if !hdc_mem.is_invalid() {
                unsafe {
                    let _ = DeleteDC(hdc_mem);
                }
            }
            unsafe {
                ReleaseDC(None, hdc_screen);
            }
            return Err("Failed creating bitmap for screen capture.".into());
        }

        let old_obj = unsafe { SelectObject(hdc_mem, hbmp.into()) };
        let blt_ok = unsafe {
            BitBlt(hdc_mem, 0, 0, src_w, src_h, Some(hdc_screen), x, y, SRCCOPY).is_ok()
        };

        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = src_w;
        bmi.bmiHeader.biHeight = -src_h;
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB.0;

        let mut bgra = vec![0u8; (src_w as usize) * (src_h as usize) * 4];
        let scanlines = if blt_ok {
            unsafe {
                GetDIBits(
                    hdc_mem,
                    hbmp,
                    0,
                    src_h as u32,
                    Some(bgra.as_mut_ptr().cast()),
                    &mut bmi,
                    DIB_RGB_COLORS,
                )
            }
        } else {
            0
        };

        unsafe {
            SelectObject(hdc_mem, old_obj);
            let _ = DeleteObject(hbmp.into());
            let _ = DeleteDC(hdc_mem);
            ReleaseDC(None, hdc_screen);
        }

        if scanlines == 0 {
            return Err("BitBlt/GetDIBits failed capturing screen pixels.".into());
        }

        for px in bgra.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }
        let (out_w, out_h, rgba) = downsample_rgba(src_w as u32, src_h as u32, &bgra, 1280);

        let ocr_text = if run_ocr {
            run_windows_ocr(out_w, out_h, &rgba)
        } else {
            None
        };

        let active_ctx = foreground_window_context();
        let (vx, vy, vw, vh) = unsafe {
            (
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN),
                GetSystemMetrics(SM_CYVIRTUALSCREEN),
            )
        };
        let dpi_scale = unsafe {
            let hdc = GetDC(None);
            let dpi = if hdc.is_invalid() {
                96
            } else {
                let d = GetDeviceCaps(Some(hdc), LOGPIXELSX);
                ReleaseDC(None, hdc);
                if d > 0 { d } else { 96 }
            };
            dpi as f32 / 96.0
        };
        let mut out = json!({
            "captured": true,
            "target": if is_full { "desktop" } else { "window" },
            "width": out_w,
            "height": out_h,
            "sourceOriginX": x,
            "sourceOriginY": y,
            "sourceWidth": src_w,
            "sourceHeight": src_h,
            "dpiScale": dpi_scale,
            "virtualScreen": { "x": vx, "y": vy, "width": vw, "height": vh },
            "windowTitle": win_meta.as_ref().map(|w| w.title.as_str()).unwrap_or(""),
            "processName": win_meta.as_ref().map(|w| w.process_name.as_str()).unwrap_or(""),
            "ocrText": ocr_text.clone().unwrap_or_default(),
            "activeContext": active_ctx
        });

        if include_image {
            let png = super::encode_rgba_to_png(out_w, out_h, &rgba);
            out["mimeType"] = Value::String("image/png".into());
            out["imageBytes"] = Value::Number((png.len() as u64).into());
            out["imageBase64"] = Value::String(crate::coudrop::server::base64_encode(&png));
        }

        Ok(out)
    }

    pub fn mouse_action(
        action: &str,
        x: i32,
        y: i32,
        end_x: Option<i32>,
        end_y: Option<i32>,
        target_window: Option<&str>,
    ) -> Result<Value, String> {
        let start_epoch = crate::voice::planner::current_emergency_epoch();
        let _guard = input_lock().lock().unwrap_or_else(|e| e.into_inner());
        if crate::voice::planner::current_emergency_epoch() != start_epoch {
            return Err("Mouse action aborted by emergency stop.".into());
        }
        let act = action.trim().to_ascii_lowercase();
        if !matches!(act.as_str(), "move" | "click" | "double_click" | "right_click" | "drag") {
            return Err(format!(
                "Unsupported mouse action '{action}'. Use move, click, double_click, right_click, or drag."
            ));
        }

        let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
        let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
        let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(1);
        let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(1);
        if x < vx || x >= vx + vw || y < vy || y >= vy + vh {
            return Err(format!("Coordinates ({x}, {y}) fall outside virtual screen bounds."));
        }

        let win = resolve_target_window(target_window)?;
        check_window_allowed(&win, true)?;
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(HWND(win.hwnd as *mut _), &mut rect).is_ok() } {
            if x < rect.left || x > rect.right || y < rect.top || y > rect.bottom {
                return Err(format!(
                    "Coordinates ({x}, {y}) are outside target window '{}' bounds ({},{}..{},{}).",
                    win.title, rect.left, rect.top, rect.right, rect.bottom
                ));
            }
        }
        if !bring_forward_verified(win.hwnd) {
            return Err(format!("Could not focus target window '{}' before mouse action.", win.title));
        }

        let make_mouse_input = |flags| INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };

        unsafe {
            let _ = SetCursorPos(x, y);
        }
        std::thread::sleep(Duration::from_millis(35));
        if crate::voice::planner::current_emergency_epoch() != start_epoch {
            return Err("Mouse action aborted by emergency stop.".into());
        }

        match act.as_str() {
            "move" => {}
            "click" => {
                let inputs = [
                    make_mouse_input(MOUSEEVENTF_LEFTDOWN),
                    make_mouse_input(MOUSEEVENTF_LEFTUP),
                ];
                unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
            }
            "double_click" => {
                let inputs = [
                    make_mouse_input(MOUSEEVENTF_LEFTDOWN),
                    make_mouse_input(MOUSEEVENTF_LEFTUP),
                ];
                unsafe {
                    SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
                    std::thread::sleep(Duration::from_millis(55));
                    SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
                }
            }
            "right_click" => {
                let inputs = [
                    make_mouse_input(MOUSEEVENTF_RIGHTDOWN),
                    make_mouse_input(MOUSEEVENTF_RIGHTUP),
                ];
                unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
            }
            "drag" => {
                let tx = end_x.ok_or("drag requires end_x")?;
                let ty = end_y.ok_or("drag requires end_y")?;
                if tx < vx || tx >= vx + vw || ty < vy || ty >= vy + vh {
                    return Err("Drag end coordinates fall outside virtual screen bounds.".into());
                }
                let down = [make_mouse_input(MOUSEEVENTF_LEFTDOWN)];
                let up = [make_mouse_input(MOUSEEVENTF_LEFTUP)];
                unsafe {
                    SendInput(&down, std::mem::size_of::<INPUT>() as i32);
                }
                for step in 1..=6 {
                    if crate::voice::planner::current_emergency_epoch() != start_epoch {
                        unsafe {
                            SendInput(&up, std::mem::size_of::<INPUT>() as i32);
                        }
                        return Err("Drag aborted by emergency stop.".into());
                    }
                    let ix = x + (tx - x) * step / 6;
                    let iy = y + (ty - y) * step / 6;
                    unsafe {
                        let _ = SetCursorPos(ix, iy);
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                unsafe {
                    SendInput(&up, std::mem::size_of::<INPUT>() as i32);
                }
            }
            _ => unreachable!(),
        }

        std::thread::sleep(Duration::from_millis(75));
        let post_fg = unsafe { GetForegroundWindow() }.0 as isize;
        let post_info = window_info_from_hwnd(HWND(post_fg as *mut _));
        Ok(json!({
            "ok": true,
            "action": act,
            "x": x,
            "y": y,
            "targetWindow": win.title,
            "process": win.process_name,
            "foregroundChanged": post_fg != win.hwnd,
            "activeWindowAfter": post_info.map(|w| w.title).unwrap_or_default()
        }))
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn list_windows() -> Vec<DesktopWindowInfo> {
        Vec::new()
    }

    pub fn foreground_window_context() -> Option<ActiveWindowContext> {
        None
    }

    pub fn inspect_controls(
        _window_query: Option<&str>,
    ) -> Result<(DesktopWindowInfo, Vec<DesktopControlInfo>), String> {
        Err("Native UIA inspection is currently supported on Windows.".into())
    }

    pub fn focus_window(_target: &str) -> Result<DesktopWindowInfo, String> {
        Err("Native window focusing is currently supported on Windows.".into())
    }

    pub fn insert_text(
        _text: &str,
        _target_window: Option<&str>,
        _mode: &str,
        _press_enter: bool,
    ) -> Result<Value, String> {
        Err("Native text insertion is currently supported on Windows.".into())
    }

    pub fn click_control(_control_id: &str, _double_click: bool) -> Result<Value, String> {
        Err("Native control click is currently supported on Windows.".into())
    }

    pub fn send_shortcut(_combo: &str, _target_window: Option<&str>) -> Result<Value, String> {
        Err("Native keyboard shortcuts are currently supported on Windows.".into())
    }

    pub fn open_app_verified(name: &str) -> (String, bool) {
        let wanted = normalize_app_query(name);
        let dirs = vec![
            PathBuf::from("/usr/share/applications"),
            PathBuf::from("/var/lib/flatpak/exports/share/applications"),
            crate::platform::home_dir().join(".local/share/applications"),
            crate::platform::home_dir().join(".local/share/flatpak/exports/share/applications"),
        ];
        let mut best: Option<(usize, String, String)> = None;
        for dir in dirs {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for e in entries.flatten() {
                let path = e.path();
                if path.extension().is_none_or(|x| x != "desktop") {
                    continue;
                }
                let Ok(text) = std::fs::read_to_string(&path) else {
                    continue;
                };
                if text.lines().any(|l| l.trim() == "NoDisplay=true") {
                    continue;
                }
                let Some(app_name) = text
                    .lines()
                    .find_map(|l| l.strip_prefix("Name="))
                    .map(str::trim)
                else {
                    continue;
                };
                if let Some(score) = score_candidate(app_name, &app_aliases(&wanted)) {
                    let id = path
                        .file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string();
                    if best.as_ref().is_none_or(|(s, _, _)| score < *s) {
                        best = Some((score, app_name.to_string(), id));
                    }
                }
            }
        }
        let Some((_, label, id)) = best else {
            return (
                json!({ "opened": false, "error": format!("No app named '{name}' found.") })
                    .to_string(),
                false,
            );
        };
        let mut cmd = Command::new("gtk-launch");
        cmd.arg(&id);
        match crate::platform::no_console(&mut cmd).spawn() {
            Ok(_) => (
                json!({ "opened": true, "app": label, "verifiedBy": "gtk_launch" }).to_string(),
                true,
            ),
            Err(e) => (
                json!({ "opened": false, "app": label, "error": e.to_string() }).to_string(),
                false,
            ),
        }
    }

    pub fn open_folder_verified(canon_dir: &Path, _editor: Option<&str>) -> (String, bool) {
        let mut cmd = Command::new("xdg-open");
        cmd.arg(canon_dir);
        match cmd.spawn() {
            Ok(_) => (
                json!({ "opened": true, "path": canon_dir.display().to_string(), "verifiedBy": "xdg_open" })
                    .to_string(),
                true,
            ),
            Err(e) => (
                json!({ "opened": false, "error": e.to_string() }).to_string(),
                false,
            ),
        }
    }

    pub fn window_control(_target_window: Option<&str>, _action: &str) -> Result<Value, String> {
        Err("Native window control is currently supported on Windows.".into())
    }

    pub fn scroll_window(
        _target_window: Option<&str>,
        _direction: &str,
        _amount: i32,
    ) -> Result<Value, String> {
        Err("Native scrolling is currently supported on Windows.".into())
    }

    pub fn list_installed_apps(_filter: Option<&str>) -> Value {
        json!({ "count": 0, "apps": [] })
    }

    pub fn capture_screen(
        _target: &str,
        _include_image: bool,
        _run_ocr: bool,
    ) -> Result<Value, String> {
        Err("Native screen capture is currently supported on Windows.".into())
    }

    pub fn mouse_action(
        _action: &str,
        _x: i32,
        _y: i32,
        _end_x: Option<i32>,
        _end_y: Option<i32>,
        _target_window: Option<&str>,
    ) -> Result<Value, String> {
        Err("Native mouse actions are currently supported on Windows.".into())
    }
}

pub fn encode_rgba_to_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    fn crc32(data: &[u8]) -> u32 {
        let mut crc = 0xffff_ffffu32;
        for &b in data {
            crc ^= b as u32;
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xedb8_8320u32 & mask);
            }
        }
        !crc
    }
    fn write_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], payload: &[u8]) {
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend_from_slice(chunk_type);
        out.extend_from_slice(payload);
        let crc = crc32(&out[start..]);
        out.extend_from_slice(&crc.to_be_bytes());
    }

    let stride = width as usize * 4;
    let mut raw = Vec::with_capacity((stride + 1) * height as usize);
    for row in 0..height as usize {
        raw.push(0);
        let start = row * stride;
        let end = (start + stride).min(rgba.len());
        raw.extend_from_slice(&rgba[start..end]);
    }
    let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&raw, 4);

    let mut png = Vec::with_capacity(compressed.len() + 64);
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.push(8);
    ihdr.push(6);
    ihdr.push(0);
    ihdr.push(0);
    ihdr.push(0);
    write_chunk(&mut png, b"IHDR", &ihdr);
    write_chunk(&mut png, b"IDAT", &compressed);
    write_chunk(&mut png, b"IEND", &[]);
    png
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_aliases_and_scoring_match_vscode_chrome_antigravity() {
        let vs = app_aliases("Open Visual Studio Code");
        assert!(vs.iter().any(|a| a == "visual studio code"));
        assert!(vs.iter().any(|a| a == "code"));
        assert!(score_candidate("Visual Studio Code", &vs).is_some());
        let uninstall_score = score_candidate("Uninstall Visual Studio Code", &vs).unwrap();
        let exact_score = score_candidate("Visual Studio Code", &vs).unwrap();
        assert!(exact_score < uninstall_score);

        let ch = app_aliases("Google Chrome");
        assert!(score_candidate("Google Chrome", &ch).is_some());
        let agy = app_aliases("Antigravity");
        assert!(score_candidate("Antigravity IDE", &agy).is_some());
    }

    #[test]
    fn shortcut_parser_validates_and_blocks_disruptive_combos() {
        assert_eq!(
            parse_shortcut_combo("Ctrl + Shift + P").unwrap(),
            (vec!["ctrl".into(), "shift".into()], "p".into())
        );
        assert!(parse_shortcut_combo("Ctrl+Alt+Delete").is_err());
        assert!(parse_shortcut_combo("").is_err());
    }

    #[test]
    fn missing_app_and_empty_name_fail_cleanly_without_claiming_success() {
        let (empty_res, empty_ok) = open_app_verified("   ");
        assert!(!empty_ok);
        assert!(empty_res.contains("\"opened\":false"));

        let (missing_res, missing_ok) = open_app_verified("NonExistentAppXyz999888");
        assert!(!missing_ok);
        assert!(missing_res.contains("\"opened\":false"));
    }

    #[cfg(windows)]
    #[test]
    fn list_windows_and_focus_enforce_self_target_exclusion() {
        let wins = list_windows();
        let pid = std::process::id();
        assert!(wins.iter().all(|w| w.pid != pid), "Coucou process must never be targetable");
        assert!(focus_window("NonExistentWindowTitle99999").is_err());
    }

    #[test]
    fn png_encoder_produces_valid_png_signature_and_chunks() {
        let rgba = [
            255u8, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ];
        let png = encode_rgba_to_png(2, 2, &rgba);
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(png.windows(4).any(|w| w == b"IHDR"));
        assert!(png.windows(4).any(|w| w == b"IDAT"));
        assert!(png.windows(4).any(|w| w == b"IEND"));
    }

    #[cfg(windows)]
    #[test]
    fn installed_apps_and_window_control_validate_inputs() {
        let apps = list_installed_apps(None);
        assert!(apps["count"].as_u64().unwrap_or(0) > 0);
        assert!(window_control(None, "invalid_action_xyz").is_err());
        assert!(mouse_action("invalid_mouse_op", 0, 0, None, None, None).is_err());
        assert!(mouse_action("click", -999999, -999999, None, None, None).is_err());
    }
}
