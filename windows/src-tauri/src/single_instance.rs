// Windows race-free single-instance coordination.
//
// `tauri-plugin-single-instance` calls `CreateMutexW` and then `FindWindowW`
// once without waiting; if a second instance starts while the first is still
// spinning up its window / WebView2, `FindWindowW` returns NULL and a duplicate
// process launches anyway, colliding on `EBWebView` and named pipes.
//
// Here, the primary instance creates its hidden Win32 `WM_COPYDATA` window
// *immediately* after winning the mutex (before Tauri/WebView2 initializes),
// queues any incoming launch commands until `attach(&handle)` runs, and secondary
// launches poll briefly for that window and send their args with timeout.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Activation {
    Shortcut(String),
    DuplicateAutostart,
    ManualShowHub,
}

/// Decides what the primary instance should do with args forwarded from a secondary launch.
pub fn classify_activation(
    argv: &[String],
    autostart_arg: &str,
    shortcut_action: Option<&'static str>,
) -> Activation {
    if let Some(action) = shortcut_action {
        return Activation::Shortcut(action.to_string());
    }
    if argv.iter().any(|a| a == autostart_arg) {
        return Activation::DuplicateAutostart;
    }
    Activation::ManualShowHub
}

pub fn encode_argv(argv: &[String]) -> Vec<u8> {
    argv.join("\n").into_bytes()
}

pub fn decode_argv(bytes: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(bytes);
    if text.is_empty() {
        return Vec::new();
    }
    text.split('\n').map(str::to_string).collect()
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::sync::{Mutex, OnceLock};
    use tauri::AppHandle;
    use ::windows::core::{w, HSTRING, PCWSTR};
    use ::windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, HWND, LPARAM, LRESULT,
        WAIT_ABANDONED, WAIT_OBJECT_0, WPARAM,
    };
    use ::windows::Win32::System::DataExchange::COPYDATASTRUCT;
    use ::windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use ::windows::Win32::System::Threading::{CreateMutexW, WaitForSingleObject};
    use ::windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, CreateWindowExW, DefWindowProcW, DispatchMessageW, FindWindowW,
        GetMessageW, GetWindowThreadProcessId, PostQuitMessage, RegisterClassW,
        SendMessageTimeoutW, TranslateMessage, MSG, SMTO_ABORTIFHUNG, SMTO_BLOCK, WM_COPYDATA,
        WM_DESTROY, WNDCLASSW, WS_OVERLAPPEDWINDOW,
    };

    const MUTEX_NAME: &str = r"Local\fr.louisraille.coucou.singleinstance";
    const IPC_CLASS: PCWSTR = w!("fr.louisraille.coucou-siw-cls");
    const IPC_TITLE: PCWSTR = w!("fr.louisraille.coucou-siw-win");
    const COPYDATA_MAGIC: usize = 0x434F_5543; // "COUC"

    struct SendHandle(HANDLE);
    unsafe impl Send for SendHandle {}
    unsafe impl Sync for SendHandle {}

    static MUTEX_HOLD: OnceLock<SendHandle> = OnceLock::new();
    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static PENDING_QUEUED: Mutex<Vec<Vec<String>>> = Mutex::new(Vec::new());

    pub struct Guard;

    impl Drop for Guard {
        fn drop(&mut self) {
            if let Some(h) = MUTEX_HOLD.get() {
                unsafe {
                    let _ = CloseHandle(h.0);
                }
            }
        }
    }

    pub fn acquire_or_forward() -> Option<Guard> {
        let name = HSTRING::from(MUTEX_NAME);
        let handle = unsafe { CreateMutexW(None, true, PCWSTR(name.as_ptr())) };
        let Ok(handle) = handle else {
            let err = unsafe { GetLastError() };
            crate::log::line(format!("[single-instance] CreateMutexW failed: {err:?}; proceeding"));
            spawn_ipc_listener();
            return Some(Guard);
        };
        let last = unsafe { GetLastError() };
        if last != ERROR_ALREADY_EXISTS {
            let _ = MUTEX_HOLD.set(SendHandle(handle));
            spawn_ipc_listener();
            return Some(Guard);
        }

        // Another instance holds the mutex. Wait briefly for its IPC window so
        // rapid double-clicks or dual login triggers never race past FindWindowW.
        let args: Vec<String> = std::env::args().collect();
        for _ in 0..100 {
            let hwnd = unsafe { FindWindowW(IPC_CLASS, IPC_TITLE) }.unwrap_or(HWND::default());
            if !hwnd.0.is_null() {
                if forward_args(hwnd, &args) {
                    crate::log::line("[single-instance] forwarded launch to active primary instance");
                    unsafe {
                        let _ = CloseHandle(handle);
                    }
                    return None;
                }
            }

            // If the previous holder died before creating its window, take ownership cleanly.
            let wait_res = unsafe { WaitForSingleObject(handle, 0) };
            if wait_res == WAIT_OBJECT_0 || wait_res == WAIT_ABANDONED {
                crate::log::line("[single-instance] recovered stale/exiting lock; taking primary ownership");
                let _ = MUTEX_HOLD.set(SendHandle(handle));
                spawn_ipc_listener();
                return Some(Guard);
            }

            std::thread::sleep(std::time::Duration::from_millis(50));
        }

        crate::log::line(
            "[single-instance] another Coucou instance is active but did not expose IPC within 5s; exiting secondary process",
        );
        unsafe {
            let _ = CloseHandle(handle);
        }
        None
    }

    fn forward_args(hwnd: HWND, args: &[String]) -> bool {
        let mut pid: u32 = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid != 0 {
                let _ = AllowSetForegroundWindow(pid);
            }
        }
        let mut payload = encode_argv(args);
        let cds = COPYDATASTRUCT {
            dwData: COPYDATA_MAGIC,
            cbData: payload.len() as u32,
            lpData: payload.as_mut_ptr().cast(),
        };
        let mut result: usize = 0;
        let ok = unsafe {
            SendMessageTimeoutW(
                hwnd,
                WM_COPYDATA,
                WPARAM(0),
                LPARAM(&cds as *const COPYDATASTRUCT as isize),
                SMTO_ABORTIFHUNG | SMTO_BLOCK,
                3000,
                Some(&mut result),
            )
        };
        ok.0 != 0
    }

    fn spawn_ipc_listener() {
        let _ = std::thread::Builder::new()
            .name("coucou-single-instance".into())
            .spawn(|| unsafe {
                let hinst = GetModuleHandleW(None).unwrap_or_default();
                let wc = WNDCLASSW {
                    lpfnWndProc: Some(ipc_wnd_proc),
                    hInstance: hinst.into(),
                    lpszClassName: IPC_CLASS,
                    ..Default::default()
                };
                let _ = RegisterClassW(&wc);
                let hwnd = CreateWindowExW(
                    Default::default(),
                    IPC_CLASS,
                    IPC_TITLE,
                    WS_OVERLAPPEDWINDOW,
                    0,
                    0,
                    0,
                    0,
                    None,
                    None,
                    Some(hinst.into()),
                    None,
                );
                if hwnd.is_err() {
                    crate::log::line("[single-instance] failed to create IPC listener window");
                    return;
                }
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            });
    }

    unsafe extern "system" fn ipc_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_COPYDATA {
            let cds = &*(lparam.0 as *const COPYDATASTRUCT);
            if cds.dwData == COPYDATA_MAGIC && !cds.lpData.is_null() && cds.cbData <= 64 * 1024 {
                let slice = std::slice::from_raw_parts(cds.lpData as *const u8, cds.cbData as usize);
                let argv = decode_argv(slice);
                handle_incoming(argv);
            }
            return LRESULT(1);
        }
        if msg == WM_DESTROY {
            PostQuitMessage(0);
            return LRESULT(0);
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    fn handle_incoming(argv: Vec<String>) {
        if let Some(app) = APP_HANDLE.get() {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || dispatch_on_main(&handle, &argv));
        } else {
            let mut q = PENDING_QUEUED.lock().unwrap_or_else(|e| e.into_inner());
            if q.len() < 16 {
                q.push(argv);
            }
        }
    }

    fn dispatch_on_main(app: &AppHandle, argv: &[String]) {
        let shortcut = crate::shortcuts::from_args(argv);
        match classify_activation(argv, crate::AUTOSTART_ARG, shortcut) {
            Activation::Shortcut(action) => {
                crate::shortcuts::dispatch(app, &action);
            }
            Activation::DuplicateAutostart => {
                crate::log::line("[single-instance] ignored duplicate --autostart activation");
            }
            Activation::ManualShowHub => {
                crate::show_hub(app, None);
            }
        }
    }

    pub fn attach(app: &AppHandle) {
        let _ = APP_HANDLE.set(app.clone());
        let queued: Vec<Vec<String>> = {
            let mut q = PENDING_QUEUED.lock().unwrap_or_else(|e| e.into_inner());
            std::mem::take(&mut *q)
        };
        for argv in queued {
            dispatch_on_main(app, &argv);
        }
    }
}

