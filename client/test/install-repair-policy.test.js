'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isSafeLegacyInstallPath, removeCopy } = require('../install-repair');

test('legacy elevated cleanup is limited to a real subdirectory under Program Files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-old-copy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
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
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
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

function copies(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-old-copy-delete-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldApp = path.join(root, 'Sozvon');
  const installed = path.join(root, 'installed');
  for (const dir of [oldApp, installed]) {
    fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Sozvon.exe'), 'test');
    fs.writeFileSync(path.join(dir, 'resources', 'app.asar'), 'test');
  }
  return { oldApp, installed, env: { ProgramFiles: root } };
}

test('a moved legacy path from HKCU is deleted without launching an elevated command', async (t) => {
  const { oldApp, installed, env } = copies(t);
  let elevatedCalls = 0;

  await removeCopy({ dir: oldApp, kind: 'folder' }, () => { elevatedCalls++; }, installed, env);

  assert.equal(elevatedCalls, 0);
  assert.equal(fs.existsSync(oldApp), false);
  assert.equal(fs.existsSync(installed), true);
});

test('legacy cleanup leaves mixed directories intact and does not invoke an old recursive uninstaller', async (t) => {
  const { oldApp, installed, env } = copies(t);
  const own = path.join(oldApp, 'resources', 'notes.txt');
  fs.writeFileSync(own, 'mine');
  for (const kind of ['folder', 'machine']) {
    await assert.rejects(removeCopy({ dir: oldApp, kind }, assert.fail, installed, env), /дополнительные/);
    assert.equal(fs.readFileSync(own, 'utf8'), 'mine');
    assert.ok(fs.existsSync(path.join(oldApp, 'Sozvon.exe')));
    await assert.rejects(removeCopy({ dir: installed, kind }, assert.fail, installed, env), /подтвердить/);
  }
});

test('a junction higher in a moved install path is not a trusted Program Files directory', (t) => {
  const { oldApp, installed, env } = copies(t);
  const link = path.join(oldApp, 'alias');
  fs.symlinkSync(installed, link, 'junction');
  assert.equal(isSafeLegacyInstallPath(path.join(link, 'resources'), env), false);
});

test('unknown legacy install sources cannot launch an elevated command', async () => {
  let elevatedCalls = 0;
  await assert.rejects(removeCopy({ dir: 'C:\\unknown', kind: 'other' }, () => { elevatedCalls++; }), /Неизвестный тип/);
  assert.equal(elevatedCalls, 0);
});
