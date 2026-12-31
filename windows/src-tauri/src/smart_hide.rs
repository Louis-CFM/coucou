// Smart hide (Settings → General, Windows only, off by default): tells the
// island whether to fold away because another app is full screen on its
// display (a game, a video, a slide show) or a browser is in front there. The
// island (src/island/smarthide.ts) folds to its invisible wake strip; approvals,
// questions and finished tasks still show.
//
// No polling: one thread, alive only while the switch is on, waits on its
// message queue for Windows' own events (SetWinEventHook, out of context): the
// foreground changed, a window finished moving, was minimised or restored, and
// the front app's own windows changing size (a video going full screen).
// Nothing is injected, no handle is opened on any process.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

// shortcut: a fixed list of the common browsers, make it editable if users ask for others.
const BROWSERS: &[&str] = &["chrome.exe", "msedge.exe", "firefox.exe", "opera.exe", "brave.exe", "vivaldi.exe"];

static ENABLED: AtomicBool = AtomicBool::new(false);
/// What the island was last told: true while it should fold away.
static HIDING: AtomicBool = AtomicBool::new(false);
/// The event thread's id, to wake or stop it (0: no thread).
#[cfg_attr(not(windows), allow(dead_code))]
static THREAD: AtomicU32 = AtomicU32::new(0);
static APP: Mutex<Option<AppHandle>> = Mutex::new(None);

/// Called at launch and on every settings save.
pub fn sync(app: &AppHandle, on: bool) {
    *APP.lock().unwrap() = Some(app.clone());
    ENABLED.store(on, SeqCst);
    #[cfg(windows)]
    win::sync(on);
    #[cfg(not(windows))]
    publish(false);
}

/// Sends the island a change (and only a change) of "fold away now".
fn publish(hide: bool) {
    let hide = hide && ENABLED.load(SeqCst);
    if HIDING.swap(hide, SeqCst) == hide {
        return;
    }
    crate::log::line(if hide { "smart hide: island folds away" } else { "smart hide: island back" });
    if let Some(app) = APP.lock().unwrap().as_ref() {
        let _ = app.emit_to(crate::island::WINDOW_LABEL, "smart-hide", hide);
    }
}