#[cfg(windows)]
pub use imp::{acquire_or_forward, attach};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argv_roundtrip_handles_empty_and_paths_with_spaces() {
        let args = vec![
            r"D:\Apps Space\Coucou\coucou.exe".into(),
            "--autostart".into(),
        ];
        assert_eq!(decode_argv(&encode_argv(&args)), args);
        assert!(decode_argv(&[]).is_empty());
    }

    #[test]
    fn duplicate_autostart_does_not_open_hub() {
        assert_eq!(
            classify_activation(&["coucou.exe".into(), "--autostart".into()], "--autostart", None),
            Activation::DuplicateAutostart
        );
        assert_eq!(
            classify_activation(&["coucou.exe".into()], "--autostart", None),
            Activation::ManualShowHub
        );
        assert_eq!(
            classify_activation(
                &["coucou.exe".into(), "--shortcut".into(), "open".into()],
                "--autostart",
                Some("open"),
            ),
            Activation::Shortcut("open".into())
        );
    }

    #[cfg(windows)]
    #[test]
    fn primary_mutex_is_actually_owned_until_released() {
        use ::windows::core::{HSTRING, PCWSTR};
        use ::windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, WAIT_TIMEOUT};
        use ::windows::Win32::System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject};

        let name = HSTRING::from(format!(r"Local\coucou.si.test.{}", std::process::id()));
        let h1 = unsafe { CreateMutexW(None, true, PCWSTR(name.as_ptr())) }.expect("primary mutex");
        assert_ne!(unsafe { GetLastError() }, ERROR_ALREADY_EXISTS);

        let wait_result = std::thread::spawn(move || {
            let h2 = unsafe { CreateMutexW(None, true, PCWSTR(name.as_ptr())) }.expect("secondary handle");
            let existed = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
            let wait = unsafe { WaitForSingleObject(h2, 0) };
            unsafe {
                let _ = CloseHandle(h2);
            }
            (existed, wait)
        })
        .join()
        .expect("thread");

        assert!(wait_result.0, "secondary handle must see ERROR_ALREADY_EXISTS");
        assert_eq!(
            wait_result.1, WAIT_TIMEOUT,
            "secondary thread must NOT recover mutex while primary thread still owns it"
        );
        unsafe {
            let _ = ReleaseMutex(h1);
            let _ = CloseHandle(h1);
        }
    }
}
