const { canInstallVerifiedPayload } = require('./download-verifier');

function canCheckForUpdates(status) {
  return !['checking', 'downloading', 'unpacking', 'ready', 'installing'].includes(status?.state);
}

function canInstallStartupPayload(platform, result, snapshot, currentVersion, hashFile) {
  return platform !== 'darwin' && result === 'install' &&
    canInstallVerifiedPayload(snapshot, currentVersion, hashFile);
}

function updaterErrorAction(message, alreadyRetried) {
  if (/404|cannot find|not found/i.test(String(message || ''))) {
    return { state: 'error', retry: false, retried: false };
  }
  return { state: 'error', retry: !alreadyRetried, retried: !alreadyRetried };
}

module.exports = { canCheckForUpdates, canInstallStartupPayload, updaterErrorAction };
