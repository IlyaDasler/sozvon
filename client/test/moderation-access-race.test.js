const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function loadModeration(request, { token = 'test-session' } = {}) {
  const classes = new Map();
  const timers = [];
  const notices = [];
  const document = {
    getElementById(id) {
      if (!classes.has(id)) classes.set(id, new Set());
      const classList = classes.get(id);
      return { classList: {
        add: (name) => classList.add(name),
        remove: (name) => classList.delete(name),
        toggle: (name, force) => force ? classList.add(name) : classList.delete(name),
      } };
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/moderation-capabilities.js'), 'utf8'), { window });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/moderation.js'), 'utf8'), {
    window,
    document,
    Api: { request, token },
    toast: (...args) => notices.push(args),
    setTimeout: (callback, delay) => timers.push({ callback, delay }),
  });
  return { refresh: window.refreshModerationAccess, openAdmin: window.openAdminTab, classes, timers, notices };
}

test('a late pre-auth moderation response cannot hide access granted by the current session', async () => {
  const first = deferred();
  const second = deferred();
  let calls = 0;
  const harness = loadModeration(() => (++calls === 1 ? first.promise : second.promise));

  const staleRequest = harness.refresh();
  const currentRequest = harness.refresh();
  second.resolve({ id: 20, isSuper: true });
  assert.equal(await currentRequest, true);
  assert.equal(harness.classes.get('settings-admin-tab').has('hidden'), false);

  first.reject(Object.assign(new Error('unauthorized before restore'), { status: 401 }));
  assert.equal(await staleRequest, true);
  assert.equal(harness.classes.get('settings-admin-tab').has('hidden'), false);
  assert.equal(harness.timers.length, 0);
});

test('super-admin TOTP enforcement is explained instead of silently hiding moderation', async () => {
  const message = 'Включите двухфакторный вход';
  const harness = loadModeration(async () => {
    throw Object.assign(new Error(message), { status: 403, data: { needsTotp: true } });
  });

  assert.equal(await harness.refresh(), false);
  assert.deepEqual(harness.notices, [[message, 10000]]);
  assert.equal(harness.classes.get('settings-admin-tab').has('hidden'), true);
});

test('unauthenticated startup does not request moderation access', async () => {
  let calls = 0;
  const harness = loadModeration(async () => { calls += 1; }, { token: '' });

  assert.equal(await harness.refresh(), false);
  assert.equal(calls, 0);
  assert.equal(harness.classes.get('settings-admin-tab').has('hidden'), true);
  assert.equal(harness.timers.length, 0);
});

test('zero-permission moderation access and access loss never load a fallback tab', async () => {
  let calls = 0;
  const harness = loadModeration(async (method, path) => {
    calls += 1;
    if (path === '/moderation/me') return { id: 12, isSuper: false, permissions: 0 };
    throw new Error(`unexpected request: ${path}`);
  });

  assert.equal(await harness.refresh(), true);
  assert.equal(await harness.openAdmin('roles'), false);
  assert.equal(calls, 1);

  const failedRefresh = loadModeration(async () => { throw Object.assign(new Error('session expired'), { status: 401 }); });
  assert.equal(await failedRefresh.refresh(), false);
  assert.equal(await failedRefresh.openAdmin('users'), undefined);
});
