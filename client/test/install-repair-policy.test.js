'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isSafeLegacyInstallPath, removeCopy } = require('../install-repair');

test('legacy elevated cleanup is limited to a real subdirectory under Program Files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-old-copy-'));
  const programFiles = path.join(root, 'Program Files');
  const appDir = path.join(programFiles, 'Sozvon');
  const outside = path.join(root, 'UserData', 'Sozvon');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const env = { ProgramFiles: programFiles };
  assert.equal(isSafeLegacyInstallPath(appDir, env), true);
  assert.equal(isSafeLegacyInstallPath(programFiles, env), false);
  assert.equal(isSafeLegacyInstallPath(outside, env), false);
  assert.equal(isSafeLegacyInstallPath(path.join(programFiles, '..', 'outside'), env), false);
  assert.equal(isSafeLegacyInstallPath(path.join(programFiles, 'missing'), env), false);
});

test('legacy elevated cleanup rejects a symlink inside Program Files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-old-copy-link-'));
  const programFiles = path.join(root, 'Program Files');
  const outside = path.join(root, 'UserData', 'Sozvon');
  const link = path.join(programFiles, 'Sozvon');
  fs.mkdirSync(programFiles, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  try {
    fs.symlinkSync(outside, link, 'junction');
  } catch (error) {
    t.skip(`symlink creation unavailable: ${error.code || error.message}`);
    return;
  }
  assert.equal(isSafeLegacyInstallPath(link, { ProgramFiles: programFiles }), false);
});

test('a moved legacy path from HKCU is deleted without launching an elevated command', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-old-copy-delete-'));
  const oldApp = path.join(root, 'Sozvon');
  fs.mkdirSync(oldApp);
  fs.writeFileSync(path.join(oldApp, 'Sozvon.exe'), 'test');
  let elevatedCalls = 0;

  await removeCopy({ dir: oldApp, kind: 'folder' }, () => { elevatedCalls++; });

  assert.equal(elevatedCalls, 0);
  assert.equal(fs.existsSync(oldApp), false);
});

test('unknown legacy install sources cannot launch an elevated command', async () => {
  let elevatedCalls = 0;
  await assert.rejects(removeCopy({ dir: 'C:\\unknown', kind: 'other' }, () => { elevatedCalls++; }), /Неизвестный тип/);
  assert.equal(elevatedCalls, 0);
});
