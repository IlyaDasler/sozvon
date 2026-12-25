; Loaded inside the install section, after electron-builder defines its macros.
; A 3.x uninstaller deletes the entire directory, including unrelated files.
; Let the normal extraction and registry steps replace the installed version.
; NSIS discards the now unused uninstallOldVersion function (6010).
!pragma warning disable 6010
!macroundef uninstallOldVersion
!macro uninstallOldVersion ROOT_KEY
  ClearErrors
  StrCpy $R0 0
!macroend
