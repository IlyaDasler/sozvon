const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function harness({ decryptableIds, threadRows } = {}) {
  const listeners = {};
  const list = {
    children: [],
    classList: { add() {}, remove() {} },
    set innerHTML(_value) { this.children = []; },
    append(row) { this.children.push(row); },
    replaceChildren(...rows) { this.children = rows; },
    querySelector() { return null; },
    querySelectorAll() { return this.children; },
    get scrollHeight() { return this.children.length; },
    set scrollTop(_value) {},
  };
  const panel = {
    style: { width: '' },
    classList: { add() {}, remove() {}, contains() { return false; } },
    getBoundingClientRect() { return { width: 360 }; },
  };
  const input = { value: '', focus() {}, disabled: false, placeholder: '' };
  const send = { title: '', disabled: false };
  const elements = {
    'thread-panel': panel,
    'thread-list': list,
    'thread-title': { textContent: '' },
    'thread-origin': { disabled: true },
    'thread-form': { before() {}, append() {} },
    'thread-input': input,
    'thread-send': send,
  };
  const window = {};
  const document = {
    readyState: 'loading',
    addEventListener(name, fn) { listeners[name] = fn; },
    getElementById(id) { return elements[id] || null; },
    createElement() { return { className: '', type: '', title: '', textContent: '', append() {}, replaceChildren() {}, classList: { add() {}, remove() {} } }; },
  };
  const rowsByRoom = new Map([
    [2, [{ id: 10, roomId: 2, fromId: 5, enc: { v: 4 }, locked: 'broken' }]],
    [3, [{ id: 20, roomId: 3, fromId: 6, enc: { v: 4 }, locked: 'broken' }]],
  ]);
  const state = { me: { id: 5 }, roomHistory: new Map([...rowsByRoom]), selectedRoomId: 2 };
  const rendered = [];
  const decryptedIds = [];
  let releaseDeferredDecrypt;
  const context = {
    window,
    document,
    state,
    draftSession: { texts: {} },
    setDraftText(key, text) { context.draftSession.texts[key] = text; },
    saveDrafts() {},
    Api: { async get(url) {
      const roomId = Number(url.match(/rooms\/(\d+)/)?.[1]);
      return (threadRows?.get(roomId) || rowsByRoom.get(roomId) || []).map((row) => ({ ...row }));
    } },
    roomConvOf: (roomId) => `room:${roomId}`,
    async decryptMessages(messages) {
      for (const message of messages) {
        decryptedIds.push(message.id);
        if (message.enc.defer) await new Promise((resolve) => { releaseDeferredDecrypt = resolve; });
        if (decryptableIds && !decryptableIds.has(message.id)) {
          message.locked = 'no-key';
          continue;
        }
        message.plain = { text: `decrypted-${message.id}` };
        delete message.locked;
      }
    },
    messageRow(message) {
      rendered.push({ ...message });
      const row = { classList: { add() {} }, replaceWith(next) {
        const index = list.children.indexOf(row);
        if (index >= 0) list.children[index] = next;
      } };
      return { row };
    },
    setTimeout,
    console,
  };
  Object.assign(context, require('../renderer/history-merge'));
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/history.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/threads.js'), 'utf8'), context);
  return { window, list, input, send, origin: elements['thread-origin'], state, rendered, decryptedIds, releaseDeferredDecrypt() { releaseDeferredDecrypt?.(); } };
}

test('open thread refreshes its stale locked envelope after account-key migration', async () => {
  const h = harness();
  await h.window.openThread({ id: 10, roomId: 2 }, { roomId: 2 });

  h.window.threadMessageEdited({
    id: 10,
    roomId: 2,
    enc: { v: 4, accountCopies: [{ userId: 5, sealedKey: 'wrapped' }] },
  });
  await new Promise((resolve) => setImmediate(resolve));

  const refreshed = h.rendered.at(-1);
  assert.equal(refreshed.enc.accountCopies[0].sealedKey, 'wrapped');
  assert.equal(refreshed.plain.text, 'decrypted-10');
  assert.equal(refreshed.locked, undefined);
});

test('late decryption from a previous thread does not repaint the newly opened thread', async () => {
  const h = harness();
  await h.window.openThread({ id: 10, roomId: 2 }, { roomId: 2 });

  const pending = h.window.threadMessageEdited({
    id: 10,
    roomId: 2,
    enc: { v: 4, defer: true, accountCopies: [{ userId: 5, sealedKey: 'late' }] },
  });
  await new Promise((resolve) => setImmediate(resolve));
  await h.window.openThread({ id: 20, roomId: 3 }, { roomId: 3 });
  h.releaseDeferredDecrypt();
  await pending;

  assert.equal(h.list.children.length, 1);
  assert.equal(h.rendered.at(-1).id, 20);
});

test('locked thread root does not decrypt or reveal replies', async () => {
  const rows = new Map([[2, [
    { id: 10, roomId: 2, fromId: 5, enc: { v: 4 }, locked: 'no-key' },
    { id: 11, roomId: 2, fromId: 6, enc: { v: 4 } },
  ]]]);
  const h = harness({ decryptableIds: new Set(), threadRows: rows });

  await h.window.openThread({ id: 10, roomId: 2 }, { roomId: 2 });

  assert.deepEqual(h.decryptedIds, [10]);
  assert.equal(h.rendered.length, 0);
  assert.equal(h.list.children[0].textContent, 'Обсуждение недоступно: на этом устройстве нет ключа исходного сообщения.');
  assert.equal(h.input.disabled, true);
  assert.equal(h.send.disabled, true);
  assert.equal(h.origin.disabled, true);
});

