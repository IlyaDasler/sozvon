// Обновление macOS: подписанный production feed → проверенный zip → подмена .app → перезапуск.
//
// Squirrel.Mac требует Developer ID. Здесь источник архива подтверждает
// подпись манифеста, целостность проверяется до распаковки. Ограничения:
//   • после обновления macOS заново спросит разрешения (микрофон, камера, экран, универсальный
//     доступ) — они привязаны к подписи, а она у каждого билда своя;
//   • для защищённой папки требуется системное подтверждение прав администратора.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { fetchSignedManifest, isSafeReleaseVersion, signedManifestUpdateInfo } = require('./update-signature');

// НЕРУШИМЫЙ ИНВАРИАНТ (с 3.3.5): автообновление macOS обязано работать.
// Нельзя выпускать релиз, если падает тест mac-update или ломается установка.
const MAC_UPDATE_INVARIANT = Object.freeze({
  mustWork: true,
  since: '3.3.5',
  covers: ['feed', 'download', 'sha512', 'unpack', 'permissions', 'swap', 'relaunch', 'ui-recovery', 'e2e', 'privileged-staging'],
});

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_UPDATE_BYTES = 1024 * 1024 * 1024;
const preparedUpdates = new Map();

function hashFileSha512Base64(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const input = fs.createReadStream(filePath);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('error', reject);
    input.on('end', () => resolve(hash.digest('base64')));
  });
}

// Прод-клиент обновляется с нашего сервера, без GitHub: Caddy отдаёт
// /updates/mac/latest-mac.yml и архивы как обычные файлы.
const PRODUCTION_BASE = 'https://135-106-226-12.sslip.io';
function isLocalTestFeed(base, testMode = process.env.SOZVON_UPDATE_TEST) {
  const clean = String(base || '').replace(/\/+$/, '');
  return testMode === '1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(clean);
}

function feedBase(base) {
  const clean = String(base || '').replace(/\/+$/, '');
  // Только для E2E на macOS: локальный фид, никакого влияния на прод.
  if (isLocalTestFeed(clean)) {
    return `${clean}/updates/mac`;
  }
  // Обновления клиента всегда берём из подписанного официального фида,
  // независимо от того, к какому серверу чатов подключён пользователь.
  return `${PRODUCTION_BASE}/updates/mac`;
}

/** Обновление качаем только по HTTPS; http разрешён лишь для локального e2e. */
function updateUrlAllowed(target) {
  try {
    const url = new URL(target);
    if (url.protocol === 'https:') return true;
    return (
      url.protocol === 'http:' &&
      process.env.SOZVON_UPDATE_TEST === '1' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    );
  } catch {
    return false;
  }
}

function redirectTarget(location, current) {
  try {
    return new URL(location, current).toString();
  } catch {
    return null;
  }
}

/** Read the packaged app version directly from its Info.plist before accepting an update. */
function bundleVersion(app) {
  const plist = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8');
  const match = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
  if (!match) throw new Error('В загруженном приложении не найдена версия');
  return match[1];
}

/** Путь к .app, из которого запущено приложение: …/Sozvon.app/Contents/MacOS/Sozvon */
function bundlePath(exe = process.execPath) {
  let dir = path.dirname(exe);
  for (let i = 0; i < 4; i++) {
    if (dir.endsWith('.app')) return dir;
    dir = path.dirname(dir);
  }
  return null;
}

// A read-only disk image and a protected /Applications folder need
// different handling. Only the latter can be updated with authorization.
function readOnlyInstall(exe, access = fs.accessSync) {
  if (/(?:^|\/)AppTranslocation\//i.test(exe)) return true;
  const bundle = bundlePath(exe);
  if (!bundle) return false;
  try {
    access(path.dirname(bundle), fs.constants.W_OK);
    access(bundle, fs.constants.W_OK);
  } catch (error) {
    return error.code === 'EROFS';
  }
  return false;
}

/** Имя ассета под нашу архитектуру: arm64 или x64 */
function assetName(version, arch = process.arch) {
  if (!isSafeReleaseVersion(version)) throw new Error('Некорректная версия архива обновления');
  return `Sozvon-${version}-${arch === 'arm64' ? 'arm64' : 'x64'}.zip`;
}

/** Разбор latest-mac.yml: размер и sha512 нужного архива (в base64, как у electron-builder) */
function manifestEntry(text, name, expectedVersion = '') {
  if (expectedVersion) {
    const signed = signedManifestUpdateInfo(text);
    if (!isSafeReleaseVersion(signed.version) || signed.version !== expectedVersion) {
      throw new Error('Версия в подписанном списке обновлений изменилась');
    }
    const signedFile = signed.files.find((file) => file.url === name);
    if (!signedFile) return null;
    return { size: signedFile.size, sha512: signedFile.sha512 };
  }
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*-\s*url:\s*/.test(lines[i])) continue;
    if (lines[i].split('url:')[1].trim() !== name) continue;
    let size = null;
    let sha512 = null;
    for (let j = i + 1; j < lines.length && !/^\s*-\s*url:/.test(lines[j]); j++) {
      const sizeMatch = /^\s+size:\s*(\d+)/.exec(lines[j]);
      const shaMatch = /^\s+sha512:\s*(\S+)/.exec(lines[j]);
      if (sizeMatch) size = Number(sizeMatch[1]);
      if (shaMatch) sha512 = shaMatch[1];
    }
    return { size, sha512 };
  }
  return null;
}

