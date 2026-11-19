(() => {
  'use strict';

  /** Validate a newest-first server page before it is used as a key-history record. */
  async function validateKeyHistory(userId, items, { hashEntry, verifySignature } = {}) {
    if (!Array.isArray(items)) return { valid: false, reason: 'malformed-history' };
    if (items.length > 100) return { valid: false, reason: 'oversized-history' };
    if (items.length === 0) return { valid: true, ordered: [], latest: '' };
    if (typeof hashEntry !== 'function' || typeof verifySignature !== 'function') return { valid: false, reason: 'signature-unavailable' };
    const ordered = [...items].reverse();
    let previousHash = '';
    for (let index = 0; index < ordered.length; index += 1) {
      const item = ordered[index];
      if (!item || typeof item.publicKey !== 'string' || !item.publicKey ||
          typeof item.entryHash !== 'string' || !/^[a-f0-9]{64}$/i.test(item.entryHash) ||
          typeof item.prevHash !== 'string' || (item.prevHash && !/^[a-f0-9]{64}$/i.test(item.prevHash)) ||
          typeof item.signature !== 'string' || !item.signature) {
        return { valid: false, reason: 'malformed-entry' };
      }
      // The API returns at most the newest 100 entries. A full page may start
      // at a non-empty predecessor; shorter pages must begin at the chain root.
      if (index > 0 && item.prevHash !== previousHash) return { valid: false, reason: 'broken-chain' };
      if (index === 0 && ordered.length < 100 && item.prevHash !== '') return { valid: false, reason: 'broken-chain' };
      const timestamp = Math.floor(new Date(item.changedAt).getTime() / 1000);
      if (!Number.isSafeInteger(timestamp) || timestamp < 0) return { valid: false, reason: 'malformed-entry' };
      const expectedHash = await hashEntry(item.prevHash, Number(userId), item.publicKey, timestamp);
      if (item.entryHash !== expectedHash) return { valid: false, reason: 'broken-hash' };
      let signatureValid = false;
      try {
        signatureValid = await verifySignature(item.entryHash, item.signature) === true;
      } catch {}
      if (!signatureValid) return { valid: false, reason: 'invalid-signature' };
      previousHash = item.entryHash;
    }
    return { valid: true, ordered, latest: previousHash, oldestPreviousHash: ordered[0].prevHash };
  }

  globalThis.validateKeyHistory = validateKeyHistory;
  if (typeof module !== 'undefined' && module.exports) module.exports = { validateKeyHistory };
})();
