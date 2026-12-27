const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createStore(vault, isWeb = false) {
  const app = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
  const start = app.indexOf('const isSecret =');
  const end = app.indexOf('/** Старые настройки звука:', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);

  const values = new Map();
  const localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
  const tab = new Map();
  const sessionStorage = {
    getItem: key => tab.get(key) ?? null,
    setItem: (key, value) => tab.set(key, value),
    removeItem: key => tab.delete(key),
  };
  const context = {
    sessionStorage,
    window: isWeb ? { SozvonBrowser: { vault } } : { desktop: vault ? { vault } : undefined },
    location: { protocol: isWeb ? 'https:' : 'file:' },
    localStorage
  };
  context.globalThis = context;
  vm.runInNewContext(`const isWeb = location.protocol.startsWith('http');\n${app.slice(start, end)}\nglobalThis.testStore = store;`, context);
  return { store: context.testStore, values, tab, context };
}

test('desktop does not save a new session in plaintext if vault encryption fails', async () => {
  const { store, values } = createStore({ seal: async () => null, open: async () => null });
  await assert.rejects(store.setSecret('session', { base: 'https://server.test', token: 'secret' }), /временно недоступно/);
  assert.equal(values.has('session'), false);
});

test('desktop preserves a legacy plaintext session if it cannot migrate it to the vault', async () => {
  const { store, values } = createStore({ seal: async () => null, open: async () => null });
  values.set('session', JSON.stringify({ base: 'https://server.test', token: 'secret' }));
  await assert.rejects(store.getSecret('session', null), /исходная запись сохранена/i);
  assert.equal(JSON.parse(values.get('session')).token, 'secret');
});

test('desktop migrates a legacy plaintext session when vault encryption succeeds', async () => {
  const { store, values } = createStore({ seal: async () => 'ciphertext', open: async () => ({ ok: true, value: JSON.stringify({}), sealed: null }) });
  const session = { base: 'https://server.test', token: 'secret' };
  values.set('session', JSON.stringify(session));
  assert.equal(JSON.stringify(await store.getSecret('session', null)), JSON.stringify(session));
  assert.equal(JSON.parse(values.get('session')).vault, 'ciphertext');
});

test('desktop keeps ciphertext when decryption fails instead of treating it as a missing session', async () => {
  const { store, values } = createStore({ seal: async () => 'unused', open: async () => ({ ok: false }) });
  values.set('session', JSON.stringify({ vault: 'preserve-me' }));
  await assert.rejects(store.getSecret('session', null), /не удалось открыть/i);
  assert.equal(JSON.parse(values.get('session')).vault, 'preserve-me');
});

test('desktop refuses legacy plaintext when the preload vault is unavailable', async () => {
  const { store, values } = createStore(null);
  const legacy = { base: 'https://server.test', token: 'secret' };
  values.set('session', JSON.stringify(legacy));

  await assert.rejects(store.getSecret('session', null), /защищённое хранилище недоступно/i);
  await assert.rejects(store.setSecret('session', legacy), /защищённое хранилище недоступно/i);
  assert.deepEqual(JSON.parse(values.get('session')), legacy);
});

test('browser migrates the persisted session, keeping temporary sign-ins in the current tab', async () => {
  const { store, values, tab } = createStore({
    seal: async text => Buffer.from(text).toString('base64'),
    open: async blob => ({ ok: true, value: Buffer.from(blob, 'base64').toString() }),
  }, true);
  const session = { base: 'https://server.test', token: 'web-session' };
  values.set('session', JSON.stringify(session));
  assert.equal((await store.getSecret('session', null)).token, session.token);
  const sealed = values.get('session');
  assert.ok(JSON.parse(sealed).vault);
  assert.ok(!sealed.includes(session.token));
  await store.setSecret('session', { ...session, remember: false, token: 'temporary' });
  assert.equal((await store.getSecret('session', null)).token, 'temporary');
  assert.equal(values.get('session'), sealed);
  assert.ok(!tab.get('session').includes('temporary'));
  await store.setSecret('session', null);
  assert.equal(tab.has('session'), false);
  assert.equal((await store.getSecret('session', null)).token, session.token);
});