/** Качает файл, сообщая прогресс в процентах. Если соединение «замолчало» — обрываем:
 *  иначе окно обновления висит на одном проценте бесконечно */
function download(url, dest, onProgress = () => {}, expectedSize, onCreated, signal) {
  const STALL_MS = 45000;
  const TOTAL_MS = 15 * 60_000;
  return new Promise((resolve, reject) => {
    let watchdog = null;
    let request = null;
    let response = null;
    let out = null;
    let settled = false;
    const totalTimer = setTimeout(() => fail(new Error('Загрузка обновления заняла слишком много времени')), TOTAL_MS);
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      clearTimeout(totalTimer);
      signal?.removeEventListener('abort', cancel);
      callback();
    };
    const fail = (err) => {
      if (settled) return;
      if (out && !out.closed) {
        // Wait for the exclusive open/close result before cleaning a partial file.
        finish(() => out.once('close', () => reject(err)));
        out.destroy();
      } else finish(() => reject(err));
      request?.destroy();
      response?.destroy();
    };
    const cancel = () => fail(signal.reason);
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    const arm = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => fail(new Error('Загрузка остановилась: сервер перестал отвечать')), STALL_MS);
    };
    const go = (target, hops = 0) => {
      if (hops > 5) return fail(new Error('Слишком много перенаправлений'));
      if (!updateUrlAllowed(target)) return fail(new Error('Обновление должно скачиваться по HTTPS'));
      if (expectedSize <= 0 || expectedSize > MAX_UPDATE_BYTES) return fail(new Error('Некорректный размер архива обновления'));
      arm();
      const client = target.startsWith('http:') ? http : https;
      request = client
        .get(target, { headers: { 'User-Agent': 'Sozvon-Updater' } }, (res) => {
          if (settled) return res.destroy();
          response = res;
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            const next = redirectTarget(res.headers.location, target);
            if (!next) return fail(new Error('Некорректное перенаправление обновления'));
            return go(next, hops + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return fail(new Error(`Не удалось скачать обновление: ${res.statusCode}`));
          }
          const total = Number(res.headers['content-length']) || expectedSize || 0;
          if (total > MAX_UPDATE_BYTES || (res.headers['content-length'] && total !== expectedSize)) {
            return fail(new Error('Размер архива не совпадает со списком обновлений'));
          }
          let got = 0;
          out = fs.createWriteStream(dest, { flags: 'wx', mode: 0o600 });
          out.once('open', onCreated);
          res.on('data', (chunk) => {
            got += chunk.length;
            if (got > expectedSize || got > MAX_UPDATE_BYTES) return fail(new Error('Архив превышает заявленный размер'));
            arm();
            if (total) onProgress(Math.min(100, Math.round((got / total) * 100)));
          });
          res.on('error', fail);
          res.pipe(out);
          out.on('finish', () => out.close(() => finish(() => resolve(dest))));
          out.on('error', fail);
        })
        .on('error', fail);
    };
    go(url);
  });
}

function macReleaseSignatureFunction() {
  // ZIP-файл и SHA-512 уже сверены с подписанным Ed25519-манифестом до распаковки.
  // В релизе без Apple Developer ID допускаем валидный ad-hoc bundle и
  // полностью unsigned bundle; неизвестные authority остаются запрещены.
  return `verify_release_signature() {
  candidate="$1"
  details=$(/usr/bin/codesign -dv --verbose=4 "$candidate" 2>&1 || true)
  if printf '%s\\n' "$details" | /usr/bin/grep -Fq 'Authority=Developer ID Application:'; then
    /usr/bin/codesign --verify --deep --strict "$candidate" >/dev/null 2>&1 || return 1
    team=$(printf '%s\\n' "$details" | /usr/bin/sed -n 's/^TeamIdentifier=//p')
    [ -n "$team" ] && [ "$team" != 'not set' ] || return 1
    current_details=$(/usr/bin/codesign -dv --verbose=4 "$APP" 2>&1 || true)
    current_team=$(printf '%s\\n' "$current_details" | /usr/bin/sed -n 's/^TeamIdentifier=//p')
    if [ -n "$current_team" ] && [ "$current_team" != 'not set' ] && [ "$current_team" != "$team" ]; then
      echo "Team ID обновления не совпадает с установленной копией"
      return 1
    fi
    return 0
  fi
  if printf '%s\\n' "$details" | /usr/bin/grep -Fq 'Signature=adhoc'; then
    /usr/bin/codesign --verify --deep --strict "$candidate" >/dev/null 2>&1
    return $?
  fi
  if printf '%s\\n' "$details" | /usr/bin/grep -Fq 'code object is not signed at all'; then
    # Keep unsigned releases usable on Apple Silicon: the official archive is
    # already authenticated by the signed feed and SHA-512 before this step.
    /usr/bin/codesign --force --deep --sign - "$candidate" >/dev/null 2>&1 || {
      echo "не удалось создать ad-hoc подпись приложения"
      return 1
    }
    /usr/bin/codesign --verify --deep --strict "$candidate" >/dev/null 2>&1 || {
      echo "ad-hoc подпись приложения не прошла проверку"
      return 1
    }
    return 0
  fi
  echo "неподдерживаемая или нераспознанная подпись приложения"
  return 1
}`;
}

