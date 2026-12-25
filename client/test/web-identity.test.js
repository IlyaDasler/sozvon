const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PUBLIC_KEY } = require('../update-signature');

test('web key backup uses the pinned desktop library, server key and storage boundaries', () => {
  const client = path.join(__dirname, '..');
  const vendor = fs.readFileSync(path.join(client, 'renderer/vendor/argon2.umd.min.js'));
  assert.ok(vendor.equals(fs.readFileSync(path.join(client, 'node_modules/hash-wasm/dist/argon2.umd.min.js'))));
  const module = fs.readFileSync(path.join(client, 'renderer/web-identity.js'), 'utf8');
  assert.ok(module.includes(PUBLIC_KEY));
  assert.doesNotMatch(module, /exportAll|ratchet-export|vault-replace-all/);
  const pkg = require('../package.json');
  for (const file of ['identity-worker.js', 'renderer/identity-core.js', 'renderer/ratchet-dh.js', 'renderer/x3dh.js']) {
    assert.ok(pkg.build.asarUnpack.includes(file), file);
  }
});
