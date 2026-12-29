'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createMusicPage } = require('../music-window');

const settle = () => new Promise(resolve => setImmediate(resolve));
function studio(file, desktop = {}, environment = {}) {
  const window = { desktop };
  const filename = path.join(__dirname, '../renderer/studio', file);
  vm.runInNewContext(readFileSync(filename, 'utf8'), { window, setTimeout, clearTimeout, Date, ...environment }, { filename });
  return window;
}

test('media profile selector shows installed Edge, restores a rejected change and forgets stale profile settings', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const selector = { options: ['builtin', 'edge', 'chrome'].map(value => ({ value })) };
  const note = {}, messages = [], fields = {
    'media-browser': selector, 'media-browser-note': note,
    'media-browser-settings': { classList: { toggle(_name, hidden) { selector.hidden = hidden; } } }
  };
  const state = { me: { id: 1 } }, selection = Promise.withResolvers();
  let info = { engine: 'edge', available: ['edge'] };
  const { OwlSurface } = studio('stream-view.js', {
    musicServiceStatus: async () => ({}), mediaBrowsers: async () => info,
    selectMediaBrowser: () => selection.promise
  }, { $: id => fields[id], state, Api: { base: 'local' }, toast: text => messages.push(text) });
  await OwlSurface.refreshServices();
  assert.equal(selector.value, 'edge');
  assert.equal(selector.hidden, false);
  assert.deepEqual(selector.options.map(option => option.hidden), [false, false, true]);
  assert.match(note.textContent, /Edge/);
  selector.value = 'builtin';
  const change = selector.onchange();
  assert.equal(selector.disabled, true);
  selection.resolve(false);
  await change;
  assert.equal(selector.value, 'edge');
  assert.match(messages[0], /Закрой плеер/);
  info = { engine: 'chrome', available: ['chrome'] };
  state.me.id = 2;
  await OwlSurface.refreshServices();
  assert.equal(selector.value, 'chrome');
  assert.match(note.textContent, /Chrome/);
  info = null;
  await OwlSurface.refreshServices();
  assert.equal(selector.hidden, true);
  info = { engine: 'builtin', available: [] };
  await OwlSurface.refreshServices();
  assert.equal(selector.hidden, true);
});

test('clock coalesces media events during IPC, accelerates near the end and stops cleanly', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let wake, detached = false, nearEnd = false;
  const { OwlSurface } = studio('stream-view.js', {
    onMusicClockWake(id, callback) {
      assert.equal(id, 'room');
      wake = callback;
      return () => { detached = true; };
    }
  });
  const reads = [];
  const clock = OwlSurface.watchClock('room', () => {
    const read = Promise.withResolvers();
    reads.push(read);
    return read.promise;
  }, () => nearEnd, 420, assert.fail);
  const tick = ms => t.mock.timers.tick(ms);
  tick(0);
  assert.equal(reads.length, 1);
  wake();
  clock.wake();
  tick(500);
  assert.equal(reads.length, 1, 'no second read before the first IPC call completes');
  reads[0].resolve();
  await settle();
  tick(20);
  assert.equal(reads.length, 2, 'refresh without waiting for the normal polling interval');
  reads[1].resolve();
  await settle();
  tick(300);
  assert.equal(reads.length, 2, 'no leftover scheduled reads');
  nearEnd = true;
  tick(120);
  assert.equal(reads.length, 3);
  reads[2].resolve();
  await settle();
  tick(100);
  assert.equal(reads.length, 4);
  wake();
  clock.stop();
  assert.equal(detached, true);
  tick(8500);
  reads[3].resolve();
  await settle();
  wake();
  tick(8500);
  assert.equal(reads.length, 4, 'late IPC and media events cannot restart a closed deck');
});

test('clock closes a stalled deck once even if a wake arrives before expiry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { OwlSurface } = studio('stream-view.js');
  const pending = Promise.withResolvers();
  let reads = 0, expired = 0;
  const clock = OwlSurface.watchClock('private', () => {
    reads++;
    return pending.promise;
  }, () => false, 600, () => { expired++; clock.stop(); });
  t.mock.timers.tick(0);
  t.mock.timers.tick(7999);
  assert.equal(expired, 0);
  clock.wake();
  t.mock.timers.tick(1);
  assert.equal(expired, 1);
  pending.resolve();
  await settle();
  t.mock.timers.tick(16000);
  assert.equal(reads, 1);
  assert.equal(expired, 1);
});

