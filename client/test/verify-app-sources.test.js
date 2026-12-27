const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const asar = require('@electron/asar');
const verifyAppSources = require('../scripts/verify-app-sources');

test('packaged sources include nested libraries and cannot be missing or stale', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-bundle-'));
  const src = path.join(dir, 'src');
  const archive = path.join(dir, 'app.asar');
  t.after(() => {
    asar.uncache(archive);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const vendor = path.join(src, 'renderer', 'vendor', 'nested.js');
  fs.mkdirSync(path.dirname(vendor), { recursive: true });
  fs.writeFileSync(vendor, 'v1');
  fs.writeFileSync(path.join(src, 'main.js'), 'main');
  const capture = path.join(src, 'native', 'capture', 'index.js');
  const feed = path.join(src, 'assets', 'windows-update.yml');
  for (const file of [capture, feed]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'original');
  }
  await asar.createPackage(src, archive);
  assert.equal(verifyAppSources(archive, src), 4);
  const loose = path.join(dir, 'app.asar.unpacked', 'native', 'capture');
  fs.mkdirSync(loose, { recursive: true });
  for (const name of ['.env.local', 'debug.log', 'backup.sqlite-wal', 'signing.p12', 'token.key', 'private.pem']) {
    const file = path.join(loose, name);
    fs.writeFileSync(file, 'fixture');
    assert.throws(() => verifyAppSources(archive, src), /локальный файл/);
    fs.unlinkSync(file);
  }
  for (const file of [capture, feed]) {
    fs.writeFileSync(file, 'stale');
    assert.throws(() => verifyAppSources(archive, src), (error) => error.message.includes(path.basename(file)));
    fs.writeFileSync(file, 'original');
  }
  fs.writeFileSync(vendor, 'v2');
  assert.throws(() => verifyAppSources(archive, src), /nested\.js/);
  fs.writeFileSync(vendor, 'v1');
  fs.writeFileSync(path.join(src, 'renderer', 'new.js'), 'added');
  assert.throws(() => verifyAppSources(archive, src), /new\.js/);
});

test('release rejects internal folders even when their files match the source tree', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-internal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['_audit', '_E2E', '_backup', '_tools', '.e2e-profile-lab']) {
    const src = path.join(dir, name);
    const resources = path.join(dir, 'resources');
    const archive = path.join(resources, 'fixture-' + name + '.asar');
    const internal = path.join(src, 'renderer', name);
    fs.mkdirSync(internal, { recursive: true });
    fs.mkdirSync(resources, { recursive: true });
    fs.writeFileSync(path.join(internal, 'record.json'), '{}');
    await asar.createPackage(src, archive);
    try {
      assert.throws(() => verifyAppSources(archive, src), /локальный файл/);
    } finally {
      asar.uncache(archive);
    }
  }
});
