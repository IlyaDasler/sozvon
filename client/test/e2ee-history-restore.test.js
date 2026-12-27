const assert = require('node:assert/strict');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { test } = require('node:test');
const E2EE = require('../renderer/e2ee-crypto');

function identityWorker() {
  const worker = new Worker(path.join(__dirname, '../identity-worker.js'));
  let nextId = 0;
  const pending = new Map();
  worker.on('message', ({ id, ok, result, error }) => {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (ok) request.resolve(result);
    else request.reject(new Error(error));
  });
  worker.on('error', (error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  });
  return {
    worker,
    call(op, fields = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, op, ...fields });
      });
    },
  };
}

test('restored identity decrypts an account-wrapped v4 room message on a clean worker', async (t) => {
  const source = identityWorker();
  const destination = identityWorker();
  t.after(async () => {
    await Promise.all([source.worker.terminate(), destination.worker.terminate()]);
  });

  const context = { server: 'https://audit.invalid', userId: 42 };
  const identity = await source.call('generate', { context });
  const password = 'audit-only local secret';
  const backup = await source.call('wrap', { context, password, userId: context.userId });

  const messageKey = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const messageKeyB64 = Buffer.from(messageKey).toString('base64');
  const sealedKey = await E2EE.seal(messageKeyB64, identity.publicKey);
  const conv = 'room:73';
  const plain = { text: 'history recovery fixture', files: [], preview: null, reply: null };
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await globalThis.crypto.subtle.importKey('raw', messageKey, 'AES-GCM', false, ['encrypt']);
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`${conv}|v4`) },
    aesKey,
    new TextEncoder().encode(JSON.stringify(plain))
  );
  const envelope = {
    v: 4,
    conv,
    from: 9,
    payload: { iv: Buffer.from(iv).toString('base64'), ct: Buffer.from(ct).toString('base64') },
    copies: [{ userId: 42, deviceHash: 'previous-device' }],
    accountCopies: [{ userId: 42, sealedKey }],
  };

  await assert.rejects(
    destination.call('unwrap', { context, backup, password, userId: 43 }),
    /decrypt|operation|data/i
  );
  const restored = await destination.call('unwrap', { context, backup, password, userId: context.userId });
  assert.equal(restored.publicKey, identity.publicKey);
  assert.ok(restored.candidateToken);
  assert.equal(await destination.call('load', { context }), null, 'decrypting a backup must not change the active identity');
  await destination.call('accept-backup', { context, candidateToken: restored.candidateToken });
  const restoredKey = await destination.call('open', { context, sealed: envelope.accountCopies[0].sealedKey });
  const restoredAesKey = await globalThis.crypto.subtle.importKey(
    'raw', Buffer.from(restoredKey, 'base64'), 'AES-GCM', false, ['decrypt']
  );
  const decoded = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(envelope.payload.iv, 'base64'), additionalData: new TextEncoder().encode(`${envelope.conv}|v4`) },
    restoredAesKey,
    Buffer.from(envelope.payload.ct, 'base64')
  );
  assert.deepEqual(JSON.parse(new TextDecoder().decode(decoded)), plain);
});

test('an unaccepted backup candidate cannot replace an existing local identity', async (t) => {
  const source = identityWorker();
  const destination = identityWorker();
  t.after(async () => Promise.all([source.worker.terminate(), destination.worker.terminate()]));
  const context = { server: 'https://audit.invalid', userId: 42 };
  const backupIdentity = await source.call('generate', { context });
  const backup = await source.call('wrap', { context, password: 'fixture password', userId: context.userId });
  const localIdentity = await destination.call('generate', { context });

  const candidate = await destination.call('unwrap', { context, backup, password: 'fixture password', userId: context.userId });
  assert.equal(candidate.publicKey, backupIdentity.publicKey);
  assert.equal((await destination.call('load', { context })).publicKey, localIdentity.publicKey);
  await destination.call('discard-backup', { candidateToken: candidate.candidateToken });
  assert.equal((await destination.call('load', { context })).publicKey, localIdentity.publicKey);
});

