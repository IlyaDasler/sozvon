const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');

class UtilityProcess extends EventEmitter {
  constructor(workerPath) {
    super();
    const { Worker } = require('node:worker_threads');
    this.worker = new Worker(workerPath);
    this.worker.on('message', (message) => this.emit('message', message));
    this.worker.on('error', (error) => this.emit('error', error.message, '', error));
    this.worker.on('exit', (code) => this.emit('exit', code));
  }

  postMessage(message) { this.worker.postMessage(message); }
}

test('identity vault persists before success, rolls back failed writes, and reloads after worker restart', async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-identity-vault-'));
  const utilityProcesses = [];
  const handlers = new Map();
  const electron = {
    app: { isPackaged: false, getPath: () => userData },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (value) => Buffer.from(`encrypted:${value}`),
      decryptStringAsync: async (value) => {
        const packed = Buffer.from(value).toString('utf8');
        if (!packed.startsWith('encrypted:')) throw new Error('invalid encrypted fixture');
        return { result: packed.slice('encrypted:'.length), shouldReEncrypt: false };
      },
    },
    utilityProcess: {
      fork: (workerPath) => {
        const child = new UtilityProcess(workerPath);
        utilityProcesses.push(child);
        return child;
      },
    },
  };

  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  let vaultModule;
  try {
    vaultModule = require('../identity-vault');
  } finally {
    Module._load = originalLoad;
  }
  t.after(async () => {
    await Promise.all(utilityProcesses.map((child) => child.worker.terminate().catch(() => {})));
    fs.rmSync(userData, { recursive: true, force: true });
    delete require.cache[require.resolve('../identity-vault')];
  });

  vaultModule.registerIdentityVault(electron.ipcMain);
  const invoke = (name, ...args) => handlers.get(`identity-vault:${name}`)({}, ...args);
  const context = { server: 'https://audit.invalid', userId: 77 };
  const identity = await invoke('generate', context);
  const identityPath = path.join(userData, 'e2ee-identity-v2.bin');
  const beforeFailedWrite = fs.readFileSync(identityPath);

  const legacyPath = path.join(userData, 'e2ee-identity.bin');
  const snapshot = JSON.parse((await electron.safeStorage.decryptStringAsync(beforeFailedWrite)).result).entries[0];
  const unrelated = { server: 'another.invalid', userId: context.userId, identity: snapshot.identity };
  fs.writeFileSync(legacyPath, await electron.safeStorage.encryptStringAsync(JSON.stringify(unrelated)));
  await invoke('import', context, snapshot.identity);
  assert.ok(fs.existsSync(legacyPath), 'unrelated server must retain its legacy file');
  fs.writeFileSync(legacyPath, await electron.safeStorage.encryptStringAsync(JSON.stringify({ ...context, identity: snapshot.identity })));
  await invoke('import', context, snapshot.identity);
  assert.ok(!fs.existsSync(legacyPath), 'migrated legacy identity no longer needed');

  const originalWriteFileSync = fs.writeFileSync;
  fs.writeFileSync = function writeFileSync(file, ...args) {
    if (String(file).endsWith('.tmp')) throw new Error('simulated disk full');
    return originalWriteFileSync.call(this, file, ...args);
  };
  try {
    await assert.rejects(invoke('prekey', context), /сохранить ключ устройства/);
  } finally {
    fs.writeFileSync = originalWriteFileSync;
  }
  assert.deepEqual(fs.readFileSync(identityPath), beforeFailedWrite);

  const prekey = await invoke('prekey', context);
  assert.ok(prekey.publicKey);
  const persisted = JSON.parse((await electron.safeStorage.decryptStringAsync(fs.readFileSync(identityPath))).result);
  assert.equal(persisted.entries.length, 1);
  assert.equal(persisted.entries[0].identity.signedPrekey.publicKey, prekey.publicKey);

  await utilityProcesses.at(-1).worker.terminate();
  const reloaded = await invoke('load', context);
  assert.equal(reloaded.publicKey, identity.publicKey);

  const cache = await invoke('cache-seal', context, JSON.stringify({ text: 'cached' }));
  assert.equal(await invoke('cache-open', context, cache), JSON.stringify({ text: 'cached' }));
  const separator = cache.indexOf('.') + 1;
  const corruptedCache = `${cache.slice(0, separator)}${cache[separator] === 'A' ? 'B' : 'A'}${cache.slice(separator + 1)}`;
  assert.equal(await invoke('cache-open', context, corruptedCache), null);
});
