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
  const context = {
    window: { desktop: vault ? { vault } : undefined },
    location: { protocol: isWeb ? 'https:' : 'file:' },
    localStorage
  };
  context.globalThis = context;
  vm.runInNewContext(`const isWeb = location.protocol.startsWith('http');\n${app.slice(start, end)}\nglobalThis.testStore = store;`, context);
  return { store: context.testStore, values };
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

test('web storage continues to use its browser session value', async () => {
  const { store, values } = createStore(null, true);
  const session = { base: 'https://server.test', token: 'web-session' };
  values.set('session', JSON.stringify(session));

  assert.deepEqual(JSON.parse(JSON.stringify(await store.getSecret('session', null))), session);
  await store.setSecret('session', { ...session, token: 'rotated' });
  assert.deepEqual(JSON.parse(values.get('session')), { ...session, token: 'rotated' });
});
