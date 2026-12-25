const fs = require('node:fs');
const path = require('node:path');
const { canInstallVerifiedPayload } = require('./download-verifier');

// setFeedURL affects discovery only. NSIS also reads app-update.yml when
// creating its download cache and checking the configured publisher.
function configureWindowsUpdater(updater, resources, url) {
  // Sozvon publishes a complete NSIS installer, never a separate web package.
  updater.disableWebInstaller = true;
  try {
    fs.statSync(path.join(resources, 'app-update.yml'));
  } catch (error) {
    if (error.code === 'ENOENT') updater.updateConfigPath = path.join(__dirname, 'assets', 'windows-update.yml');
  }
  updater.setFeedURL({ provider: 'generic', url });
}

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

module.exports = { configureWindowsUpdater, shareCandidateCheck, canCheckForUpdates, canInstallStartupPayload, updaterErrorAction };
