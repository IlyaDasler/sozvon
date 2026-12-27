// The upgrade fixture must reopen the device secret from disk, including on 3.9.5.
const upgradeProfile = process.env.SOZVON_E2E_SCENARIO === 'e2e-upgrade-history';
process.env.SOZVON_E2E = upgradeProfile ? '0' : '1';
// Общее для сквозных тестов: окна приложения с виртуальными микрофоном и камерой, вход, ожидание условий
const { app, BrowserWindow, desktopCapturer, ipcMain, safeStorage, session } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { requestE2EExit } = require('./e2e-exit');
const { writeE2EResult } = require('./e2e-result-file');

// E2E uses real identity-vault IPC; never let its test accounts or E2EE keys
// enter the user's normal Electron profile.
const e2eProfile = process.env.SOZVON_E2E_USER_DATA;
const e2eSessionData = process.env.SOZVON_E2E_SESSION_DATA;
if (!e2eProfile || !path.isAbsolute(e2eProfile) || !e2eSessionData || !path.isAbsolute(e2eSessionData)) {
  throw new Error('E2E must provide isolated absolute userData and sessionData paths');
}
for (const directory of [e2eProfile, e2eSessionData]) {
  if (!fs.statSync(directory).isDirectory()) throw new Error('E2E profile paths must be pre-created directories');
}
app.setPath('userData', e2eProfile);
app.setPath('sessionData', e2eSessionData);
// Explicit compatibility fixtures still take precedence over the package under test.
const sourceRoot = path.resolve(__dirname, '..');
const clientRoot = process.env.E2E_PACKAGED_ROOT || sourceRoot;
function checkArchive(root, version) {
  if (!path.isAbsolute(root) || path.basename(root) !== 'app.asar' || !require('original-fs').statSync(root).isFile())
    throw new Error('Expected an absolute app.asar path');
  const packagedVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  if (packagedVersion !== version) throw new Error('Unexpected packaged client version ' + packagedVersion);
  console.log('E2E renderer: app.asar ' + packagedVersion);
}
if (clientRoot !== sourceRoot) checkArchive(clientRoot, require('../package.json').version);
const legacyArchive = process.env.E2E_LEGACY_ASAR;
if (legacyArchive) checkArchive(legacyArchive, '3.9.5');

const { applyPermissions } = require('../permissions');
const { fetchPreview } = require('../link-preview');
const { registerNativeScreen } = require('../screen-native');
const vaultRoot = upgradeProfile && ['seed', 'required'].includes(process.env.E2E_HISTORY_STAGE)
  ? legacyArchive || path.join(path.dirname(process.env.E2E_HISTORY_FILE), 'storage-395') : clientRoot;
const { registerVault } = require(path.join(vaultRoot, 'vault'));
const { registerIdentityVault } = require(path.join(vaultRoot, 'identity-vault'));
const { registerDeviceKey } = require(path.join(vaultRoot, 'device-key'));
function assertPackagedStorage(archive) {
  for (const name of ['identity-vault', 'vault', 'device-key', 'safe-storage']) {
    const file = require.resolve(path.join(archive, name));
    if (!require.cache[file]) throw new Error('Вместо модуля пакета использован исходник: ' + name);
  }
}
const { registerClipboardImage } = require('../clipboard-image');
const { applyChromiumFlags } = require('../chromium-flags');

applyChromiumFlags(app);