test('identity worker rejects hostile key-backup KDF parameters before deriving a key', async (t) => {
  const { worker, call } = identityWorker();
  t.after(() => worker.terminate());
  const common = { iv: Buffer.alloc(12).toString('base64'), ct: Buffer.alloc(16).toString('base64') };

  await assert.rejects(
    call('unwrap', { context: {}, backup: { ...common, salt: `argon2id$m=999999999,t=3,p=1$${Buffer.alloc(16).toString('base64')}` }, password: 'x', userId: 1 }),
    /параметры резервной копии ключа/i
  );
  await assert.rejects(
    call('unwrap', { context: {}, backup: { ...common, salt: Buffer.alloc(16).toString('base64'), iterations: 2_000_001 }, password: 'x', userId: 1 }),
    /число итераций резервной копии ключа/i
  );
});

test('identity worker keeps current ratchets when a persisted snapshot is malformed', async (t) => {
  const { worker, call } = identityWorker();
  t.after(() => worker.terminate());
  const context = { server: 'https://audit.invalid', userId: 42 };
  const conv = 'ratchet-snapshot-atomicity';
  const root = Buffer.alloc(32, 11).toString('base64');
  await call('ratchet-init', { context, conv, root, role: 'a' });
  const before = await call('ratchet-export');
  const corrupted = structuredClone(before);
  corrupted[0].state.sendN = Number.MAX_SAFE_INTEGER + 1;

  await assert.rejects(call('ratchet-import', { entries: corrupted }), /счётчики ratchet/i);
  assert.deepEqual(await call('ratchet-export'), before);
});

test('identity worker rejects a malformed identity snapshot without importing its valid prefix', async (t) => {
  const source = identityWorker();
  const destination = identityWorker();
  t.after(async () => Promise.all([source.worker.terminate(), destination.worker.terminate()]));
  const context = { server: 'https://audit.invalid', userId: 42 };
  await source.call('generate', { context });
  const [validEntry] = await source.call('exportAll');
  const malformedEntry = structuredClone(validEntry);
  malformedEntry.context = { ...context, userId: 43 };
  malformedEntry.identity.publicKey = Buffer.alloc(65, 7).toString('base64');

  await assert.rejects(
    destination.call('init', { entries: [validEntry, malformedEntry] }),
    /ключи не совпадают/i
  );
  assert.deepEqual(await destination.call('exportAll'), []);
});

test('identity worker serializes concurrent DH-ratchet operations in request order', async (t) => {
  const sender = identityWorker();
  const receiver = identityWorker();
  t.after(async () => {
    await Promise.all([sender.worker.terminate(), receiver.worker.terminate()]);
  });
  const context = { server: 'https://audit.invalid', userId: 42 };
  const conv = 'ratchet-queue-audit';
  const root = Buffer.alloc(32, 7).toString('base64');
  const senderKey = await sender.call('ratchet-init', { context, conv, root, role: 'a' });
  const receiverKey = await receiver.call('ratchet-init', { context, conv, root, role: 'b' });
  await Promise.all([
    sender.call('ratchet-handshake', { context, conv, remotePublic: receiverKey.publicKey }),
    receiver.call('ratchet-handshake', { context, conv, remotePublic: senderKey.publicKey }),
  ]);

  const [first, second] = await Promise.all([
    sender.call('ratchet-encrypt', { context, conv, payload: { text: 'first' }, aad: 'audit' }),
    sender.call('ratchet-encrypt', { context, conv, payload: { text: 'second' }, aad: 'audit' }),
  ]);
  assert.deepEqual([first.n, second.n], [0, 1]);
  assert.deepEqual(await receiver.call('ratchet-decrypt', { context, conv, envelope: first, aad: 'audit' }), { text: 'first' });
  assert.deepEqual(await receiver.call('ratchet-decrypt', { context, conv, envelope: second, aad: 'audit' }), { text: 'second' });
  const saved = await sender.call('ratchet-export-one', { context, conv });
  assert.equal(saved.state.sendN, 2);
});

