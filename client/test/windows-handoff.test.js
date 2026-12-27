const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { snapshotDownload } = require('../download-verifier');
const { startWindowsInstaller } = require('../update-state');

test('failed startup and manual installation leave the current Windows window open and allows a retry', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const start = source.indexOf('async function startWithSplash()');
  const manual = source.indexOf("mainIpc.on('update:install'");
  const callbacks = source.slice(start, source.indexOf("mainIpc.handle('update:status'", start)) +
    source.slice(manual, source.indexOf('\n});', manual) + 4);
  let install, closed = false, quit = false;
  const ctx = {
    manualUpdate: () => false, process: { platform: 'win32' }, quitting: false,
    mainIpc: { on(event, handler) { install = handler; } },
    updateStatus: { state: 'ready', version: '4.0.0' },
    setUpdateStatus(next) { Object.assign(ctx.updateStatus, next); },
    autoUpdater: {},
    app: { removeAllListeners() {}, quit() { quit = true; } },
    splash: null, win: { isDestroyed: () => false, destroy() { closed = true; } },
    updateDownloadVerified: {},
    startWindowsInstaller: async () => { throw Object.assign(new Error('blocked'), {code:'EACCES'}); },
  };
  require('node:vm').runInNewContext(callbacks, ctx);
  let revealed = 0;
  Object.assign(ctx, {
    READ_ONLY_INSTALL: false, CHECK_TIMEOUT_MS: 1, WINDOW_LOAD_TIMEOUT_MS: 1,
    mainRendererLoadFailed: false, rendererRecovery: { loadIfFailed() {} },
    showSplashStatus() {}, verifyUpdateCandidate() {}, canAutoInstall: () => true,
    verifyDownloadedUpdate: async () => ({}), setTimeout: resolve => resolve(),
    runStartup: async (_, params) => { await params.verifyDownloaded({}); return 'install'; },
    revealWindowWithWatchdog() { revealed++; },
  });
  ctx.process.argv = [];
  const blocked = ctx.startWindowsInstaller;
  ctx.startWindowsInstaller = async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
  await ctx.startWithSplash();
  assert.equal(revealed, 1);
  assert.equal(ctx.updateStatus.state, 'error');
  assert.equal(ctx.updateStatus.installFailed, true);
  assert.equal(ctx.updateDownloadVerified, null);
  assert.equal(closed, false);
  assert.equal(quit, false);
  ctx.startWindowsInstaller = blocked;
  ctx.updateStatus.state = 'ready';
  ctx.updateDownloadVerified = {};
  await install();
  assert.equal(closed, false);
  assert.equal(ctx.quitting, false);
  assert.equal(quit, false);
  assert.equal(ctx.updateStatus.state, 'ready');
  assert.match(ctx.updateStatus.message, /Windows/);
  ctx.startWindowsInstaller = async () => ({ unref() {} });
  await install();
  assert.equal(quit, true);
  assert.equal(closed, true);
});

function payload(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Созвон handoff-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'Sozvon-Setup-4.0.0.exe');
  fs.writeFileSync(file, 'fixture');
  return snapshotDownload({ version: '4.0.0', downloadedFile: file });
}

test('Windows waits for process creation, uses the verified path and the same NSIS flags as the clean VM', async t => {
  const snapshot = payload(t);
  const child = new EventEmitter();
  let started = false;
  const result = startWindowsInstaller(snapshot, '4.0.0', (file, args, options) => {
    assert.equal(file, snapshot.file);
    assert.deepEqual(args, ['--updated', '/S', '--force-run']);
    assert.equal(options.detached, true);
    assert.equal(options.windowsHide, true);
    assert.ok(!options.shell);
    return child;
  }, 1).then(value => { started = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started, false);
  child.emit('spawn');
  assert.equal(await result, child);
});

test('Windows refuses missing, changed and stale installers before starting a process', async t => {
  const snapshot = payload(t);
  const spawn = () => assert.fail('invalid installer started');
  await assert.rejects(startWindowsInstaller(snapshot, '4.0.1', spawn), { code: 'INVALID_INSTALLER' });
  fs.writeFileSync(snapshot.file, 'replacement');
  await assert.rejects(startWindowsInstaller(snapshot, '4.0.0', spawn), { code: 'INVALID_INSTALLER' });
  fs.unlinkSync(snapshot.file);
  await assert.rejects(startWindowsInstaller(snapshot, '4.0.0', spawn), { code: 'INVALID_INSTALLER' });
});

test('a refused launch, early exit or process error returns control to the client', async t => {
  const snapshot = payload(t);
  for (const reason of ['throw', 'error', 'exit']) {
    const child = new EventEmitter();
    const failure = Object.assign(new Error('refused'), { code: 'EACCES' });
    const result = startWindowsInstaller(snapshot, '4.0.0', () => {
      if (reason === 'throw') throw failure;
      return child;
    });
    if (reason === 'error') child.emit('error', failure);
    if (reason === 'exit') {
      child.emit('spawn');
      child.emit('exit', 3, null);
    }
    await assert.rejects(result, { code: reason === 'exit' ? 'INSTALLER_EXIT' : 'EACCES' });
  }
});

test('the real OS launch error from an absent executable rejects without closing the client', async t => {
  const snapshot = payload(t);
  await assert.rejects(startWindowsInstaller(snapshot, '4.0.0', (file, args, options) =>
    require('node:child_process').spawn(file + '.missing', args, options)), { code: 'ENOENT' });
});

test('the installer handoff detects an actual early nonzero process exit', async t => {
  const snapshot = payload(t);
  const run = (file, args, options) => require('node:child_process').spawn(process.execPath, ['-e', 'process.exit(3)'], options);
  await assert.rejects(startWindowsInstaller(snapshot, '4.0.0', run, 5000), { code: 'INSTALLER_EXIT' });
});
