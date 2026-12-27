const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const policy = require('../renderer/e2ee-recovery-policy');

const source = fs.readFileSync(require.resolve('../renderer/e2ee.js'), 'utf8');
const b64 = (bytes) => Buffer.from(bytes).toString('base64');

function session() {
  const identity = { ensurePrekey: async () => null, x3dhResponder: async () => { throw Error('stale device'); } };
  const elements = new Map();
  const ctx = vm.createContext({
    ...policy, atob, btoa, crypto, TextEncoder, TextDecoder, URL, console, AbortController, AbortSignal,
    state: { me: { id: 7, publicKey: 'public', hasPassword: true } },
    Api: { base: 'https://one.test' },
    createRatchetDecryptQueue: () => (_, work) => work(),
    window: { desktop: { identity }, SozvonAccountCopyQueue: { create: () => (work) => work() } },
    $(id) {
      if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {} }, focus() {} });
      return elements.get(id);
    },
    toast() {},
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

test('a busy voice room only opens changed envelopes and never reuses a removed or replaced one', async () => {
  const { ctx, identity } = session();
  const conv = 'room:1';
  const mine = Object.fromEntries(Array.from({ length: 180 }, (_, i) => [i + 1, 'item-' + (i + 1)]));
  let opens = 0;
  ctx.E2EEShareRetry = { sendTracked: async () => {} };
  ctx.SfuSession = class {};
  vm.runInContext('e2ee.privateKey = true', ctx);
  ctx.Api.get = async () => ({ mine: { ...mine }, epoch: 180 });
  identity.open = async (_, sealed) => {
    opens++;
    return 'opened-' + sealed;
  };
  await ctx.loadConv(conv);
  ctx.refreshConv(conv);
  await ctx.loadConv(conv);
  assert.equal(opens, 180);
  mine[180] = 'changed';
  delete mine[1];
  ctx.refreshConv(conv);
  const updated = await ctx.loadConv(conv);
  assert.equal(opens, 181);
  assert.equal(updated.keys.get(180), 'opened-changed');
  assert.equal(updated.keys.has(1), false);
  mine[1] = 'item-1';
  ctx.refreshConv(conv);
  await ctx.loadConv(conv);
  assert.equal(opens, 182);
  ctx.resetE2EE();
  vm.runInContext("e2ee.identity = { publicKey: 'replacement' }", ctx);
  await ctx.loadConv(conv);
  assert.equal(opens, 362);
});

function reconnectingVoice() {
  const { ctx, identity } = session();
  const calls = [];
  const sfu = { keyEpoch: 5, setKey: async ({ epoch }) => { calls.push('applied ' + epoch); } };
  const voice = ctx.state.room = { roomId: 18, session: sfu, reconnecting: true };
  vm.runInContext('e2ee.privateKey = true', ctx);
  ctx.leaveRoomVoice = () => { calls.push('left'); ctx.state.room = null; };
  ctx.Api.get = async path => {
    calls.push(path);
    return { epoch: 6, rotate: false, mine: { 5: 'previous', 6: 'current' } };
  };
  identity.open = async (_, sealed) => { calls.push(sealed); return 'opened'; };
  return { ctx, identity, calls, voice, sfu, recover: () => ctx.recoverVoiceKey(voice, sfu) };
}

test('voice recovery opens only our newer envelope and bounds concurrent and repeated lookups', async () => {
  const { recover, calls } = reconnectingVoice();
  await Promise.all(Array.from({ length: 60 }, recover));
  await recover();
  assert.deepEqual(calls, ['/keys/room:18', 'current', 'applied 6']);
});

test('voice recovery never issues new keys while chat membership may be stale', async () => {
  for (const data of [
    { epoch: 5, mine: { 5: 'old' } },
    { epoch: 6, mine: { 5: 'old' } },
    { epoch: 6, rotate: true, mine: { 6: 'rotate' } }
  ]) {
    const { ctx, recover, calls } = reconnectingVoice();
    ctx.Api.get = async () => data;
    await recover();
    assert.deepEqual(calls, []);
  }
  for (const status of [401, 403, 404]) {
    const { ctx, recover, calls } = reconnectingVoice();
    ctx.Api.get = async () => { throw Object.assign(Error('unavailable'), { status }); };
    await recover();
    assert.deepEqual(calls, ['left']);
  }
});

