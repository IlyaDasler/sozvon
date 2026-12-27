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
  const nodes = new Map();
  const timers = [];
  const notices = [];
  const document = {
    getElementById(id) {
      if (nodes.has(id)) return nodes.get(id);
      if (!classes.has(id)) classes.set(id, new Set());
      const classList = classes.get(id);
      const node = { value: '', querySelectorAll: () => [], classList: {
        add: (name) => classList.add(name),
        remove: (name) => classList.delete(name),
        toggle: (name, force) => force ? classList.add(name) : classList.delete(name),
      } };
      nodes.set(id, node);
      return node;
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
  return { refresh: window.refreshModerationAccess, openAdmin: window.openAdminTab, classes, timers, notices, nodes };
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

test('moderation rows render controls according to the active role', async () => {
  for (const [me, writable] of [
    [{ isSuper: true, user: { id: 1 } }, true],
    [{ permissions: 1 | 2 | 8 | 16, user: { id: 1 } }, true],
    [{ permissions: 1 | 8, user: { id: 1 } }, false],
  ]) {
    const harness = loadModeration(async (_method, path) => {
      if (path === '/moderation/me') return me;
      if (path.startsWith('/moderation/users?')) return { users: [
        { ID: 1, Username: 'self' },
        { ID: 2, Username: 'member' },
      ] };
      if (path.startsWith('/moderation/channels?')) return { channels: [
        { ID: 1, Kind: 'hub', Name: 'test' },
        { ID: 2, Kind: 'room', Name: 'test', BlockedAt: 1 },
      ] };
      throw new Error(`unexpected request: ${path}`);
    });
    await harness.openAdmin('users');
    let markup = harness.nodes.get('mod-users-list').innerHTML;
    assert.equal(markup.includes('data-mod-action="ban" data-id="2"'), writable);
    assert.equal(markup.includes('data-mod-action="ban" data-id="1"'), false);
    await harness.openAdmin('channels');
    markup = harness.nodes.get('mod-channels-list').innerHTML;
    assert.equal(markup.includes('data-mod-action="block-channel"'), writable);
    assert.equal(markup.includes('data-mod-action="unblock-channel"'), writable);
  }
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

test('late moderation results cannot replace a newer search or leak an error into a different tab', async () => {
  const slow = deferred();
  const failLate = deferred();
  const harness = loadModeration(async (_method, path) => {
    if (path === '/moderation/me') return { isSuper: true, user: { id: 1 } };
    if (path.includes('q=old')) return slow.promise;
    if (path.includes('q=fail')) return failLate.promise;
    if (path.includes('/channels')) return { channels: [] };
    return { users: [{ ID: 2, Username: 'fresh' }] };
  });
  await harness.openAdmin('users');
  const search = harness.nodes.get('mod-users-q');
  const refresh = harness.nodes.get('mod-users-refresh');
  search.value = 'old';
  const first = refresh.onclick();
  search.value = 'new';
  await refresh.onclick();
  slow.resolve({ users: [{ ID: 3, Username: 'stale' }] });
  await first;
  const results = harness.nodes.get('mod-users-list').innerHTML;
  assert.match(results, /@fresh/);
  assert.doesNotMatch(results, /@stale/);
  assert.match(results, /data-label="Логин"/);
  search.value = 'fail';
  const last = refresh.onclick();
  await harness.openAdmin('channels');
  failLate.reject(new Error('late'));
  await last;
  assert.equal(harness.nodes.get('admin-error').textContent, '');
});
