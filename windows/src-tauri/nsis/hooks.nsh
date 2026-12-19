; Uninstall hooks for the NSIS installer, and the "launch at sign-in" choice.
;
; The app stages coucou-hook.exe into %LOCALAPPDATA%\Coucou\bin at launch, so the
; installer never recorded it and the default uninstaller leaves it behind. The
; inbox and the log live in the same place and are ours too.
;
; Claude Code's own settings.json is deliberately NOT touched here: it belongs to
; the user, it may contain hooks from other tools, and rewriting somebody's
; config from an uninstaller with no diff and no consent is exactly what the rest
; of this app goes out of its way not to do. A relay that is gone exits 0 without
; printing anything, so a leftover entry costs nothing beyond a dead path.
;
; Sign-in startup is the Run key tauri-plugin-autostart uses (the product name)
; plus a one-shot marker the app reads on its next launch so Settings shows the
; same choice. The command is quoted. These macros are inserted after
; MAINBINARYNAME and PRODUCTNAME are defined.

!define COUCOU_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define COUCOU_STARTUP_APPROVED_KEY "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"

!macro COUCOU_WRITE_AUTOSTART_MARKER VALUE
  CreateDirectory "$APPDATA\Coucou"
  ClearErrors
  FileOpen $0 "$APPDATA\Coucou\autostart.requested" w
  ${IfNot} ${Errors}
    FileWrite $0 "${VALUE}"
    FileClose $0
  ${EndIf}
!macroend

!macro COUCOU_ENABLE_AUTOSTART
  !insertmacro COUCOU_WRITE_AUTOSTART_MARKER "1"
  WriteRegStr HKCU "${COUCOU_RUN_KEY}" "${PRODUCTNAME}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --autostart"
  ; 0x02 then zeros: Task Manager shows the login item as enabled.
  WriteRegBin HKCU "${COUCOU_STARTUP_APPROVED_KEY}" "${PRODUCTNAME}" 020000000000000000000000
!macroend

!macro COUCOU_DISABLE_AUTOSTART
  !insertmacro COUCOU_WRITE_AUTOSTART_MARKER "0"
  DeleteRegValue HKCU "${COUCOU_RUN_KEY}" "${PRODUCTNAME}"
  DeleteRegValue HKCU "${COUCOU_STARTUP_APPROVED_KEY}" "${PRODUCTNAME}"
!macroend

!macro COUCOU_SHOW_AUTOSTART
  ${NSD_CreateCheckbox} 120u 130u 195u 12u "$(launchAtStartup)"
  Pop $AutostartCheckbox
  SendMessage $AutostartCheckbox ${BM_SETCHECK} ${BST_CHECKED} 0
  SetCtlColors $AutostartCheckbox "" "${MUI_BGCOLOR}"
  System::Call 'UXTHEME::SetWindowTheme(p$AutostartCheckbox,w" ",w" ")'
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $0
  SendMessage $AutostartCheckbox ${WM_SETFONT} $0 1
!macroend

!macro COUCOU_LEAVE_AUTOSTART
  SendMessage $AutostartCheckbox ${BM_GETCHECK} 0 0 $0
  ${If} $0 = ${BST_CHECKED}
    !insertmacro COUCOU_ENABLE_AUTOSTART
  ${Else}
    !insertmacro COUCOU_DISABLE_AUTOSTART
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; The finish page carries the checkbox. /S and /P skip that page, and an
  ; update must not change the choice already made. /AUTOSTART and
  ; /NOAUTOSTART are the silent equivalents.
  ${If} $UpdateMode = 1
    Goto coucou_autostart_done
  ${EndIf}
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/NOAUTOSTART" $0
    ${IfNot} ${Errors}
      !insertmacro COUCOU_DISABLE_AUTOSTART
      Goto coucou_autostart_done
    ${EndIf}
    ${GetOptions} $CMDLINE "/AUTOSTART" $0
    ${IfNot} ${Errors}
      !insertmacro COUCOU_ENABLE_AUTOSTART
    ${EndIf}
  ${EndIf}
  coucou_autostart_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  RMDir /r "$LOCALAPPDATA\Coucou\bin"
  RMDir /r "$LOCALAPPDATA\Coucou\inbox"
  Delete "$LOCALAPPDATA\Coucou\coucou.log"
  DeleteRegValue HKCU "${COUCOU_RUN_KEY}" "${PRODUCTNAME}"
  DeleteRegValue HKCU "${COUCOU_STARTUP_APPROVED_KEY}" "${PRODUCTNAME}"
  Delete "$APPDATA\Coucou\autostart.requested"
!macroend
