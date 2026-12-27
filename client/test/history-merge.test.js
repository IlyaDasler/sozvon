const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  mergeLatestHistory,
  insertMessageChronologically,
  findOlderHistory,
  createHistoryLoadGate,
  applyUnreadSnapshot
} = require('../renderer/history-merge');

test('empty authoritative history removes cached messages', () => {
  const cached = [{ id: 10 }, { id: 11 }];
  assert.deepEqual(mergeLatestHistory(cached, [], cached), { list: [], older: false });
});

test('empty history preserves messages received live during the fetch', () => {
  const beforeFetch = [{ id: 10 }];
  const current = [...beforeFetch, { id: 12 }];
  assert.deepEqual(mergeLatestHistory(current, [], beforeFetch), { list: [{ id: 12 }], older: false });
});

test('latest history keeps new live messages that arrived after the server page snapshot', () => {
  const beforeFetch = [{ id: 9 }];
  const current = [...beforeFetch, { id: 11 }];
  const page = [{ id: 9 }, { id: 10 }];
  assert.deepEqual(mergeLatestHistory(current, page, beforeFetch), { list: page.concat({ id: 11 }), older: false });
});

test('latest short page drops stale cached messages that are no longer on the server', () => {
  const known = [{ id: 1 }, { id: 2 }, { id: 5 }, { id: 6 }];
  const page = [{ id: 5 }, { id: 6 }];
  assert.deepEqual(mergeLatestHistory(known, page, known), { list: [{ id: 5 }, { id: 6 }], older: false });
});

test('reconnect discards the deleted tail but retains arrivals during the refresh', () => {
  const before = [{ id: 8 }, { id: 9 }, { id: 10 }];
  const current = before.concat({ id: 11 });
  assert.deepEqual(mergeLatestHistory(current, [{ id: 8 }], before).list, [{ id: 8 }, { id: 11 }]);
});

test('a socket arrival cannot bridge missing pages after a long disconnect', () => {
  const before = [{ id: 5 }, { id: 6 }];
  const page = Array.from({ length: 50 }, (_, n) => ({ id: n + 100 }));
  for (const id of [149, 150]) {
    const current = before.concat({ id });
    assert.deepEqual(mergeLatestHistory(current, page, before), {
      list: id === 149 ? page : page.concat({ id }), older: false
    });
  }
  const joined = before.concat(page[0]);
  assert.deepEqual(mergeLatestHistory(joined, page, joined), { list: before.concat(page), older: true });
});

test('edits and deletions received while decrypting survive a late page', () => {
  const before = [{ id: 8 }, { id: 9 }];
  const edited = { id: 9, editedAt: 12, plain: 'новая версия' };
  const page = [{ id: 8 }, { id: 9, editedAt: 10 }];
  assert.deepEqual(mergeLatestHistory([edited], page, before).list, [edited]);
  assert.deepEqual(mergeLatestHistory([edited], [{ id: 9, editedAt: 14 }], before).list, [{ id: 9, editedAt: 14 }]);
});

test('a slow stale history response cannot replace a newer refresh', () => {
  const gate = createHistoryLoadGate();
  const first = gate.begin('dm:9-42');
  const second = gate.begin('dm:9-42');
  assert.equal(gate.isCurrent('dm:9-42', first), false);
  assert.equal(gate.isCurrent('dm:9-42', second), true);
  assert.equal(gate.isCurrent('room:73', second), false);
});

test('live messages stay in server ID order when parallel responses arrive out of order', () => {
  const list = [{ id: 10 }, { id: 12 }];
  insertMessageChronologically(list, { id: 11 });
  assert.deepEqual(
    list.map((message) => message.id),
    [10, 11, 12]
  );
});

test('older-page merge accepts only rows that move the cursor backward', () => {
  const known = [{ id: 50 }, { id: 51 }];
  assert.deepEqual(findOlderHistory(known, [{ id: 48 }, { id: 49 }, { id: 50 }]), [{ id: 48 }, { id: 49 }]);
  assert.deepEqual(findOlderHistory(known, [{ id: 50 }, { id: 51 }]), []);
  assert.deepEqual(findOlderHistory([], [{ id: 1 }]), []);
});

test('a duplicate live message merges decrypted content without adding a second row', () => {
  const original = { id: 10, enc: { v: 3 } };
  const list = [original];
  const selected = insertMessageChronologically(list, { id: 10, plain: { text: 'hello' } });
  assert.equal(list.length, 1);
  assert.equal(selected, original);
  assert.deepEqual(original.plain, { text: 'hello' });
});

test('failed or partial unread snapshots preserve the last known counters', () => {
  const state = {
    unread: new Map([[9, 3]]),
    roomUnread: new Map([[7, 2]]),
    readMarks: new Map([['dm:9', 41], ['room:7', 12]])
  };
  const unread = state.unread;
  const roomUnread = state.roomUnread;
  const readMarks = state.readMarks;

  assert.equal(applyUnreadSnapshot(state, null), false);
  assert.equal(applyUnreadSnapshot(state, { dm: [] }), false);
  assert.equal(state.unread, unread);
  assert.equal(state.roomUnread, roomUnread);
  assert.equal(state.readMarks, readMarks);
  assert.deepEqual([...state.unread], [[9, 3]]);
});

test('a complete unread snapshot atomically replaces counters and read marks', () => {
  const state = { unread: new Map([[9, 3]]), roomUnread: new Map(), readMarks: new Map() };
  assert.equal(
    applyUnreadSnapshot(state, {
      dm: [{ peerId: 4, count: 2, lastRead: 20 }],
      rooms: [{ roomId: 8, count: 1, lastRead: 5 }]
    }),
    true
  );
  assert.deepEqual([...state.unread], [[4, 2]]);
  assert.deepEqual([...state.roomUnread], [[8, 1]]);
  assert.deepEqual([...state.readMarks], [['dm:4', 20], ['room:8', 5]]);
});