// Only the matching relaunch may acknowledge the swap. An old log line
// for a recycled PID does not prove that the window appeared this time.
function swapSteps({ version, readyLog, profileArg }) {
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  const profile = /^--profile=[a-zA-Z0-9_-]{1,40}$/.test(profileArg) ? profileArg : '';
  const folder = profile ? `Sozvon-${profile.slice(10)}` : /beta/i.test(version) ? 'Sozvon Beta' : 'Sozvon';
  const file = readyLog || path.join(os.homedir(), 'Library', 'Application Support', folder, 'update.log');
  return `LAUNCH_ID=${crypto.randomBytes(16).toString('hex')}
READY_LOG=${quote(file)}
READY_VERSION=${quote(version || '')}
PROFILE=${quote(profile)}
BACKUP=""
OLD=""
cleanup_stage() {
  # Only remove the candidate. A failed rollback may have left the sole
  # remaining working copy in previous.app, so never remove BACKUP recursively.
  if [ -n "$BACKUP" ]; then
    /bin/rm -rf "$BACKUP/incoming.app" || true
    /bin/rmdir "$BACKUP" 2>/dev/null || true
  fi
  cleanup_download
}
launch_app() {
  if [ -n "$PROFILE" ]; then set -- "$@" "$PROFILE"; fi
  if [ "$(/usr/bin/id -u)" = 0 ]; then
    /bin/launchctl asuser "$CONSOLE_UID" /usr/bin/sudo -u "#$CONSOLE_UID" /usr/bin/open "$APP" "$@"
  else
    /usr/bin/open "$APP" "$@"
  fi
}
app_pid() {
  processes=$(/bin/ps -axww -o pid=,comm=) || return 1
  printf '%s\\n' "$processes" | IGNORE_PID="\${1:-}" EXE="$EXECUTABLE" ORIGINAL="$APP/Contents/MacOS/Sozvon" /usr/bin/awk '
    { pid = $1; sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "") }
    pid != ENVIRON["IGNORE_PID"] && ($0 == ENVIRON["EXE"] || $0 == ENVIRON["ORIGINAL"]) { print pid; exit }
  '
}
window_ready() {
  # Match the exact JSON emitted by writeStartupReady. Never open a user's
  # log as root when installing into a protected Applications folder.
  [ -f "$READY_LOG" ] && [ ! -L "$READY_LOG" ] || return 1
  entry='{"state":"window-ready","version":"'"$READY_VERSION"'","pid":'"$1"',"launchId":"'"$LAUNCH_ID"'"}'
  if [ "$(/usr/bin/id -u)" = 0 ]; then
    /usr/bin/sudo -u "#$CONSOLE_UID" /usr/bin/grep -Fq -e "$entry" -- "$READY_LOG" 2>/dev/null
  else
    /usr/bin/grep -Fq -e "$entry" -- "$READY_LOG" 2>/dev/null
  fi
}
confirm_launch() {
  count=0
  ready_pid=""
  missing=0
  while [ "$count" -lt 80 ]; do
    count=$((count+1))
    if ! launched_pid=$(app_pid); then
      missing=0
    elif [ -n "$launched_pid" ]; then
      missing=0
      if [ "$ready_pid" = "$launched_pid" ]; then return 0; fi
      ready_pid=""
      if window_ready "$launched_pid"; then
        ready_pid="$launched_pid"
        /bin/sleep 3
        continue
      fi
    else
      ready_pid=""
      missing=$((missing+1))
      if [ "$missing" -ge 20 ]; then return 1; fi
    fi
    /bin/sleep 0.5
  done
  # Only roll back on confirmed absence. An unreadable process list or
  # a restarting app is not evidence that the new bundle is unused.
  if [ "$missing" -ge 2 ]; then return 1; fi
  return 2
}
finish_swap() {
  status=$?
  trap '' HUP INT TERM
  trap - EXIT
  set +e
  if [ "$status" -ne 0 ]; then
    if [ -n "$OLD" ] && [ -d "$OLD" ]; then
      if [ -e "$APP" ]; then
        /bin/mv "$APP" "$BACKUP/failed.app" || { echo "старая копия сохранена: $OLD"; cleanup_stage; exit 1; }
      fi
      /bin/mv "$OLD" "$APP" || { echo "старая копия сохранена: $OLD"; cleanup_stage; exit 1; }
      /bin/rm -rf "$BACKUP/failed.app"
    fi
    if [ -d "$APP" ]; then launch_app --args --sozvon-update-recovered || true; fi
  elif [ -n "$OLD" ]; then
    /bin/rm -rf "$OLD"
  fi
  cleanup_stage
  exit "$status"
}
${macReleaseSignatureFunction()}
`;
}

