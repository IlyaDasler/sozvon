const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const policy = require('../renderer/e2ee-recovery-policy');

const source = fs.readFileSync(require.resolve('../renderer/e2ee.js'), 'utf8');
const b64 = (bytes) => Buffer.from(bytes).toString('base64');

function session() {
  const identity = { ensurePrekey: async () => null, x3dhResponder: async () => { throw Error('stale device'); } };
  const ctx = vm.createContext({
    ...policy, atob, btoa, crypto, TextEncoder, TextDecoder, URL, console,
    state: { me: { id: 7, publicKey: 'public', hasPassword: true } },
    Api: { base: 'https://one.test' },
    createRatchetDecryptQueue: () => (_, work) => work(),
    window: { desktop: { identity }, SozvonAccountCopyQueue: { create: () => (work) => work() } },
    $: () => ({ classList: { add() {} } }), toast() {},
    E2EE: { seal: async () => 'sealed' },
  });
  vm.runInContext(source + `
    cachedDeviceHash = 'phone';
    e2ee.identity = { publicKey: 'public' };
    redecryptAll = async () => {};
  `, ctx);
  return { ctx, identity };
}

async function encrypt(keyBytes, data, aad) {
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data);
  return { iv: b64(iv), ct: b64(ct) };
}

async function room() {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const root = crypto.getRandomValues(new Uint8Array(32));
  const payload = await encrypt(key, Buffer.from('{"text":"history"}'), Buffer.from('room:8|v4'));
  const sealedKey = await encrypt(root, key);
  const copies = [{ deviceHash: 'phone', userId: 7, sealedKey, x3dh: {} }];
  return { key, root, message: { id: 15, enc: { copies, payload } } };
}

test('a stale device key does not mask a valid account copy, including in threads', async () => {
  const { ctx, identity } = session();
  const { key, message } = await room();
  message.enc.accountCopies = [{ userId: 8, sealedKey: 'other' }, { userId: '7', sealedKey: 'mine' }];
  identity.open = async (_, sealed) => {
    assert.equal(sealed, 'mine');
    return b64(key);
  };
  assert.equal((await ctx.decryptV4Room(message, 'room:8')).text, 'history');
  await assert.rejects(ctx.decryptV4Room(message, 'room:9'));
});

test('tampered data never triggers migration and a failed write cannot advance history', async () => {
  const { ctx, identity } = session();
  const { root, message } = await room();
  identity.x3dhResponder = async () => ({ root: b64(root) });
  let calls = 0;
  ctx.Api.post = async () => { calls++; throw Error('offline'); };
  await assert.rejects(ctx.decryptV4Room(message, 'room:9', { awaitBackfill: true }));
  assert.equal(calls, 0);
  await assert.rejects(ctx.decryptV4Room(message, 'room:8', { awaitBackfill: true }), /offline/);
  assert.equal(calls, 1);
  ctx.Api.post = async () => {};
  assert.equal((await ctx.decryptV4Room(message, 'room:8', { awaitBackfill: true })).text, 'history');
  assert.equal(message.enc.accountCopies.length, 1);
});

test('DM recovery selects an available archived device for the current account', async () => {
  const { ctx, identity } = session();
  const copies = [{ deviceHash: 'phone', x3dh: {} }, { deviceHash: 'mac', ratchet: 'archived' }];
  const accountCopies = [{ userId: 7, deviceHash: 'gone', sealedKey: 'missing' }, { userId: 7, deviceHash: 'mac', sealedKey: 'mine' }];
  identity.open = async (_, key) => key;
  identity.ratchetDecryptWithMessageKey = (...args) => args.join('/');
  assert.equal(await ctx.decryptV2({ enc: { copies, accountCopies } }, 'dm:7-8'), 'archived/dm:7-8|v3|mac/mine');
});

test('a failed backup read leaves the existing local key usable without overwriting the remote copy', async () => {
  const { ctx, identity } = session();
  identity.load = async () => ({ publicKey: 'public' });
  ctx.Api.post = async () => { throw Object.assign(Error('offline'), { status: 401 }); };
  let writes = 0;
  identity.wrapBackup = async () => { writes++; };
  assert.equal(await ctx.setupE2EE('password'), false);
  assert.equal(vm.runInContext('e2eeReady()', ctx), true);
  assert.equal(writes, 0);
});

