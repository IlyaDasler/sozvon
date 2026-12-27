const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('presence refresh keeps the animated owl mounted, but updates the empty state when its actions change', () => {
  const elements = new Map();
  function $(id) {
    if (!elements.has(id)) elements.set(id, {
      dataset: {},
      value: '',
      classList: { toggle() {} },
      replaceChildren(child) { this.firstChild = child; },
    });
    return elements.get(id);
  }
  const state = { contacts: new Map() };
  const ctx = vm.createContext({
    $, state, window: {},
    document: { querySelectorAll: () => [] },
    renderRail() {},
    isAvailable: user => user.online,
    mascot: (title, text, { actions = [], small = false } = {}) => ({ title, text, actions, small }),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/friends.js'), 'utf8'), ctx);
  const placeholder = $('friends-empty');
  ctx.renderFriends();
  const first = placeholder.firstChild;
  assert.equal(first.actions.length, 2);
  ctx.renderFriends();
  assert.equal(placeholder.firstChild, first);

  state.contacts.set(1, { displayName: 'Анна', username: 'anya', online: false });
  ctx.renderFriends();
  const offline = placeholder.firstChild;
  assert.notEqual(offline, first);
  assert.equal(offline.actions.length, 0);
  ctx.renderFriends();
  assert.equal(placeholder.firstChild, offline);

  $('friend-search').value = 'Вера';
  state.contacts.get(1).online = true;
  ctx.renderFriends();
  const missing = placeholder.firstChild;
  assert.equal(missing.small, true);
  $('friend-search').value = 'Вера Петрова';
  ctx.renderFriends();
  assert.equal(placeholder.firstChild, missing);
});
