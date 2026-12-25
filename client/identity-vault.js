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
const serializeRatchetMutation = createSerialQueue();
const serializeIdentityMutation = createSerialQueue();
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
  child.on('error', (type) => {
    if (worker !== child) return;
    const err = new Error(`identity utility: ${type || 'error'}`);
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(err);
    }
    pending.clear();
    if (worker === child) {
      worker = null;
      initialization = null;
    }
  });
  child.on('exit', () => {
    if (worker !== child) return;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error('identity worker stopped'));
    }
    pending.clear();
    if (worker === child) {
      worker = null;
      initialization = null;
    }
  });
  return child;
}

function rpc(op, data = {}) {
  return new Promise((resolve, reject) => {
    try {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('identity worker timeout'));
      }, 30_000);
      pending.set(id, { resolve, reject, timer });
      startWorker().postMessage({ id, op, ...data });
    } catch (err) {
      reject(err);
    }
  });
}

async function readEncryptedJson(file, maxBytes, label) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error(`Файл ${label} слишком большой или повреждён`);
  const decrypted = await storage.decryptString(fs.readFileSync(file));
  if (decrypted.reEncrypted) atomicReplaceFile(file, decrypted.reEncrypted);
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

async function persist() {
  if (!(await storage.isAvailable())) return false;
  try {
    const entries = await rpc('exportAll');
    const packed = JSON.stringify({ entries });
    const file = filePath();
    atomicReplaceFile(file, await storage.encryptString(packed));
    return true;
  } catch {
    return false;
  }
}

async function mutateIdentity(op, context, data = {}) {
  await loadFile();
  return serializeIdentityMutation(() => persistMutation({
    snapshot: () => rpc('exportAll'),
    mutate: () => rpc(op, { context, ...data }),
    persist,
    restore: (entries) => rpc('vault-replace-all', { entries }),
    failureMessage: 'Не удалось безопасно сохранить ключ устройства. Повторите действие.',
  }));
}

async function persistRatchets() {
  // A missing OS key store is a recoverable/user-facing save failure, not a
  // main-process error. Returning false lets persistMutation roll back state
  // without emitting a console message for every ratchet operation.
  if (!(await storage.isAvailable())) return false;
  try {
    const entries = await rpc('ratchet-export');
    const file = ratchetPath();
    atomicReplaceFile(file, await storage.encryptString(JSON.stringify({ entries })));
    return true;
  } catch {
      return false;
  }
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
  return serializeRatchetMutation(() => persistMutation({
    snapshot: () => rpc('ratchet-export-one', { context, conv }),
    mutate: () => rpc(op, { context, conv, ...data }),
    persist: persistRatchets,
    restore: (entry) => rpc('ratchet-restore-one', { context, conv, entry }),
    failureMessage: 'Не удалось безопасно сохранить состояние шифрования. Повторите действие.',
  }));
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
  ipc.handle('identity-vault:load', (_event, context) => load(context || {}));
  ipc.handle('identity-vault:import', (_event, context, identity) => importFor(context || {}, identity));
  ipc.handle('identity-vault:generate', (_event, context) => generateFor(context || {}));
  ipc.handle('identity-vault:prekey', (_event, context) => ensurePrekey(context || {}));
  ipc.handle('identity-vault:x3dh-init', (_event, context, bundle) => x3dhInitiator(context || {}, bundle));
  ipc.handle('identity-vault:x3dh-respond', (_event, context, identity, ephemeral) => x3dhResponder(context || {}, String(identity), String(ephemeral)));
  ipc.handle('identity-vault:x3dh-verify', (_event, bundle, serverPublicKey) => verifyX3dhBundle(bundle, String(serverPublicKey)));
  ipc.handle('identity-vault:ratchet-init', (_event, context, conv, root, role) => ratchetInit(context || {}, String(conv), String(root), String(role)));
  ipc.handle('identity-vault:ratchet-ensure-static', (_event, context, conv, root, role, remotePublic) => ratchetEnsureStatic(context || {}, String(conv), String(root), String(role), String(remotePublic)));
  ipc.handle('identity-vault:ratchet-rotate', (_event, context, conv) => ratchetRotate(context || {}, String(conv)));
  ipc.handle('identity-vault:ratchet-handshake', (_event, context, conv, remotePublic) => ratchetHandshake(context || {}, String(conv), String(remotePublic)));
  ipc.handle('identity-vault:ratchet-encrypt', (_event, context, conv, payload, aad) => ratchetEncrypt(context || {}, String(conv), payload, String(aad)));
  ipc.handle('identity-vault:ratchet-decrypt', (_event, context, conv, envelope, aad) => ratchetDecrypt(context || {}, String(conv), envelope, String(aad)));
  ipc.handle('identity-vault:ratchet-encrypt-with-key', (_event, context, conv, payload, aad) => ratchetEncryptWithKey(context || {}, String(conv), payload, String(aad)));
  ipc.handle('identity-vault:ratchet-decrypt-with-key', (_event, context, conv, envelope, aad) => ratchetDecryptWithKey(context || {}, String(conv), envelope, String(aad)));
  ipc.handle('identity-vault:ratchet-decrypt-with-message-key', (_event, envelope, aad, messageKey) => ratchetDecryptWithMessageKey(envelope, String(aad), String(messageKey)));
  ipc.handle('identity-vault:open', (_event, context, sealed) => open(context || {}, String(sealed)));
  ipc.handle('identity-vault:cache-seal', (_event, context, text) => cacheSeal(context || {}, String(text)));
  ipc.handle('identity-vault:cache-open', (_event, context, blob) => cacheOpen(context || {}, String(blob)));
  ipc.handle('identity-vault:wrap-backup', (_event, context, password, userId) => wrapBackup(context || {}, String(password), Number(userId)));
  ipc.handle('identity-vault:unwrap-backup', (_event, context, backup, password, userId) => unwrapBackup(context || {}, backup, String(password), Number(userId)));
  ipc.handle('identity-vault:accept-backup', (_event, context, candidateToken) => acceptBackup(context || {}, String(candidateToken)));
  ipc.handle('identity-vault:discard-backup', (_event, candidateToken) => discardBackup(String(candidateToken)));
  ipc.handle('identity-vault:clear', async () => {
    await loadFile();
    await rpc('clear');
    return true;
  });
}

module.exports = { registerIdentityVault };
