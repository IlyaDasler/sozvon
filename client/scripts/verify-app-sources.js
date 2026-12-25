const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

// Check the source tree, not the ASAR listing: a missing module must fail the build.
// ASAR expects native separators when descending through nested directories.
module.exports = function verifyAppSources(archive, root) {
  const sources = fs.readdirSync(root).filter((file) => file.endsWith('.js'));
  const renderer = path.join(root, 'renderer');
  for (const relative of fs.readdirSync(renderer, { recursive: true })) {
    const file = path.join('renderer', relative);
    if (fs.statSync(path.join(root, file)).isFile()) sources.push(file);
  }
  for (const file of sources) {
    const bundled = asar.extractFile(archive, file);
    if (!fs.readFileSync(path.join(root, file)).equals(bundled)) {
      throw new Error('В app.asar устарел файл ' + file);
    }
  }
  return sources.length;
};
