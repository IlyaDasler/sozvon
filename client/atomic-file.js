const fs = require('node:fs');
const crypto = require('node:crypto');

/** Replace a file without deleting the last good copy first. Temp stays beside the target for atomic rename. */
function atomicReplaceFile(file, data, mode = 0o600) {
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, data, { flag: 'wx', mode });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
}

module.exports = { atomicReplaceFile };
