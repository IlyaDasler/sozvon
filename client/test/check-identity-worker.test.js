const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const check = require('../scripts/check-identity-worker');
const updateResourceHashes = require('../scripts/update-resources');

function writeWorker(root) {
  for (const file of ['identity-worker.js', 'renderer/identity-core.js', 'renderer/x3dh.js', 'renderer/ratchet-dh.js', 'node_modules/hash-wasm/index.js']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), '');
  }
}

test('updates detect stale worker dependencies even with identical app archives', async t => {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-update-test-'));
  t.after(() => fs.rmSync(resources, { recursive: true, force: true }));
  const root = path.join(resources, 'app.asar.unpacked');
  writeWorker(root);
  for (const file of ['app.asar', 'app-update.yml']) fs.writeFileSync(path.join(resources, file), file);
  const expected = await updateResourceHashes(resources);
  assert.equal(Object.keys(expected).length, 7);
  const changed = path.join('app.asar.unpacked', 'renderer', 'identity-core.js');
  fs.writeFileSync(path.join(resources, changed), 'previous');
  const actual = await updateResourceHashes(resources);
  assert.deepEqual(Object.keys(actual).filter(name => actual[name] !== expected[name]), [changed]);
  fs.unlinkSync(path.join(resources, 'app-update.yml'));
  await assert.rejects(updateResourceHashes(resources), /app-update\.yml/);
});

test('the unpacked worker accepts an aliased parent but rejects external dependencies', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-worker-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'unpacked');
  const alias = path.join(dir, 'alias');
  const link = (source, target) => fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir');
  writeWorker(root);
  link(root, alias);
  check(alias);

  const other = path.join(dir, 'broken');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'identity-worker.js'), '');
  link(path.join(root, 'renderer'), path.join(other, 'renderer'));
  link(path.join(root, 'node_modules'), path.join(other, 'node_modules'));
  assert.throws(() => check(other), /identity-core/);
});
