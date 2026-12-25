// PrivateJwk живёт в отдельном worker-процессе. Main хранит только
// зашифрованный файл и проксирует узкие операции.
const { app, ipcMain, utilityProcess } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const storage = require('./safe-storage');
const { atomicReplaceFile } = require('./atomic-file');
const { createSerialQueue, persistMutation } = require('./ratchet-mutation');
const { createIdentityOpenRateLimit } = require('./identity-open-rate-limit');

const filePath = () => path.join(app.getPath('userData'), 'e2ee-identity-v2.bin');
const ratchetPath = () => path.join(app.getPath('userData'), 'e2ee-ratchet-v1.bin');
const MAX_IDENTITY_FILE_BYTES = 16 * 1024 * 1024;
const MAX_RATCHET_FILE_BYTES = 64 * 1024 * 1024;
let worker = null;
let seq = 0;
let initialization = null;
// A profile switch must wait for durable writes. The next operation must
// reload both files before taking a snapshot or generating a different key.
const serializeVault = createSerialQueue();
const pending = new Map();

function workerPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'app.asar.unpacked', 'identity-worker.js');
  return path.join(__dirname, 'identity-worker.js');
}

function startWorker() {
  if (worker) return worker;
  const child = utilityProcess.fork(workerPath(), [], { serviceName: 'Sozvon identity' });
  worker = child;
  child.on('message', (message) => {
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    clearTimeout(item.timer);
    if (message.ok) item.resolve(message.result);
    else item.reject(new Error(message.error || 'identity worker error'));
  });
  function disconnected(error) {
    if (worker !== child) return;
    worker = null;
    initialization = null;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
  }
  child.on('error', type => disconnected(new Error(`identity utility: ${type || 'error'}`)));
  child.on('exit', () => disconnected(new Error('identity worker stopped')));
  return child;
}

function rpc(op, data = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('identity worker timeout'));
    }, 30_000);
    pending.set(id, { resolve, reject, timer });
    try {
      // Never restart into an empty worker midway through a mutation.
      const target = op === 'init' || op === 'x3dh-verify' || op === 'ratchet-decrypt-with-message-key'
        ? startWorker() : worker;
      if (!target) throw new Error('identity worker stopped');
      target.postMessage({ id, op, ...data });
    } catch (err) {
      pending.delete(id);
      clearTimeout(timer);
      reject(err);
    }
  });
}

async function readEncryptedJson(file, maxBytes, label) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error(`Файл ${label} слишком большой или повреждён`);
  const decrypted = await storage.decryptString(fs.readFileSync(file));
  if (decrypted.reEncrypted && decrypted.reEncrypted.length <= maxBytes) atomicReplaceFile(file, decrypted.reEncrypted);
  const json = decrypted.result;
  if (Buffer.byteLength(json, 'utf8') > maxBytes) throw new Error(`Файл ${label} слишком большой или повреждён`);
  return JSON.parse(json);
}

async function loadFile() {
  if (initialization) return initialization;
  initialization = (async () => {
    if (!(await storage.isAvailable())) {
      const error = new Error('Зашифрованное хранилище временно недоступно');
      error.code = 'SAFE_STORAGE_UNAVAILABLE';
      throw error;
    }
    let entries = [];
    const identityFile = filePath();
    if (fs.existsSync(identityFile)) {
      const packed = await readEncryptedJson(identityFile, MAX_IDENTITY_FILE_BYTES, 'ключей устройства');
      if (!Array.isArray(packed.entries)) throw new Error('Некорректный файл ключей устройства');
      entries = packed.entries;
    }
    await rpc('init', { entries });
    const ratchetsFile = ratchetPath();
    if (fs.existsSync(ratchetsFile)) {
      const packed = await readEncryptedJson(ratchetsFile, MAX_RATCHET_FILE_BYTES, 'состояния шифрования');
      if (!Array.isArray(packed.entries)) throw new Error('Некорректный файл состояния шифрования');
      await rpc('ratchet-import', { entries: packed.entries });
    }
  })().catch((error) => {
    initialization = null;
    throw error;
  });
  return initialization;
}

// Enforce the same limits as loadFile before replacing a usable snapshot.
async function saveSnapshot(op, file, maxBytes) {
  try {
    const entries = await rpc(op);
    const packed = JSON.stringify({ entries });
    if (Buffer.byteLength(packed, 'utf8') > maxBytes) return false;
    const encrypted = await storage.encryptString(packed);
    if (encrypted.length > maxBytes) return false;
    atomicReplaceFile(file, encrypted);
    return true;
  } catch {
    return false;
  }
}