function verifyPreparedApp() {
  return `[ -d "$APP" ] && [ ! -L "$APP" ] || exit 1
[ -d "$NEW" ] && [ ! -L "$NEW" ] || exit 1
# Finish any cross-volume copy while the current client is still open.
# Both moves after handoff are then renames inside the installation volume.
BACKUP=$(/usr/bin/mktemp -d "$(/usr/bin/dirname "$APP")/.sozvon-restore.XXXXXX") || exit 1
/bin/mv "$NEW" "$BACKUP/incoming.app" || exit 1
NEW="$BACKUP/incoming.app"
if ! verify_release_signature "$NEW"; then
  echo "не удалось проверить скачанное приложение"
  exit 1
fi
[ -d "$APP" ] && [ ! -L "$APP" ] || exit 1
EXECUTABLE="$(cd -P "$APP" && pwd -P)/Contents/MacOS/Sozvon"
running=$(app_pid "$PID") || exit 1
[ -z "$running" ] || { echo "открыт другой экземпляр приложения"; exit 1; }
`;
}

function installSteps() {
  // Until the original process exits, a timeout must only clean up staging.
  return `trap cleanup_stage EXIT
i=0
while /bin/kill -0 "$PID" 2>/dev/null; do
  i=$((i+1))
  [ "$i" -le 100 ] || { echo "приложение не закрылось за 30 секунд"; exit 1; }
  /bin/sleep 0.3
done
[ -d "$APP" ] && [ ! -L "$APP" ] || exit 1
# The user may have opened the original again after the first PID exited.
running=$(app_pid) || { echo "не удалось проверить запущенные приложения"; exit 1; }
[ -z "$running" ] || { echo "приложение уже открыто повторно, замена отменена"; exit 1; }
# A regular termination between the two moves must restore the original.
trap finish_swap EXIT
trap 'exit 1' HUP INT TERM
OLD="$BACKUP/previous.app"
/bin/mv "$APP" "$OLD" || exit 1
/bin/mv "$NEW" "$APP" || exit 1
if ! verify_release_signature "$APP"; then
  echo "не удалось проверить подпись новой копии — возвращаем старую"
  exit 1
fi
# Do not move an app out from under a process that is already starting.
trap '' HUP INT TERM
# Launch Services can report an error after another instance has started.
# Check the actual process before moving the bundle back.
launch_app --args "--sozvon-update-launch=$LAUNCH_ID" || echo "команда запуска вернула ошибку, проверяем процесс"
confirm_launch || {
  if [ "$?" -eq 2 ]; then
    trap cleanup_stage EXIT
    echo "не удалось подтвердить запуск, прежняя копия сохранена: $OLD"
    exit 2
  fi
  echo "новая версия закрылась при запуске — возвращаем старую"
  exit 1
}
echo "новая версия запущена"
`;
}

function swapScript({ pid, appDir, newApp, log, archive, workDir, version, readyLog, profileArg }) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh
set -eu
exec 3>&1
exec >> ${q(log)} 2>&1
PID=${Number(pid)}
APP=${q(appDir)}
NEW=${q(newApp)}
WORK=${q(workDir || '')}
CONSOLE_UID=$(/usr/bin/stat -f %u /dev/console 2>/dev/null || true)
cleanup_download() {
  ${archive ? `/bin/rm -f ${q(archive)}` : ':'}
  if [ -n "$WORK" ]; then /bin/rm -rf "$WORK"; fi
}
${swapSteps({ version, readyLog, profileArg })}
trap cleanup_stage EXIT
trap 'exit 1' HUP INT TERM
${verifyPreparedApp()}
# Signal the parent only after verification. Until then the original app
# is still running, so a failed preflight must not try to relaunch it.
echo SOZVON_SWAP_READY >&3
exec 3>&-
${installSteps()}`;
}

/** Для установки в защищённую папку: скрипт передаётся в памяти, а архив повторно
 *  проверяется и распаковывается уже в каталоге, созданном root с правами 0700. */
function privilegedSwapScript({ pid, appDir, archive, size, sha512, version, workDir, readyLog, profileArg }) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const workDirArg = workDir ? q(workDir) : "''";
  return `#!/bin/sh
