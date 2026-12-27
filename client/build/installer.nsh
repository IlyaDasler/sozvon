; Перед установкой и удалением освобождаем папку Созвона (build/free-files.ps1):
; просим приложение штатно закрыться и ждём, пока файлы отпустят другие программы.
; Если процесс не завершился, показываем его имя и предлагаем закрыть вручную,
; чтобы не терять несохранённые данные принудительным завершением.
!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    !include "${BUILD_RESOURCES_DIR}\update-in-place.nsh"
  !endif
  DetailPrint "Закрываем Созвон…"
  InitPluginsDir
  File /oname=$PLUGINSDIR\free-files.ps1 "${BUILD_RESOURCES_DIR}\free-files.ps1"

  freeFiles:
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\free-files.ps1" -Dir "$INSTDIR" -Exe "${APP_EXECUTABLE_FILENAME}" -Report "$PLUGINSDIR\lockers.txt"`
  Pop $0
  ${if} $0 == 3
    StrCpy $2 ""
    ClearErrors
    FileOpen $1 "$PLUGINSDIR\lockers.txt" r
    ${ifNot} ${Errors}
      FileReadUTF16LE $1 $2
      FileClose $1
    ${endIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Файлы Созвона сейчас заняты программой: $2.$\r$\n$\r$\nЗакройте её (или перезагрузите компьютер) и нажмите «Повтор»." /SD IDCANCEL IDRETRY freeFiles
    SetErrorLevel 3
    Quit
  ${elseIf} $0 != 0
    ; Не закрываем все процессы с этим именем: другая копия может работать из другого каталога.
    MessageBox MB_OK|MB_ICONSTOP "Не удалось безопасно проверить файлы Созвона. Убедитесь, что Windows PowerShell доступен, и повторите установку." /SD IDOK
    SetErrorLevel 2
    Quit
  ${endIf}
!macroend

; Do not descend into directory links or junctions, including a replaced root.
!macro beginPackageDir DIR
  System::Call 'kernel32::GetFileAttributesW(w "${DIR}") i.r0'
  IntOp $0 $0 & 0x410
  ${If} $0 = 16
!macroend

!macro customRemoveFiles
  SetOutPath $TEMP
  !insertmacro beginPackageDir "$INSTDIR"
    !tempfile packageList
    !system 'node "${PROJECT_DIR}\scripts\windows-uninstall-list.js" "${packageList}" "${APP_64}"' = 0
    !include "${packageList}"
    !delfile "${packageList}"
    !undef packageList
    Delete "$INSTDIR\${UNINSTALL_FILENAME}"
    RMDir "$INSTDIR"
  ${EndIf}
!macroend

; Обновление ставится молча, без окна установщика, даже если версия приложения 1.6.2–1.7.2 попросила его показать.
; Предупреждение «Устанавливаем обновление, ничего нажимать не нужно» показывает само приложение, а после
; установки новая версия запускается сама
!macro customInit
  ${if} ${isUpdated}
    SetSilent silent
  ${endIf}

  ; Старая копия могла стоять в папке, куда без прав администратора не записать (например, Program Files —
  ; её когда-то выбирали в установщике «с вопросами»). Тогда старый деинсталлятор не может убрать файлы,
  ; и установщик показывает «Не удалось закрыть Sozvon». Ставим в обычную папку пользователя, а старую копию
  ; не трогаем: приложение потом предложит её удалить (путь сохраняем в Software\Sozvon\OldInstallLocation)
  ; (папку может быть нельзя даже просмотреть, поэтому проверяем попыткой создать файл)
  ${if} $INSTDIR != "$LOCALAPPDATA\Programs\${APP_FILENAME}"
    ClearErrors
    GetTempFileName $0 "$INSTDIR"
    ${if} ${Errors}
      WriteRegStr HKCU "Software\Sozvon" "OldInstallLocation" "$INSTDIR"
      StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${APP_FILENAME}"
    ${else}
      Delete "$0"
    ${endIf}
  ${endIf}
!macroend

; После установки Созвон запускаем прямо по пути к exe, а не через ярлык в меню «Пуск»:
; ярлыки в обновлении не участвуют, и Windows ничего не ищет
!macro customInstall
  StrCpy $launchLink "$appExe"
!macroend