async function mutateIdentity(op, context, data = {}) {
  await loadFile();
  return persistMutation({
    snapshot: () => rpc('exportAll'),
    mutate: () => rpc(op, { context, ...data }),
    persist: () => saveSnapshot('exportAll', filePath(), MAX_IDENTITY_FILE_BYTES),
    restore: (entries) => rpc('vault-replace-all', { entries }),
    failureMessage: 'Не удалось безопасно сохранить ключ устройства. Повторите действие.',
  });
}

async function load(context) {
  await loadFile();
  return rpc('load', { context });
}

async function importFor(context, identity) {
  const result = await mutateIdentity('import', context, { identity });
  // A legacy file may still be the only copy for another server or account.
  const legacy = path.join(app.getPath('userData'), 'e2ee-identity.bin');
  try {
    if (fs.existsSync(legacy)) {
      const old = await readEncryptedJson(legacy, MAX_IDENTITY_FILE_BYTES, 'старого ключа');
      if (old.server === context.server && Number(old.userId) === Number(context.userId) &&
          old.identity?.publicKey === result.publicKey) fs.unlinkSync(legacy);
    }
  } catch {
    // The v2 vault is durable. Keep an unreadable legacy file for recovery.
  }
  return result;
}

async function mutateRatchet(op, context, conv, data = {}) {
  await loadFile();
  return persistMutation({
    snapshot: () => rpc('ratchet-export-one', { context, conv }),
    mutate: () => rpc(op, { context, conv, ...data }),
    persist: () => saveSnapshot('ratchet-export', ratchetPath(), MAX_RATCHET_FILE_BYTES),
    restore: (entry) => rpc('ratchet-restore-one', { context, conv, entry }),
    failureMessage: 'Не удалось безопасно сохранить состояние шифрования. Повторите действие.',
  });
}

function ratchetInit(context, conv, root, role) { return mutateRatchet('ratchet-init', context, conv, { root, role }); }
function ratchetEnsureStatic(context, conv, root, role, remotePublic) { return mutateRatchet('ratchet-ensure-static', context, conv, { root, role, remotePublic }); }
function ratchetHandshake(context, conv, remotePublic) { return mutateRatchet('ratchet-handshake', context, conv, { remotePublic }); }
function ratchetRotate(context, conv) { return mutateRatchet('ratchet-rotate', context, conv); }
function ratchetEncrypt(context, conv, payload, aad) { return mutateRatchet('ratchet-encrypt', context, conv, { payload, aad }); }
function ratchetDecrypt(context, conv, envelope, aad) { return mutateRatchet('ratchet-decrypt', context, conv, { envelope, aad }); }
function ratchetEncryptWithKey(context, conv, payload, aad) { return mutateRatchet('ratchet-encrypt-with-key', context, conv, { payload, aad }); }
function ratchetDecryptWithKey(context, conv, envelope, aad) { return mutateRatchet('ratchet-decrypt-with-key', context, conv, { envelope, aad }); }
function ratchetDecryptWithMessageKey(envelope, aad, messageKey) { return rpc('ratchet-decrypt-with-message-key', { envelope, aad, messageKey }); }

async function verifyX3dhBundle(bundle, serverPublicKey) {
  return rpc('x3dh-verify', { bundle, serverPublicKey });
}

async function x3dhInitiator(context, bundle) {
  await loadFile();
  return rpc('x3dh-init', { context, bundle });
}

async function x3dhResponder(context, initiatorIdentityPublic, initiatorEphemeralPublic) {
  await loadFile();
  return rpc('x3dh-respond', { context, initiatorIdentityPublic, initiatorEphemeralPublic });
}

async function ensurePrekey(context) {
  return mutateIdentity('prekey', context);
}

async function generateFor(context) {
  return mutateIdentity('generate', context);
}

const allowIdentityOpen = createIdentityOpenRateLimit();

async function open(context, sealed) {
  await loadFile();
  // Ограничиваем массовое открытие ключей переписок: XSS не должен
  // выгружать всю историю одним циклом IPC-вызовов. Лимит общий для процесса:
  // IPC-контекст приходит из renderer и не должен позволять обходить квоту.
  if (!allowIdentityOpen()) throw new Error('Слишком много открытий ключей, подождите минуту');
  return rpc('open', { context, sealed });
}