/// The island asks once at launch; changes then come as `smart-hide` events.
#[tauri::command]
pub fn smart_hide_status() -> bool {
    HIDING.load(SeqCst)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn is_browser(exe: &str) -> bool {
    BROWSERS.iter().any(|b| b.eq_ignore_ascii_case(exe))
}

/// The desktop and the taskbars fill the display without being an app.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_shell_class(class: &str) -> bool {
    matches!(class, "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

/// `window` covers all of `display` (left, top, right, bottom).
#[cfg_attr(not(windows), allow(dead_code))]
fn covers(window: [i32; 4], display: [i32; 4]) -> bool {
    window[0] <= display[0] && window[1] <= display[1] && window[2] >= display[2] && window[3] >= display[3]
}

/// The centre of `window` is on `display`.
#[cfg_attr(not(windows), allow(dead_code))]
fn centred_on(window: [i32; 4], display: [i32; 4]) -> bool {
    let (x, y) = ((window[0] + window[2]) / 2, (window[1] + window[3]) / 2);
    (display[0]..display[2]).contains(&x) && (display[1]..display[3]).contains(&y)
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::cell::{Cell, RefCell};
    use tauri::Manager;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetClassNameW, GetForegroundWindow, GetMessageW, GetWindowLongW, GetWindowRect,
        GetWindowThreadProcessId, IsIconic, IsZoomed, PostThreadMessageW, EVENT_OBJECT_LOCATIONCHANGE,
        EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MOVESIZEEND,
        GWL_STYLE, MSG, OBJID_WINDOW, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS, WM_APP, WM_QUIT, WS_CAPTION,
    };

    /// "Look again" (the switch was turned on again).
    const WM_RECHECK: u32 = WM_APP + 41;

    thread_local! {
        /// The front app's process and the hook on its windows' size changes.
        static FRONT: Cell<(u32, HWINEVENTHOOK)> = Cell::new((0, HWINEVENTHOOK::default()));
        /// The last process looked up, and its executable's name.
        static EXE: RefCell<(u32, String)> = RefCell::new((0, String::new()));
    }

    pub fn sync(on: bool) {
        match (on, THREAD.load(SeqCst)) {
            (true, 0) => {
                let _ = std::thread::Builder::new().name("smart-hide".into()).spawn(run);
            }
            (true, t) => unsafe {
                let _ = PostThreadMessageW(t, WM_RECHECK, WPARAM(0), LPARAM(0));
            },
            (false, 0) => publish(false),
            (false, t) => unsafe {
                let _ = PostThreadMessageW(t, WM_QUIT, WPARAM(0), LPARAM(0));
            },
        }
    }

    fn run() {
        unsafe {
            THREAD.store(GetCurrentThreadId(), SeqCst);
            let hooks = [
                (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND),
                (EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MOVESIZEEND),
                (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
            ]
            .map(|(min, max)| {
                SetWinEventHook(min, max, None, Some(on_event), 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS)
            });
            check();
            let mut msg = MSG::default();
            // Out-of-context events arrive through this queue; WM_QUIT ends it.
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                if msg.hwnd.is_invalid() && msg.message == WM_RECHECK {
                    check();
                } else {
                    let _ = DispatchMessageW(&msg);
                }
            }
            let (_, front) = FRONT.with(|f| f.replace((0, HWINEVENTHOOK::default())));
            for hook in hooks.into_iter().chain([front]) {
                if !hook.is_invalid() {
                    let _ = UnhookWinEvent(hook);
                }
            }
            THREAD.store(0, SeqCst);
            publish(false);
        }
        // Switched back on while this thread was ending.
        if ENABLED.load(SeqCst) {
            sync(true);
        }
    }

    unsafe extern "system" fn on_event(
        _hook: HWINEVENTHOOK,
        event: u32,
        hwnd: HWND,
        object: i32,
        _child: i32,
        _thread: u32,
        _time: u32,
    ) {
        // The front app's size changes: only its front window's own counts (not its caret or cursor).
        if event == EVENT_OBJECT_LOCATIONCHANGE && (object != OBJID_WINDOW.0 || hwnd != GetForegroundWindow()) {
            return;
        }
        check();
    }

    /// Looks at the window in front once.
    fn check() {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_invalid() {
                return;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            // Our own windows (the island's chat, Settings) change nothing.
            if pid == 0 || pid == std::process::id() {
                return;
            }
            watch_front(pid);
            let mut rect = RECT::default();
            let Some(display) = island_display() else { return publish(false) };
            if IsIconic(fg).as_bool() || GetWindowRect(fg, &mut rect).is_err() {
                return publish(false);
            }
            let window = [rect.left, rect.top, rect.right, rect.bottom];
            // Only a window on the island's display hides it (several screens).
            publish(centred_on(window, display) && (full_screen(fg, window, display) || is_browser(&exe(pid))));
        }
    }

    unsafe fn full_screen(fg: HWND, window: [i32; 4], display: [i32; 4]) -> bool {
        let mut class = [0u16; 64];
        let n = GetClassNameW(fg, &mut class).max(0) as usize;
        if is_shell_class(&String::from_utf16_lossy(&class[..n])) {
            return false;
        }
        // A maximised window with its title bar is not full screen, even when
        // an auto-hidden taskbar lets it cover the whole display.
        let style = GetWindowLongW(fg, GWL_STYLE) as u32;
        if IsZoomed(fg).as_bool() && style & WS_CAPTION.0 == WS_CAPTION.0 {
            return false;
        }
        covers(window, display)
    }

    /// The island's display, in physical pixels like GetWindowRect (the app is per-monitor DPI aware).
    fn island_display() -> Option<[i32; 4]> {
        let app = APP.lock().unwrap().clone()?;
        let monitor = app.get_webview_window(crate::island::WINDOW_LABEL)?.current_monitor().ok()??;
        let (p, s) = (monitor.position(), monitor.size());
        Some([p.x, p.y, p.x + s.width as i32, p.y + s.height as i32])
    }

    /// Follows the front app's own size changes: one hook, on that process only.
    unsafe fn watch_front(pid: u32) {
        let (watched, hook) = FRONT.with(Cell::get);
        if watched == pid {
            return;
        }
        if !hook.is_invalid() {
            let _ = UnhookWinEvent(hook);
        }
        let hook = SetWinEventHook(
            EVENT_OBJECT_LOCATIONCHANGE,
            EVENT_OBJECT_LOCATIONCHANGE,
            None,
            Some(on_event),
            pid,
            0,
            WINEVENT_OUTOFCONTEXT,
        );
        FRONT.with(|f| f.set((pid, hook)));
    }

    /// The program's name from the process list, looked up once per front app.
    fn exe(pid: u32) -> String {
        EXE.with(|cached| {
            let mut cached = cached.borrow_mut();
            if cached.0 != pid {
                *cached = (pid, crate::platform::process_exe(pid).unwrap_or_default());
            }
            cached.1.clone()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DISPLAY: [i32; 4] = [0, 0, 1920, 1080];

    #[test]
    fn the_common_browsers_count_and_nothing_else() {
        for b in ["chrome.exe", "msedge.exe", "firefox.exe", "opera.exe", "brave.exe", "vivaldi.exe", "Chrome.EXE"] {
            assert!(is_browser(b), "{b}");
        }
        assert!(!is_browser("code.exe"));
        assert!(!is_browser(""));
    }

    #[test]
    fn a_window_covering_the_display_is_full_screen() {
        assert!(covers(DISPLAY, DISPLAY));
        // Borderless games often overhang the display by a few pixels.
        assert!(covers([-8, -8, 1928, 1088], DISPLAY));
        // A maximised window stops at the taskbar.
        assert!(!covers([0, 0, 1920, 1040], DISPLAY));
    }

    #[test]
    fn only_a_window_on_the_island_display_counts() {
        assert!(centred_on([0, 0, 1920, 1040], DISPLAY));
        assert!(!centred_on([1920, 0, 3840, 1080], DISPLAY));
        assert!(!covers([1920, 0, 3840, 1080], DISPLAY));
    }

    #[test]
    fn the_desktop_and_taskbars_are_never_full_screen_apps() {
        for class in ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"] {
            assert!(is_shell_class(class), "{class}");
        }
        assert!(!is_shell_class("Chrome_WidgetWin_1"));
    }
}
