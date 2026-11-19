const assert = require('node:assert/strict');
const { test } = require('node:test');
const createRatchetDecryptQueue = require('../renderer/ratchet-decrypt-queue');

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

test('ratchet decryptions run in request order per conversation', async () => {
  const queue = createRatchetDecryptQueue();
  const firstStarted = deferred();
  const releaseFirst = deferred();
  const order = [];
  const first = queue('dm:9-42', async () => {
    order.push('first-start');
    firstStarted.resolve();
    await releaseFirst.promise;
    order.push('first-end');
  });
  await firstStarted.promise;
  const second = queue('dm:9-42', async () => { order.push('second'); });
  const otherConversation = queue('room:73', async () => { order.push('room'); });
  await otherConversation;
  assert.deepEqual(order, ['first-start', 'room']);
  releaseFirst.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first-start', 'room', 'first-end', 'second']);
});

test('a failed ratchet decryption does not poison later messages', async () => {
  const queue = createRatchetDecryptQueue();
  await assert.rejects(queue('dm:9-42', async () => { throw new Error('bad envelope'); }), /bad envelope/);
  assert.equal(await queue('dm:9-42', async () => 'next message'), 'next message');
});
