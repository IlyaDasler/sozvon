#!/bin/sh
# Read-only diagnostic for one installed copy. No network, profile or log access.
set -eu
export LC_ALL=C

if [ "$(/usr/bin/uname -s)" != Darwin ]; then
  echo 'Проверка доступна только в macOS.' >&2
  exit 2
fi
if [ "$#" -gt 1 ]; then
  echo 'Укажите один путь к Sozvon.app.' >&2
  exit 2
fi
if [ "$#" -eq 1 ]; then
  app=$1
elif [ -d /Applications/Sozvon.app ] && [ -d "$HOME/Applications/Sozvon.app" ]; then
  echo 'Найдены две копии. Укажите путь к нужной Sozvon.app.' >&2
  exit 2
elif [ -d "$HOME/Applications/Sozvon.app" ]; then
  app="$HOME/Applications/Sozvon.app"
else
  app=/Applications/Sozvon.app
fi

app=$(CDPATH='' cd -P -- "$app" 2>/dev/null && pwd -P) || {
  echo 'Приложение не найдено. Укажите путь к Sozvon.app.' >&2
  exit 2
}
plist="$app/Contents/Info.plist"
read_key() {
  /usr/libexec/PlistBuddy -c "Print :$1" "$plist" 2>/dev/null || true
}
if [ "$(read_key CFBundleIdentifier)" != ru.ilyadasler.sozvon ]; then
  echo 'Не удалось подтвердить идентификатор Созвона.' >&2
  exit 2
fi
version=$(read_key CFBundleShortVersionString)
case "$version" in
  ''|*[!0-9A-Za-z.+-]*) echo 'Не удалось прочитать версию.' >&2; exit 2 ;;
esac
printf 'Созвон %s\n' "$version"
case "$version" in
  3.9.0|3.9.1) echo 'Установщик этой версии требует Apple Developer ID.' ;;
esac
case "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" in
  1) echo 'Mac — Apple Silicon' ;;
  0) echo 'Mac — Intel' ;;
  *) echo 'Процессор Mac не определён' ;;
esac
exe="$app/Contents/MacOS/Sozvon"
arch=$(/usr/bin/file -b "$exe" 2>/dev/null || true)
case "$arch" in
  *arm64*x86_64*|*x86_64*arm64*) echo 'Приложение — универсальное' ;;
  *arm64*) echo 'Приложение — arm64' ;;
  *x86_64*) echo 'Приложение — x86_64' ;;
  *) echo 'Архитектура приложения не определена' ;;
esac
case "$app" in
  */AppTranslocation/*) echo 'Временная копия macOS. Запустите установленное приложение.' ;;
  /Volumes/*) echo 'Копия на смонтированном томе. Проверьте, не открыт ли DMG.' ;;
esac
if [ -w "$app" ] && [ -w "$(/usr/bin/dirname "$app")" ]; then
  echo 'Папка приложения доступна для записи'
else
  echo 'Нет прямой записи. Возможен запрос прав или том только для чтения.'
fi
if /usr/bin/codesign --verify --deep --strict "$app" >/dev/null 2>&1; then
  echo 'Проверка подписи codesign пройдена'
else
  echo 'Подпись отсутствует или не прошла проверку codesign'
fi
for file in app.asar app-update.yml app.asar.unpacked/identity-worker.js; do
  resource="$app/Contents/Resources/$file"
  if [ -f "$resource" ] && [ -s "$resource" ] && [ -r "$resource" ]; then
    printf '%s — доступен\n' "$file"
  else
    printf '%s — отсутствует, пуст или недоступен\n' "$file"
  fi
done
