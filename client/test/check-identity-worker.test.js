const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const check = require('../scripts/check-identity-worker');

test('the unpacked worker accepts an aliased parent but rejects external dependencies', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-worker-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'unpacked');
  const alias = path.join(dir, 'alias');
  const link = (source, target) => fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir');
  for (const file of ['identity-worker.js', 'renderer/identity-core.js', 'renderer/x3dh.js', 'renderer/ratchet-dh.js', 'node_modules/hash-wasm/index.js']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), '');
  }
  link(root, alias);
  check(alias);

  const other = path.join(dir, 'broken');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'identity-worker.js'), '');
  link(path.join(root, 'renderer'), path.join(other, 'renderer'));
  link(path.join(root, 'node_modules'), path.join(other, 'node_modules'));
  assert.throws(() => check(other), /identity-core/);
});
