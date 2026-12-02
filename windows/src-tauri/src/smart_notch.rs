// Smart Notch Monitor (#smart-notch):
// Full on the desktop; tucked away over maximized apps.
// Detects whether the active foreground window on the active display is maximized, fullscreen, or desktop.
// Emits "smart-notch-state" to the webview:
// { isMaximized: bool, isDesktop: bool, app: Option<String> }

use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SmartNotchState {
    pub is_maximized: bool,
    pub is_desktop: bool,
    pub app: Option<String>,
}

#[cfg(windows)]
fn is_window_cloaked(hwnd: ::windows::Win32::Foundation::HWND) -> bool {
    use ::windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    let mut cloaked: u32 = 0;
    unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
        .is_ok()
            && cloaked != 0
    }
}

#[cfg(windows)]
pub fn detect_window_state() -> SmartNotchState {
    use ::windows::Win32::Foundation::RECT;
    use ::windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use ::windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetDesktopWindow, GetForegroundWindow, GetShellWindow, GetWindow,
        GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        IsZoomed, GWL_EXSTYLE, GW_HWNDNEXT, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
    };

    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return SmartNotchState {
            is_maximized: false,
            is_desktop: true,
            app: None,
        };
    }

    // If Coucou itself (island/settings/hub) is foreground, or a transparent/tool overlay
    // is foreground, inspect the first real, non-cloaked, non-minimized window beneath it.
    let my_pid = std::process::id();
    let is_skippable_overlay = |candidate: ::windows::Win32::Foundation::HWND| -> bool {
        let mut cpid = 0u32;
        unsafe {
            GetWindowThreadProcessId(candidate, Some(&mut cpid));
            if cpid == my_pid {
                return true;
            }
            if !IsWindowVisible(candidate).as_bool() || IsIconic(candidate).as_bool() {
                return true;
            }
            if is_window_cloaked(candidate) {
                return true;
            }
            let ex = GetWindowLongPtrW(candidate, GWL_EXSTYLE);
            let transparent_overlay = (ex & WS_EX_TRANSPARENT.0 as isize) != 0;
            let tool_window = (ex & WS_EX_TOOLWINDOW.0 as isize) != 0;
            transparent_overlay || tool_window
        }
    };

    let mut target_hwnd = hwnd;
    if is_skippable_overlay(hwnd) {
        let mut curr_res = unsafe { GetWindow(hwnd, GW_HWNDNEXT) };
        let mut found = false;
        while let Ok(curr) = curr_res {
            if curr.0.is_null() {
                break;
            }
            let shell_hwnd = unsafe { GetShellWindow() };
            let mut class_buf = [0u16; 64];
            let class_len = unsafe { GetClassNameW(curr, &mut class_buf) } as usize;
            let cls = String::from_utf16_lossy(&class_buf[..class_len]);
            let is_desktop_host =
                curr == shell_hwnd || cls == "Progman" || cls == "WorkerW";

            if is_desktop_host {
                target_hwnd = curr;
                found = true;
                break;
            }
            if !is_skippable_overlay(curr) {
                let mut rect = RECT::default();
                if unsafe { GetWindowRect(curr, &mut rect).is_ok() } {
                    let w = rect.right - rect.left;
                    let h = rect.bottom - rect.top;
                    if w > 100 && h > 100 {
                        target_hwnd = curr;
                        found = true;
                        break;
                    }
                }
            }
            curr_res = unsafe { GetWindow(curr, GW_HWNDNEXT) };
        }
        if !found {
            return SmartNotchState {
                is_maximized: false,
                is_desktop: true,
                app: Some("desktop".into()),
            };
        }
    }

    let shell_hwnd = unsafe { GetShellWindow() };
    let desktop_hwnd = unsafe { GetDesktopWindow() };
    if target_hwnd == shell_hwnd || target_hwnd == desktop_hwnd {
        return SmartNotchState {
            is_maximized: false,
            is_desktop: true,
            app: Some("desktop".into()),
        };
    }

    let mut class_buf = [0u16; 256];
    let class_len = unsafe { GetClassNameW(target_hwnd, &mut class_buf) } as usize;
    let class_name = String::from_utf16_lossy(&class_buf[..class_len]);
    if class_name == "Progman" || class_name == "WorkerW" {
        return SmartNotchState {
            is_maximized: false,
            is_desktop: true,
            app: Some("desktop".into()),
        };
    }

    // Minimized or cloaked target cannot cover the desktop as maximized.
    if unsafe { IsIconic(target_hwnd).as_bool() } || is_window_cloaked(target_hwnd) {
        return SmartNotchState {
            is_maximized: false,
            is_desktop: false,
            app: None,
        };
    }

    let is_zoomed = unsafe { IsZoomed(target_hwnd).as_bool() };
    let mut is_fullscreen = false;

    let mut rect = RECT::default();
    if unsafe { GetWindowRect(target_hwnd, &mut rect).is_ok() } {
        let hmon = unsafe { MonitorFromWindow(target_hwnd, MONITOR_DEFAULTTONEAREST) };
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if unsafe { GetMonitorInfoW(hmon, &mut mi).as_bool() } {
            let mon_w = mi.rcMonitor.right - mi.rcMonitor.left;
            let mon_h = mi.rcMonitor.bottom - mi.rcMonitor.top;
            let win_w = rect.right - rect.left;
            let win_h = rect.bottom - rect.top;
            if win_w >= mon_w
                && win_h >= (mon_h - 2)
                && rect.left <= mi.rcMonitor.left
                && rect.top <= mi.rcMonitor.top
            {
                is_fullscreen = true;
            }
        }
    }

    SmartNotchState {
        is_maximized: is_zoomed || is_fullscreen,
        is_desktop: false,
        app: crate::flow::os::foreground_app().map(|(id, _)| id),
    }
}

#[cfg(not(windows))]
pub fn detect_window_state() -> SmartNotchState {
    SmartNotchState {
        is_maximized: false,
        is_desktop: true,
        app: None,
    }
}

#[tauri::command]
pub fn get_foreground_window_state() -> SmartNotchState {
    detect_window_state()
}

pub fn start(app: &AppHandle) {
    let handle = app.clone();
    std::thread::Builder::new()
        .name("coucou-smart-notch".into())
        .spawn(move || {
            run_smart_notch_loop(handle);
        })
        .ok();
}

fn run_smart_notch_loop(app: AppHandle) {
    // Brief sleep to allow WebView2 to complete boot and register its onEvent listeners
    std::thread::sleep(Duration::from_millis(500));
    let mut last_state = detect_window_state();
    let _ = app.emit("smart-notch-state", &last_state);

    loop {
        std::thread::sleep(Duration::from_millis(250));
        let current = detect_window_state();
        if current != last_state {
            last_state = current.clone();
            let _ = app.emit("smart-notch-state", &current);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smart_notch_state_serializes_expected_camel_case_fields() {
        let st = SmartNotchState {
            is_maximized: true,
            is_desktop: false,
            app: Some("chrome".into()),
        };
        let v = serde_json::to_value(&st).unwrap();
        assert_eq!(v["isMaximized"], true);
        assert_eq!(v["isDesktop"], false);
        assert_eq!(v["app"], "chrome");
    }

    #[test]
    fn detect_window_state_returns_consistent_booleans() {
        let st = detect_window_state();
        assert!(!(st.is_maximized && st.is_desktop), "desktop cannot simultaneously be maximized");
    }
}
