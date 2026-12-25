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
  await asar.createPackage(src, archive);
  assert.equal(verifyAppSources(archive, src), 2);
  fs.writeFileSync(vendor, 'v2');
  assert.throws(() => verifyAppSources(archive, src), /nested\.js/);
  fs.writeFileSync(vendor, 'v1');
  fs.writeFileSync(path.join(src, 'renderer', 'new.js'), 'added');
  assert.throws(() => verifyAppSources(archive, src), /new\.js/);
});
