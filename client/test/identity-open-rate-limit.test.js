const assert = require('node:assert/strict');
const test = require('node:test');
const { createIdentityOpenRateLimit } = require('../identity-open-rate-limit');

test('identity key opens have a process-wide rolling limit', () => {
  const allowOpen = createIdentityOpenRateLimit({ limit: 3, windowMs: 60_000 });
  assert.equal(allowOpen(1_000), true);
  assert.equal(allowOpen(1_001), true);
  assert.equal(allowOpen(1_002), true);
  // The limiter has no context key: varying renderer-supplied server/user IDs
  // cannot allocate new buckets or bypass the process-wide quota.
  assert.equal(allowOpen(1_003), false);
  assert.equal(allowOpen(61_000), true);
  assert.equal(allowOpen(61_001), true);
  assert.equal(allowOpen(61_002), true);
  assert.equal(allowOpen(61_003), false);
});
