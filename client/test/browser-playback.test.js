'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {createPlayback} = require('../browser-playback');

function fixture() {
  const calls = [];
  class Video {
    paused = false;
    isConnected = true;
    readyState = 4;
    videoWidth = 640;
    videoHeight = 360;
    currentSrc = 'blob:synthetic';
    closest() { return false; }
    checkVisibility() { return true; }
    getBoundingClientRect() { return { left:0, top:0, right:640, bottom:360 }; }
    pause() { calls.push('pause'); this.paused = true; }
    async play() { calls.push('play'); this.paused = false; }
    set volume(_) { assert.fail('Volume must not change'); }
  }
  const video = new Video();
  const state = {valid:true, disposed:0, calls, video};
  const frame = {
    parentFrame: () => null,
    async evaluateHandle(fn) {
      const controller = vm.runInNewContext('(' + fn.toString() + ')()', {
        HTMLVideoElement:Video, document:{querySelectorAll:() => [video]}, innerWidth:960, innerHeight:540
      });
      if (state.block) await state.block.promise;
      return {
        async evaluate(action, value) { return action(controller, value); },
        async dispose() { state.disposed++; }
      };
    }
  };
  const page = {frames:() => [frame], isClosed:() => false};
  state.control = createPlayback(page, () => state.valid);
  return state;
}

for (const key of ['mediaKeys','srcObject','ended','error','paused']) {
  test('browser playback refuses '+key+' on first command',async()=>{
    const f = fixture();
    f.video[key] = true;
    assert.equal(await f.control(false), false);
    assert.equal(await f.control(true), false);
    assert.deepEqual(f.calls, []);
  });
}
test('revocation while resolving a frame cancels the command and releases the handle', async()=>{
  const f = fixture();
  f.block = Promise.withResolvers();
  const first = f.control(false);
  assert.equal(await f.control(false), false);
  f.valid = false;
  f.block.resolve();
  assert.equal(await first, false);
  assert.deepEqual(f.calls, []);
  assert.equal(f.disposed, 1);
});
test('a late frame cannot run a timed-out playback command', async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f = fixture();
  f.block = Promise.withResolvers();
  const answer = f.control(false);
  t.mock.timers.tick(1900);
  assert.equal(await answer, false);
  f.block.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.disposed, 1);
  assert.deepEqual(f.calls, []);
});
test('site cancelling pause or rejecting play cannot be acknowledged as success', async()=>{
  const f = fixture();
  f.video.pause = () => { f.calls.push('pause'); };
  assert.equal(await f.control(false), false);
  f.video.paused = true;
  f.video.play = async () => { f.calls.push('play'); throw Error('Not allowed'); };
  assert.equal(await f.control(true), false);
  assert.deepEqual(f.calls, ['pause', 'play']);
});
