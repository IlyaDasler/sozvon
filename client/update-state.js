const { canInstallVerifiedPayload } = require('./download-verifier');

function canCheckForUpdates(status) {
  return status?.state !== 'checking' && status?.state !== 'downloading' && status?.state !== 'ready';
}

function canInstallStartupPayload(platform, result, snapshot, currentVersion, hashFile) {
  return platform !== 'darwin' && result === 'install' &&
    canInstallVerifiedPayload(snapshot, currentVersion, hashFile);
}

function updaterErrorAction(message, alreadyRetried) {
  if (/404|cannot find|not found/i.test(String(message || ''))) {
    return { state: 'latest', retry: false, retried: false };
  }
  return { state: 'error', retry: !alreadyRetried, retried: !alreadyRetried };
}

module.exports = { canCheckForUpdates, canInstallStartupPayload, updaterErrorAction };
