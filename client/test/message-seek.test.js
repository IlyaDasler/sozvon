const assert = require('node:assert/strict');
const { test } = require('node:test');
const { seek } = require('../renderer/message-seek');

function boxWith(ids, older) {
  return {
    ids,
    querySelector(selector) {
      const exact = /^\[data-msg-id="(\d+)"\]$/.exec(selector);
      if (exact) return this.ids.includes(Number(exact[1])) ? { id: Number(exact[1]) } : null;
      const first = this.ids[0];
      return first == null ? null : { dataset: { msgId: String(first) } };
    },
    older
  };
}

test('seek loads older pages until it finds the target, then jumps once', async () => {
  const calls = [];
  const box = boxWith([100, 101], async () => {
    box.ids.unshift(50, 70);
    return true;
  });
  assert.equal(
    await seek(box, 70, (_box, id) => {
      calls.push(id);
      return true;
    }),
    true
  );
  assert.deepEqual(calls, [70]);
});

test('seek stops when a page reports success but makes no progress', async () => {
  const missing = [];
  const box = boxWith([100], async () => true);
  assert.equal(
    await seek(
      box,
      50,
      () => assert.fail('must not jump'),
      () => missing.push(true)
    ),
    false
  );
  assert.deepEqual(missing, [true]);
});

test('seek rejects invalid ids without loading history', async () => {
  let loads = 0;
  const box = boxWith([100], async () => {
    loads++;
    return true;
  });
  assert.equal(
    await seek(
      box,
      '1] *',
      () => true,
      () => assert.fail('not missing')
    ),
    false
  );
  assert.equal(loads, 0);
});

test('seek stops silently if the conversation changes during a request', async () => {
  const box = boxWith([100], async () => {
    box.feed = { conv: 'room:2' };
    box.ids = [50];
    return true;
  });
  box.feed = { conv: 'room:1' };
  const unexpected = () => assert.fail('must not affect the new conversation');
  assert.equal(await seek(box, 50, unexpected, unexpected), false);
});
