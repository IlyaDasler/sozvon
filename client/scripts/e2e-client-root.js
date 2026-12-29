const fs = require('node:fs');
const path = require('node:path');

// Explicit compatibility fixtures still take precedence over the package under test.
const sourceRoot = path.resolve(__dirname, '..');
const clientRoot = process.env.E2E_PACKAGED_ROOT || sourceRoot;
function checkArchive(root, version) {
  if (!path.isAbsolute(root) || path.basename(root) !== 'app.asar' || !require('original-fs').statSync(root).isFile())
    throw new Error('Expected an absolute app.asar path');
  const packagedVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  if (packagedVersion !== version) throw new Error('Unexpected packaged client version ' + packagedVersion);
  console.log('E2E renderer: app.asar ' + packagedVersion);
}
if (clientRoot !== sourceRoot) {
  const beforeSwap = process.env.SOZVON_E2E_SCENARIO === 'e2e-upgrade-history' && process.env.E2E_HISTORY_STAGE === 'draft-seed';
  checkArchive(clientRoot, beforeSwap ? process.env.E2E_PREVIOUS_VERSION : require('../package.json').version);
}
const legacyArchive = process.env.E2E_LEGACY_ASAR;
if (legacyArchive) checkArchive(legacyArchive, '3.9.5');

module.exports = { sourceRoot, clientRoot, legacyArchive };
