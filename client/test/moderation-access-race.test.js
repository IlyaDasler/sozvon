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

function loadModeration(request) {
  const classes = new Map();
  const timers = [];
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
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/moderation.js'), 'utf8'), {
    window,
    document,
    Api: { request },
    setTimeout: (callback, delay) => timers.push({ callback, delay }),
  });
  return { refresh: window.refreshModerationAccess, classes, timers };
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
