const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configureWindowsUpdater, signedReleaseNotes, shareCandidateCheck, canCheckForUpdates, startWindowsInstaller, updaterErrorAction } = require('../update-state');
const { snapshotDownload } = require('../download-verifier');

test('NSIS can stage a verified download when the external app-update.yml is missing', async (t) => {
  const { NsisUpdater } = require('electron-updater');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-missing-yml-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = { version: '4.0.0', baseCachePath: dir, appUpdateConfigPath: path.join(dir, 'app-update.yml') };
  const feed = 'https://example.invalid/updates/win';
  const updater = new NsisUpdater(null, app);
  updater.logger = null;
  updater.autoInstallOnAppQuit = false;
  configureWindowsUpdater(updater, dir, feed);
  assert.equal(updater.disableWebInstaller, true);
  const data = Buffer.from('local test payload, never installed');
  const file = { url: 'Sozvon-Setup-4.0.1.exe', size: data.length, sha512: require('node:crypto').createHash('sha512').update(data).digest('base64') };
  const provider = await updater.clientPromise;
  const info = { version: '4.0.1', files: [file] };
  updater.httpExecutor = {
    async download(url, destination, options) {
      assert.equal(url.href, feed + '/' + file.url);
      assert.equal(options.sha512, file.sha512);
      fs.writeFileSync(destination, data);
    }
  };
  let downloaded;
  updater.once('update-downloaded', (value) => { downloaded = value; });
  await updater.doDownloadUpdate({
    updateInfoAndProvider: { info, provider },
    disableDifferentialDownload: true,
    disableWebInstaller: updater.disableWebInstaller,
    requestHeaders: {}
  });
  assert.equal(downloaded.downloadedFile, path.join(dir, 'sozvon-updater', 'pending', file.url));
  assert.deepEqual(fs.readFileSync(downloaded.downloadedFile), data);
  const snapshot = snapshotDownload(downloaded);
  fs.writeFileSync(downloaded.downloadedFile, 'replacement');
  await assert.rejects(startWindowsInstaller(snapshot, info.version, () => assert.fail('changed file launched')),
    { code: 'INVALID_INSTALLER' });
  assert.equal(fs.existsSync(app.appUpdateConfigPath), false);
});

test('an installed Windows publisher policy is never replaced with the fallback', async (t) => {
  const { NsisUpdater } = require('electron-updater');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-existing-yml-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const appUpdateConfigPath = path.join(dir, 'app-update.yml');
  fs.writeFileSync(appUpdateConfigPath, 'publisherName: Test Publisher\nupdaterCacheDirName: test-updater\n');
  const updater = new NsisUpdater(null, { version: '4.0.0', baseCachePath: dir, appUpdateConfigPath });
  configureWindowsUpdater(updater, dir, 'https://example.invalid/updates/win');
  updater.verifyUpdateCodeSignature = async (names) => names.join(',');
  assert.equal(await updater.verifySignature('test-only'), 'Test Publisher');
});

test('failed download leaves downloading state so one scheduled retry can start', () => {
  const error = updaterErrorAction('net::ERR_CONNECTION_RESET', false);
  assert.deepEqual(error, { state: 'error', retry: true, retried: true });
  assert.equal(canCheckForUpdates({ state: 'downloading' }), false);
  assert.equal(canCheckForUpdates({ state: error.state }), true);
});

test('second transient updater failure stops retrying and remains actionable', () => {
  assert.deepEqual(updaterErrorAction('network failed', true), { state: 'error', retry: false, retried: false });
});

test('a missing manifest never proves the installed version is current', () => {
  assert.deepEqual(updaterErrorAction('Cannot find latest.yml (404)', true), { state: 'error', retry: false, retried: false });
});

test('checks remain blocked while checking, downloading, or ready to install', () => {
  assert.equal(canCheckForUpdates({ state: 'checking' }), false);
  assert.equal(canCheckForUpdates({ state: 'downloading' }), false);
  assert.equal(canCheckForUpdates({ state: 'ready' }), false);
  assert.equal(canCheckForUpdates({ state: 'unpacking' }), false);
  assert.equal(canCheckForUpdates({ state: 'installing' }), false);
  assert.equal(canCheckForUpdates({ state: 'error' }), true);
  assert.equal(canCheckForUpdates({ state: 'latest' }), true);
});

test('splash and settings share one signed check and a later check revalidates the feed', async () => {
  let checks = 0;
  const verify = shareCandidateCheck(async () => {
    checks++;
    if (checks === 1) throw new Error('offline');
  });
  const candidate = { version: '4.0.0' };
  const first = verify(candidate);
  assert.equal(verify(candidate), first);
  await assert.rejects(first, /offline/);
  assert.equal(checks, 1);
  await verify(candidate);
  await Promise.all([verify(candidate), verify({ version: '4.0.1' })]);
  assert.equal(checks, 4);
});

