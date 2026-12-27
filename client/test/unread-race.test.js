const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const history = readFileSync(require.resolve('../renderer/history.js'), 'utf8');

function renderer() {
  const calls = [];
  const ctx = vm.createContext({
    ...require('../renderer/history-merge'),
    state: { unread: new Map(), roomUnread: new Map(), readMarks: new Map() },
    document: { hasFocus: () => false },
    Api: {
      get: () => new Promise(resolve => calls.push(resolve)),
      post: async () => {}
    },
    renderContacts() {},
    renderRooms() {},
    renderRail() {}
  });
  vm.runInContext(history, ctx);
  return { ctx, calls };
}

test('a late read acknowledgement keeps subsequent messages unread in both views', async () => {
  const { ctx } = renderer();
  for (const [kind, counts] of [['room', ctx.state.roomUnread], ['dm', ctx.state.unread]]) {
    const conv = kind + ':1';
    ctx.noteUnread(conv, 21);
    ctx.markRead(conv);
    ctx.noteUnread(conv, 22);
    counts.set(1, 1);
    ctx.receiveRead(conv, 21);
    assert.equal(counts.get(1), 1);
    ctx.receiveRead(conv, 22);
    assert.equal(counts.has(1), false);
  }
});

test('startup snapshot preserves a concurrent live message and restores unrelated counters', async () => {
  const { ctx, calls } = renderer();
  const startup = ctx.refreshUnread();
  ctx.noteUnread('dm:4', 42);
  ctx.state.unread.set(4, 1);
  calls.shift()({ dm: [], rooms: [{roomId: 7, count: 2, lastId: 37, lastRead: 30}] });
  await startup;
  assert.equal(ctx.state.unread.get(4), 1);
  assert.equal(ctx.state.readMarks.get('dm:4'), 41);
  assert.equal(ctx.state.roomUnread.get(7), 2);
  ctx.receiveRead('room:7', 37);
  assert.equal(ctx.state.roomUnread.has(7), false);
});

test('unread responses from a prior session cannot repopulate the next profile', async () => {
  const { ctx, calls } = renderer();
  const fetch = ctx.refreshUnread();
  ctx.resetUnreadTracking();
  calls.shift()({ rooms: [], dm: [{peerId: 3, count: 5, lastId: 52, lastRead: 34}] });
  await fetch;
  assert.equal(ctx.state.unread.size, 0);
});
