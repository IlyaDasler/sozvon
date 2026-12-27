const fs = require('node:fs');
const { verifyKeyHistorySignature } = require('../update-signature');

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_USERS = 500_000;
const MAX_ENTRIES = 100_000;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

function validateKeyWitness(snapshot, { verifySignature = verifyKeyHistorySignature } = {}) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Number.isSafeInteger(snapshot.updatedAt) ||
    snapshot.updatedAt < 0 ||
    !Array.isArray(snapshot.users) ||
    snapshot.users.length > MAX_USERS
  ) {
    return { valid: false, reason: 'invalid-snapshot' };
  }

  const seenUsers = new Set();
  let entryCount = 0;
  let latestChangedAt = 0;
  for (const user of snapshot.users) {
    if (
      !user ||
      typeof user !== 'object' ||
      Array.isArray(user) ||
      typeof user.userHash !== 'string' ||
      !HASH_PATTERN.test(user.userHash) ||
      seenUsers.has(user.userHash) ||
      !Array.isArray(user.entries) ||
      user.entries.length === 0
    ) {
      return { valid: false, reason: 'invalid-user' };
    }
    seenUsers.add(user.userHash);

    let previousHash = '';
    for (const entry of user.entries) {
      entryCount += 1;
      if (entryCount > MAX_ENTRIES) return { valid: false, reason: 'too-many-entries' };
      if (
        !entry ||
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        typeof entry.prevHash !== 'string' ||
        (entry.prevHash !== '' && !HASH_PATTERN.test(entry.prevHash)) ||
        entry.prevHash !== previousHash ||
        typeof entry.entryHash !== 'string' ||
        !HASH_PATTERN.test(entry.entryHash) ||
        typeof entry.signature !== 'string' ||
        typeof entry.changedAt !== 'number' ||
        !Number.isSafeInteger(entry.changedAt) ||
        entry.changedAt < 0
      ) {
        return { valid: false, reason: 'invalid-entry' };
      }

      let signatureBytes;
      try {
        signatureBytes = Buffer.from(entry.signature, 'base64');
      } catch {
        return { valid: false, reason: 'invalid-signature' };
      }
      if (signatureBytes.length !== 64 || signatureBytes.toString('base64') !== entry.signature) {
        return { valid: false, reason: 'invalid-signature' };
      }
      let verified = false;
      try {
        verified = verifySignature(entry.entryHash, entry.signature) === true;
      } catch {}
      if (!verified) return { valid: false, reason: 'invalid-signature' };

      previousHash = entry.entryHash;
      latestChangedAt = Math.max(latestChangedAt, entry.changedAt);
    }
  }

  // Older server versions used an export timestamp here; current builds use the
  // newest entry timestamp. Both are valid as long as the snapshot is not older
  // than one of the entries it contains.
  if (snapshot.updatedAt < latestChangedAt) return { valid: false, reason: 'invalid-updated-at' };
  return { valid: true, users: seenUsers.size, entries: entryCount };
}

function validateFile(filePath) {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) {
    throw new Error('Key-history witness snapshot must be a regular file up to 25 MiB');
  }
  const result = validateKeyWitness(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  if (!result.valid) throw new Error(`Invalid key-history witness snapshot: ${result.reason}`);
  return result;
}

if (require.main === module) {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error('Usage: node validate-key-witness.js <snapshot.json>');
    process.exitCode = 2;
  } else {
    try {
      const result = validateFile(filePath);
      console.log(`Validated key-history witness: ${result.users} users, ${result.entries} entries`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { validateKeyWitness, validateFile, MAX_ENTRIES };
