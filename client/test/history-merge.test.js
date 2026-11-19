const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mergeLatestHistory, createHistoryLoadGate } = require('../renderer/history-merge');

test('empty authoritative history removes cached messages', () => {
  const cached = [{ id: 10 }, { id: 11 }];
  assert.deepEqual(mergeLatestHistory(cached, [], cached), { list: [], older: false });
});

test('empty history preserves messages received live during the fetch', () => {
  const beforeFetch = [{ id: 10 }];
  const current = [...beforeFetch, { id: 12 }];
  assert.deepEqual(mergeLatestHistory(current, [], beforeFetch), { list: [{ id: 12 }], older: false });
});

test('latest short page drops stale cached messages that are no longer on the server', () => {
  const known = [{ id: 1 }, { id: 2 }, { id: 5 }, { id: 6 }];
  const page = [{ id: 5 }, { id: 6 }];
  assert.deepEqual(mergeLatestHistory(known, page, known), { list: [{ id: 5 }, { id: 6 }], older: false });
});

test('a slow stale history response cannot replace a newer refresh', () => {
  const gate = createHistoryLoadGate();
  const first = gate.begin('dm:9-42');
  const second = gate.begin('dm:9-42');
  assert.equal(gate.isCurrent('dm:9-42', first), false);
  assert.equal(gate.isCurrent('dm:9-42', second), true);
  assert.equal(gate.isCurrent('room:73', second), false);
});
