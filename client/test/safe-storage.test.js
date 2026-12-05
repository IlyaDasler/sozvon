const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function loadSafeStorage(storage, platform = 'win32') {
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') return { safeStorage: storage };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const module = require('../safe-storage');
    return { ...module, safe: module.createSafeStorage(storage, platform) };
  }
  finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../safe-storage')];
  }
}

test('safeStorage uses async APIs and re-encrypts legacy ciphertext when requested', async () => {
  const calls = [];
  let availabilityChecks = 0;
  const storage = {
    isAsyncEncryptionAvailable: async () => { availabilityChecks++; return true; },
    decryptStringAsync: async (bytes) => {
      calls.push(['decrypt', bytes.toString()]);
      return { result: 'legacy-value', shouldReEncrypt: true };
    },
    encryptStringAsync: async (value) => {
      calls.push(['encrypt', value]);
      return Buffer.from(`new:${value}`);
    },
  };
  const safe = loadSafeStorage(storage).safe;
  const opened = await safe.decryptString(Buffer.from('old-cipher'));
  assert.equal(opened.result, 'legacy-value');
  assert.equal(opened.reEncrypted.toString(), 'new:legacy-value');
  assert.equal(availabilityChecks, 1, 'legacy key migration should probe safeStorage only once');
  assert.deepEqual(calls, [['decrypt', 'old-cipher'], ['encrypt', 'legacy-value']]);
});

test('safeStorage encrypt probes availability once per operation and retries on the next operation', async () => {
  let availabilityChecks = 0;
  let available = true;
  const safe = loadSafeStorage({
    isAsyncEncryptionAvailable: async () => { availabilityChecks++; return available; },
    encryptStringAsync: async (value) => Buffer.from(`cipher:${value}`),
  }).safe;

  assert.equal((await safe.encryptString('first')).toString(), 'cipher:first');
  assert.equal(availabilityChecks, 1);
  available = false;
  await assert.rejects(safe.encryptString('second'), { code: 'SAFE_STORAGE_UNAVAILABLE' });
  assert.equal(availabilityChecks, 2, 'temporary unavailability must be checked again, not cached');
});

test('safeStorage fails closed when encryption is unavailable', async () => {
  let availabilityChecks = 0;
  const safe = loadSafeStorage({
    isAsyncEncryptionAvailable: async () => { availabilityChecks++; return false; },
  }).safe;
  await assert.rejects(safe.encryptString('secret'), { code: 'SAFE_STORAGE_UNAVAILABLE' });
  assert.equal(availabilityChecks, 1);
  await assert.rejects(safe.decryptString(Buffer.from('cipher')), { code: 'SAFE_STORAGE_UNAVAILABLE' });
  assert.equal(availabilityChecks, 2);
});

test('safeStorage does not reinterpret invalid ciphertext as an empty value', async () => {
  const safe = loadSafeStorage({
    isAsyncEncryptionAvailable: async () => true,
    decryptStringAsync: async () => { throw new Error('bad ciphertext'); },
  }).safe;
  await assert.rejects(safe.decryptString(Buffer.from('bad')), { code: 'SAFE_STORAGE_DECRYPT_FAILED' });
});

test('Linux basic_text fallback can decrypt legacy data but never encrypt or rewrite secrets', async () => {
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'basic_text',
    decryptStringAsync: async () => ({ result: 'legacy-secret', shouldReEncrypt: true }),
    encryptStringAsync: async () => Buffer.from('cipher'),
  };
  const safe = loadSafeStorage(storage, 'linux').safe;
  assert.equal(await safe.isAvailable(), true);
  assert.equal(await safe.isSecureEncryptionAvailable(), false);
  await assert.rejects(safe.encryptString('new-secret'), {
    code: 'SAFE_STORAGE_INSECURE_BACKEND',
    message: /GNOME Keyring или KWallet/,
  });
  assert.deepEqual(await safe.decryptString(Buffer.from('legacy')), {
    result: 'legacy-secret',
    reEncrypted: null,
  });
});

test('Linux secret-store backend supports encrypting and key-rotation migration', async () => {
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    decryptStringAsync: async () => ({ result: 'legacy-secret', shouldReEncrypt: true }),
    encryptStringAsync: async (value) => Buffer.from(`protected:${value}`),
  };
  const safe = loadSafeStorage(storage, 'linux').safe;
  assert.equal(await safe.isSecureEncryptionAvailable(), true);
  assert.equal((await safe.encryptString('new-secret')).toString(), 'protected:new-secret');
  assert.equal((await safe.decryptString(Buffer.from('legacy'))).reEncrypted.toString(), 'protected:legacy-secret');
});

test('Linux fails closed when Electron cannot identify the selected key store', async () => {
  const safe = loadSafeStorage({
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async () => Buffer.from('cipher'),
  }, 'linux').safe;
  assert.equal(await safe.isSecureEncryptionAvailable(), false);
  await assert.rejects(safe.encryptString('secret'), { code: 'SAFE_STORAGE_INSECURE_BACKEND' });
});
