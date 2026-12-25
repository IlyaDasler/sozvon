const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { canCheckForUpdates, canInstallStartupPayload, updaterErrorAction } = require('../update-state');
const { snapshotDownload } = require('../download-verifier');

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
