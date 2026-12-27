const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

function loadDeviceKey(t, safeStorage, isPackaged = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-device-key-'));
  const handlers = new Map();
  const previousE2E = process.env.SOZVON_E2E;
  const previousE2EDeviceKey = process.env.SOZVON_E2E_DEVICE_KEY;
  delete process.env.SOZVON_E2E;
  delete process.env.SOZVON_E2E_DEVICE_KEY;
  const electron = {
    app: { getPath: () => directory, isPackaged },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    safeStorage,
  };
  const originalLoad = Module._load;
  const devicePath = require.resolve('../device-key');
  const storagePath = require.resolve('../safe-storage');
  delete require.cache[devicePath];
  delete require.cache[storagePath];
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  let deviceKey;
  try { deviceKey = require('../device-key'); }
  finally { Module._load = originalLoad; }
  deviceKey.registerDeviceKey(electron.ipcMain);
  t.after(() => {
    if (previousE2E === undefined) delete process.env.SOZVON_E2E;
    else process.env.SOZVON_E2E = previousE2E;
    if (previousE2EDeviceKey === undefined) delete process.env.SOZVON_E2E_DEVICE_KEY;
    else process.env.SOZVON_E2E_DEVICE_KEY = previousE2EDeviceKey;
    delete require.cache[devicePath];
    delete require.cache[storagePath];
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, invoke: () => handlers.get('device:key')() };
}

test('concurrent first device-key requests share one encrypted key creation', async (t) => {
  let encryptions = 0;
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    decryptStringAsync: async (encrypted) => ({ result: Buffer.from(encrypted).toString(), shouldReEncrypt: false }),
    encryptStringAsync: async (value) => {
      encryptions++;
      await new Promise((resolve) => setTimeout(resolve, 15));
      return Buffer.from(value);
    },
  };
  const { directory, invoke } = loadDeviceKey(t, safeStorage);
  const keys = await Promise.all([invoke(), invoke(), invoke()]);
  assert.equal(new Set(keys).size, 1);
  assert.equal(encryptions, 1);
  assert.equal(fs.readFileSync(path.join(directory, 'device-key.bin')).toString(), keys[0]);
});

test('corrupt device-key ciphertext is preserved and never replaced silently', async (t) => {
  let encryptions = 0;
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    decryptStringAsync: async () => { throw new Error('invalid ciphertext'); },
    encryptStringAsync: async () => { encryptions++; return Buffer.from('replacement'); },
  };
  const { directory, invoke } = loadDeviceKey(t, safeStorage);
  const file = path.join(directory, 'device-key.bin');
  fs.writeFileSync(file, 'preserve-ciphertext');
  await assert.rejects(invoke(), { code: 'SAFE_STORAGE_DECRYPT_FAILED' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'preserve-ciphertext');
  assert.equal(encryptions, 0);
});

test('packaged app ignores E2E device-key environment variables', async (t) => {
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    decryptStringAsync: async (encrypted) => ({ result: Buffer.from(encrypted).toString(), shouldReEncrypt: false }),
    encryptStringAsync: async (value) => Buffer.from(value),
  };
  const { directory, invoke } = loadDeviceKey(t, safeStorage, true);
  process.env.SOZVON_E2E = '1';
  process.env.SOZVON_E2E_DEVICE_KEY = 'shared-test-key';

  const key = await invoke();

  assert.notEqual(key, 'shared-test-key');
  assert.equal(fs.readFileSync(path.join(directory, 'device-key.bin')).toString(), key);
});
