const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function nativeHarness() {
  const handles = new Map();
  const captures = [];
  const timers = [];
  const texture = {
    importSharedTexture: ({ allReferencesReleased }) => ({ release: allReferencesReleased }),
    async sendSharedTexture() {},
  };
  const electron = {
    app: { getAppMetrics: () => [] },
    screen: { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0 } }], dipToScreenRect: (_, r) => r },
    sharedTexture: texture,
  };
  const capture = {
    outputs: () => [{ left: 0, top: 0, right: 1920, bottom: 1080, index: 0 }],
    setPriority: () => false,
    start(_, frame) {
      const session = { frame, stopped: false, stop() { this.stopped = true; }, releases: 0, release() { this.releases++; } };
      captures.push(session);
      return session;
    },
  };
  const context = {
    module: {}, process: { pid: 12 }, console: { warn() {} },
    require(name) {
      if (name === 'electron') return electron;
      if (name === './native/capture') return capture;
      if (name === './screen-size') return require('../screen-size');
      throw Error(name);
    },
    setTimeout(fn) { timers.push(fn); return fn; }, clearTimeout() {},
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../screen-native'), 'utf8'), context);
  const api = context.module.exports;
  api.registerNativeScreen(() => ({ id: 'screen:1', display_id: '1' }), { handle: (name, fn) => handles.set(name, fn) });
  const ended = [];
  const senderFrame = { isDestroyed: () => false, send(name, id) { ended.push([name, id]); } };
  const start = () => handles.get('screen:native-start')({ senderFrame }, { width: 1920, height: 1080, fps: 60 });
  return { start, captures, timers, texture, ended, stop: api.stopNativeScreen };
}

test('timeout of an old monitor cannot interrupt its replacement', async () => {
  const h = nativeHarness();
  const first = h.start();
  const next = h.start();
  h.timers[0]();
  assert.equal(await first, null);
  assert.equal(h.captures[0].stopped, true);
  assert.equal(h.captures[1].stopped, false);
  await h.captures[1].frame(0);
  assert.equal((await next).id, 2);
  h.stop();
  assert.equal(h.captures[1].stopped, true);
});

test('a late native frame after renderer shutdown releases its slot once and never starts sharing', async () => {
  const h = nativeHarness();
  let deliver;
  h.texture.sendSharedTexture = () => new Promise(resolve => { deliver = resolve; });
  const pending = h.start();
  const frame = h.captures[0].frame(0);
  h.stop();
  deliver();
  await frame;
  assert.equal(await pending, null);
  assert.equal(h.captures[0].releases, 1);
});

test('native frames carry their session id and a stopped worker ends only its own stream', async () => {
  const h = nativeHarness();
  const ids = [];
  h.texture.sendSharedTexture = async (_, id) => ids.push(id);
  const a = h.start();
  await h.captures[0].frame(0);
  const first = await a;
  const b = h.start();
  await h.captures[1].frame(1);
  const second = await b;
  assert.deepEqual(ids, [first.id, second.id]);
  assert.deepEqual(h.ended, [['screen:native-ended', first.id]]);
  await h.captures[0].frame();
  assert.equal(h.captures[1].stopped, false);
  await h.captures[1].frame();
  assert.equal(h.captures[1].stopped, true);
  assert.deepEqual(h.ended, [['screen:native-ended', first.id], ['screen:native-ended', second.id]]);
  assert.equal(h.captures[1].releases, 1);
});

test('native capture failure before the first frame enables Chromium fallback', async () => {
  const h = nativeHarness();
  const start = h.start();
  await h.captures[0].frame();
  assert.equal(await start, null);
  assert.equal(h.captures[0].stopped, true);
  assert.equal(h.captures[0].releases, 0);
});
