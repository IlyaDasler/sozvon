const test = require('node:test');
const assert = require('node:assert/strict');
const { createSerialQueue, persistMutation } = require('../ratchet-mutation');

test('serial queue runs ratchet mutations one at a time and survives a rejected operation', async () => {
  const queue = createSerialQueue();
  const order = [];
  let active = 0;
  const operation = (name, fail = false) => queue(async () => {
    active += 1;
    try {
      assert.equal(active, 1);
      order.push(`${name}:start`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (fail) throw new Error('expected failure');
      order.push(`${name}:end`);
      return name;
    } finally {
      active -= 1;
    }
  });

  const first = operation('first');
  const rejected = operation('rejected', true);
  const last = operation('last');
  assert.equal(await first, 'first');
  await assert.rejects(rejected, /expected failure/);
  assert.equal(await last, 'last');
  assert.deepEqual(order, ['first:start', 'first:end', 'rejected:start', 'last:start', 'last:end']);
});

test('failed ratchet persistence restores the pre-mutation state and rejects the operation', async () => {
  let state = { counter: 4 };
  let persisted = false;
  await assert.rejects(persistMutation({
    snapshot: async () => structuredClone(state),
    mutate: async () => { state.counter += 1; return 'ciphertext'; },
    persist: async () => persisted,
    restore: async (previous) => { state = previous; },
    failureMessage: 'ratchet save failed',
  }), /ratchet save failed/);
  assert.deepEqual(state, { counter: 4 });
});

test('failed ratchet persistence never reports the encrypted result as successful', async () => {
  let state = null;
  await assert.rejects(persistMutation({
    snapshot: async () => state,
    mutate: async () => { state = { initialized: true }; return { publicKey: 'new-key' }; },
    persist: async () => false,
    restore: async (previous) => { state = previous; },
  }), /сохранить состояние шифрования/);
  assert.equal(state, null);
});
