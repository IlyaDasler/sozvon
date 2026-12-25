const { canInstallVerifiedPayload } = require('./download-verifier');

// The splash and main window listen to the same update-available event.
// Both must see the same verification result even if the feed changes.
function shareCandidateCheck(verify) {
  const pending = new WeakMap();
  return (info) => {
    if (!info || typeof info !== 'object') return Promise.reject(new Error('Нет данных об обновлении'));
    const existing = pending.get(info);
    if (existing) return existing;
    const check = Promise.resolve().then(() => verify(info)).finally(() => pending.delete(info));
    pending.set(info, check);
    return check;
  };
}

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

module.exports = { shareCandidateCheck, canCheckForUpdates, canInstallStartupPayload, updaterErrorAction };
