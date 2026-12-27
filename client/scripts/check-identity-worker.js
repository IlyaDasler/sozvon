const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

// The key process is started from app.asar.unpacked, outside Electron's ASAR loader.
module.exports = function checkIdentityWorker(root) {
  // Node resolves imports through the physical path (e.g. /var → /private/var on macOS).
  root = fs.realpathSync(root);
  const entry = path.join(root, 'identity-worker.js');
  const resolve = createRequire(entry).resolve;
  const files = [entry, ...['./renderer/identity-core', './renderer/x3dh', './renderer/ratchet-dh', 'hash-wasm'].map(id => resolve(id))];
  for (const file of files) {
    const relative = path.relative(root, fs.realpathSync(file));
    if (path.isAbsolute(relative) || relative.startsWith('..') || !fs.statSync(file).isFile()) {
      throw new Error('В сборке отсутствует файл хранилища ключей: ' + file);
    }
  }
  return files.map(file => path.relative(root, file));
};
