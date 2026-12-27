const fs = require('node:fs');
const path = require('node:path');
const { isSafeReleaseVersion } = require('./update-signature');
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

// Only call after verifying the signature. Optional notes must never block installation.
function signedReleaseNotes(manifest) {
  try {
    const yaml = require('js-yaml');
    const notes = yaml.load(manifest, { schema: yaml.JSON_SCHEMA })?.releaseNotes;
    return typeof notes === 'string' ? notes.trim() : '';
  } catch {
    return '';
  }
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

// NsisUpdater.quitAndInstall can quit before the async spawn error arrives.
// Start the same complete per-user NSIS package, never a path from the renderer.
function startWindowsInstaller(snapshot, version, spawnProcess = require('node:child_process').spawn, graceMs = 750) {
  return new Promise((resolve, reject) => {
    if (!snapshot?.file || !path.isAbsolute(snapshot.file) || !isSafeReleaseVersion(version) ||
        !fs.lstatSync(snapshot.file, { throwIfNoEntry: false })?.isFile() || path.basename(snapshot.file) !== `Sozvon-Setup-${version}.exe` ||
        !canInstallVerifiedPayload(snapshot, version)) {
      reject(Object.assign(new Error('Installer unavailable or changed'), { code: 'INVALID_INSTALLER' }));
      return;
    }
    const child = spawnProcess(snapshot.file, ['--updated', '/S', '--force-run'], {
      detached: true, windowsHide: true, stdio: 'ignore',
    });
    let timer;
    function failed(error) {
      clearTimeout(timer);
      reject(error);
    }
    function earlyExit() {
      failed(Object.assign(new Error('Installer exited before handoff'), { code: 'INSTALLER_EXIT' }));
    }
    child.once('error', failed);
    child.once('exit', earlyExit);
    child.once('spawn', () => {
      // The installer waits for this client to exit. Detect immediate failure
      // without waiting for installation to finish and deadlocking the two.
      timer = setTimeout(() => {
        child.removeListener('exit', earlyExit);
        resolve(child);
      }, graceMs);
    });
  });
}

function updaterErrorAction(message, alreadyRetried) {
  if (/404|cannot find|not found/i.test(String(message || ''))) {
    return { state: 'error', retry: false, retried: false };
  }
  return { state: 'error', retry: !alreadyRetried, retried: !alreadyRetried };
}

module.exports = { configureWindowsUpdater, signedReleaseNotes, shareCandidateCheck, canCheckForUpdates, startWindowsInstaller, updaterErrorAction };
