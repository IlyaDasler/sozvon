const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configureWindowsUpdater, shareCandidateCheck, canCheckForUpdates, canInstallStartupPayload, updaterErrorAction } = require('../update-state');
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

test('startup auto-install requires the same verified file and current version at install time', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-startup-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'update.exe');
  fs.writeFileSync(file, 'verified installer');
  const snapshot = snapshotDownload({ version: '3.9.0', downloadedFile: file });
  assert.equal(canInstallStartupPayload('win32', 'install', snapshot, '3.9.0'), true);
  assert.equal(canInstallStartupPayload('darwin', 'install', snapshot, '3.9.0'), false);
  assert.equal(canInstallStartupPayload('win32', 'start', snapshot, '3.9.0'), false);
  assert.equal(canInstallStartupPayload('win32', 'install', snapshot, '3.9.1'), false);
  fs.writeFileSync(file, 'replacement installer');
  assert.equal(canInstallStartupPayload('win32', 'install', snapshot, '3.9.0'), false);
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
