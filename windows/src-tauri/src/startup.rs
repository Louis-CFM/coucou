// Windows & cross-platform startup registration.
//
// Replaces `auto-launch` on Windows because `auto-launch 0.5.0` writes an
// unquoted command line (`D:\Madhan Kumar\Coucou\coucou.exe --autostart`), does
// not distinguish user-disabled `StartupApproved\Run` entries from active ones,
// and loses diagnostics. Here we:
//   - Always double-quote the resolved executable path and pass `--autostart`.
//   - Store per-user registration under `HKCU\...\Run` (zero admin required).
//   - Respect `Explorer\StartupApproved\Run` when the user disabled Coucou in
//     Windows Task Manager / Startup settings instead of silently overwriting it.
//   - Repair stale or unquoted `Run` entries when startup is enabled.

use std::path::{Path, PathBuf};

use tauri::AppHandle;

pub const AUTOSTART_ARG: &str = "--autostart";

/// Strips a Windows `\\?\` extended-path prefix before quoting or storing in the Registry.
pub fn normalize_exe_path(exe: &Path) -> PathBuf {
    let raw = exe.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{stripped}"));
    }
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(stripped);
    }
    exe.to_path_buf()
}

/// Builds a properly quoted Windows Run-key command line, e.g. `"C:\Program Files\Coucou\coucou.exe" --autostart`.
pub fn format_run_command(exe: &Path, arg: &str) -> String {
    let clean = normalize_exe_path(exe);
    let trimmed = arg.trim();
    if trimmed.is_empty() {
        format!("\"{}\"", clean.display())
    } else {
        format!("\"{}\" {trimmed}", clean.display())
    }
}

/// Approval state recorded by Windows Task Manager / Settings under `StartupApproved\Run`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupApproval {
    Absent,
    Enabled,
    DisabledByUser,
}