test('voice recovery retries one failed read unless chat resumes or the user leaves', async () => {
  for (const mode of ['success', 'offline', 'leave', 'resume']) {
    const { ctx, recover, calls, voice } = reconnectingVoice();
    const read = ctx.Api.get;
    let attempts = 0;
    ctx.setTimeout = (done, ms) => {
      assert.equal(ms, 250);
      if (mode === 'leave') ctx.state.room = null;
      if (mode === 'resume') voice.reconnecting = false;
      done();
    };
    ctx.Api.get = async path => {
      attempts++;
      if (mode === 'offline') throw Object.assign(Error('offline'), { network: true });
      if (attempts === 1) throw Object.assign(Error('unavailable'), { status: 503 });
      return read(path);
    };
    await Promise.all([recover(), recover()]);
    assert.equal(attempts, ['leave', 'resume'].includes(mode) ? 1 : 2);
    assert.deepEqual(calls, mode === 'success' ? ['/keys/room:18', 'current', 'applied 6'] : []);
  }
});

test('voice recovery discards late results after leave, resume, replacement or logout', async () => {
  for (const change of ['leave', 'resume', 'replace', 'logout', 'identity']) {
    const { ctx, identity, recover, calls, voice } = reconnectingVoice();
    identity.open = async () => {
      if (change === 'leave') ctx.state.room = null;
      if (change === 'resume') voice.reconnecting = false;
      if (change === 'replace') voice.session = {};
      if (change === 'logout') ctx.resetE2EE();
      if (change === 'identity') vm.runInContext('e2ee.identity = {}', ctx);
      return 'opened';
    };
    await recover();
    assert.deepEqual(calls, ['/keys/room:18'], change);
  }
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

function notesSession() {
  const { ctx, records } = historySession();
  ctx.localStorage.getItem = (key) => records.get(key) ?? null;
  ctx.DEFAULT_SERVER = ctx.Api.base;
  ctx.store = { set: (key, value) => records.set(key, JSON.stringify(value)) };
  ctx.secretVault = () => ctx.window.desktop.vault;
  records.set('e2ee:seen:7', JSON.stringify({ vault: 'sealed' }));
  return { ctx, records };
}

test('older sealed contact records survive a locked vault and flag changes on retry', async () => {
  const { ctx, records } = notesSession();
  const user = { id: 8, publicKey: 'current' };
  ctx.window.desktop.vault = { open: async () => ({ ok: false }) };
  await ctx.prepareKeyNotes();
  ctx.noteKeys([user]);
  assert.equal(records.size, 1);
  ctx.window.desktop.vault.open = async () => ({ ok: true, value: '{"8":"old"}' });
  await ctx.prepareKeyNotes();
  assert.equal(records.has('e2ee:seen:7'), false);
  assert.equal(ctx.noteKeys([user]).length, 1);
  assert.equal(records.get('e2ee:one.test:changed:7'), '[8]');
  assert.equal(ctx.noteKeys([user]).length, 0);
});

test('legacy contact records cannot migrate to a custom server or across sign-out', async () => {
  const { ctx, records } = notesSession();
  ctx.Api.base = 'https://other.test';
  ctx.window.desktop.vault = { open: async () => {
    ctx.state.me.id = 9;
    return { ok: true, value: '{"8":"old"}' };
  } };
  await ctx.prepareKeyNotes();
  assert.equal(ctx.state.me.id, 7);
  ctx.Api.base = ctx.DEFAULT_SERVER;
  await ctx.prepareKeyNotes();
  assert.equal(ctx.state.me.id, 9);
  assert.equal(records.size, 1);
  assert.ok(records.has('e2ee:seen:7'));
});

test('a concurrent newer change or write failure cannot erase the previous key', async () => {
  const { ctx, records } = notesSession();
  const seen = 'e2ee:one.test:seen:7';
  ctx.window.desktop.vault = { open: async () => {
    records.set(seen, '{"8":"newer"}');
    return { ok: true, value: '{"8":"old"}' };
  } };
  await ctx.prepareKeyNotes();
  assert.equal(records.get(seen), '{"8":"newer"}');
  ctx.localStorage.setItem = () => { throw Error('quota'); };
  ctx.noteKeys([{ id: 8, publicKey: 'latest' }]);
  assert.equal(records.get(seen), '{"8":"newer"}');
});

test('only an exact local identity and confirmed password reset allow an automatic rewrap', async () => {
  for (const [local, reset, writes] of [['public', true, 1], ['other', true, 0], ['public', false, 0]]) {
    const { ctx, identity } = session();
    ctx.$ = () => ({ classList: { add() {}, remove() {} }, focus() {} });
    identity.load = async () => ({ publicKey: local });
    let count = 0;
    ctx.Api.post = async () => ({ ct: 'existing', needsRewrap: reset });
    identity.unwrapBackup = async () => { throw Error('different password'); };
    identity.wrapBackup = async () => ({ ct: 'new', publicKey: 'public' });
    ctx.Api.put = async (path, body) => {
      if (path === '/key-backup') {
        count++;
        assert.equal(body.expectedPublicKey, 'public');
        assert.equal(body.ct, 'new');
      }
    };
    assert.equal(await ctx.setupE2EE('new-password'), Boolean(writes));
    assert.equal(count, writes);
  }
});

test('legacy backup reads retry once on a transient outage, never across sessions', async () => {
  for (const logout of [false, true]) {
    const { ctx } = session();
    let reads = 0;
    ctx.setTimeout = done => {
      if (logout) ctx.state.me.id = 8;
      done();
    };
    ctx.Api.post = async () => {
      if (++reads === 1) throw Object.assign(Error('unavailable'), { status: 503 });
      return { ct: 'sealed' };
    };
    const backup = await ctx.fetchKeyBackup('password');
    assert.equal(reads, logout ? 1 : 2);
    assert.equal(backup?.ct, logout ? undefined : 'sealed');
  }
});

test('a stalled key read gets a fresh deadline on retry and logout cancels the retry', async () => {
  const { ctx } = session();
  const deadlines = [];
  ctx.AbortSignal = {
    any: signals => AbortSignal.any(signals),
    timeout(ms) {
      assert.equal(ms, 8000);
      const controller = new AbortController();
      deadlines.push(controller);
      return controller.signal;
    },
  };
  ctx.setTimeout = done => done();
  let reads = 0;
  ctx.Api.post = async (_, body, signal) => {
    reads++;
    assert.equal(signal.aborted, false);
    if (reads === 1) deadlines[0].abort();
    else ctx.resetE2EE();
    assert.equal(signal.aborted, true);
    throw Object.assign(Error('interrupted'), { network: true });
  };
  assert.equal(await ctx.fetchKeyBackup('password'), null);
  assert.equal(reads, 2);
  assert.equal(deadlines.length, 2);
});

test('a malformed success response is not proof that the account has no key', async () => {
  const { ctx, identity } = session();
  ctx.console = { warn() {} };
  ctx.Api.post = async () => ({});
  ctx.$ = () => ({ classList: { add() {}, remove() {} }, focus() {} });
  identity.load = async () => ({ publicKey: 'public' });
  let writes = 0;
  identity.wrapBackup = async () => { writes++; };
  assert.equal(await ctx.setupE2EE('password'), false);
  assert.equal(writes, 0);
});

function waitingLogin() {
  const { ctx, identity } = session();
  const timers = new Map();
  ctx.setTimeout = (fn, delay) => { timers.set(delay, fn); return delay; };
  ctx.clearTimeout = delay => timers.delete(delay);
  ctx.Api.request = async () => ({ needsRewrap: false, ct: 'latest' });
  ctx.waitForMatchingBackup('new-password', 'public');
  return { ctx, identity, timers, refresh: vm.runInContext('pendingBackup.refresh', ctx) };
}

test('recovery expires and cannot be restarted by a delayed socket event', async () => {
  for (const reason of ['timeout', 'logout', 'manual', 'later']) {
    const { ctx, timers, refresh } = waitingLogin();
    let reads = 0;
    ctx.Api.request = async () => { reads++; };
    if (reason === 'timeout') timers.get(60000)();
    if (reason === 'logout') ctx.resetE2EE();
    if (reason === 'manual') ctx.$('e2ee-password').oninput();
    if (reason === 'later') ctx.$('e2ee-later-btn').onclick();
    await refresh();
    assert.equal(reads, 0);
    assert.equal(timers.size, 0);
    assert.equal(vm.runInContext('pendingBackup', ctx), null);
  }
});

test('a late candidate is discarded on logout, user input or key mismatch', async () => {
  for (const reason of ['logout', 'manual', 'mismatch']) {
    const { ctx, identity, refresh } = waitingLogin();
    const discarded = [];
    let accepted = false;
    identity.unwrapBackup = async () => {
      if (reason === 'logout') ctx.resetE2EE();
      if (reason === 'manual') ctx.cancelBackupWait();
      return { publicKey: reason === 'mismatch' ? 'unknown' : 'public', candidateToken: 'temp' };
    };
    identity.acceptBackup = async () => { accepted = true; };
    identity.discardBackup = async token => discarded.push(token);
    await refresh();
    assert.deepEqual(discarded, ['temp']);
    assert.equal(accepted, false);
  }
});

test('a reseal notification during a read retries once and restores the matching key', async () => {
  const { ctx, identity, refresh, timers } = waitingLogin();
  let reads = 0;
  let threadRetries = 0;
  const accepted = [];
  ctx.window.retryThreadKeys = () => { threadRetries++; };
  ctx.Api.request = async (method, path, body) => {
    assert.equal(method, 'POST');
    assert.equal(path, '/key-backup/read');
    assert.equal(body.password, 'new-password');
    if (++reads === 1) {
      await refresh();
      await refresh();
      return { needsRewrap: true, ct: 'old' };
    }
    return { needsRewrap: false, ct: 'latest' };
  };
  identity.unwrapBackup = async (_, backup) => {
    assert.equal(backup.ct, 'latest');
    return { publicKey: 'public', candidateToken: 'temp' };
  };
  identity.acceptBackup = async (_, token) => accepted.push(token);
  await timers.get(1500)();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.deepEqual(accepted, ['temp']);
  assert.equal(threadRetries, 1);
  assert.equal(timers.size, 0);
});

test('only a login waiting for a missing or temporarily unavailable copy retries in the background', async () => {
  for (const [status, login, retry] of [[404, true, true], [503, true, true], [401, true, false], [429, true, false], [404, false, false]]) {
    const { ctx } = session();
    ctx.console = { warn() {} };
    ctx.$ = () => ({ classList: { remove() {} }, focus() {} });
    ctx.readLocalIdentity = async () => null;
    ctx.setTimeout = done => done();
    ctx.Api.post = async () => { throw Object.assign(Error('no backup'), { status }); };
    let waiting = false;
    ctx.waitForMatchingBackup = (password, key) => {
      assert.equal(password, 'login-password');
      assert.equal(key, 'public');
      waiting = true;
    };
    assert.equal(await ctx.setupE2EE('login-password', undefined, { login }), false);
    assert.equal(waiting, retry, String(status));
  }
});

test('a late backup does not flash the recovery dialog, a failed vault still leaves manual recovery', async () => {
  for (const fail of [true, false]) {
    const { ctx, identity, timers, refresh } = waitingLogin();
    let prompts = 0;
    ctx.$('e2ee-setup').classList.remove = () => { prompts++; };
    identity.unwrapBackup = async () => ({ publicKey: 'public', candidateToken: 'temp' });
    identity.acceptBackup = async () => { if (fail) throw Error('vault unavailable'); };
    assert.equal(prompts, 0);
    await refresh();
    assert.equal(prompts, fail ? 1 : 0);
    assert.equal(timers.size, 0);
  }
});

test('first key retries are bounded, account-specific and require confirmation of an empty profile', async () => {
  for (const [status, change, expected] of [
    [503, '', 2], [502, 'logout', 1], [504, 'other-account', 1], [503, 'legacy', 1], [503, 'partial', 1],
    [409, '', 1], [403, '', 1], [429, '', 1],
  ]) {
    const { ctx, identity } = session();
    ctx.state.me = { id: 7, atomicKeySetup: true, publicKey: null };
    identity.wrapBackup = async () => ({ publicKey: 'first', ct: 'sealed' });
    ctx.setTimeout = done => {
      if (change === 'logout') ctx.state.me = null;
      done();
    };
    let writes = 0;
    ctx.Api.put = async () => {
      writes++;
      throw Object.assign(Error('failed'), { status });
    };
    ctx.Api.get = async () => ({
      id: change === 'other-account' ? 8 : 7, atomicKeySetup: change !== 'legacy', publicKey: change === 'partial' ? undefined : null,
    });
    const attempt = ctx.initializeIdentity({ publicKey: 'first' }, 'test-pass');
    if (change === 'logout') assert.equal(await attempt, false);
    else await assert.rejects(attempt, /failed/);
    assert.equal(writes, expected, status + ' ' + change);
  }
});

test('a reconnect retrieves a missed backup without flashing a password prompt or replaying login', async () => {
  const { ctx, identity, timers } = waitingLogin();
  let reads = 0;
  let prompts = 0;
  ctx.$('e2ee-setup').classList.remove = () => { prompts++; };
  const connect = vm.runInContext('pendingBackup.onConnected', ctx);
  ctx.Api.request = async () => {
    if (++reads === 1) throw Object.assign(Error('offline'), { network: true });
    return { needsRewrap: false, ct: 'latest' };
  };
  identity.unwrapBackup = async () => ({ publicKey: 'public', candidateToken: 'temp' });
  identity.acceptBackup = async () => {};
  connect();
  assert.equal(reads, 0);
  ctx.Api.online = false;
  await timers.get(1500)();
  timers.get(2500)();
  ctx.Api.online = true;
  connect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.equal(prompts, 0);
  assert.equal(vm.runInContext('e2eeReady()', ctx), true);
  assert.equal(timers.size, 0);
});
