const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

test('preload exposes the packaged app version without synchronous IPC', () => {
  const preloadPath = path.resolve(__dirname, '..', 'preload.js');
  const originalLoad = Module._load;
  const originalArgv = process.argv;
  let exposed;
  let syncCalls = 0;
  process.argv = [...originalArgv, '--sozvon-app-version=3.9.0'];

  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') {
      return {
        contextBridge: { exposeInMainWorld: (_name, api) => { exposed = api; } },
        ipcRenderer: { sendSync: () => { syncCalls += 1; throw new Error('sendSync must not be used'); } },
        sharedTexture: null,
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[preloadPath];
    require(preloadPath);
  } finally {
    Module._load = originalLoad;
    process.argv = originalArgv;
    delete require.cache[preloadPath];
  }

  assert.equal(exposed.version, '3.9.0');
  assert.equal(syncCalls, 0);
});