test('a sign-out during device recovery cannot copy keys into the next account', async () => {
  const { ctx, identity } = session();
  const { root, message } = await room();
  identity.x3dhResponder = async () => {
    ctx.resetE2EE();
    ctx.state.me.id = 8;
    return { root: b64(root) };
  };
  await assert.rejects(ctx.decryptV4Room(message, 'room:8'), /Аккаунт/);
});

function historySession() {
  const { ctx, identity } = session();
  const records = new Map();
  ctx.localStorage = {
    getItem: (key) => records.get(key),
    setItem: (key, value) => records.set(key, value),
    removeItem: (key) => records.delete(key),
  };
  vm.runInContext('e2ee.privateKey = true;', ctx);
  return { ctx, identity, records };
}

test('migrates only authenticated cache entries to the account and room', async () => {
  const { ctx, identity, records } = historySession();
  const legacy = 'e2ee:v4plain:one.test:15:0';
  records.set(legacy, 'account-eight');
  identity.cacheOpen = async (context) => context.userId === 8 ? '{"text":"saved"}' : null;
  const message = { id: 15, enc: { v: 4, copies: [] } };
  await ctx.decryptMessages([message], 'room:8');
  assert.equal(records.get(legacy), 'account-eight');
  assert.equal(message.plain, undefined);
  ctx.state.me.id = 8;
  await ctx.decryptMessages([message], 'room:8');
  assert.equal(message.plain.text, 'saved');
  assert.equal(records.has(legacy), false);
  assert.equal(records.get('e2ee:v4plain:one.test:8:room:8:15:0'), 'account-eight');
});

test('logout while reading cached DMs leaves the cached message untouched', async () => {
  const { ctx, identity, records } = historySession();
  records.set('e2ee:v2plain:one.test:15:0', 'old');
  identity.cacheOpen = async () => {
    ctx.resetE2EE();
    return '{"text":"private"}';
  };
  const message = { id: 15, enc: { v: 3 } };
  await ctx.decryptMessages([message], 'dm:7-8');
  assert.equal(message.plain, undefined);
  assert.deepEqual([...records.values()], ['old']);
});

test('storage quota errors do not hide messages or remove the only copy', async () => {
  const { ctx, identity, records } = historySession();
  records.set('e2ee:v2plain:one.test:15:0', 'old');
  ctx.localStorage.setItem = () => { throw Error('full'); };
  identity.cacheOpen = async () => '{"text":"visible"}';
  const message = { id: 15, enc: { v: 3 } };
  await ctx.decryptMessages([message], 'dm:7-8');
  assert.equal(message.plain.text, 'visible');
  assert.deepEqual([...records.values()], ['old']);
});

test('vault throttling retries once, resumes long histories and cancels on logout', async () => {
  const { ctx, identity } = session();
  const callbacks = [];
  ctx.setTimeout = (cb, ms) => {
    assert.ok(ms >= 60_000);
    return callbacks.push(cb);
  };
  ctx.clearTimeout = id => { callbacks[id - 1] = null; };
  ctx.E2EEShareRetry = { sendTracked: async () => {} };
  ctx.Api.get = async () => ({ mine: { 1: 'first', 2: 'second' }, epoch: 2 });
  let calls = 0;
  let busy = true;
  identity.open = async (_, sealed) => {
    calls++;
    if (busy && sealed === 'second') throw Error('Слишком много открытий ключей, подождите минуту');
    return 'key-' + sealed;
  };
  await assert.rejects(ctx.loadConv('room:1'), /минуту/);
  await assert.rejects(ctx.openEnvelope({}, 'second'), /минуту/);
  assert.equal(callbacks.length, 1);
  busy = false;
  ctx.redecryptAll = async () => {
    const conv = await ctx.loadConv('room:1');
    assert.equal(conv.keys.get(1), 'key-first');
    assert.equal(conv.keys.get(2), 'key-second');
  };
  await callbacks[0]();
  assert.equal(calls, 4);
  busy = true;
  await assert.rejects(ctx.openEnvelope({}, 'second'));
  ctx.resetE2EE();
  assert.equal(callbacks[1], null);
});
