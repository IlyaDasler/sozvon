const fs = require('node:fs');
const path = require('node:path');

function sha512Base64(file) {
  return require('node:crypto').createHash('sha512').update(fs.readFileSync(file)).digest('base64');
}

function snapshotDownload(info, hashFile = sha512Base64) {
  const file = path.resolve(String(info?.downloadedFile || ''));
  const version = String(info?.version || '');
  if (!version || !info?.downloadedFile) throw new Error('Не указан файл или версия обновления');
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error('Файл обновления недоступен');
  const digest = hashFile(file);
  return Object.freeze({ version, file, digest, key: `${version}\0${file}\0${digest}` });
}

/** Concurrent callers for the same exact payload share both success and failure. */
function createDownloadVerifier(verify, { hashFile = sha512Base64 } = {}) {
  const results = new Map();
  return function verifyDownloaded(info, suppliedSnapshot) {
    let snapshot;
    try {
      snapshot = suppliedSnapshot || snapshotDownload(info, hashFile);
    } catch (error) {
      return Promise.reject(error);
    }
    const existing = results.get(snapshot.key);
    if (existing) return existing;
    const promise = Promise.resolve().then(() => verify(snapshot, info)).then(() => snapshot);
    results.set(snapshot.key, promise);
    // A failed manifest/network check can be retried later, but all callers that
    // overlap this attempt see the same rejection. Never let one concurrent
    // caller turn a failed validation into a success.
    promise.catch(() => {
      if (results.get(snapshot.key) === promise) results.delete(snapshot.key);
    });
    return promise;
  };
}

function isSameDownloadedPayload(snapshot, hashFile = sha512Base64) {
  if (!snapshot?.file || !snapshot?.digest) return false;
  try {
    return fs.statSync(snapshot.file).isFile() && hashFile(snapshot.file) === snapshot.digest;
  } catch {
    return false;
  }
}

function deleteDownloadedPayloadIfUnchanged(snapshot, unlink = fs.unlinkSync, hashFile = sha512Base64) {
  if (!isSameDownloadedPayload(snapshot, hashFile)) return false;
  try {
    unlink(snapshot.file);
    return true;
  } catch {
    return false;
  }
}

function canInstallVerifiedPayload(snapshot, currentVersion, hashFile = sha512Base64) {
  return Boolean(snapshot && snapshot.version === String(currentVersion || '') && isSameDownloadedPayload(snapshot, hashFile));
}

function isCurrentDownloadVersion(infoVersion, expectedVersion, currentVersion) {
  const info = String(infoVersion || '');
  const expected = String(expectedVersion || '');
  return Boolean(expected && info === expected && String(currentVersion || '') === expected);
}

module.exports = {
  createDownloadVerifier,
  snapshotDownload,
  isSameDownloadedPayload,
  deleteDownloadedPayloadIfUnchanged,
  canInstallVerifiedPayload,
  isCurrentDownloadVersion,
};
