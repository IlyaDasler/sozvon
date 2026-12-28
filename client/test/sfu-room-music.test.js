'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const MusicLinks = require('../renderer/music-links');
const code = ['call', 'sfu', 'rooms', 'studio/online'].map(name =>
  readFileSync(require.resolve('../renderer/' + name), 'utf8')).join('\n');

async function fixture(t, failures) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [], notices = [], messages = [];
  const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
  const lp = {
    permissions: { canPublish: true, canPublishSources: [2] },
    async publishTrack(mediaStreamTrack, options) {
      calls.push({ mediaStreamTrack, options });
      if (options.name === 'roomMusic' && failures-- > 0) throw new Error('temporary outage');
      return { track: { mediaStreamTrack } };
    },
    async unpublishTrack() {},
  };
  const voice = { joined: true, roomId: 3, owlInvited: true };
  const state = { room: voice, rooms: new Map([[3, { hubId: 9 }]]), me: { id: 1 }, selectedRoomId: 3 };
  const opts = { settings: {}, onChange() {} };
  const node = () => ({ closest() {}, classList: { toggle() {}, add() {} }, querySelector: () => ({}), replaceChildren() {} });
  const window = {
    MusicLinks, addEventListener() {},
    ChannelOwl: { allowed: () => true, stop() {} },
    OwlPlaylist: { closePersonal() {}, closeEmbed() {}, endOffer() {} }, PersonalPlayer: { close() {} },
    desktop: {
      async openMusicPage() { return { roomAudio: true }; }, async roomMusicSource() { return 'synthetic'; },
      closeMusicPage() {}, async musicPageClock() {
        return { track: '-500_7', queue: [{ id: '-500_7', title: 'fixture' }], playing: true, position: 100, duration: 45000 };
      },
    },
    OwlSurface: {
      action() {}, broadcasting() {}, mount() { return { volume: 0.1, update() {}, remove() {} }; },
      watchClock(id, tick) { window.tick = tick; return { stop() {} }; },
    },
  };
  const { MediaSession, SfuSession, startSfu } = vm.runInNewContext(code + '\n;({MediaSession,SfuSession,startSfu})', {
    window, state, $: node, document: { querySelectorAll: () => [] }, crypto: { randomUUID }, performance: { now: () => 100 },
    LivekitClient: { Track: { sourceToProto(src) { assert.equal(src, 'microphone'); return 2; } } },
    ScreenAcquire: require('../renderer/screen-acquire'), AbortController,
    setInterval() {}, clearInterval() {}, setTimeout, clearTimeout,
    navigator: { mediaDevices: { async getUserMedia() { return { getAudioTracks: () => [track] }; } } },
    Audio: class { async play() {} pause() {} }, sessionOptions: () => opts, e2eeReady: () => true,
    toast: text => notices.push(text),
    socket: { send(msg) {
      messages.push(msg);
      if (msg.type === 'room:online' && !msg.stop)
        window.OwlOnline.receive(voice, { type: 'room:online', playback: { ...msg, host: 1 } });
    } },
  });
  SfuSession.prototype.connect = async function () {
    this.connected = true;
    this.room = { localParticipant: lp, async disconnect() {} };
  };
  voice.session = new MediaSession(opts);
  await startSfu(voice, {});
  const session = voice.session;
  await window.OwlOnline.together(voice, MusicLinks.fromResource('vk:music/playlist/-500_12'), node(), node());
  await window.tick();
  await session.publishing;
  async function advance() {
    for (let i = 0; i < 10; i++) {
      t.mock.timers.tick(1000);
      await session.publishing;
      if (window.OwlOnline.sharing()) await window.tick();
      await session.publishing;
    }
  }
  return { calls, notices, messages, session, track, lp, advance, online: window.OwlOnline };
}

test('one transient LiveKit publication error recovers the active room track without reopening the catalogue', async t => {
  const { calls, notices, session, track, advance } = await fixture(t, 1);
  await advance();
  assert.equal(session.local.tracks.roomMusic, track);
  assert.equal(calls.length, 2, JSON.stringify({ attempts: calls.length, notices, published: !!session.published.roomMusic }));
  assert.equal(session.published.roomMusic.mediaStreamTrack, track);
  assert.equal(calls[1].options.name, 'roomMusic');
  assert.equal(calls[1].options.source, 'microphone');
  assert.deepEqual(notices, []);
});

test('permanent SFU failure stops the broadcast, leaves voice connected and explains the issue', async t => {
  const { calls, notices, messages, session, track, advance } = await fixture(t, Infinity);
  await advance();
  assert.ok(calls.length >= 2 && calls.length <= 5, JSON.stringify({ attempts: calls.length, notices }));
  assert.equal(messages.filter(m => m.stop).length, 1);
  assert.equal(session.local.tracks.roomMusic, null);
  assert.equal(track.readyState, 'ended');
  assert.equal(session.closed, false);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /музык/i);
});

for (const reason of ['close', 'revoked', 'replace', 'stop']) {
  test('no stale SFU retry after ' + reason, async t => {
    const { calls, session, advance, lp, online, track } = await fixture(t, 1);
    if (reason === 'close') session.close();
    if (reason === 'revoked') lp.permissions.canPublish = false;
    if (reason === 'stop') online.endShared();
    if (reason === 'replace') {
      online.endShared();
      session.local.replace('roomMusic', { readyState: 'live', stop() {} });
    }
    await advance();
    assert.equal(calls.filter(c => c.mediaStreamTrack === track).length, 1);
    if (reason === 'replace') assert.equal(calls.length, 2);
  });
}
