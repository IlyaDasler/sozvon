const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

// Check names only. Include dependencies and loose files in Resources,
// since electron-builder can copy files outside the archive.
function checkResource(name) {
  const parts = name.split(/[\\/]/);
  if (parts.some(part => /^(?:_tools|_backup|_e2e|_audit|e2e-logs|\.git|\.env|\.e2e-profile)(?:$|[-_.])/i.test(part)) ||
      /\.(?:pem|pfx|p12|key|log|bak|sqlite3?|db)(?:$|-(?:wal|shm|journal)$)/i.test(parts.at(-1))) {
    throw new Error('В сборке обнаружен локальный файл или каталог: ' + name);
  }
}

// Check the source tree, not the ASAR listing: a missing module must fail the build.
// ASAR expects native separators when descending through nested directories.
module.exports = function verifyAppSources(archive, root) {
  for (const name of asar.listPackage(archive)) checkResource(name);
  for (const name of fs.readdirSync(path.dirname(archive), { recursive: true })) checkResource(name);
  const sources = fs.readdirSync(root).filter((file) => file.endsWith('.js'));
  sources.push(path.join('native', 'capture', 'index.js'));
  for (const dir of ['renderer', 'assets']) {
    for (const relative of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      const file = path.join(dir, relative);
      if (fs.statSync(path.join(root, file)).isFile()) sources.push(file);
    }
  }
  for (const file of sources) {
    const bundled = asar.extractFile(archive, file);
    if (!fs.readFileSync(path.join(root, file)).equals(bundled)) {
      throw new Error('В app.asar устарел файл ' + file);
    }
  }
  return sources.length;
};
