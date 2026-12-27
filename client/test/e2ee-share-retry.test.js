const test = require('node:test');
const assert = require('node:assert/strict');
const { sendTracked, retryFailed } = require('../renderer/e2ee-share-retry');

test('failed conversation key sharing is marked and retried after reconnect', async () => {
  const entry = { shareFailed: false };
  await assert.rejects(sendTracked('dm:1-2', entry, async () => { throw new Error('offline'); }), /offline/);
  assert.equal(entry.shareFailed, true);

  const sent = [];
  await retryFailed(new Map([['dm:1-2', entry]]), async (conversation) => sent.push(conversation));
  assert.deepEqual(sent, ['dm:1-2']);
  assert.equal(entry.shareFailed, false);
});

test('retry attempts only failed conversations and keeps failures retryable', async () => {
  const pending = new Map([
    ['dm:1-2', { shareFailed: false }],
    ['room:3', { shareFailed: true }],
  ]);
  const attempted = [];
  await retryFailed(pending, async (conversation) => {
    attempted.push(conversation);
    throw new Error('still offline');
  });

  assert.deepEqual(attempted, ['room:3']);
  assert.equal(pending.get('dm:1-2').shareFailed, false);
  assert.equal(pending.get('room:3').shareFailed, true);
});
