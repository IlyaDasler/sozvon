const fs = require('node:fs');
const path = require('node:path');
const { assetName, hashFileSha512Base64 } = require('../mac-update');
const { load } = require('js-yaml');
const { updateInfoMatchesSignedManifest } = require('../update-signature');

// Validate both processor families before the server signs the generated feed.
// The end-to-end installation can only run on the runner's own architecture.
module.exports = async function checkMacFeed(dist, version) {
  const text = fs.readFileSync(path.join(dist, 'latest-mac.yml'), 'utf8');
  const info = load(text);
  if (info?.version !== version || !updateInfoMatchesSignedManifest(info, text)) {
    throw new Error('latest-mac.yml не соответствует версии или формату обновлятора');
  }
  require('./prepare-release-notes').verifyReleaseNotes(info, version);
  for (const arch of ['x64', 'arm64']) {
    const zip = assetName(version, arch);
    for (const name of [zip, zip.replace(/\.zip$/, '.dmg')]) {
      const entries = info.files.filter(file => file.url === name);
      if (entries.length !== 1) throw new Error('Ожидалась ровно одна запись для ' + name);
      const file = path.join(dist, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size !== entries[0].size || await hashFileSha512Base64(file) !== entries[0].sha512) {
        throw new Error('Размер или SHA-512 не совпадает с latest-mac.yml для ' + name);
      }
    }
  }
  if (info.files.length !== 4) throw new Error('В latest-mac.yml есть посторонние файлы');
};
