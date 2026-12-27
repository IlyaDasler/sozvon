const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PUBLIC_KEY } = require('../update-signature');
const vm = require('node:vm');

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

test('web key storage recovers after a failed open and a closed database without replaying writes', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/web-identity-worker.mjs'), 'utf8');
  let opens = 0;
  const writes = [];
  let db;
  const indexedDB = {
    open() {
      const request = {};
      queueMicrotask(() => {
        if (++opens === 1) {
          request.error = Error('temporarily unavailable');
          return request.onerror();
        }
        request.result = db = {
          close() { this.closed = true; },
          transaction() {
            const tx = {
              objectStore: () => ({
                get: () => ({ result: 'existing' }),
                put: value => { writes.push(value); return {}; }
              })
            };
            queueMicrotask(() => tx.oncomplete());
            return tx;
          }
        };
        request.onsuccess();
      });
      return request;
    }
  };
  const record = vm.runInNewContext(source.replace(/^import .*;$/gm, '') + '\nrecord', {
    indexedDB, self: {}, TextEncoder
  });
  await assert.rejects(record('account', 'failed'), /temporarily unavailable/);
  assert.equal(await record('account'), 'existing');
  await record('account', 'saved');
  assert.equal(opens, 2);
  db.onclose();
  assert.equal(await record('account'), 'existing');
  assert.equal(opens, 3);
  const old = db;
  old.onversionchange();
  assert.ok(old.closed);
  assert.equal(await record('account'), 'existing');
  old.onclose();
  assert.equal(await record('account'), 'existing');
  assert.equal(opens, 4);
  assert.deepEqual(writes, ['saved']);
});
