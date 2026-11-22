const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('clicking a desktop notification marks its local and durable moderation copies read', async () => {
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
    Api: { token: 'session', request: async (...args) => { apiCalls.push(args); return {}; } },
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

  context.notify('Жалоба рассмотрена', 'Ответ автора', {
    kind: 'moderation',
    open: { reportDecision: true },
    serverNoticeId: 91,
  });
  assert.equal(notifications.length, 1);
  notifications[0].onclick();
  await new Promise((resolve) => setImmediate(resolve));

  const [saved] = localStore.get('notifications:7');
  assert.equal(saved.read, true);
  assert.equal(apiCalls[0][0], 'POST');
  assert.equal(apiCalls[0][1], '/moderation-notifications/read');
  assert.equal(apiCalls[0][2].ids[0], 91);
  assert.equal(element('notif-badge').classes.has('hidden'), true);
});