test('release notes come from the verified feed or the installed package, never provider metadata', async () => {
  const { EventEmitter } = require('node:events');
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const setup = source.indexOf('function setupUpdater(');
  const manifest = 'version: 4.0.1\r\nreleaseNotes: |\r\n  Проверено\r\n  Вторая строка\r\n';
  assert.equal(signedReleaseNotes(manifest), 'Проверено\nВторая строка');
  for (const bad of ['version: 4.0.1', 'releaseNotes: [bad]', 'releaseNotes: [']) {
    assert.equal(signedReleaseNotes(bad), '');
  }
  for (const platform of ['darwin', 'win32']) {
    const updater = new EventEmitter();
    const context = {
      process: { platform, env: {} }, manualUpdate: () => platform === 'darwin', autoUpdater: updater,
      win: new EventEmitter(), powerMonitor: new EventEmitter(), setInterval() {}, UPDATE_EVERY_MS: 600000,
      configureUpdateFeed() {}, checkForUpdates() {}, READ_ONLY_INSTALL: false, lastUpdateCheck: 0,
      macDownload: null, macUpdateApp: null, updateStatus: { state: 'idle' },
      updateCandidateGeneration: 0, updateRetried: false, quitting: false,
      shareCandidateCheck, signedReleaseNotes, updateInfoMatchesSignedManifest: () => true,
      verifyUpdateFeed: async () => manifest, installedReleaseNotes: () => 'Текущая версия',
      setUpdateStatus(next) { Object.assign(context.updateStatus, next); }
    };
    const candidate = source.slice(source.indexOf('const verifyUpdateCandidate ='), source.indexOf('const verifyDownloadedUpdate ='));
    require('node:vm').runInNewContext(candidate + source.slice(setup, source.indexOf('\n}', setup) + 2), context);
    context.setupUpdater({ checkNow: false });
    updater.emit('update-available', { version: '4.0.1', releaseNotes: 'Другой ответ' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(context.updateStatus.state, 'available');
    assert.match(context.updateStatus.notes, /^Проверено\nВторая строка/);
    assert.doesNotMatch(context.updateStatus.notes, /Другой ответ/);
    assert.equal(context.updateStatus.notes.includes('macOS'), platform === 'darwin');
    updater.emit('update-not-available', { version: '3.9.5', releaseNotes: 'Старая версия' });
    assert.equal(context.updateStatus.notes, 'Текущая версия');
  }
});

test('macOS ignores unrelated updater events during ZIP installation and after an authorization cancellation', async () => {
  const { EventEmitter } = require('node:events');
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const start = source.indexOf('function setupUpdater(');
  const updater = new EventEmitter();
  let resolveVerification;
  const context = {
    process: { platform: 'darwin' }, manualUpdate: () => true, autoUpdater: updater,
    win: new EventEmitter(), powerMonitor: new EventEmitter(), setInterval() {}, UPDATE_EVERY_MS: 600000,
    checkForUpdates() {}, configureUpdateFeed() {}, READ_ONLY_INSTALL: false, lastUpdateCheck: 0,
    macDownload: null, macUpdateApp: null, updateStatus: { state: 'idle' },
    updateCandidateGeneration: 0, updateRetried: false, quitting: false,
    verifyUpdateCandidate: () => new Promise(resolve => { resolveVerification = resolve; }),
    setUpdateStatus(next) { Object.assign(context.updateStatus, next); },
    updaterErrorAction, installedReleaseNotes: () => '', setTimeout() {},
  };
  require('node:vm').runInNewContext(source.slice(start, source.indexOf('\n}', start) + 2), context);
  context.setupUpdater({ checkNow: false });
  updater.emit('checking-for-update');
  assert.ok(context.lastUpdateCheck > 0);
  updater.emit('update-available', { version: '4.0.1' });
  updater.emit('error', Error('connection reset'));
  resolveVerification();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.updateStatus.state, 'error');
  for (const stage of ['downloading', 'unpacking', 'ready', 'installing']) {
    context.macDownload = ['downloading', 'unpacking'].includes(stage) ? {} : null;
    context.macUpdateApp = context.macDownload ? null : 'prepared';
    context.updateStatus = { state: stage, version: '4.0.1' };
    updater.emit('checking-for-update');
    updater.emit('update-not-available', {});
    updater.emit('update-available', { version: '4.0.2' });
    updater.emit('download-progress', { percent: 5 });
    updater.emit('error', Error('late error'));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(context.updateStatus, { state: stage, version: '4.0.1' });
  }
});

test('closing the Mac splash during the installation delay releases the unclaimed ZIP', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const start = source.indexOf('async function startWithSplash()');
  const exit = source.indexOf("app.on('will-quit'");
  const callbacks = source.slice(start, source.indexOf("mainIpc.handle('update:status'", start)) +
    source.slice(exit, source.indexOf('\n});', exit) + 4);
  let onExit;
  let resume;
  const calls = [];
  const ctx = {
    process: { platform: 'darwin', argv: [] }, quitting: false,
    app: { isPackaged: true, on: (_, fn) => { onExit = fn; } },
    macUpdate: {
      discardPendingDownloads: () => calls.push('downloads'),
      discard: bundle => calls.push(bundle),
      apply: () => assert.fail('Installation after quit'),
    },
    macUpdateApp: 'prepared', manualUpdate: () => true,
    globalShortcut: { unregisterAll() {} }, ptt: null, tray: null,
    autoUpdater: {}, READ_ONLY_INSTALL: false, CHECK_TIMEOUT_MS: 1, showSplashStatus() {},
    updateStatus: { state: 'ready' }, setUpdateStatus(next) { Object.assign(ctx.updateStatus, next); },
    runStartup: async () => 'install', canAutoInstall: () => true,
    verifyUpdateCandidate() {}, setTimeout(done) { resume = done; },
  };
  require('node:vm').runInNewContext(callbacks, ctx);
  const started = ctx.startWithSplash();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ctx.updateStatus.state, 'installing');
  ctx.quitting = true;
  onExit();
  resume();
  await started;
  assert.deepEqual(calls, ['downloads', 'prepared']);
});

