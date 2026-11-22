// OS-backed secret storage. IPC is asynchronous so renderer startup never
// blocks on Keychain/DPAPI; existing synchronous ciphertext remains readable.
const { app, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const storage = require('./safe-storage');
const { atomicReplaceFile } = require('./atomic-file');

const identityFile = () => path.join(app.getPath('userData'), 'e2ee-identity.bin');

function registerVault(ipc = ipcMain) {
  ipc.handle('vault:seal', async (_event, text) => {
    try {
      return (await storage.encryptString(String(text))).toString('base64');
    } catch (error) {
      if (error.code === 'SAFE_STORAGE_UNAVAILABLE') return null;
      throw error;
    }
  });
  ipc.handle('vault:open', async (_event, sealed) => {
    let decrypted;
    try {
      decrypted = await storage.decryptString(Buffer.from(String(sealed), 'base64'));
    } catch (error) {
      if (error.code === 'SAFE_STORAGE_DECRYPT_FAILED') return { ok: false, value: null, sealed: null };
      throw error;
    }
    return { ok: true, value: decrypted.result, sealed: decrypted.reEncrypted?.toString('base64') || null };
  });
  ipc.handle('identity:save', async (_event, text) => {
    try {
      const encrypted = await storage.encryptString(String(text));
      atomicReplaceFile(identityFile(), encrypted);
      return true;
    } catch {
      return false;
    }
  });
  ipc.handle('identity:load', async () => {
    const file = identityFile();
    try {
      const encrypted = fs.readFileSync(file);
      const decrypted = await storage.decryptString(encrypted);
      if (decrypted.reEncrypted) atomicReplaceFile(file, decrypted.reEncrypted);
      return decrypted.result;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  });
}

module.exports = { registerVault };