const SERVER = process.env.SOZVON_E2E_SERVER || process.argv.find((a) => /^https?:\/\//.test(a)) || 'http://127.0.0.1:3000'; // localhost клиент считает старым адресом и сбрасывает вход
require('./e2e-target-policy').assertE2EServerAllowed(SERVER, process.env.SOZVON_ALLOW_REMOTE_E2E === '1');

// Виртуальные микрофон и камера. Захват экрана они тоже подменяют (картинка 16:9, 20 кадров/с) — для замеров
// настоящей трансляции E2E_REAL_DEVICES=1 включает настоящие устройства
if (process.env.E2E_REAL_DEVICES !== '1') app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
// Let localhost-only SFU tests negotiate 127.0.0.1 ICE candidates without
// opening the disposable media server on the host's LAN/VPN interfaces.
if (process.env.E2E_LOCAL_WEBRTC_LOOPBACK === '1') app.commandLine.appendSwitch('allow-loopback-in-peer-connection');
// E2E_SWITCHES="имя=значение …" — проверить переключатели Chromium
for (const s of (process.env.E2E_SWITCHES || '').split(' ').filter(Boolean)) app.commandLine.appendSwitch(...s.split('='));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, url, body, token) {
  const res = await fetch(`${SERVER}/api${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Device-Key': process.env.SOZVON_E2E_DEVICE_KEY || 'e2e-device-key', 'X-Client-Version': '3.7.0', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

// Дружба — через заявку: a зовёт, b принимает
async function befriend(a, b) {
  await api('POST', '/contacts', { username: b.user.username }, a.token);
  await api('POST', `/friend-requests/${a.user.id}/accept`, null, b.token);
}

async function register(name, displayName) {
  const suffix = Date.now().toString(36).slice(-5);
  // E2E_INVITE — код приглашения, если сервер его требует
  return api('POST', '/register', {
    username: `e2e_${name}_${suffix}`,
    password: 'test-pass-1',
    displayName,
    inviteCode: process.env.E2E_INVITE,
  });
}

const e2eTrace = (message) => {
  if (process.env.E2E_TRACE === '1') console.log(`[e2e] ${message}`);
};

async function withE2ETimeout(promise, label, timeout = Number(process.env.E2E_STEP_TIMEOUT_MS) || 60_000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`E2E timeout after ${timeout} ms: ${label}`)), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const js = (win, code, label = 'renderer JavaScript evaluation') => withE2ETimeout(win.webContents.executeJavaScript(code), label);

async function waitFor(win, expr, what, timeout = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await js(win, expr)) return;
    await sleep(200);
  }
  throw new Error(`Не дождались: ${what}`);
}

// Выбор экрана — как в main.js приложения: список источников и выбранный источник для getDisplayMedia
let screenSources = new Map();
let screenChoice = null;
let windowCount = 0;
const appVersionByWebContents = new Map();
const legacyIdentityByWebContents = new Map();
ipcMain.on('app:version', (event) => {
  event.returnValue = appVersionByWebContents.get(event.sender.id) || require('../package.json').version;
});
// v3.8 and older preloads use synchronous IPC. Keep the compatibility E2E
// harness equivalent to main.js so tagged clients can be tested against the
// current renderer/server without hanging during preload startup.
ipcMain.on('device:key', (event) => {
  event.returnValue = process.env.SOZVON_E2E_DEVICE_KEY || 'e2e-device-key';
});
ipcMain.on('vault:seal', (event, text) => {
  try {
    event.returnValue = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(String(text)).toString('base64')
      : null;
  } catch {
    event.returnValue = null;
  }
});
ipcMain.on('vault:open', (event, sealed) => {
  try {
    event.returnValue = safeStorage.decryptString(Buffer.from(String(sealed), 'base64'));
  } catch {
    event.returnValue = null;
  }
});
ipcMain.on('identity:save', (event, text) => {
  legacyIdentityByWebContents.set(event.sender.id, String(text));
  event.returnValue = true;
});
ipcMain.on('identity:load', (event) => {
  event.returnValue = legacyIdentityByWebContents.get(event.sender.id) || null;
});
ipcMain.handle('screen:sources', async () => {
  const all = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 400, height: 225 }, fetchWindowIcons: true });
  // На машинах с несколькими мониторами окно выбора не выбирает экран само —
  // для тестов достаточно одного: E2E_SINGLE_SCREEN=1 оставляет первый монитор
  const firstScreen = all.find((s) => s.id.startsWith('screen:'));
  const sources = process.env.E2E_SINGLE_SCREEN === '1'
    ? all.filter((s) => !s.id.startsWith('screen:') || s.id === firstScreen?.id)
    : all;
  screenSources = new Map(sources.map((s) => [s.id, s]));
  return sources
    .filter((s) => s.name)
    .map((s) => ({
      id: s.id,
      name: s.name,
      screen: s.id.startsWith('screen:'),
      thumbnail: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL(),
      icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
    }));
});
registerNativeScreen(() => screenChoice);
registerVault();
registerIdentityVault();
registerDeviceKey();
registerClipboardImage();
// E2E windows intentionally do not run main.js. Model an unavailable native
// PiP window explicitly so renderer tests exercise the documented in-window
// fallback without Electron logging a missing-handler error.
ipcMain.handle('pip:open', () => ({ ok: false }));
ipcMain.on('pip:frame', () => {});
ipcMain.on('pip:close', () => {});
ipcMain.handle('screen:choose', (_e, id) => {
  screenChoice = screenSources.get(id) || null;
  return Boolean(screenChoice);
});
ipcMain.handle('update:status', () => ({ state: 'idle', current: 'e2e' }));
ipcMain.handle('update:public-key', () => process.env.SOZVON_UPDATE_PUBLIC_KEY || require('../update-signature').PUBLIC_KEY);
ipcMain.handle('update:verify-key-history', (_event, entryHash, signature) => {
  try {
    const encodedKey = process.env.SOZVON_UPDATE_PUBLIC_KEY || require('../update-signature').PUBLIC_KEY;
    const key = crypto.createPublicKey({ key: Buffer.from(encodedKey, 'base64'), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.from(String(entryHash)), key, Buffer.from(String(signature), 'base64'));
  } catch {
    return false;
  }
});
// Renderer initialization invokes these even though E2E does not load main.js.
// Keep the harness quiet and deterministic instead of emitting false missing-handler errors.
ipcMain.handle('system:theme', () => ({ accent: '', dark: false }));
ipcMain.handle('games:running', () => []);
ipcMain.handle('ptt:names', () => []);
ipcMain.handle('preview:fetch', (_e, url) => {
  // Deterministic public-looking fixture: renderer URL policy must stay strict
  // and reject private addresses even when E2E enables loopback fetching.
  if (String(url) === 'https://preview.e2e.invalid/page') {
    return { url: String(url), siteName: 'E2E', title: 'Тестовая страница', description: 'Описание для превью' };
  }
  return fetchPreview(String(url));
});

// opts.waitReady=false — не ждать подключения (тест запуска без сети)
// opts.serverUrl — свой адрес сервера (localStorage customServer), если сессии ещё нет
async function openClient(name, auth, root = clientRoot, opts = {}) {
  const ses = opts.persistUpgrade && upgradeProfile ? session.defaultSession : session.fromPartition(`e2e-${name}`);
  if (upgradeProfile) {
    require('./e2e-target-policy').assertE2EServerAllowed(SERVER);
    ses.webRequest.onBeforeRequest(({ url }, reply) => {
      const target = new URL(url);
      reply({ cancel: ['http:', 'https:', 'ws:', 'wss:'].includes(target.protocol) && target.host !== new URL(SERVER).host });
    });
  }
  const version = require(path.join(root, 'package.json')).version;
  applyPermissions(ses);
  ses.setDisplayMediaRequestHandler((_req, cb) => {
    const source = screenChoice;
    screenChoice = null;
    cb(source ? { video: source } : {});
  });
  const win = new BrowserWindow({
    show: process.env.E2E_SHOW === '1',
    width: 1100,
    height: 720,
    x: 40 + 60 * windowCount,
    y: 40 + 40 * windowCount++,
    webPreferences: {
      session: ses,
      preload: path.join(root, 'preload.js'),
      additionalArguments: [`--sozvon-app-version=${version}`],
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  const contents = win.webContents;
  const contentsId = contents.id;
  appVersionByWebContents.set(contentsId, version);
  contents.on('destroyed', () => {
    // The WebContents native wrapper is already invalid during `destroyed`;
    // retain its id now instead of dereferencing win.webContents in the callback.
    appVersionByWebContents.delete(contentsId);
    legacyIdentityByWebContents.delete(contentsId);
  });
  // Ошибки страницы — в вывод теста, иначе падение видно только как «не дождались»
  const ownCode = root === clientRoot || root === sourceRoot;
  win.webContents.on('console-message', (e) => {
    if (process.env.E2E_TRACE === '1' && e.message.startsWith('[feed-stage]')) console.log(`[${name}] ${e.message}`);
    if (e.level !== 'error') return;
    const line = `[${name}] ${e.message} (${path.basename(e.sourceId || '')}:${e.lineNumber})`;
    console.error(`  ${line}`);
    if (ownCode && e.message.startsWith('Uncaught')) pageErrors.push(line);
  });
  e2eTrace(`${name}: loadFile start`);
  await withE2ETimeout(win.loadFile(path.join(root, 'renderer', 'index.html')), `${name}: loadFile`);
  e2eTrace(`${name}: loadFile complete`);
  const storage = [];
  if (auth) storage.push(`localStorage.setItem('session', ${JSON.stringify(JSON.stringify({ base: SERVER, token: auth.token }))})`);
  if (opts.serverUrl) storage.push(`localStorage.setItem('customServer', ${JSON.stringify(JSON.stringify(opts.serverUrl))})`);
  if (storage.length) {
    e2eTrace(`${name}: session seed and reload start`);
    await js(win, `${storage.join('; ')}; location.reload()`);
    e2eTrace(`${name}: session seed and reload complete`);
  }
  await sleep(500);
  if (opts.waitReady !== false) {
    e2eTrace(`${name}: waiting for connection`);
    await waitFor(win, `document.getElementById('conn-dot').classList.contains('ok')`, `${name}: подключение`);
    e2eTrace(`${name}: connection ready`);
  }
  // Первая публикация ключа с 3.7 требует пароль. В e2e сессия создаётся
  // напрямую, поэтому пароль передаём тем же тестовым значением, что и регистрация.
  if (auth && !opts.skipE2EE) {
    e2eTrace(`${name}: setupE2EE start`);
    const setup = await js(
      win,
      `setupE2EE('test-pass-1').then(result => ({ result, ready: e2eeReady(), hasPassword: Boolean(state.me?.hasPassword), published: Boolean(state.me?.publicKey && e2ee.identity?.publicKey === state.me.publicKey), toast: document.getElementById('toast')?.textContent || '' }))`
    );
    if (!setup.ready || !setup.published) {
      throw new Error(`${name}: E2EE setup did not publish an active identity (${JSON.stringify(setup)})`);
    }
    e2eTrace(`${name}: setupE2EE complete`);
  }
  return win;
}

// Test windows stay hidden unless the caller explicitly opts into visible UI.
function showE2EWindow(win) {
  if (process.env.E2E_SHOW !== '1') return false;
  win.show();
  win.focus();
  return true;
}

// Сколько байт пришло от каждого собеседника: { id: { audio, video } }
const received = (win) =>
  js(
    win,
    `(async () => {
      const out = {};
      for (const p of activeSession().peers.values()) {
        const stats = await p.link.pc.getStats();
        const r = { audio: 0, video: 0 };
        stats.forEach((s) => { if (s.type === 'inbound-rtp') r[s.kind] += s.bytesReceived; });
        out[p.id] = r;
      }
      return out;
    })()`
  );

// Видео в плитке действительно показывает кадры
const tilePlaying = (_win, key) =>
  `(() => { const v = document.querySelector('.tile[data-key="${key}"] video'); return Boolean(v && v.srcObject && v.videoWidth > 0 && !v.paused); })()`;

async function screenshot(win, name) {
  if (!process.env.E2E_SHOTS) return;
  try {
    // A hidden window can still have the previous frame in the compositor.
    if (!win.isVisible()) {
      win.webContents.invalidate();
      await win.webContents.capturePage(undefined, { stayHidden: true });
      await sleep(120);
    }
    const image = await win.webContents.capturePage(undefined, { stayHidden: true });
    fs.writeFileSync(path.join(process.env.E2E_SHOTS, `${name}.png`), image.toPNG());
  } catch (err) {
    // Пока идёт захват экрана, Electron иногда не может снять окно — тест от этого не падает
    console.warn(`  (скриншот ${name} не получился: ${err.message})`);
  }
}

async function closeClient(win, timeout = 10_000) {
  if (!win || win.isDestroyed()) return;
  let timer;
  const closed = new Promise((resolve, reject) => {
    win.once('closed', resolve);
    timer = setTimeout(() => reject(new Error('Тестовое окно не закрылось штатно')), timeout);
  });
  win.close();
  try {
    await closed;
  } finally {
    clearTimeout(timer);
  }
}

// Необработанные ошибки на страницах текущей версии: тест с ними не считается пройденным
const pageErrors = [];

function runTest(run) {
  app.whenReady().then(async () => {
    try {
      await run();
      if (pageErrors.length) throw new Error(`Ошибки на странице: ${[...new Set(pageErrors)].join('; ')}`);
      writeE2EResult(process.env.E2E_RESULT_FILE, { status: 'passed' });
      console.log('\nВсе проверки пройдены');
      requestE2EExit(app, process, 0);
    } catch (err) {
      writeE2EResult(process.env.E2E_RESULT_FILE, { status: 'failed', error: err.message });
      console.error('✖', err.message, process.env.E2E_DEBUG ? err.stack : '');
      // Stop renderer timers/IPC retries before reporting a failed scenario. Without
      // this, a failing assertion can leave hidden test windows flooding the log.
      for (const win of BrowserWindow.getAllWindows()) {
        try {
          win.destroy();
        } catch {}
      }
      requestE2EExit(app, process, 1);
    }
  });
}

// Отвечать «да» на все вопросы «вы уверены?» в этом окне — нажимая кнопку, как человек
const ACCEPT_DIALOGS = `window.acceptDialogs ??= new MutationObserver(() => { if (!document.getElementById('dialog').classList.contains('hidden')) document.getElementById('dialog-ok').click(); }); window.acceptDialogs.observe(document.getElementById('dialog'), { attributes: true });`;

module.exports = { assertPackagedStorage, ACCEPT_DIALOGS, SERVER, api, befriend, register, js, waitFor, sleep, openClient, closeClient, showE2EWindow, received, tilePlaying, screenshot, runTest };
