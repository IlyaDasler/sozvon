const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

function bridge() {
  const events = {};
  const messages = [];
  let receive, screen;
  const electron = {
    sharedTexture: { setSharedTextureReceiver(fn) { receive = fn; } },
    ipcRenderer: { on(name, fn) { events[name] = fn; } },
    contextBridge: { exposeInMainWorld(name, api) { screen = api.screen; } },
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../preload'), 'utf8'), {
    process: { argv: [] },
    require: () => electron,
    window: { postMessage: (data) => messages.push(data) },
  });
  return {
    messages, screen, receive,
    end(id) { events['screen:native-ended']({}, id); },
    async send(id) {
      const frame = { closed: false, close() { this.closed = true; } };
      let releases = 0;
      await receive({ importedSharedTexture: { getVideoFrame: () => frame, release: () => releases++ } }, id);
      assert.equal(releases, 1);
      return frame;
    },
  };
}

test('static desktop: keep the latest first frame until the matching track is ready', async () => {
  const h = bridge();
  const first = await h.send(1);
  const next = await h.send(1);
  assert.equal(first.closed, true);
  assert.equal(h.messages.length, 0);
  assert.equal(h.screen.nativeReady(2), false);
  assert.equal(h.screen.nativeReady(1), true);
  assert.equal(h.messages[0].sozvonScreenFrame, next);
  assert.equal(h.messages[0].captureId, 1);
  const live = await h.send(1);
  assert.equal(h.messages[1].sozvonScreenFrame, live);
  h.end(1);
  assert.equal(h.messages[2].sozvonScreenEnded, 1);
  await h.send(1);
  assert.equal(h.messages.length, 3);
});

test('stale transfers and old stop events cannot replace a new monitor', async () => {
  const h = bridge();
  const cancelled = await h.send(1);
  h.end(1);
  assert.equal(cancelled.closed, true);
  assert.equal(h.screen.nativeReady(1), false);
  const second = await h.send(2);
  await h.send(1);
  assert.equal(h.screen.nativeReady(2), true);
  assert.equal(h.messages[0].sozvonScreenFrame, second);
  h.end(1);
  assert.equal(h.messages.length, 1);
  assert.equal((await h.send(2)), h.messages[1].sozvonScreenFrame);
});

test('a failed texture import still returns the GPU slot', async () => {
  const h = bridge();
  let releases = 0;
  await assert.rejects(h.receive({ importedSharedTexture: {
    getVideoFrame() { throw new Error('device lost'); },
    release() { releases++; },
  } }, 1), /device lost/);
  assert.equal(releases, 1);
});
