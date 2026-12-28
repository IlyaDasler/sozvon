'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const MusicLinks = require('../renderer/music-links');

const source = ['call', 'sfu', 'studio/online'].map(name =>
  readFileSync(require.resolve('../renderer/' + name), 'utf8')).join('\n');

// Exercise the real receiver and media routing without an Electron bridge or a service account.
function webListener(sfu = false) {
  const sent = [], buttons = {};
  const node = () => ({
    classList: { toggle() {}, add() {} }, closest() {}, replaceChildren() {}, querySelector: () => ({}),
  });
  const window = {
    MusicLinks, addEventListener() {},
    OwlPlaylist: { closePersonal() {}, closeEmbed() {}, endOffer() {} }, PersonalPlayer: { close() {} },
    OwlSurface: {
      action() {}, toolbar() {}, serviceBrand: node,
      mount(parent, id, options) {
        assert.ok(options.relay && options.viewer && options.catalogue);
        window.deck = options;
        return { volume: 0.3, update(value) { window.snapshot = value; }, remove() {} };
      },
    },
  };
  const voice = { roomId: 7, joined: !sfu };
  const state = { room: voice, me: { id: 2 }, selectedRoomId: 7 };
  const { MediaSession, SfuSession, publicationSlot } = vm.runInNewContext(
    source + '\n;({MediaSession, SfuSession, publicationSlot})', {
      window, state, $: node, el: node, crypto: { randomUUID }, performance: { now: () => 10 },
      ScreenAcquire: require('../renderer/screen-acquire'), AbortController,
      setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {},
      smallButton(label, name, click) { buttons[name] = click; return node(); },
      socket: { send(msg) { sent.push({ ...msg }); } }, toast() {},
      Audio: class { async play() {} pause() {} },
      MediaStream: class { constructor(tracks) { this.getAudioTracks = () => tracks; } },
    });
  const opts = { settings: {}, onChange() {}, allowed: id => ({ speak: id === 1 }) };
  const initial = new MediaSession(opts);
  const session = voice.session = sfu ? new SfuSession(opts, initial) : initial;
  const audio = { muted: false, readyState: 'live' };
  function subscribe() {
    if (sfu) {
      const participant = { identity: '1', trackPublications: new Map() };
      const pub = { source: 'microphone', trackName: 'roomMusic' };
      session.setRemoteTrack(participant, publicationSlot(pub), audio);
    } else {
      const peer = { id: 1, tracks: {}, audio: {} };
      session.peers.set(1, peer);
      session.onRemoteTrack(peer, 'roomMusic', audio);
    }
    return session.peers.get(1).audio.roomMusic;
  }
  const receive = msg => window.OwlOnline.receive(voice, { roomId: 7, ...msg });
  const online = updates => receive({ type: 'room:online', playback: updates && {
    host: 1, resource: 'sync:vk:music/playlist/-500_12', track: '-500_7',
    playing: true, position: 1500, video: '', roomAudio: true, ...updates,
  } });
  return { window, voice, sent, buttons, subscribe, receive, online };
}

test('browser receives VK audio without desktop IPC and controls shared pause, with local volume', () => {
  const { window, voice, sent, subscribe, online } = webListener();
  const player = subscribe();
  assert.equal(player.muted, true);
  online({});
  assert.equal(player.muted, false);
  assert.equal(player.volume, 0.3);
  window.deck.localLevel(0.7);
  assert.equal(player.volume, 0.7);
  assert.equal(sent.length, 0);
  window.deck.roomToggle();
  assert.deepEqual(sent[0], { type: 'room:transport', roomId: 7, host: 1, playing: false,
    resource: 'sync:vk:music/playlist/-500_12', track: '-500_7', video: '' });
  online({ playing: false });
  assert.equal(window.snapshot.roomPlaying, false);
  window.deck.roomToggle();
  assert.equal(sent[1].playing, true);
  online(null);
  assert.equal(player.muted, true);
  assert.equal(voice.session.musicHost, null);
});

test('browser keeps a pending queue and routes late SFU music separately from the microphone', async () => {
  const { window, voice, sent, subscribe, online, receive } = webListener(true);
  online({});
  receive({ type: 'room:queue', host: 1, resource: 'sync:vk:music/playlist/-500_12',
    total: 2, offset: 0, entries: [{ id: '-500_7' }, { id: '32_8' }] });
  assert.equal(window.deck, undefined);
  voice.joined = true;
  window.OwlOnline.resume(voice);
  const player = subscribe();
  assert.equal(player.muted, false);
  assert.equal(voice.session.peers.get(1).audio.mic, undefined);
  assert.equal(window.snapshot.queue.length, 2);
  await window.deck.control('pick', { track: '32_8', index: 1 });
  assert.equal(sent[0].type, 'room:pick');
  assert.equal(sent[0].next, '32_8');
  voice.session.setMuted(true, true);
  assert.equal(player.muted, true);
  window.OwlOnline.reset();
  assert.equal(voice.session.musicHost, null);
});

test('browser joins only confirmed audio, never legacy service pages or VK Video', async () => {
  for (const flags of [
    { roomAudio: false }, { roomAudio: undefined }, { track: '' },
    { resource: 'sync:vkv:video-23_45', track: '' },
  ]) {
    const { window, voice, online, buttons } = webListener();
    online(flags);
    assert.equal(window.deck, undefined);
    await buttons['owl-sync-join']();
    assert.equal(window.deck, undefined);
    assert.equal(voice.session.musicHost, undefined);
  }
});