set -eu
CONSOLE_UID=$(/usr/bin/stat -f %u /dev/console)
[ "$CONSOLE_UID" -gt 0 ] || exit 1
STAGE=$(/usr/bin/mktemp -d /private/tmp/sozvon-update.XXXXXX)
PID=${Number(pid)}
APP=${q(appDir)}
SOURCE_DIR=${workDirArg}
cleanup_download() {
  /bin/rm -rf "$STAGE"
  if [ -n "$SOURCE_DIR" ]; then /usr/bin/sudo -u "#$CONSOLE_UID" /bin/rm -rf "$SOURCE_DIR"; fi
}
${swapSteps({ version, readyLog, profileArg })}
# The client is still open. Only remove the staging directory on preparation failure.
trap cleanup_stage EXIT
/bin/chmod 700 "$STAGE"
ARCHIVE=${q(archive)}
EXPECTED_SIZE=${q(size)}
EXPECTED_SHA512=${q(sha512)}
EXPECTED_VERSION=${q(version)}
echo "=== обновление запущено; pid=$PID"
/bin/cp "$ARCHIVE" "$STAGE/archive.zip"
[ -f "$STAGE/archive.zip" ] || exit 1
ACTUAL_SIZE=$(/usr/bin/stat -f %z "$STAGE/archive.zip")
ACTUAL_SHA512=$(/usr/bin/openssl dgst -sha512 -binary "$STAGE/archive.zip" | /usr/bin/base64 | /usr/bin/tr -d '\\n')
[ "$ACTUAL_SIZE" = "$EXPECTED_SIZE" ] || { echo "размер архива не совпадает"; exit 1; }
[ "$ACTUAL_SHA512" = "$EXPECTED_SHA512" ] || { echo "контрольная сумма архива не совпадает"; exit 1; }
/bin/mkdir "$STAGE/unpacked"
/usr/bin/ditto -x -k "$STAGE/archive.zip" "$STAGE/unpacked"
set -- "$STAGE/unpacked/"*.app
[ "$#" -eq 1 ] && [ -d "$1" ] && [ ! -L "$1" ] || { echo "ожидалось одно приложение в архиве"; exit 1; }
NEW="$1"
ACTUAL_VERSION=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$NEW/Contents/Info.plist")
[ "$ACTUAL_VERSION" = "$EXPECTED_VERSION" ] || { echo "версия приложения не совпадает"; exit 1; }
${verifyPreparedApp()}
# Detach only the part that must wait for the client to exit. Nothing in
# the background process may hold AppleScript's pipes open.
trap '' HUP
(
  ${installSteps()}
) </dev/null >/dev/null 2>&1 &
trap - EXIT
echo SOZVON_SWAP_READY
`;
}

/** Keep the client alive until the verified bundle is ready for replacement.
 * A denied request is retryable, whereas a failed preparation needs a new download. */
function launchPrivilegedSwap(script, { spawnProcess = spawn, onAuthorized = () => {}, onError = () => {}, onDenied = onError } = {}) {
  const encoded = Buffer.from(script, 'utf8').toString('base64');
  const command = `printf %s ${encoded} | /usr/bin/base64 -D | /bin/sh`;
  const apple = `try
  set outcome to do shell script ${JSON.stringify(command)} with administrator privileges
  if outcome ends with "SOZVON_SWAP_READY" then return "ready"
  return "failed"
on error number -128
  return "cancelled"