pub fn interpret_startup_approval(bytes: Option<&[u8]>) -> StartupApproval {
    let Some(data) = bytes else {
        return StartupApproval::Absent;
    };
    let Some(&flag) = data.first() else {
        return StartupApproval::Absent;
    };
    // Windows sets bit 0 (0x01, 0x03, 0x07...) when the user disables the item
    // in Task Manager or Startup Settings; even non-zero values (0x02, 0x06) are enabled.
    if (flag & 1) == 1 || flag == 0 {
        StartupApproval::DisabledByUser
    } else {
        StartupApproval::Enabled
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReconcileAction {
    NoChange,
    RepairRunEntry,
    RespectWindowsDisable,
    RemoveRunEntry,
}

/// Pure decision function for startup reconciliation on launch.
pub fn decide_reconcile(
    settings_autostart: bool,
    existing_run_cmd: Option<&str>,
    expected_run_cmd: &str,
    approval: StartupApproval,
) -> ReconcileAction {
    if !settings_autostart {
        return if existing_run_cmd.is_some() {
            ReconcileAction::RemoveRunEntry
        } else {
            ReconcileAction::NoChange
        };
    }

    if approval == StartupApproval::DisabledByUser && existing_run_cmd.is_some() {
        return ReconcileAction::RespectWindowsDisable;
    }

    match existing_run_cmd {
        Some(cur) if cur == expected_run_cmd => ReconcileAction::NoChange,
        _ => ReconcileAction::RepairRunEntry,
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use ::windows::core::{HSTRING, PCWSTR};
    use ::windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, WIN32_ERROR};
    use ::windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegGetValueW, RegOpenKeyExW, RegSetValueExW,
        HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_BINARY, REG_OPTION_NON_VOLATILE,
        REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_SZ,
    };

    const VALUE_NAME: &str = "Coucou";
    const RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const ENABLED_APPROVAL_BYTES: [u8; 12] = [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

    pub struct RegLocation<'a> {
        pub run_subkey: &'a str,
        pub approved_subkey: &'a str,
        pub value_name: &'a str,
    }

    pub const PROD_LOCATION: RegLocation<'static> = RegLocation {
        run_subkey: RUN_SUBKEY,
        approved_subkey: APPROVED_SUBKEY,
        value_name: VALUE_NAME,
    };

    struct RegKeyGuard(HKEY);
    impl Drop for RegKeyGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }

    fn read_sz(subkey: &str, value_name: &str) -> Result<Option<String>, String> {
        let sub_w = HSTRING::from(subkey);
        let val_w = HSTRING::from(value_name);
        let mut hkey = HKEY::default();
        let err = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(sub_w.as_ptr()),
                Some(0),
                KEY_QUERY_VALUE,
                &mut hkey,
            )
        };
        if err == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if err.0 != 0 {
            return Err(format!("RegOpenKeyExW({subkey}) failed: {}", err.0));
        }
        let _guard = RegKeyGuard(hkey);

        let mut bytes_len: u32 = 0;
        let query_err = unsafe {
            RegGetValueW(
                hkey,
                None,
                PCWSTR(val_w.as_ptr()),
                RRF_RT_REG_SZ,
                None,
                None,
                Some(&mut bytes_len),
            )
        };
        if query_err == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if query_err.0 != 0 {
            return Err(format!("RegGetValueW({subkey}\\{value_name}) size failed: {}", query_err.0));
        }
        let mut buf = vec![0u16; (bytes_len as usize / 2).max(1)];
        let read_err = unsafe {
            RegGetValueW(
                hkey,
                None,
                PCWSTR(val_w.as_ptr()),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut bytes_len),
            )
        };
        if read_err == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if read_err.0 != 0 {
            return Err(format!("RegGetValueW({subkey}\\{value_name}) read failed: {}", read_err.0));
        }
        let words = (bytes_len as usize / 2).min(buf.len());
        let s = String::from_utf16_lossy(&buf[..words]).trim_end_matches('\0').to_string();
        Ok(Some(s))
    }

    fn read_binary(subkey: &str, value_name: &str) -> Option<Vec<u8>> {
        let sub_w = HSTRING::from(subkey);
        let val_w = HSTRING::from(value_name);
        let mut hkey = HKEY::default();
        let err = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(sub_w.as_ptr()),
                Some(0),
                KEY_QUERY_VALUE,
                &mut hkey,
            )
        };
        if err.0 != 0 {
            return None;
        }
        let _guard = RegKeyGuard(hkey);
        let mut buf = [0u8; 32];
        let mut len = buf.len() as u32;
        let r = unsafe {
            RegGetValueW(
                hkey,
                None,
                PCWSTR(val_w.as_ptr()),
                RRF_RT_REG_BINARY,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut len),
            )
        };
        if r.0 != 0 {
            return None;
        }
        Some(buf[..(len as usize).min(buf.len())].to_vec())
    }

    fn create_and_set_sz(subkey: &str, value_name: &str, value: &str) -> Result<(), String> {
        let sub_w = HSTRING::from(subkey);
        let val_w = HSTRING::from(value_name);
        let mut hkey = HKEY::default();
        let err = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(sub_w.as_ptr()),
                Some(0),
                None,
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut hkey,
                None,
            )
        };
        if err.0 != 0 {
            return Err(format!("RegCreateKeyExW({subkey}) failed: {}", err.0));
        }
        let _guard = RegKeyGuard(hkey);

        let wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes = unsafe {
            std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2)
        };
        let set_err = unsafe {
            RegSetValueExW(hkey, PCWSTR(val_w.as_ptr()), Some(0), REG_SZ, Some(bytes))
        };
        check_win32(set_err, &format!("RegSetValueExW({subkey}\\{value_name})"))
    }

    fn create_and_set_binary(subkey: &str, value_name: &str, data: &[u8]) -> Result<(), String> {
        let sub_w = HSTRING::from(subkey);
        let val_w = HSTRING::from(value_name);
        let mut hkey = HKEY::default();
        let err = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(sub_w.as_ptr()),
                Some(0),
                None,
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut hkey,
                None,
            )
        };
        if err.0 != 0 {
            return Err(format!("RegCreateKeyExW({subkey}) failed: {}", err.0));
        }
        let _guard = RegKeyGuard(hkey);
        let set_err = unsafe {
            RegSetValueExW(hkey, PCWSTR(val_w.as_ptr()), Some(0), REG_BINARY, Some(data))
        };
        check_win32(set_err, &format!("RegSetValueExW({subkey}\\{value_name})"))
    }

    fn delete_value(subkey: &str, value_name: &str) -> Result<(), String> {
        let sub_w = HSTRING::from(subkey);
        let val_w = HSTRING::from(value_name);
        let mut hkey = HKEY::default();
        let err = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(sub_w.as_ptr()),
                Some(0),
                KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if err == ERROR_FILE_NOT_FOUND {
            return Ok(());
        }
        if err.0 != 0 {
            return Err(format!("RegOpenKeyExW({subkey}) failed: {}", err.0));
        }
        let _guard = RegKeyGuard(hkey);
        let del_err = unsafe { RegDeleteValueW(hkey, PCWSTR(val_w.as_ptr())) };
        if del_err == ERROR_FILE_NOT_FOUND {
            return Ok(());
        }
        check_win32(del_err, &format!("RegDeleteValueW({subkey}\\{value_name})"))
    }

    fn check_win32(err: WIN32_ERROR, op: &str) -> Result<(), String> {
        if err.0 == 0 {
            Ok(())
        } else {
            Err(format!("{op} failed with Win32 error {}", err.0))
        }
    }

    pub fn apply_at(loc: &RegLocation<'_>, exe: &Path, enabled: bool) -> Result<String, String> {
        if enabled {
            let cmd = format_run_command(exe, AUTOSTART_ARG);
            create_and_set_sz(loc.run_subkey, loc.value_name, &cmd)?;
            create_and_set_binary(loc.approved_subkey, loc.value_name, &ENABLED_APPROVAL_BYTES)?;
            Ok(cmd)
        } else {
            delete_value(loc.run_subkey, loc.value_name)?;
            delete_value(loc.approved_subkey, loc.value_name)?;
            Ok(String::new())
        }
    }

    pub fn reconcile_at(
        loc: &RegLocation<'_>,
        exe: &Path,
        settings_autostart: bool,
    ) -> Result<Option<bool>, String> {
        let expected = format_run_command(exe, AUTOSTART_ARG);
        let current = read_sz(loc.run_subkey, loc.value_name)?;
        let approval_raw = read_binary(loc.approved_subkey, loc.value_name);
        let approval = interpret_startup_approval(approval_raw.as_deref());

        match decide_reconcile(settings_autostart, current.as_deref(), &expected, approval) {
            ReconcileAction::NoChange => Ok(None),
            ReconcileAction::RepairRunEntry => {
                let prev = current.unwrap_or_else(|| "<missing>".into());
                create_and_set_sz(loc.run_subkey, loc.value_name, &expected)?;
                crate::log::line(format!(
                    "[startup] repaired HKCU Run\\Coucou: {prev} -> {expected}"
                ));
                Ok(None)
            }
            ReconcileAction::RespectWindowsDisable => {
                crate::log::line(
                    "[startup] disabled in Windows Task Manager / Startup settings; respecting OS state",
                );
                Ok(Some(false))
            }
            ReconcileAction::RemoveRunEntry => {
                delete_value(loc.run_subkey, loc.value_name)?;
                delete_value(loc.approved_subkey, loc.value_name)?;
                crate::log::line("[startup] removed stale HKCU Run\\Coucou (startup disabled in settings)");
                Ok(None)
            }
        }
    }

    pub fn set_enabled(_app: &AppHandle, enabled: bool) -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| format!("current_exe failed: {e}"))?;
        let cmd = apply_at(&PROD_LOCATION, &exe, enabled)?;
        if enabled {
            crate::log::line(format!("[startup] enabled HKCU Run\\Coucou = {cmd}"));
        } else {
            crate::log::line("[startup] disabled HKCU Run\\Coucou");
        }
        Ok(())
    }

    pub fn sync_at_launch(_app: &AppHandle, settings_autostart: bool) -> Option<bool> {
        let exe = match std::env::current_exe() {
            Ok(p) => p,
            Err(err) => {
                crate::log::line(format!("[startup] cannot resolve current_exe for reconciliation: {err}"));
                return None;
            }
        };
        match reconcile_at(&PROD_LOCATION, &exe, settings_autostart) {
            Ok(new_state) => new_state,
            Err(err) => {
                crate::log::line(format!("[startup] startup reconciliation failed: {err}"));
                None
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    use tauri_plugin_autostart::ManagerExt;

    pub fn set_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
        let manager = app.autolaunch();
        let res = if enabled { manager.enable() } else { manager.disable() };
        res.map_err(|e| e.to_string()).inspect(|_| {
            crate::log::line(format!("[startup] autostart {}", if enabled { "enabled" } else { "disabled" }));
        })
    }

    pub fn sync_at_launch(app: &AppHandle, settings_autostart: bool) -> Option<bool> {
        if settings_autostart {
            if let Err(err) = app.autolaunch().enable() {
                crate::log::line(format!("[startup] autostart enable failed: {err}"));
            }
        }
        None
    }
}

pub fn set_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    imp::set_enabled(app, enabled)
}