test('readable thread root allows replies to decrypt and render', async () => {
  const rows = new Map([[2, [
    { id: 10, roomId: 2, fromId: 5, enc: { v: 4 } },
    { id: 11, roomId: 2, fromId: 6, enc: { v: 4 } },
  ]]]);
  const h = harness({ threadRows: rows });

  await h.window.openThread({ id: 10, roomId: 2 }, { roomId: 2 });

  assert.deepEqual(h.decryptedIds, [10, 11]);
  assert.equal(h.origin.disabled, false);
  assert.deepEqual(h.rendered.map((message) => message.id), [10, 11]);
  assert.equal(h.input.disabled, false);
});

test('opening a readable thread refreshes a stale locked root in room history', async () => {
  const cachedRoot = { id: 10, roomId: 2, fromId: 5, enc: { v: 4, keyCopy: 'old' }, locked: 'no-key' };
  const rows = new Map([[2, [
    { id: 10, roomId: 2, fromId: 5, editedAt: 12, enc: { v: 4, keyCopy: 'account' } },
  ]]]);
  const h = harness({ threadRows: rows });
  h.state.roomHistory.set(2, [cachedRoot]);

  await h.window.openThread({ id: 10, roomId: 2 }, { roomId: 2 });

  assert.equal(cachedRoot.enc.keyCopy, 'account');
  assert.deepEqual(cachedRoot.plain, { text: 'decrypted-10' });
  assert.equal(cachedRoot.editedAt, 12);
  assert.equal(cachedRoot.locked, undefined);
});

test('live replies stay hidden when the root cannot be read', async () => {
  const h = harness({ decryptableIds: new Set() });
  await h.window.openThread({ id: 10 }, { roomId: 2 });
  h.window.bumpThreadReplies(10, 2, { message: { id: 11, fromId: 6, enc: { v: 4 } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.decryptedIds, [10]);
  assert.equal(h.rendered.length, 0);
});

test('a late live reply cannot land in the next thread or carry across its input', async () => {
  const h = harness();
  await h.window.openThread({ id: 10 }, { roomId: 2 });
  h.input.value = 'first thread';
  h.window.bumpThreadReplies(10, 2, { message: { id: 11, fromId: 6, enc: { v: 4, defer: true } } });
  await h.window.openThread({ id: 20 }, { roomId: 3 });
  h.releaseDeferredDecrypt();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.input.value, '');
  assert.equal(h.list.children.length, 1);
  assert.equal(h.rendered.at(-1).id, 20);
  h.window.closeThread();
  assert.equal(h.list.children.length, 0);
});

test('retrying a locked thread unlocks replies only when its root is readable', async () => {
  const decryptableIds = new Set();
  const h = harness({ decryptableIds });
  await h.window.openThread({ id: 10 }, { roomId: 2 });
  assert.equal(h.input.disabled, true);
  decryptableIds.add(10);
  await h.window.retryThreadKeys();
  assert.equal(h.input.disabled, false);
  assert.equal(h.rendered.at(-1).plain.text, 'decrypted-10');
});

test('a saved draft stays hidden until the original thread is readable again', async () => {
  const decryptableIds = new Set([10, 20]);
  const h = harness({ decryptableIds });
  const open = () => h.window.openThread({ id: 10 }, { roomId: 2 });
  await open();
  h.input.value = 'draft for thread 10';
  await h.window.openThread({ id: 20 }, { roomId: 3 });
  assert.equal(h.input.value, '');
  h.window.closeThread();
  delete h.state.roomHistory.get(2)[0].plain;
  decryptableIds.delete(10);
  await open();
  assert.equal(h.input.disabled, true);
  assert.equal(h.input.value, '');
  decryptableIds.add(10);
  await h.window.retryThreadKeys();
  assert.equal(h.input.value, 'draft for thread 10');
});

test('a late edit cannot replace the latest decrypted version of the same message', async () => {
  const h = harness();
  await h.window.openThread({ id: 10 }, { roomId: 2 });
  const pending = h.window.threadMessageEdited({ id: 10, roomId: 2, editedAt: 12, enc: { v: 4, defer: true } });
  await h.window.threadMessageEdited({ id: 10, roomId: 2, editedAt: 13, enc: { v: 4 } });
  h.releaseDeferredDecrypt();
  await pending;
  assert.equal(h.rendered.at(-1).editedAt, 13);
});

test('an unreadable edit to the thread root hides replies and the draft', async () => {
  const decryptableIds = new Set([10, 11]);
  const threadRows = new Map([[2, [
    { id: 10, roomId: 2, enc: { v: 4 } },
    { id: 11, roomId: 2, enc: { v: 4 } },
  ]]]);
  const h = harness({ decryptableIds, threadRows });
  await h.window.openThread({ id: 10 }, { roomId: 2 });
  h.input.value = 'draft';
  decryptableIds.delete(10);
  await h.window.threadMessageEdited({ id: 10, roomId: 2, editedAt: 12, enc: { v: 4 } });
  assert.equal(h.input.disabled, true);
  assert.equal(h.input.value, '');
  assert.equal(h.list.children.length, 1);
  assert.match(h.list.children[0].textContent, /нет ключа/);
});