end try`;
  const child = spawnProcess('/usr/bin/osascript', ['-e', apple], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let response = '';
  child.stdout.on('data', chunk => { response += chunk; });
  let settled = false;
  const fail = () => {
    if (settled) return;
    settled = true;
    onError();
  };
  child.once('error', fail);
  child.stdout.once('error', fail);
  child.once('close', (code) => {
    if (settled) return;
    settled = true;
    if (code === 0 && response.trim() === 'ready') onAuthorized();
    else if (code === 0 && response.trim() === 'cancelled') onDenied();
    else onError();
  });
  // Keep osascript referenced through 'close'. Its stdout can reach EOF
  // before the exit status arrives, losing the ready/cancelled callback.
  return child;
}

const activeDownloads = new Map();
const NO_SPACE = 'Для обновления Созвона не хватает места на диске. Освободите место и повторите загрузку.';

function isDiskFull(err) {
  return err?.code === 'ENOSPC' || err?.code === 'EDQUOT';
}

function storageError(err) {
  return isDiskFull(err) ? new Error(NO_SPACE, { cause: err }) : err;
}

function discardPendingDownloads() {
  for (const [dir, job] of activeDownloads) {
    job.controller.abort(new Error('Загрузка обновления отменена'));
    try { job.extractor?.kill('SIGKILL'); } catch { /* Already exited. */ }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      job.cleaned = true;
    } catch { /* Retry once the stream closes. */ }
  }
  activeDownloads.clear();
}

/** Each update gets a unique, atomically-created private directory. A shared
 * predictable /tmp path can be pre-created or raced by another local process. */
function createWorkDir() {
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-update-'));
  } catch (err) {
    throw storageError(err);
  }
  try {
    fs.chmodSync(dir, 0o700);
    return dir;
  } catch (err) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    if (isDiskFull(err)) throw storageError(err);
    throw new Error(`Не удалось защитить временную папку обновления: ${err.message}`);
  }
}

/** Скачиваем файл и проверяем, что он совпал с latest-mac.yml: без этого можно исполнить
 *  подменённый архив. Проверка по sha512 — как у electron-updater на Windows */
async function downloadVerified(url, dest, manifest, onProgress = () => {}, signal) {
  if (!Number.isSafeInteger(manifest?.size) || manifest.size < 1_048_576 || manifest.size > MAX_UPDATE_BYTES) {
    throw new Error('Некорректный размер архива в списке обновлений');
  }
  if (!/^[A-Za-z0-9+/]{86}==$/.test(manifest?.sha512 || '')) {
    throw new Error('Некорректная контрольная сумма обновления');
  }
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let created = false;
    try {
      await download(url, dest, onProgress, manifest.size, () => { created = true; }, signal);
      const size = fs.statSync(dest).size;
      if (size !== manifest.size) throw new Error('Архив скачался не полностью');
      const hash = await hashFileSha512Base64(dest);
      if (hash !== manifest.sha512) throw new Error('Обновление повреждено: контрольная сумма не совпала');
      return size;
    } catch (err) {
      if (created) {
        try { fs.rmSync(dest, { force: true }); } catch {}
      }
      signal?.throwIfAborted();
      if (isDiskFull(err) || ['EEXIST', 'EACCES', 'EROFS', 'EPERM'].includes(err.code)) throw storageError(err);
      lastError = err;
      if (attempt === 0) {
        onProgress(0);
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
    }
  }
  throw lastError;
}

/** Текст с HTTPS (для latest-mac.yml) */
function getText(url) {
  return new Promise((resolve, reject) => {
    const go = (target, hops = 0) => {
      if (hops > 5) return reject(new Error('Слишком много перенаправлений'));
      if (!updateUrlAllowed(target)) return reject(new Error('Список обновлений должен быть по HTTPS'));
      const client = target.startsWith('http:') ? http : https;
      const req = client.get(target, { headers: { 'User-Agent': 'Sozvon-Updater' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const next = redirectTarget(res.headers.location, target);
          if (!next) return reject(new Error('Некорректное перенаправление списка обновлений'));
          return go(next, hops + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Сервер ответил ${res.statusCode}`));
        }
        let body = '';
        let bytes = 0;
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          bytes += Buffer.byteLength(chunk, 'utf8');
          if (bytes > MAX_MANIFEST_BYTES) {
            res.destroy(new Error('Список обновлений слишком большой'));
            return;
          }
          body += chunk;
        });
        res.on('end', () => resolve(body));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(15000, () => req.destroy(new Error('Не дождались ответа сервера')));
    };
    go(url);
  });
}

