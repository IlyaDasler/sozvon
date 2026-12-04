const assert = require('node:assert/strict');
const { test } = require('node:test');
const { requestE2EExit } = require('../scripts/e2e-exit');

test('E2E exit requests graceful Electron shutdown and bounds a stuck process', async () => {
  const calls = [];
  const hooks = new Map();
  const app = {
    quit: () => calls.push(['app', 'quit']),
    exit: (code) => calls.push(['app', 'exit', code]),
    once: (name, callback) => hooks.set(name, callback),
  };
  const processObject = { exitCode: undefined, exit: (code) => calls.push(['process', code]) };

  requestE2EExit(app, processObject, 7, 10);
  assert.equal(processObject.exitCode, 7);
  assert.equal(typeof hooks.get('will-quit'), 'function');
  assert.deepEqual(calls, [['app', 'quit']]);
  hooks.get('will-quit')();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(calls, [['app', 'quit'], ['app', 'exit', 7]]);
});

test('E2E exit falls back to immediate exit when graceful quit is unavailable', () => {
  const calls = [];
  const app = { exit: (code) => calls.push(['app', code]) };
  const processObject = { exitCode: undefined, exit: (code) => calls.push(['process', code]) };

  const fallback = requestE2EExit(app, processObject, 3, 10_000);
  clearTimeout(fallback);
  assert.equal(processObject.exitCode, 3);
  assert.deepEqual(calls, [['app', 3]]);
});
