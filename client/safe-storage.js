'use strict';

const { safeStorage } = require('electron');

function storageError(message, code, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function createSafeStorage(storage) {
  async function isAvailable() {
    try {
      return await storage.isAsyncEncryptionAvailable();
    } catch {
      return false;
    }
  }

  async function encryptString(value) {
    if (!(await isAvailable())) {
      throw storageError('Зашифрованное хранилище временно недоступно', 'SAFE_STORAGE_UNAVAILABLE');
    }
    try {
      return await storage.encryptStringAsync(String(value));
    } catch (cause) {
      throw storageError('Не удалось зашифровать данные устройства', 'SAFE_STORAGE_UNAVAILABLE', cause);
    }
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
    const reEncrypted = decrypted.shouldReEncrypt ? await encryptString(decrypted.result) : null;
    return { result: decrypted.result, reEncrypted };
  }

  return Object.freeze({ isAvailable, encryptString, decryptString });
}

module.exports = { ...createSafeStorage(safeStorage), createSafeStorage };