test('identity worker exposes persisted DM ratchet keys for account-history recovery', async (t) => {
  const sender = identityWorker();
  const receiver = identityWorker();
  t.after(async () => { await Promise.all([sender.worker.terminate(), receiver.worker.terminate()]); });
  const context = { server: 'https://audit.invalid', userId: 42 };
  const conv = 'dm:41-42';
  const root = Buffer.alloc(32, 19).toString('base64');
  const senderKey = await sender.call('ratchet-init', { context, conv, root, role: 'a' });
  const receiverKey = await receiver.call('ratchet-init', { context, conv, root, role: 'b' });
  await Promise.all([
    sender.call('ratchet-handshake', { context, conv, remotePublic: receiverKey.publicKey }),
    receiver.call('ratchet-handshake', { context, conv, remotePublic: senderKey.publicKey }),
  ]);
  const { envelope, messageKey } = await sender.call('ratchet-encrypt-with-key', { context, conv, payload: { text: 'recoverable' }, aad: `${conv}|v3|device-b` });
  assert.deepEqual(await receiver.call('ratchet-decrypt-with-key', { context, conv, envelope, aad: `${conv}|v3|device-b` }), { payload: { text: 'recoverable' }, messageKey });
  const freshWorker = identityWorker();
  t.after(async () => freshWorker.worker.terminate());
  assert.deepEqual(await freshWorker.call('ratchet-decrypt-with-message-key', { envelope, aad: `${conv}|v3|device-b`, messageKey }), { text: 'recoverable' });
});

test('repeat sign-in preserves this device’s prekey and encrypted cache without transferring them', async (t) => {
  const local = identityWorker();
  const clean = identityWorker();
  t.after(() => Promise.all([local.worker.terminate(), clean.worker.terminate()]));
  const context = { server: 'one.example', userId: 7 };
  const credentials = { context, password: 'fixture-only', userId: context.userId };
  const original = await local.call('generate', { context });
  const prekey = await local.call('prekey', { context });
  const blob = await local.call('cache-seal', { context, text: 'cached history' });
  const backup = await local.call('wrap', credentials);
  for (const worker of [local, clean]) {
    const { candidateToken } = await worker.call('unwrap', { ...credentials, backup });
    const result = await worker.call('accept-backup', { context, candidateToken });
    assert.equal(result.publicKey, original.publicKey);
    await assert.rejects(worker.call('accept-backup', { context, candidateToken }));
  }
  assert.deepEqual(await local.call('prekey', { context }), prekey);
  assert.equal(await local.call('cache-open', { context, blob }), 'cached history');
  assert.notEqual((await clean.call('prekey', { context })).publicKey, prekey.publicKey);
  assert.equal(await clean.call('cache-open', { context, blob }), null);
});

test('clearing a profile drops keys, unaccepted restores and conversation state together', async t => {
  const { worker, call } = identityWorker();
  t.after(() => worker.terminate());
  const context = { server: 'one.example', userId: 9 };
  const credentials = { context, password: 'fixture-only', userId: context.userId };
  await call('generate', { context });
  const backup = await call('wrap', credentials);
  const { candidateToken } = await call('unwrap', { ...credentials, backup });
  await call('ratchet-init', { context, conv: 'test-conversation', root: Buffer.alloc(32, 1).toString('base64'), role: 'a' });
  assert.equal((await call('ratchet-export')).length, 1);
  await call('clear');
  assert.equal(await call('load', { context }), null);
  assert.deepEqual(await call('ratchet-export'), []);
  await assert.rejects(call('accept-backup', { context, candidateToken }));
});
