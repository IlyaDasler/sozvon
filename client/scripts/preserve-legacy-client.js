const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

// Run in Node before the installer replaces the previous copy. Keep the
// unpacked worker and its dependencies alongside the archive for Electron.
function preserveLegacyClient(archive, temporaryRoot) {
  const snapshot = path.join(temporaryRoot, 'legacy-395');
  const copy = path.join(snapshot, 'app.asar');
  fs.mkdirSync(snapshot);
  fs.copyFileSync(archive, copy, fs.constants.COPYFILE_EXCL);
  fs.cpSync(archive + '.unpacked', copy + '.unpacked', { recursive: true, errorOnExist: true, force: false });
  try {
    if (JSON.parse(asar.extractFile(copy, 'package.json')).version !== '3.9.5')
      throw new Error('Expected the published 3.9.5 client');
    if (!fs.statSync(path.join(copy + '.unpacked', 'identity-worker.js')).isFile())
      throw new Error('Expected the unpacked identity worker');
  } finally {
    asar.uncache(copy);
  }
  return copy;
}

module.exports = { preserveLegacyClient };