test('desktop seals legacy per-server drafts only after a successful vault write', async () => {
  const key = 'drafts:https%3A%2F%2Fother.test:42';
  const raw = JSON.stringify({ 'dm:7': 'unfinished' });
  const vault = { seal: async () => null };
  const { store, values } = createStore(vault);
  values.set(key, raw);
  await assert.rejects(store.getSecret(key, {}));
  assert.equal(values.get(key), raw);
  vault.seal = async (value) => {
    assert.equal(value, raw);
    return 'sealed';
  };
  assert.equal((await store.getSecret(key, {}))['dm:7'], 'unfinished');
  assert.deepEqual(JSON.parse(values.get(key)), { vault: 'sealed' });
  assert.equal(store.get(key, null), null);
});

function draftFixture(isWeb, vault, base = 'https://other.test') {
  const { values, context } = createStore(vault, isWeb);
  context.Api = { base };
  context.location.origin = 'https://other.test';
  context.DEFAULT_SERVER = 'https://default.test';
  context.state = { me: { id: 42 } };
  context.toast = () => {};
  const code = fs.readFileSync(path.join(__dirname, '../renderer/composer.js'), 'utf8');
  vm.runInContext(code.slice(code.indexOf('const draftsStoreKey ='), code.indexOf('function setDraftText(')), context);
  return { values, open: () => context.openDrafts(), session: () => vm.runInContext('draftSession', context) };
}

test('legacy drafts stay isolated by browser origin, desktop server and user', async () => {
  const raw = JSON.stringify({ 'dm:7': 'unfinished' });
  const vault = { seal: async () => 'protected' };
  for (const [web, base] of [[false, 'https://other.test'], [true, 'https://another.test']]) {
    const f = draftFixture(web, vault, base);
    f.values.set('drafts:42', raw);
    await f.open();
    assert.equal(f.session().texts['dm:7'], undefined);
    assert.equal(f.values.get('drafts:42'), raw);
  }
  const f = draftFixture(false, vault, 'https://default.test');
  f.values.set('drafts:42', raw);
  f.values.set('drafts:43', raw);
  await f.open();
  assert.equal(f.session().texts['dm:7'], 'unfinished');
  assert.equal(JSON.parse(f.values.get('drafts:42')).vault, 'protected');
  assert.equal(f.values.get('drafts:43'), raw);
});

test('web draft migration keeps the source on failure and favours a newer edit in another tab', async () => {
  const legacy = 'drafts:42';
  const raw = JSON.stringify({ 'dm:7': 'unfinished' });
  const vault = { seal: async () => null };
  const f = draftFixture(true, vault);
  f.values.set(legacy, raw);
  await f.open();
  assert.equal(f.session().writable, false);
  assert.equal(f.values.get(legacy), raw);
  const target = f.session().key;
  assert.equal(f.values.has(target), false);
  vault.seal = async (_, key) => {
    assert.equal(key, target);
    f.values.set(target, JSON.stringify({ vault: 'newer' }));
    return 'older';
  };
  vault.open = async value => ({ ok: true, value: JSON.stringify({ 'dm:7': value }) });
  await f.open();
  assert.equal(f.session().texts['dm:7'], 'newer');
  assert.equal(JSON.parse(f.values.get(target)).vault, 'newer');
  assert.equal(f.values.get(legacy), raw);
});

test('a delayed vault write cannot restore a session after logout or overwrite another tab', async () => {
  for (const otherTab of [false, true]) {
    const seal = Promise.withResolvers();
    const { store, values } = createStore({ seal: () => seal.promise }, true);
    const pending = store.setSecret('session', { token: 'old' });
    if (otherTab) values.set('session', '{"vault":"new"}');
    else await store.setSecret('session', null);
    seal.resolve('stale');
    await assert.rejects(pending, /Сеанс изменился/);
    assert.equal(values.get('session'), otherTab ? '{"vault":"new"}' : 'null');
  }
});

test('logout in an older browser tab preserves a newer saved login', async () => {
  const { store, values } = createStore({ open: async () => ({ ok: true, value: '{"token":"first"}' }) }, true);
  values.set('session', '{"vault":"first"}');
  await store.getSecret('session', null, true);
  values.set('session', '{"vault":"second"}');
  await store.setSecret('session', null);
  assert.equal(values.get('session'), '{"vault":"second"}');
});
