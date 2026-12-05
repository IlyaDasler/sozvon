'use strict';

const { safeStorage } = require('electron');
const LINUX_SECRET_STORES = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']);

function storageError(message, code, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function createSafeStorage(storage, platform = process.platform) {
  async function isAvailable() {
    try {
      return await storage.isAsyncEncryptionAvailable();
    } catch {
      return false;
    }
  }

  async function isSecureEncryptionAvailable() {
    if (!(await isAvailable())) return false;
    return hasSecureEncryptionBackend();
  }

  function hasSecureEncryptionBackend() {
    if (platform !== 'linux') return true;
    if (typeof storage.getSelectedStorageBackend !== 'function') return false;
    try {
      // Chromium's Linux async fallback uses the legacy fixed-key `v10`
      // provider. It keeps old ciphertext readable, but is not suitable for
      // persisting new device secrets or E2EE keys.
      return LINUX_SECRET_STORES.has(storage.getSelectedStorageBackend());
    } catch {
      return false;
    }
  }

  async function encryptAvailable(value) {
    if (!hasSecureEncryptionBackend()) {
      throw storageError(
        'Защищённое хранилище Linux недоступно. Настройте GNOME Keyring или KWallet и перезапустите приложение',
        'SAFE_STORAGE_INSECURE_BACKEND'
      );
    }
    try {
      return await storage.encryptStringAsync(String(value));
    } catch (cause) {
      throw storageError('Не удалось зашифровать данные устройства', 'SAFE_STORAGE_UNAVAILABLE', cause);
    }
  }

  async function encryptString(value) {
    if (!(await isAvailable())) {
      throw storageError('Зашифрованное хранилище временно недоступно', 'SAFE_STORAGE_UNAVAILABLE');
    }
    return encryptAvailable(value);
  }

  async function decryptString(encrypted) {
    if (!(await isAvailable())) {
      throw storageError('Зашифрованное хранилище временно недоступно', 'SAFE_STORAGE_UNAVAILABLE');
    }
    let decrypted;
    try {
      decrypted = await storage.decryptStringAsync(encrypted);
    } catch (cause) {
      throw storageError('Не удалось открыть зашифрованные данные устройства', 'SAFE_STORAGE_DECRYPT_FAILED', cause);
    }
    if (typeof decrypted?.result !== 'string') {
      throw storageError('Зашифрованные данные устройства повреждены', 'SAFE_STORAGE_DECRYPT_FAILED');
    }
    const reEncrypted = decrypted.shouldReEncrypt && hasSecureEncryptionBackend()
      ? await encryptAvailable(decrypted.result)
      : null;
    return { result: decrypted.result, reEncrypted };
  }

  return Object.freeze({ isAvailable, isSecureEncryptionAvailable, encryptString, decryptString });
}

module.exports = { ...createSafeStorage(safeStorage), createSafeStorage };
