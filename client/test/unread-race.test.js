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

test('focus and unread refresh keep messages below the viewport unread until the reader returns', async () => {
  for (const dm of [true, false]) {
    const { ctx, calls } = renderer();
    const box = { stick: false };
    const conv = dm ? 'dm:4' : 'room:4';
    const sent = [];
    ctx.$ = id => id === (dm ? 'messages' : 'room-messages') ? box : null;
    ctx.document.hasFocus = () => true;
    ctx.Api.post = async (_, body) => sent.push(body);
    ctx.state.history = new Map();
    ctx.state.roomHistory = new Map();
    ctx.state[dm ? 'selectedId' : 'selectedRoomId'] = 4;
    const pending = ctx.refreshUnread();
    const item = { peerId: 4, roomId: 4, count: 1, lastId: 10, lastRead: 9 };
    calls.shift()({ dm: dm ? [item] : [], rooms: dm ? [] : [item] });
    await pending;
    ctx.readOpenChat();
    assert.equal(sent.length,0);
    assert.ok(ctx.state.readMarks.has(conv));
    box.stick = true;
    ctx.readOpenChat();
    assert.equal(sent.length,1);
    assert.equal(sent[0].lastId,10);
    assert.equal(ctx.state.readMarks.has(conv),false);
  }
});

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

test('late history pages cannot decrypt or mark the next session as complete', async () => {
  const { ctx, calls } = renderer();
  ctx.state.historyEnd = new Set();
  const map = new Map([[1, [{id: 55}]]]);
  const h = { map, key: 1, conv: 'dm:1', url: '/messages/1', open: () => true };
  const unexpected = () => assert.fail('a stale response reached the current profile');
  ctx.decryptMessages = ctx.toast = h.render = unexpected;
  const latest = ctx.loadHistory(h);
  const older = ctx.loadOlder(h);
  ctx.state.historyEnd = new Set();
  assert.equal(calls.length, 2);
  for (const resolve of calls) resolve([{id: 54}]);
  await latest;
  assert.equal(await older, false);
  assert.equal(ctx.state.historyEnd.size, 0);
  assert.deepEqual(map.get(1), [{id: 55}]);
});
