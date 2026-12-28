const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function fixture() {
  const elements = new Map();
  const notifications = [];
  const apiCalls = [];
  const localStore = new Map([['notify', { desktop: true, sound: false, preview: true }]]);
  const makeElement = () => {
    const classes = new Set(['hidden']);
    return {
      classList: {
        contains: (name) => classes.has(name),
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        toggle: (name, force) => force ? classes.add(name) : classes.delete(name),
      },
      style: { setProperty() {} },
      append() {},
      replaceChildren() {},
      querySelectorAll: () => [],
      parentElement: null,
      classes,
    };
  };
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  class DesktopNotification {
    static permission = 'granted';
    constructor(title, options) { this.title = title; this.options = options; notifications.push(this); }
  }
  const document = {
    readyState: 'complete',
    body: makeElement(),
    getElementById: element,
    addEventListener() {},
    querySelectorAll: () => [],
    hasFocus: () => false,
  };
  const window = {
    Notification: DesktopNotification,
    desktop: { onIdle() {}, attention() {}, focus() {} },
    SozvonPresence: { forUser: () => 'online', forSelf: (status) => status },
  };
  const context = {
    $: element,
    window,
    document,
    Notification: DesktopNotification,
    state: { me: { id: 7, status: 'online' }, contacts: new Map() },
    store: {
      get: (key, fallback) => localStore.has(key) ? localStore.get(key) : fallback,
      set: (key, value) => localStore.set(key, value),
    },
    Api: { base: 'https://one.test', token: 'session', request: async (...args) => { apiCalls.push(args); return {}; } },
    tone: { blip() {} },
    toast() {},
    selectContact() {},
    selectRoom() {},
    roomHistory() {},
    loadHistory() {},
    seekMessage() {},
    jumpToMessage() {},
    openHubJoin() {},
    showFriendsTab() {},
    setTimeout,
    innerWidth: 1024,
    innerHeight: 768,
  };
  window.Api = context.Api;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/notifications.js'), 'utf8'), context);

  return { context, localStore, apiCalls, notifications, element };
}

test('clicking a desktop notification marks its local and durable moderation copies read', async () => {
  const { context, localStore, apiCalls, notifications, element } = fixture();
  context.notify('Жалоба рассмотрена', 'Ответ автора', {
    kind: 'moderation',
    open: { reportDecision: true },
    serverNoticeId: 91,
  });
  assert.equal(notifications.length, 1);
  notifications[0].onclick();
  await new Promise((resolve) => setImmediate(resolve));

  const [saved] = localStore.get('notifications:https%3A%2F%2Fone.test:7');
  assert.equal(saved.read, true);
  assert.equal(apiCalls[0][0], 'POST');
  assert.equal(apiCalls[0][1], '/moderation-notifications/read');
  assert.equal(apiCalls[0][2].ids[0], 91);
  assert.equal(element('notif-badge').classes.has('hidden'), true);
});

test('notifications from the previous server or session never open under the next account', async () => {
  const { context, localStore, apiCalls, notifications } = fixture();
  localStore.set('notifications:7', [{ title: 'unknown origin' }]);
  assert.equal(vm.runInNewContext('loadNotifs().length', context), 0);
  context.notify('Report', 'Private', { kind: 'moderation', serverNoticeId: 42 });
  context.Api.request = async (...args) => {
    apiCalls.push(args);
    return { notifications: [{ id: 43, title: 'sent earlier' }] };
  };
  const pending = context.loadModerationNotifications();
  context.Api.base = 'https://two.test';
  notifications[0].onclick();
  await pending;
  assert.equal(vm.runInNewContext('loadNotifs().length', context), 0);
  context.Api.base = 'https://one.test';
  context.Api.token = 'new session';
  notifications[0].onclick();
  assert.equal(apiCalls.length, 1);
  assert.equal(apiCalls[0][0], 'GET');
  assert.equal(vm.runInNewContext('loadNotifs()[0].read', context), false);
});

test('private messages do not overwrite or expose text in the local bell history', () => {
  const { context, localStore } = fixture();
  context.notify('Report', 'Decision', { kind: 'moderation', serverNoticeId: 42 });
  for (let i = 1; i <= 100; i++) context.notify('Sender', 'Private body', { open:{contact:i,message:i}, silent: true });
  assert.equal(context.loadNotifs().length, 51);
  assert.equal(context.loadNotifs().at(-1).serverNoticeId, 42);
  assert.ok(!JSON.stringify([...localStore]).includes('Private body'));
  assert.ok(!JSON.stringify([...localStore]).includes('Sender'));
});

test('one DM link per contact, deduplicated and restored silently after reconnect', () => {
  const { context, notifications, element } = fixture();
  const send = message => context.notify('Friend', 'Hi', {open:{contact:5,message}});
  send(10);
  send(11);
  send(11);
  send(10);
  assert.equal(notifications.length, 2);
  assert.equal(context.loadNotifs().length, 1);
  assert.equal(context.loadNotifs()[0].open.message, 11);
  context.syncDirectNotifs(new Map([['dm:5',11],['dm:8',15],['room:8',17]]));
  assert.equal(element('notif-badge').textContent, 2);
  assert.equal(notifications.length, 2);
  context.readNotifsOf({contact:5});
  assert.equal(element('notif-badge').textContent, 1);
  context.syncDirectNotifs(new Map());
  assert.equal(element('notif-badge').classes.has('hidden'), true);
  context.Api.base = 'https://other.test';
  assert.equal(context.loadNotifs().length, 0);
});
