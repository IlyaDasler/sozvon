const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { validateKeyHistory } = require('../renderer/key-history');

const hashEntry = async (prevHash, userId, publicKey, timestamp) =>
  crypto.createHash('sha256').update(`${prevHash}|${userId}|${publicKey}|${timestamp}`).digest('hex');

async function historyFixture() {
  const firstTime = 1_700_000_000;
  const first = {
    publicKey: 'first-public-key',
    prevHash: '',
    changedAt: new Date(firstTime * 1000).toISOString(),
  };
  first.entryHash = await hashEntry(first.prevHash, 73, first.publicKey, firstTime);
  first.signature = 'signed-first';
  const secondTime = firstTime + 60;
  const second = {
    publicKey: 'second-public-key',
    prevHash: first.entryHash,
    changedAt: new Date(secondTime * 1000).toISOString(),
  };
  second.entryHash = await hashEntry(second.prevHash, 73, second.publicKey, secondTime);
  second.signature = 'signed-second';
  return [second, first]; // API order: newest first
}

test('key history requires a valid signature for every entry and verifies the hash chain', async () => {
  const items = await historyFixture();
  const result = await validateKeyHistory(73, items, {
    hashEntry,
    verifySignature: async (_hash, signature) => signature.startsWith('signed-'),
  });
  assert.equal(result.valid, true);
  assert.equal(result.latest, items[0].entryHash);
  assert.equal(result.oldestPreviousHash, '');
  assert.deepEqual(result.ordered.map((item) => item.publicKey), ['first-public-key', 'second-public-key']);
});

test('key history exposes the predecessor checkpoint for a full truncated page', async () => {
  const oldestPreviousHash = 'b'.repeat(64);
  const ordered = [];
  let prevHash = oldestPreviousHash;
  for (let index = 0; index < 100; index += 1) {
    const timestamp = 1_700_000_000 + index;
    const publicKey = `public-key-${index}`;
    const entry = {
      publicKey,
      prevHash,
      changedAt: new Date(timestamp * 1000).toISOString(),
      signature: `signed-${index}`,
    };
    entry.entryHash = await hashEntry(prevHash, 73, publicKey, timestamp);
    ordered.push(entry);
    prevHash = entry.entryHash;
  }
  const result = await validateKeyHistory(73, ordered.reverse(), {
    hashEntry,
    verifySignature: async () => true,
  });
  assert.equal(result.valid, true);
  assert.equal(result.oldestPreviousHash, 'b'.repeat(64));
});

test('key history rejects pages larger than the server limit before verifying signatures', async () => {
  let verificationCalls = 0;
  const result = await validateKeyHistory(73, Array(101).fill({}), {
    hashEntry,
    verifySignature: async () => { verificationCalls += 1; return true; },
  });
  assert.equal(result.valid, false);
  assert.equal(result.reason, 'oversized-history');
  assert.equal(verificationCalls, 0);
});

test('an empty legacy key-history page needs no signature verifier', async () => {
  const result = await validateKeyHistory(73, []);
  assert.equal(result.valid, true);
  assert.deepEqual(result.ordered, []);
  assert.equal(result.latest, '');
});

test('key history rejects missing or invalid signatures instead of treating the unsigned chain as verified', async () => {
  const items = await historyFixture();
  items[0].signature = '';
  const missing = await validateKeyHistory(73, items, { hashEntry, verifySignature: async () => true });
  assert.equal(missing.valid, false);
  assert.equal(missing.reason, 'malformed-entry');

  items[0].signature = 'forged';
  const invalid = await validateKeyHistory(73, items, { hashEntry, verifySignature: async () => false });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.reason, 'invalid-signature');
});

test('key history rejects missing signature verifier, broken links, and modified hashes', async () => {
  const items = await historyFixture();
  assert.equal((await validateKeyHistory(73, items, { hashEntry })).reason, 'signature-unavailable');

  const brokenLink = structuredClone(items);
  brokenLink[0].prevHash = 'a'.repeat(64);
  assert.equal((await validateKeyHistory(73, brokenLink, { hashEntry, verifySignature: async () => true })).reason, 'broken-chain');

  const modified = structuredClone(items);
  modified[0].publicKey = 'attacker-key';
  assert.equal((await validateKeyHistory(73, modified, { hashEntry, verifySignature: async () => true })).reason, 'broken-hash');
});
