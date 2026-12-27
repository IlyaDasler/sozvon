const assert = require('node:assert/strict');
const { test } = require('node:test');
const { navigate } = require('../renderer/notification-message-navigation');

function setup() {
  const calls = [];
  const state = {
    contacts: new Map([[7, {}]]),
    rooms: new Map([[11, {}]]),
    history: new Map(),
    roomHistory: new Map(),
    selectedId: null,
    selectedRoomId: null
  };
  const deps = {
    state,
    selectContact: async (id) => {
      calls.push(['contact', id]);
      state.selectedId = id;
      if (!state.history.has(id)) await deps.loadHistory({ type: 'dm', id });
    },
    selectRoom: async (id) => {
      calls.push(['room', id]);
      state.selectedRoomId = id;
      if (!state.roomHistory.has(id)) await deps.loadHistory({ type: 'room', id });
    },
    dmHistory: (id) => ({ type: 'dm', id }),
    roomHistory: (id) => ({ type: 'room', id }),
    loadHistory: async (history) => {
      calls.push(['load', history.type, history.id]);
      (history.type === 'dm' ? state.history : state.roomHistory).set(history.id, []);
    },
    seekMessage: async (box, id) => calls.push(['seek', box, id]),
    openThread: async (message, chat) => calls.push(['thread', message.id, chat.roomId]),
    jumpToMessage: (box, id) => calls.push(['jump', box, id]),
    element: (id) => id
  };
  return { calls, deps };
}

test('DM notification selects the contact before seeking to its message', async () => {
  const { calls, deps } = setup();
  assert.equal(await navigate({ contact: 7, message: 23 }, deps), true);
  assert.deepEqual(calls, [
    ['contact', 7],
    ['load', 'dm', 7],
    ['seek', 'messages', 23]
  ]);
});

test('DM notification reloads an empty cached history before seeking', async () => {
  const { calls, deps } = setup();
  deps.state.history.set(7, []);
  assert.equal(await navigate({ contact: 7, message: 23 }, deps), true);
  assert.deepEqual(calls, [
    ['contact', 7],
    ['load', 'dm', 7],
    ['seek', 'messages', 23]
  ]);
});

test('room notification loads history if needed, then seeks to the message', async () => {
  const { calls, deps } = setup();
  assert.equal(await navigate({ room: 11, message: 42 }, deps), true);
  assert.deepEqual(calls, [
    ['room', 11],
    ['load', 'room', 11],
    ['seek', 'room-messages', 42]
  ]);
});

test('thread notification opens the root thread before highlighting the reply', async () => {
  const { calls, deps } = setup();
  assert.equal(await navigate({ room: 11, thread: 31, message: 42 }, deps), true);
  assert.deepEqual(calls, [
    ['room', 11],
    ['load', 'room', 11],
    ['thread', 31, 11],
    ['jump', 'thread-list', 42]
  ]);
});

test('malformed message ids do not navigate or become selector input', async () => {
  const { calls, deps } = setup();
  assert.equal(await navigate({ room: 11, message: '1] , *' }, deps), false);
  assert.deepEqual(calls, []);
});