/** Скачать и распаковать обновление; возвращает путь к новой .app */
async function prepare({ version, onProgress = () => {}, onStage = () => {}, base: clientBase = '' }) {
  const dir = createWorkDir();
  const job = { controller: new AbortController(), extractor: null };
  activeDownloads.set(dir, job);
  try {
    // Клиентские обновления идут с официального фида; только локальный E2E
    // использует временный тестовый сервер и неподписанный тестовый манифест.
    const name = assetName(version);
    const feed = feedBase(clientBase);
    const downloadBase = `${feed}/${name}`;
    const manifestText = isLocalTestFeed(clientBase)
      ? await getText(`${feed}/latest-mac.yml`)
      : await fetchSignedManifest(feed, 'latest-mac.yml');
    if (!activeDownloads.has(dir)) throw new Error('Загрузка обновления отменена');
    const manifest = manifestText
      ? manifestEntry(manifestText, name, version)
      : null;
    if (!manifest?.sha512) throw new Error('Не удалось получить подписанный список файлов релиза');

    // Only the archive size is known. Extraction can still run out of space.
    let stats;
    try { stats = fs.statfsSync?.(dir); } catch { /* Some volumes cannot report free space. */ }
    if (stats && stats.bavail * stats.bsize < manifest.size) throw new Error(NO_SPACE);
    const zip = path.join(dir, name);
    await downloadVerified(downloadBase, zip, manifest, onProgress, job.controller.signal);
    job.controller.signal.throwIfAborted();
    // Архив меньше мегабайта — значит скачалась страница ошибки, а не приложение
    if (fs.statSync(zip).size < 1024 * 1024) throw new Error('Скачался не архив приложения');
    const head = Buffer.alloc(2);
    const fd = fs.openSync(zip, 'r');
    try {
      fs.readSync(fd, head, 0, 2, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (head.toString('latin1') !== 'PK') throw new Error('Файл не похож на zip-архив');

    onStage('unpacking');
    const unpacked = path.join(dir, 'app');
    if (!activeDownloads.has(dir)) throw new Error('Распаковка обновления отменена');
    await new Promise((resolve, reject) => {
      const ditto = spawn('/usr/bin/ditto', ['-x', '-k', zip, unpacked], {
        stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, LC_ALL: 'C' },
        timeout: 120_000, killSignal: 'SIGKILL',
      });
      job.extractor = ditto;
      let diagnostic = '';
      let diskFull = false;
      ditto.stderr?.on('data', chunk => {
        diagnostic = (diagnostic + chunk).slice(-2048);
        if (/No space left on device|Disk quota exceeded|ENOSPC|EDQUOT/i.test(diagnostic)) diskFull = true;
      });
      ditto.stderr?.on('error', () => { /* Exit status still determines success. */ });
      ditto.once('error', reject);
      ditto.once('close', (code, signal) => {
        if (activeDownloads.get(dir) !== job) return reject(new Error('Распаковка обновления отменена'));
        if (signal === 'SIGKILL') return reject(new Error('Превышено время распаковки обновления. Повторите загрузку.'));
        if (code !== 0) return reject(new Error(diskFull ? NO_SPACE : 'Не удалось распаковать архив'));
        resolve();
      });
    });

    const bundles = fs.readdirSync(unpacked, { withFileTypes: true }).filter((entry) => entry.name.endsWith('.app'));
    if (bundles.length !== 1 || !bundles[0].isDirectory()) throw new Error('В архиве должно быть одно приложение');
    const app = path.join(unpacked, bundles[0].name);
    const packagedVersion = bundleVersion(app);
    if (packagedVersion !== version) {
      throw new Error(`В архиве версия ${packagedVersion}, ожидалась ${version}; установка отменена`);
    }
    preparedUpdates.set(app, { dir, zip, size: manifest.size, sha512: manifest.sha512, version });
    return app;
  } catch (err) {
    if (!job.cleaned) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
    throw storageError(err);
  } finally {
    activeDownloads.delete(dir);
  }
}

/** Поставить скачанное и перезапуститься. Журнал обычной установки — mac-update.log. */
// Check before requesting administrator privileges. The swapper checks again
// after staging and after exit, since another profile can open at any time.
function checkOtherProfiles(app, run = execFile) {
  const executable = path.join(app, 'Contents', 'MacOS', 'Sozvon');
  const paths = new Set([executable]);
  try { paths.add(fs.realpathSync(executable)); } catch { /* The swapper also checks the bundle. */ }
  return new Promise(resolve => {
    run('/bin/ps', ['-axww', '-o', 'pid=,comm='], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (err, output) => {
      if (err || !output?.trim()) return resolve('Не удалось проверить запущенные копии Созвона. Повторите установку.');
      for (const line of output.split('\n')) {
        const match = /^\s*(\d+)\s+(.+)$/.exec(line);
        if (match && Number(match[1]) !== process.pid && paths.has(match[2])) return resolve(OTHER_PROFILE);
      }
      resolve('');
    });
  });
}

const OTHER_PROFILE = 'Закройте Созвон в другом профиле и повторите установку. Обновление уже скачано.';

function apply({ newApp, app, profileArg, onQuit, onError = () => {}, onAuthorizationDenied }) {
  const prepared = preparedUpdates.get(newApp);
  if (!prepared) return { ok: false, reason: 'Не найдены проверенные данные обновления' };
  if (prepared.installing) return { ok: false, reason: 'Установка уже запущена' };
  const dir = path.dirname(app);
  let needsAdmin = false;
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    fs.accessSync(app, fs.constants.W_OK);
  } catch {
    needsAdmin = true;
  }
  // macOS may purge temporary files while the user postpones installation.
  // Validate the input this particular helper will use before handing off.
  let available = false;
  try {
    if (needsAdmin) {
      const archive = fs.lstatSync(prepared.zip);
      available = archive.isFile() && archive.size === prepared.size;
    } else {
      available = fs.lstatSync(newApp).isDirectory() && bundleVersion(newApp) === prepared.version;
    }
  } catch {
    // Missing files and unreadable metadata both require a fresh download.
  }
  if (!available) {
    discard(newApp);
    return { ok: false, reason: 'Файлы обновления недоступны или изменились. Повторите загрузку в приложении.' };
  }
  const log = path.join(os.homedir(), 'Library', 'Logs', 'Sozvon', 'mac-update.log');
  try {
    fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 });
    fs.writeFileSync(log, `обновление запущено ${new Date().toISOString()}\n`, { mode: 0o600 });
  } catch (err) {
    return { ok: false, reason: `Не удалось создать журнал обновления: ${err.message}` };
  }

  // Из /Applications обычный пользователь не может заменить .app. Показываем
  // системный запрос пароля. Привилегированный код не читается из папки, которую
  // текущий пользователь может менять: его base64 передаётся прямо в AppleScript.
  if (needsAdmin) {
    const script = privilegedSwapScript({
      pid: process.pid,
      appDir: app,
      archive: prepared.zip,
      size: prepared.size,
      sha512: prepared.sha512,
      version: prepared.version,
      profileArg,
      workDir: prepared.dir,
    });
    try {
      prepared.installing = true;
      launchPrivilegedSwap(script, {
        onDenied: () => {
          prepared.installing = false;
          if (onAuthorizationDenied) onAuthorizationDenied();
          else {
            discard(newApp);
            onError('Запрос прав на установку отменён.');
          }
        },
        onAuthorized: () => {
          preparedUpdates.delete(newApp);
          onQuit?.();
        },
        onError: () => {
          preparedUpdates.delete(newApp);
          try { fs.rmSync(prepared.dir, { recursive: true, force: true }); } catch {}
          onError('Не удалось подготовить обновление в защищённой папке. Проверьте свободное место и права на папку приложения. Созвон остался открыт.');
        },
      });
    } catch {
      preparedUpdates.delete(newApp);
      try { fs.rmSync(prepared.dir, { recursive: true, force: true }); } catch {}
      return { ok: false, reason: 'Не удалось запросить права администратора' };
    }
    return { ok: true, needsAdmin: true, pendingAuthorization: true };
  } else {
    const script = path.join(prepared.dir, 'swap.sh');
    try {
      fs.writeFileSync(script, swapScript({ pid: process.pid, appDir: app, newApp, log, archive: prepared.zip, workDir: prepared.dir, version: prepared.version, profileArg }), { mode: 0o700, flag: 'wx' });
    } catch (error) {
      discard(newApp);
      return { ok: false, reason: `Не удалось подготовить установку: ${storageError(error).message}` };
    }
    let child;
    try {
      child = spawn('/bin/sh', [script], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (error) {
      discard(newApp);
      return { ok:false, reason: `Не удалось запустить установку: ${error.message}` };
    }
    prepared.installing = true;
    // The helper waits for our PID to exit. Its dedicated pipe closes before
    // that wait, whereas waiting for the whole child would deadlock.
    let response = '';
    let settled = false;
    // No password prompt on this path. A stalled signature check must not
    // leave the client waiting forever, or install later after a normal quit.
    const deadline = setTimeout(() => {
      if (settled) return;
      // Let the helper clean up the private directory beside the application.
      child.kill('SIGTERM');
      const reap = setTimeout(() => child.kill('SIGKILL'), 5000);
      child.once('close', () => clearTimeout(reap));
      finish(false);
    }, 120_000);
    function finish(ready) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (!ready) {
        prepared.installing = false;
        discard(newApp);
        onError('Не удалось подготовить обновление. Проверьте свободное место и права на папку приложения. Созвон остался открыт.');
        return;
      }
      child.unref();
      preparedUpdates.delete(newApp);
      onQuit?.();
    }
    child.once('error', () => finish(false));
    child.stdout.once('error', () => finish(false));
    child.stdout.on('data', chunk => { response += chunk; });
    child.stdout.once('end', () => finish(response.trim() === 'SOZVON_SWAP_READY'));
    child.once('close', () => finish(false));
    return { ok: true, log, needsAdmin, pendingLaunch: true };
  }
}

function discard(bundle) {
  const prepared = preparedUpdates.get(bundle);
  if (!prepared || prepared.installing) return;
  preparedUpdates.delete(bundle);
  try { fs.rmSync(prepared.dir, { recursive: true, force: true }); } catch {}
}

module.exports = { checkOtherProfiles, discard, bundleVersion, bundlePath, readOnlyInstall, assetName, manifestEntry, feedBase, isLocalTestFeed, swapScript, privilegedSwapScript, launchPrivilegedSwap, prepare, apply, discardPendingDownloads, downloadVerified, createWorkDir, hashFileSha512Base64, MAC_UPDATE_INVARIANT };
