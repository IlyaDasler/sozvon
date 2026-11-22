const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function loadSafeStorage(storage) {
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') return { safeStorage: storage };
    return originalLoad.call(this, request, parent, isMain);
  };
  try { return require('../safe-storage'); }
  finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../safe-storage')];
  }
}

test('safeStorage uses async APIs and re-encrypts legacy ciphertext when requested', async () => {
  const calls = [];
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    decryptStringAsync: async (bytes) => {
      calls.push(['decrypt', bytes.toString()]);
      return { result: 'legacy-value', shouldReEncrypt: true };
    },
    encryptStringAsync: async (value) => {
      calls.push(['encrypt', value]);
      return Buffer.from(`new:${value}`);
    },
  };
  const safe = loadSafeStorage(storage);
  const opened = await safe.decryptString(Buffer.from('old-cipher'));
  assert.equal(opened.result, 'legacy-value');
  assert.equal(opened.reEncrypted.toString(), 'new:legacy-value');
  assert.deepEqual(calls, [['decrypt', 'old-cipher'], ['encrypt', 'legacy-value']]);
});

test('safeStorage fails closed when encryption is unavailable', async () => {
  const safe = loadSafeStorage({ isAsyncEncryptionAvailable: async () => false });
  await assert.rejects(safe.encryptString('secret'), { code: 'SAFE_STORAGE_UNAVAILABLE' });
  await assert.rejects(safe.decryptString(Buffer.from('cipher')), { code: 'SAFE_STORAGE_UNAVAILABLE' });
});

test('safeStorage does not reinterpret invalid ciphertext as an empty value', async () => {
  const safe = loadSafeStorage({
    isAsyncEncryptionAvailable: async () => true,
    decryptStringAsync: async () => { throw new Error('bad ciphertext'); },
  });
  await assert.rejects(safe.decryptString(Buffer.from('bad')), { code: 'SAFE_STORAGE_DECRYPT_FAILED' });
});