test('prepare the next service while the current queue loads, without playing or crossing a gate', () => {
  const { MusicLists } = studio('music-lists.js');
  const entries = [{ url: 'https://zvuk.com/artist/1' }, { url: 'https://music.yandex.ru/album/2' }];
  for (const index of [0, 1]) {
    const follow = MusicLists.follow({ ...entries[index], sequence: { index, list: { entries }, go: assert.fail } });
    const prepared = [], played = [];
    const sample = state => follow({ queue: [{ id: '74' }], ...state },
      (...args) => played.push(args), assert.fail, url => prepared.push(url));
    for (const gate of ['auth', 'challenge', 'denied', 'failed', 'restoring']) sample({ [gate]: true, loading: true });
    assert.deepEqual(prepared, []);
    sample({ loading: true, queue: [] });
    assert.deepEqual(prepared, [entries[1 - index].url]);
    sample({ buffering: true });
    assert.deepEqual(played, []);
    sample({ playing: false });
    assert.deepEqual(played, [['74', 0]]);
    assert.equal(prepared.length, 1);
  }
});

// Keep the isolated renderer pending until the test explicitly delivers an IPC response.
async function catalogue(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reads = [];
  const url = 'https://music.yandex.ru/album/2';
  const wc = Object.assign(new EventEmitter(), {
    getURL: () => url, isDestroyed: () => false, isLoadingMainFrame: () => false,
    setAudioMuted(value) { this.muted = value; }, setWindowOpenHandler() {}, async loadURL() {}, close() {},
    executeJavaScriptInIsolatedWorld() {
      const read = Promise.withResolvers();
      reads.push(read);
      return read.promise;
    }
  });
  class WebContentsView {
    webContents = wc;
    setVisible() {}
    setBounds() {}
  }
  const session = { fromPartition: () => Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} }
  }) };
  const events = [];
  const parent = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, webContents: { send: (...args) => events.push(args) },
    contentView: { addChildView() {}, removeChildView() {} }
  });
  const page = createMusicPage({ WebContentsView, session });
  const id = randomUUID();
  assert.ok(await page.open(url, parent, { personal: true, id }));
  t.after(() => page.close(id));
  wc.emit('dom-ready');
  return { id, wc, events, reads, clock: command => page.clock(id, command), close: () => page.close(id) };
}

test('native events wake only the current deck and coalesce without claiming playback', async t => {
  const { id, wc, events, reads, close } = await catalogue(t);
  wc.emit('media-started-playing');
  wc.emit('media-paused');
  t.mock.timers.tick(20);
  assert.deepEqual(events, [['music-page:wake', id]]);
  assert.equal(reads.length, 0, 'media notifications cannot execute playback commands');
  wc.emit('media-started-playing');
  close();
  wc.emit('media-paused');
  t.mock.timers.tick(1000);
  assert.equal(events.length, 1, 'closed deck must discard scheduled and subsequent wakeups');
});

test('a queue click releases the old clock read before its four-second timeout', async t => {
  const { reads, clock } = await catalogue(t);
  const old = clock({});
  const pick = clock({ action: 'pick', track: '5', index: 4 });
  assert.equal(reads.length, 2);
  assert.equal((await clock({})).superseded, true, 'polling cannot interrupt a selection');
  assert.equal(reads.length, 2);
  reads[1].resolve({ changed: true });
  assert.equal((await pick).changed, true);
  const result = await Promise.race([old, settle().then(() => null)]);
  assert.equal(result?.superseded, true, 'the scheduler must be free to query the new track immediately');
  const fresh = clock({});
  reads[0].resolve({ track: '1', playing: false, position: 0 });
  reads[2].resolve({ track: '5', playing: true, position: 240, queue: [{ id: '5' }] });
  const sample = await fresh;
  assert.equal(sample.track, '5');
  assert.equal(sample.playing, true);
});

