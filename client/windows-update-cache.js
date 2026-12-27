const fs = require('node:fs');
const path = require('node:path');
const { hashFileSha512Base64 } = require('./mac-update');
const { isSafeReleaseVersion } = require('./update-signature');

function entry(file, directory = false) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat || !(directory ? stat.isDirectory() : stat.isFile())) return null;
  return stat;
}

function unchanged(stat, file) {
  const current = entry(file, stat.isDirectory());
  return current && current.dev === stat.dev && current.ino === stat.ino &&
    current.size === stat.size && current.ctimeNs === stat.ctimeNs;
}

// NSIS keeps installer.exe for the next differential download. Only remove
// the redundant staging copy once the installed UI is known to work.
async function removeInstalledDownload(local, version) {
  if (!local || !path.isAbsolute(local) || !isSafeReleaseVersion(version)) return false;
  const cache = path.join(local, 'sozvon-updater');
  const pending = path.join(cache, 'pending');
  const root = entry(cache, true);
  const dir = root && entry(pending, true);
  if (!dir) return false;

  const metadata = path.join(pending, 'update-info.json');
  const info = entry(metadata);
  if (!info || info.size > 4096n) return false;
  let record;
  try {
    record = JSON.parse(fs.readFileSync(metadata, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return false;
    throw error;
  }
  const name = 'Sozvon-Setup-' + version + '.exe';
  if (record?.fileName !== name || typeof record.sha512 !== 'string') return false;
  const staged = path.join(pending, name);
  const base = path.join(cache, 'installer.exe');
  const source = entry(staged);
  const installed = entry(base);
  if (!source || !installed || !source.size || source.size !== installed.size) return false;

  const map = path.join(pending, 'current.blockmap');
  const cachedMap = path.join(cache, 'current.blockmap');
  const block = entry(map);
  const cached = entry(cachedMap);
  const copy = block && cached && block.size === cached.size && block.size <= 8n * 1024n * 1024n &&
    await hashFileSha512Base64(map) === await hashFileSha512Base64(cachedMap);
  if (await hashFileSha512Base64(staged) !== record.sha512 || await hashFileSha512Base64(base) !== record.sha512)
    return false;

  // A second profile can start a different update during the async reads.
  if (!unchanged(root, cache) || !unchanged(dir, pending) || !unchanged(info, metadata) ||
      !unchanged(installed, base) || !unchanged(source, staged)) return false;
  fs.unlinkSync(staged);
  if (unchanged(info, metadata)) fs.unlinkSync(metadata);
  if (copy && unchanged(block, map) && unchanged(cached, cachedMap)) fs.unlinkSync(map);
  return true;
}

module.exports = { removeInstalledDownload };
