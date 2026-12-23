; AniBlox's own uninstaller window: Windows' "Apps" list starts `AniBlox.exe --uninstall`,
; which shows the window and runs uninstall.exe silently behind it.
; The ordinary uninstaller stays as QuietUninstallString (for tools that remove apps silently).
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --uninstall"
  WriteRegStr SHCTX "${UNINSTKEY}" "QuietUninstallString" "$\"$INSTDIR\uninstall.exe$\" /S"
!macroend

; uninstall.exe opened by hand (from AniBlox's folder) shows AniBlox's window too, instead of
; the grey wizard. Silent runs (/S, from AniBlox's window) never reach this: it runs only when
; the wizard is about to appear. Passive (/P) and update (/UPDATE) runs, and /WIZARD (AniBlox's
; own fallback when its window can't start), keep the ordinary uninstaller.
!include LogicLib.nsh
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.AniBloxWindow
Function un.AniBloxWindow
  ${GetOptions} $CMDLINE "/P" $0
  ${IfNot} ${Errors}
    Return
  ${EndIf}
  ${GetOptions} $CMDLINE "/UPDATE" $0
  ${IfNot} ${Errors}
    Return
  ${EndIf}
  ${GetOptions} $CMDLINE "/WIZARD" $0
  ${IfNot} ${Errors}
    Return
  ${EndIf}
  ; the name is spelled out: this file is read before the installer defines MAINBINARYNAME
  ${If} ${FileExists} "$INSTDIR\AniBlox.exe"
    Exec '"$INSTDIR\AniBlox.exe" --uninstall'
    Quit
  ${EndIf}
FunctionEnd
