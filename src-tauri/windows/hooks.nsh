; AniBlox's own uninstaller window: Windows' "Apps" list starts `AniBlox.exe --uninstall`,
; which shows the window and runs uninstall.exe silently behind it.
; The ordinary uninstaller stays as QuietUninstallString (for tools that remove apps silently).
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --uninstall"
  WriteRegStr SHCTX "${UNINSTKEY}" "QuietUninstallString" "$\"$INSTDIR\uninstall.exe$\" /S"
!macroend
