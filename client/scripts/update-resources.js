const path = require('node:path');
const { hashFileSha512Base64 } = require('../mac-update');
const checkIdentityWorker = require('./check-identity-worker');

// Bundle signatures can change during installation. Compare the app and its
// separately loaded worker files against the actual candidate, by filename.
module.exports = async function updateResourceHashes(resources) {
  const worker = checkIdentityWorker(path.join(resources, 'app.asar.unpacked'));
  const files = ['app.asar', 'app-update.yml', ...worker.map(file => path.join('app.asar.unpacked', file))];
  const hashes = {};
  for (const file of files) hashes[file] = await hashFileSha512Base64(path.join(resources, file));
  return hashes;
};
