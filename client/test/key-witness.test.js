const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { validateKeyWitness } = require('../scripts/validate-key-witness');

function signedSnapshot() {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const sign = (hash) => crypto.sign(null, Buffer.from(hash), privateKey).toString('base64');
  const firstHash = 'a'.repeat(64);
  const secondHash = 'b'.repeat(64);
  const entries = [
    { prevHash: '', entryHash: firstHash, signature: sign(firstHash), changedAt: 100 },
    { prevHash: firstHash, entryHash: secondHash, signature: sign(secondHash), changedAt: 110 }
  ];
  return {
    snapshot: { updatedAt: 110, users: [{ userHash: 'c'.repeat(64), entries }] },
    verifySignature: (hash, signature) =>
      crypto.verify(null, Buffer.from(hash), privateKey, Buffer.from(signature, 'base64'))
  };
}

test('key-history witness accepts signed entries with an intact per-user chain', () => {
  const { snapshot, verifySignature } = signedSnapshot();
  assert.deepEqual(validateKeyWitness(snapshot, { verifySignature }), { valid: true, users: 1, entries: 2 });
});

test('key-history witness rejects an invalid signature', () => {
  const { snapshot } = signedSnapshot();
  assert.deepEqual(validateKeyWitness(snapshot, { verifySignature: () => false }), {
    valid: false,
    reason: 'invalid-signature'
  });
});

test('key-history witness rejects a broken chain, even when entries are signed', () => {
  const { snapshot, verifySignature } = signedSnapshot();
  snapshot.users[0].entries[1].prevHash = 'd'.repeat(64);
  assert.deepEqual(validateKeyWitness(snapshot, { verifySignature }), { valid: false, reason: 'invalid-entry' });
});

test('key-history witness rejects non-canonical or wrong-length signatures', () => {
  const { snapshot, verifySignature } = signedSnapshot();
  snapshot.users[0].entries[0].signature = Buffer.alloc(63).toString('base64');
  assert.deepEqual(validateKeyWitness(snapshot, { verifySignature }), { valid: false, reason: 'invalid-signature' });
});

test('key-history witness rejects duplicate users and timestamps older than its entries', () => {
  const { snapshot, verifySignature } = signedSnapshot();
  snapshot.users.push(structuredClone(snapshot.users[0]));
  assert.deepEqual(validateKeyWitness(snapshot, { verifySignature }), { valid: false, reason: 'invalid-user' });

  const valid = signedSnapshot();
  valid.snapshot.updatedAt = 109;
  assert.deepEqual(validateKeyWitness(valid.snapshot, { verifySignature: valid.verifySignature }), {
    valid: false,
    reason: 'invalid-updated-at'
  });
});