test('navigation and close release unfinished reads without waking a replacement page', async t => {
  const { wc, clock, close, reads, events } = await catalogue(t);
  const old = clock({});
  wc.emit('did-start-navigation', {}, { isMainFrame: true, isSameDocument: false });
  assert.equal((await Promise.race([old, settle()]))?.superseded, true);
  assert.equal((await clock({})).loading, true);
  wc.emit('dom-ready');
  const final = clock({});
  close();
  assert.equal((await Promise.race([final, settle()]))?.superseded, true);
  for (const read of reads) read.resolve({ track: '1', playing: true, position: 150 });
  t.mock.timers.tick(5000);
  assert.deepEqual(events, []);
});

test('a rejected obsolete probe cannot signal buffering or silence the current broadcast', async t => {
  const { reads, clock } = await catalogue(t);
  const old = clock({});
  // Reject first, then select in the same event-loop turn so that the rejection
  // wins Promise.race but the superseding command owns the active probe.
  reads[0].reject(new Error('old execution context destroyed'));
  const pick = clock({ action: 'pick', track: '3', index: 2 });
  const result = await old;
  assert.equal(result.superseded, true);
  assert.equal(result.waiting, undefined);
  assert.equal((await clock({})).superseded, true, 'the older probe cannot clear a newer command');
  reads[1].resolve({ changed: true });
  assert.equal((await pick).changed, true);
});

test('one missed IPC read during playback leaves the next sample enabled', async t => {
  const { reads, clock } = await catalogue(t);
  const active = clock({});
  reads[0].resolve({ track: '1', playing: true, position: 800, queue: [{ id: '1' }] });
  assert.equal((await active).playing, true);
  const slow = clock({});
  t.mock.timers.tick(4001);
  assert.equal((await slow).superseded, true);
  const next = clock({});
  reads[2].resolve({ track: '2', playing: true, position: 200, queue: [{ id: '2' }] });
  assert.equal((await next).track, '2');
  reads[1].resolve({ track: '1', playing: false, position: 900 });
  await settle();
  const fresh = clock({});
  reads[3].resolve({ track: '2', playing: true, position: 1200, queue: [{ id: '2' }] });
  assert.equal((await fresh).playing, true);
});

test('a late clock sample cannot undo local mute while playback continues', async t => {
  const { reads, wc, clock } = await catalogue(t);
  const sample = { track: '2', playing: true, position: 1500, queue: [{ id: '2' }] };
  const first = clock({ volume: 0.1 });
  reads[0].resolve(sample);
  await first;
  assert.equal(wc.muted, false);
  const late = clock({ volume: 0.1 });
  const mute = clock({ action: 'level', volume: 0 });
  assert.equal(wc.muted, true, 'immediate local silence even while the renderer is busy');
  reads[2].resolve();
  assert.equal((await mute).changed, true);
  reads[1].resolve(sample);
  await late;
  assert.equal(wc.muted, true, 'a stale nonzero level must not re-enable the tab');
  const fresh = clock({ volume: 0.2 });
  reads[3].resolve(sample);
  assert.equal((await fresh).playing, true);
  assert.equal(wc.muted, false, 'a new explicit nonzero volume can restore audio');
});