async function cacheSeal(context, text) { await loadFile(); return rpc('cache-seal', { context, text }); }
async function cacheOpen(context, blob) { await loadFile(); return rpc('cache-open', { context, blob }); }

async function wrapBackup(context, password, userId) {
  await loadFile();
  return rpc('wrap', { context, password, userId });
}

async function unwrapBackup(context, backup, password, userId) {
  await loadFile();
  return rpc('unwrap', { context, backup, password, userId });
}

async function acceptBackup(context, candidateToken) {
  return mutateIdentity('accept-backup', context, { candidateToken });
}

async function discardBackup(candidateToken) {
  await loadFile();
  return rpc('discard-backup', { candidateToken });
}

function registerIdentityVault(ipc = ipcMain) {
  const handle = (channel, action) => ipc.handle(channel, (...args) => serializeVault(() => action(...args)));
  handle('identity-vault:load', (_event, context) => load(context || {}));
  handle('identity-vault:import', (_event, context, identity) => importFor(context || {}, identity));
  handle('identity-vault:generate', (_event, context) => generateFor(context || {}));
  handle('identity-vault:prekey', (_event, context) => ensurePrekey(context || {}));
  handle('identity-vault:x3dh-init', (_event, context, bundle) => x3dhInitiator(context || {}, bundle));
  handle('identity-vault:x3dh-respond', (_event, context, identity, ephemeral) => x3dhResponder(context || {}, String(identity), String(ephemeral)));
  handle('identity-vault:x3dh-verify', (_event, bundle, serverPublicKey) => verifyX3dhBundle(bundle, String(serverPublicKey)));
  handle('identity-vault:ratchet-init', (_event, context, conv, root, role) => ratchetInit(context || {}, String(conv), String(root), String(role)));
  handle('identity-vault:ratchet-ensure-static', (_event, context, conv, root, role, remotePublic) => ratchetEnsureStatic(context || {}, String(conv), String(root), String(role), String(remotePublic)));
  handle('identity-vault:ratchet-rotate', (_event, context, conv) => ratchetRotate(context || {}, String(conv)));
  handle('identity-vault:ratchet-handshake', (_event, context, conv, remotePublic) => ratchetHandshake(context || {}, String(conv), String(remotePublic)));
  handle('identity-vault:ratchet-encrypt', (_event, context, conv, payload, aad) => ratchetEncrypt(context || {}, String(conv), payload, String(aad)));
  handle('identity-vault:ratchet-decrypt', (_event, context, conv, envelope, aad) => ratchetDecrypt(context || {}, String(conv), envelope, String(aad)));
  handle('identity-vault:ratchet-encrypt-with-key', (_event, context, conv, payload, aad) => ratchetEncryptWithKey(context || {}, String(conv), payload, String(aad)));
  handle('identity-vault:ratchet-decrypt-with-key', (_event, context, conv, envelope, aad) => ratchetDecryptWithKey(context || {}, String(conv), envelope, String(aad)));
  handle('identity-vault:ratchet-decrypt-with-message-key', (_event, envelope, aad, messageKey) => ratchetDecryptWithMessageKey(envelope, String(aad), String(messageKey)));
  handle('identity-vault:open', (_event, context, sealed) => open(context || {}, String(sealed)));
  handle('identity-vault:cache-seal', (_event, context, text) => cacheSeal(context || {}, String(text)));
  handle('identity-vault:cache-open', (_event, context, blob) => cacheOpen(context || {}, String(blob)));
  handle('identity-vault:wrap-backup', (_event, context, password, userId) => wrapBackup(context || {}, String(password), Number(userId)));
  handle('identity-vault:unwrap-backup', (_event, context, backup, password, userId) => unwrapBackup(context || {}, backup, String(password), Number(userId)));
  handle('identity-vault:accept-backup', (_event, context, candidateToken) => acceptBackup(context || {}, String(candidateToken)));
  handle('identity-vault:discard-backup', (_event, candidateToken) => discardBackup(String(candidateToken)));
  handle('identity-vault:clear', async () => {
    initialization = null;
    if (worker) await rpc('clear');
    return true;
  });
}

module.exports = { registerIdentityVault };