/// Reconciles OS startup registration at launch without overwriting Task Manager disables.
/// Returns `Some(false)` when Windows Startup settings explicitly disabled startup so
/// `Settings.autostart` can stay accurate.
pub fn sync_at_launch(app: &AppHandle, settings_autostart: bool) -> Option<bool> {
    imp::sync_at_launch(app, settings_autostart)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_paths_with_spaces_and_strips_extended_prefix() {
        let p = Path::new(r"\\?\D:\Madhan Kumar\Coucou\coucou.exe");
        assert_eq!(
            format_run_command(p, AUTOSTART_ARG),
            r#""D:\Madhan Kumar\Coucou\coucou.exe" --autostart"#
        );

        let pf = Path::new(r"C:\Program Files\Coucou\coucou.exe");
        assert_eq!(
            format_run_command(pf, AUTOSTART_ARG),
            r#""C:\Program Files\Coucou\coucou.exe" --autostart"#
        );
    }

    #[test]
    fn startup_approval_flags_match_windows_conventions() {
        assert_eq!(interpret_startup_approval(None), StartupApproval::Absent);
        assert_eq!(interpret_startup_approval(Some(&[2, 0, 0, 0])), StartupApproval::Enabled);
        assert_eq!(interpret_startup_approval(Some(&[6, 0, 0, 0])), StartupApproval::Enabled);
        assert_eq!(interpret_startup_approval(Some(&[3, 0, 0, 0])), StartupApproval::DisabledByUser);
        assert_eq!(interpret_startup_approval(Some(&[1, 0, 0, 0])), StartupApproval::DisabledByUser);
    }

    #[test]
    fn reconcile_repairs_unquoted_entry_and_respects_task_manager_disable() {
        let expected = r#""D:\Madhan Kumar\Coucou\coucou.exe" --autostart"#;
        // Legacy unquoted entry gets repaired when Windows didn't disable it.
        assert_eq!(
            decide_reconcile(
                true,
                Some(r"D:\Madhan Kumar\Coucou\coucou.exe --autostart"),
                expected,
                StartupApproval::Enabled,
            ),
            ReconcileAction::RepairRunEntry
        );
        // Task Manager disabled entry is preserved rather than forcefully re-enabled.
        assert_eq!(
            decide_reconcile(true, Some(expected), expected, StartupApproval::DisabledByUser),
            ReconcileAction::RespectWindowsDisable
        );
        // Stale entry when settings.autostart == false is cleaned up.
        assert_eq!(
            decide_reconcile(false, Some(expected), expected, StartupApproval::Absent),
            ReconcileAction::RemoveRunEntry
        );
        // Clean matching state requires no write.
        assert_eq!(
            decide_reconcile(true, Some(expected), expected, StartupApproval::Enabled),
            ReconcileAction::NoChange
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_registry_roundtrip_under_isolated_test_key() {
        use ::windows::core::{HSTRING, PCWSTR};
        use ::windows::Win32::System::Registry::{RegDeleteTreeW, HKEY_CURRENT_USER};

        let id = format!("coucou-test-{}", std::process::id());
        let root = format!(r"Software\CoucouTestStartup\{id}");
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let w = HSTRING::from(self.0.as_str());
                unsafe {
                    let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(w.as_ptr()));
                }
            }
        }
        let _cleanup = Cleanup(root.clone());
        let run_sub = format!(r"{root}\Run");
        let app_sub = format!(r"{root}\Approved");
        let loc = imp::RegLocation {
            run_subkey: &run_sub,
            approved_subkey: &app_sub,
            value_name: "Coucou",
        };
        let exe = Path::new(r"C:\Users\Alex Smith\AppData\Local\Coucou\coucou.exe");

        let written = imp::apply_at(&loc, exe, true).unwrap();
        assert_eq!(written, r#""C:\Users\Alex Smith\AppData\Local\Coucou\coucou.exe" --autostart"#);
        assert_eq!(imp::reconcile_at(&loc, exe, true).unwrap(), None);

        // Moving exe (update/reinstall) repairs path on next launch.
        let moved = Path::new(r"C:\Program Files\Coucou\coucou.exe");
        assert_eq!(imp::reconcile_at(&loc, moved, true).unwrap(), None);

        // Disabling removes values cleanly (idempotent).
        imp::apply_at(&loc, moved, false).unwrap();
        imp::apply_at(&loc, moved, false).unwrap();
    }
}