// A sample can finish in the main process just before a click, but arrive at
// the renderer after it. Another window exists while creating tab capture.
for (const stage of ['ipc', 'capture', 'provider']) {
  const name = stage === 'provider'
    ? 'a fresh poll after a pick ignores the previous row pause and accepts a real pause on the new row'
    : 'a pick during ' + stage + ' cannot publish the old pause to the room';
  test(name, async () => {
    let tick, control;
    let now = 100;
    const sent = [], painted = [], track = { enabled: true, readyState: 'live' };
    const voice = { joined: true, owlInvited: true, roomId: 3, session: { local: { tracks: {} } } };
    const delayed = Promise.withResolvers();
    const old = { track: '1', playing: false, position: 1800 };
    const latest = { track: '5', playing: true, position: 120 };
    let sample = stage === 'capture' ? old : { ...old, playing: true, position: 1000 };
    const window = {
      addEventListener() {},
      ChannelOwl: { allowed: () => true, stop() {} },
      OwlPlaylist: { closePersonal() {}, closeEmbed() {} },
      PersonalPlayer: { close() {} },
      MusicLinks: { validTrack: () => true },
      desktop: {
        openMusicPage: async () => ({ roomAudio: true }),
        roomMusicSource: async () => 'tab',
        musicPageClock: async (_id, cmd) => cmd.action ? { changed: true } : sample
      },
      OwlSurface: {
        action() {}, broadcasting() {},
        mount(_node, _id, options) {
          control = options.control;
          return { volume: 0.1, update(s) { painted.push(s.track); } };
        },
        watchClock(_id, read) { tick = read; return { wake() {} }; }
      }
    };
    const filename = path.join(__dirname, '../renderer/studio/online.js');
    const stream = { getAudioTracks: () => [track] };
    const button = { closest() {}, querySelector: () => ({}) };
    vm.runInNewContext(readFileSync(filename, 'utf8'), {
      window, $: () => button, crypto: { randomUUID }, performance: { now: () => now }, state: { room: voice },
      socket: { send(msg) { sent.push([msg.track, msg.playing]); } },
      roomById: () => ({ hubId: 1 }), Audio: class { async play() {} },
      navigator: { mediaDevices: { getUserMedia: async () => stage === 'capture' ? delayed.promise : stream } }
    }, { filename });
    await window.OwlOnline.together(voice, { resource: 'ya:album/2', url: 'https://music.yandex.ru/album/2' }, button, {});
    if (stage !== 'capture') {
      await tick();
      assert.deepEqual(sent, [['1', true]]);
      sent.length = painted.length = 0;
      if (stage === 'ipc') sample = delayed.promise;
    }
    if (stage === 'provider') {
      await control('pick', { track: '5', index: 4 });
      // The service has acknowledged the command but its mini-player still
      // reports a transient pause on row 1 in a brand new clock sample.
      sample = old;
      await tick();
      assert.deepEqual(sent, [], 'do not broadcast a pause of the previous row');
    } else {
      const pending = tick();
      await settle();
      await control('pick', { track: '5', index: 4 });
      delayed.resolve(stage === 'ipc' ? old : stream);
      await pending;
    }
    sample = latest;
    if (stage !== 'capture') assert.equal(track.enabled, true, 'a stale pause must not disable live room audio');
    await tick();
    assert.deepEqual(sent, [['5', true]], 'no stale pause or stale track sent to the listener');
    assert.deepEqual(painted, ['5']);
    assert.equal(track.enabled, true);
    if (stage === 'provider') {
      await control('toggle', { track: '5', playing: false });
      sample = { ...latest, position: 320, playing: false };
      await tick();
      assert.deepEqual(sent, [['5', true], ['5', false]], 'the new track can be paused immediately');
      assert.equal(track.enabled, false);
      // If the service never accepts the next choice, the transition guard
      // must expire, otherwise a legitimate change on row 5 is lost forever.
      await control('pick', { track: '1', index: 0 });
      now += 2000;
      sample = { ...latest, position: 2400 };
      await tick();
      assert.deepEqual(sent.at(-1), ['5', true], 'return to actual service state after the selection deadline');
      assert.equal(track.enabled, true);

      // A → B → A before the service commits B. Neither B's playback
      // nor its subsequent pause may reach the listener after the return.
      sent.length = painted.length = 0;
      await control('pick', { track: '1', index: 0 });
      now += 80;
      await control('pick', { track: '5', index: 4 });
      sample = { ...old, playing: true };
      await tick();
      sample = old;
      await tick();
      assert.deepEqual(sent, []);
      assert.deepEqual(painted, []);
      assert.equal(track.enabled, true);
      now += 120;
      sample = latest;
      await tick();
      assert.deepEqual(painted, ['5']);
      // An explicit pause takes precedence while the next selection
      // is still outstanding, even just before the transition deadline.
      await control('pick', { track: '1', index: 0 });
      now += 1499;
      await control('toggle', { track: '5', playing: false });
      sample = { ...latest, playing: false };
      await tick();
      assert.deepEqual(sent.at(-1), ['5', false]);
      assert.equal(track.enabled, false);
    }
  });
}