test('startup and manual installation hand off only once, even if the window closes', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const start = source.indexOf('async function startWithSplash()');
  const end = source.indexOf("mainIpc.handle('update:status'", start);
  const manual = source.indexOf("mainIpc.on('update:install'");
  const callbacks = source.slice(start, end) + source.slice(manual, source.indexOf('\n});', manual) + 4);
  for (const [platform, manualFirst] of [['darwin', false], ['darwin', true], ['win32', false], ['win32', true]]) {
    let install;
    let swaps = 0;
    let exits = 0;
    let resume;
    let onQuit;
    let deny;
    let busy = true;
    const context = {
      profileArg: '--profile=work_2', profilePath: '/private/test/Sozvon-work_2',
      process: { platform, argv: [] }, quitting: false,
      app: { isPackaged: true, removeAllListeners() {}, quit() { exits++; } },
      win: { isDestroyed: () => true, destroy() { throw Error('Object has been destroyed'); } },
      splash: null, READ_ONLY_INSTALL: false, CHECK_TIMEOUT_MS: 1, showSplashStatus() {},
      WINDOW_LOAD_TIMEOUT_MS: 100, revealWindowWithWatchdog() { context.revealed = true; },
      mainIpc: { on(_event, fn) { install = fn; } },
      manualUpdate: () => platform === 'darwin',
      macUpdateApp: 'prepared', macUpdate: {
        bundlePath: () => '/Applications/Sozvon.app',
        checkOtherProfiles: async () => busy ? 'Закройте другой профиль' : '',
        apply(options) {
          assert.equal(options.profileArg, '--profile=work_2');
          swaps++;
          onQuit = options.onQuit;
          deny = options.onAuthorizationDenied;
          return { ok: true };
        },
      },
      autoUpdater: {},
      startWindowsInstaller: async () => ({ unref() { swaps++; } }),
      updateStatus: { state: 'ready', version: '4.0.0' },
      setUpdateStatus(next) { Object.assign(context.updateStatus, next); },
      runStartup: async () => 'install', canAutoInstall: () => true,
      verifyUpdateCandidate() {}, updateDownloadVerified: {},
      setTimeout(done) { resume = done; },
    };
    require('node:vm').runInNewContext(callbacks, context);
    const startup = context.startWithSplash();
    if (!manualFirst) await new Promise(resolve => setImmediate(resolve));
    install();
    install();
    if (manualFirst) assert.equal(resume, undefined);
    else resume();
    await startup;
    if (platform === 'darwin' && manualFirst) assert.ok(context.revealed);
    if (platform === 'darwin') {
      assert.equal(swaps, 0);
      assert.equal(context.updateStatus.state, 'ready');
      assert.equal(context.updateStatus.message, 'Закройте другой профиль');
      assert.equal(context.macUpdateApp, 'prepared');
      assert.equal(exits, 0);
      busy = false;
      await install();
      assert.equal(swaps, 1);
      assert.equal(exits, 0);
      deny();
      assert.equal(context.updateStatus.state, 'ready');
      assert.ok(context.revealed);
      assert.equal(context.macUpdateApp, 'prepared');
      assert.equal(exits, 0);
      await install();
      assert.equal(swaps, 2);
      onQuit();
      onQuit();
    }
    if (platform === 'win32') assert.equal(swaps, 1);
    assert.equal(exits, 1);
  }
});
