const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../renderer/account-copy-queue');

test('account-copy work is serialized and kept below the server rate limit', async () => {
  let now = 1000;
  const starts = [];
  const enqueue = create({
    intervalMs: 550,
    now: () => now,
    wait: async (ms) => { now += ms; },
  });
  const results = await Promise.all([1, 2, 3].map((value) => enqueue(async () => {
    starts.push(now);
    return value;
  })));

  assert.deepEqual(results, [1, 2, 3]);
  assert.deepEqual(starts, [1000, 1550, 2100]);
});

test('a failed account-copy task does not block later history migrations', async () => {
  const enqueue = create({ intervalMs: 0 });
  const failed = enqueue(async () => { throw new Error('temporary failure'); });
  const next = enqueue(async () => 'continued');

  await assert.rejects(failed, /temporary failure/);
  assert.equal(await next, 'continued');
});
