// Секрет устройства: привязывает сессию к этому компьютеру. В базе сервера
// хранится только SHA-256, сам секрет лежит в зашифрованном файле профиля.
const { app, ipcMain } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const storage = require('./safe-storage');
const { atomicReplaceFile } = require('./atomic-file');

const filePath = () => path.join(app.getPath('userData'), 'device-key.bin');
let cached = '';
let initializing = null;
const E2E_KEY = process.env.SOZVON_E2E_DEVICE_KEY || 'e2e-device-key';

async function read() {
  if (cached) return cached;
  // E2E credentials are accepted only by unpackaged test runs. Packaged apps
  // must always use the profile's encrypted, per-install device secret.
  if (!app.isPackaged && process.env.SOZVON_E2E === '1') {
    cached = E2E_KEY;
    return cached;
  }
  if (initializing) return initializing;
  initializing = loadOrCreate().finally(() => { initializing = null; });
  return initializing;
}

async function loadOrCreate() {
  if (!(await storage.isAvailable())) {
    const error = new Error('Зашифрованное хранилище временно недоступно');
    error.code = 'SAFE_STORAGE_UNAVAILABLE';
    throw error;
  }
  const file = filePath();
  try {
    const decrypted = await storage.decryptString(fs.readFileSync(file));
    if (!decrypted.result) throw new Error('Файл ключа устройства пуст');
    if (decrypted.reEncrypted) atomicReplaceFile(file, decrypted.reEncrypted);
    cached = decrypted.result;
    return cached;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const generated = crypto.randomBytes(32).toString('base64url');
  const encrypted = await storage.encryptString(generated);
  atomicReplaceFile(filePath(), encrypted);
  cached = generated;
  return cached;
}

function registerDeviceKey(ipc = ipcMain) {
  ipc.handle('device:key', () => read());
}

module.exports = { registerDeviceKey };
