const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function harness() {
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
  let releaseDeferredDecrypt;
  const context = {
    window,
    document,
    state,
    Api: { async get(url) {
      const roomId = Number(url.match(/rooms\/(\d+)/)?.[1]);
      return (rowsByRoom.get(roomId) || []).map((row) => ({ ...row }));
    } },
    roomConvOf: (roomId) => `room:${roomId}`,
    async decryptMessages(messages) {
      for (const message of messages) {
        if (message.enc.defer) await new Promise((resolve) => { releaseDeferredDecrypt = resolve; });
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
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/threads.js'), 'utf8'), context);
  return { window, list, rendered, releaseDeferredDecrypt() { releaseDeferredDecrypt?.(); } };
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
