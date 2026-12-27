// Smoke-test the renderer loaded directly from a built app.asar without running
// the unsigned installer or touching the user's normal Electron profile.
const fs = require('node:fs');
const { ipcMain } = require('electron');
const { isTrustedIpcEvent } = require('../ipc-policy');
const path = require('node:path');
const { assertPackagedStorage, SERVER, register, openClient, waitFor, js, runTest } = require('./e2e-lib');

runTest(async () => {
  const archiveRoot = process.env.E2E_PACKAGED_ROOT;
  if (!archiveRoot) throw new Error('E2E_PACKAGED_ROOT is required');
  const { version } = require('../package.json');
  const { signedReleaseNotes } = require(path.join(archiveRoot, 'update-state.js'));
  const manifest = process.platform === 'darwin' ? 'latest-mac.yml' : 'latest.yml';
  const dist = process.env.SOZVON_PACKAGE_DIR || path.resolve(__dirname, '../dist');
  const notes = signedReleaseNotes(fs.readFileSync(path.join(dist, manifest), 'utf8'));
  const installed = fs.readFileSync(path.join(archiveRoot, 'assets', 'release-notes.md'), 'utf8').trim();
  if (!notes || notes !== installed || notes !== require('./prepare-release-notes').releaseNotes(version)) {
    throw new Error('Описание в пакете не совпадает с лентой и заметками о выпуске');
  }
  console.log('✔ Описание в установленном приложении совпадает с заметками в ' + manifest);
  if (process.platform === 'win32') {
    // Load through the same wrapper as screen-native.js. It returns null on
    // ABI or DLL errors, silently switching monitor sharing to Chromium.
    const capture = require(path.join(archiveRoot, 'native', 'capture'));
    for (const name of ['outputs', 'start', 'setPriority']) {
      if (typeof capture?.[name] !== 'function') throw new Error('Packaged native capture unavailable: ' + name);
    }
    console.log('✔ Electron loaded the packaged monitor capture module without starting a capture');
    const { configureWindowsUpdater } = require(path.join(archiveRoot, 'update-state.js'));
    const { NsisUpdater } = require(path.join(archiveRoot, 'node_modules', 'electron-updater'));
    const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sozvon-config-'));
    try {
      const updater = new NsisUpdater(null, {
        version, baseCachePath: temp, appUpdateConfigPath: path.join(temp, 'app-update.yml')
      });
      configureWindowsUpdater(updater, temp, 'https://example.invalid/updates/win');
      const helper = await updater.getOrCreateDownloadHelper();
      if (helper.cacheDir !== path.join(temp, 'sozvon-updater')) throw new Error('Unexpected packaged update cache');
      console.log('✔ NSIS reads fallback config directly from app.asar without an external app-update.yml');
      const { removeInstalledDownload } = require(path.join(archiveRoot, 'windows-update-cache.js'));
      const name = 'Sozvon-Setup-' + version + '.exe';
      const file = path.join(helper.cacheDirForPendingUpdate, name);
      const base = path.join(helper.cacheDir, 'installer.exe');
      const data = Buffer.from('local test payload');
      const sha512 = require('node:crypto').createHash('sha512').update(data).digest('base64');
      fs.mkdirSync(helper.cacheDirForPendingUpdate, { recursive: true });
      fs.writeFileSync(file, data);
      fs.copyFileSync(file, base);
      await helper.setDownloadedFile(file, null, { version }, { info: { sha512 } }, name, true);
      if (!await removeInstalledDownload(temp, version) || fs.existsSync(file) || !fs.readFileSync(base).equals(data))
        throw new Error('Packaged cleanup did not preserve the differential base');
      console.log('✔ Packaged cleanup removed the matching pending copy and preserved installer.exe');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  const started = new Set();
  require('electron').app.on('web-contents-created', (_event, contents) => {
    contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) started.delete(contents.id);
    });
  });
  ipcMain.on('window:started', event => {
    if (isTrustedIpcEvent(event, event.sender, path.join(archiveRoot, 'renderer/index.html')))
      started.add(event.sender.id);
  });
  const login = await openClient('packaged-login', null, undefined, {
    serverUrl: SERVER, waitReady: false
  });
  await waitFor(login, "startupReported && !$('auth').classList.contains('hidden')", 'подтверждение окна входа', 8000);
  if (!started.has(login.webContents.id)) throw new Error('Нет подтверждения экрана входа');
  // Keep the first window alive until the main UI opens. Closing the last
  // window exits Electron, even while a test is waiting for a request.
  const requests = login.webContents.session.webRequest;
  started.delete(login.webContents.id);
  requests.onBeforeRequest({ urls: ['*://*/api/health*'] }, (_details, done) => done({ cancel: true }));
  try {
    await login.loadFile(path.join(archiveRoot, 'renderer', 'index.html'));
    await waitFor(login, "startupReported && !$('net-retry').classList.contains('hidden')", 'кнопка повтора без сети', 8000);
    if (!started.has(login.webContents.id)) throw new Error('Нет подтверждения экрана повтора');
  } finally {
    requests.onBeforeRequest(null);
  }
  await js(login, "$('net-retry').click(); true");
  await waitFor(login, "!$('auth').classList.contains('hidden') && $('net-overlay').classList.contains('hidden')", 'возврат к форме входа');
  const account = await register(`packaged${Date.now().toString(36)}`, 'Проверка пакета');
  const win = await openClient('packaged-renderer', account);
  await waitFor(win, `document.getElementById('conn-dot').classList.contains('ok')`, 'подключение packaged renderer');

  await waitFor(win, 'e2eeReady() && state.me.publicKey === e2ee.identity.publicKey', 'ключ в собранном приложении');
  assertPackagedStorage(archiveRoot);
  console.log('✔ Хранилище и идентификатор устройства загружены из app.asar, открытый ключ совпал');

  login.destroy();
  await waitFor(win, 'startupReported', 'отображение рабочей кнопки');
  if (!started.has(win.webContents.id)) throw new Error('Нет подтверждения запуска из основного окна');
  console.log('✔ Основное окно подтвердило показ интерфейса через preload');

  const state = JSON.parse(
    await js(
      win,
      `JSON.stringify({ title: document.title, ready: document.readyState, main: Boolean(document.querySelector('#main')), home: Boolean(document.querySelector('#home-nav')), friends: Boolean(document.querySelector('#friends-nav')) })`
    )
  );
  if (state.ready !== 'complete' || !state.title || !state.main || !state.home || !state.friends)
    throw new Error(`Packaged renderer did not reach the main UI: ${JSON.stringify(state)}`);

  const count = await js(win, `(async () => {
    let count = 0;
    for (const pack of ['classic', 'winter']) {
      for (const kind of BUILTIN_EVENTS) {
        const sound = await builtInSound(pack, kind);
        if (!sound.length || !sound.getChannelData(0).some(sample => Math.abs(sample) > 0.001))
          throw new Error('Invalid packaged sound: ' + pack + '/' + kind);
        count++;
      }
    }
    return count;
  })()`);
  if (count !== 18) throw new Error('Expected 18 packaged sounds, got ' + count);
  console.log('✔ Both sound packs decoded from app.asar without speaker output');
  console.log(`✔ app.asar ${version}: renderer loaded, connected and rendered the primary UI`);
});
