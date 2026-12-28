const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function media(devices = {}) {
  const sources = ['call.js', 'sfu.js'].map(name => fs.readFileSync(path.join(__dirname, '../renderer', name), 'utf8'));
  return vm.runInNewContext([...sources, '({ LocalMedia, MediaSession, SfuSession, publicationSlot })'].join('\n'), {
    window: {}, AbortController, DOMException, navigator: { mediaDevices: devices }, ScreenAcquire: require('../renderer/screen-acquire'),
    setInterval() {}, clearInterval() {}, setTimeout: setImmediate,
    E2EE: { fromB64: value => Uint8Array.from(Buffer.from(value, 'base64')) },
    crypto: require('node:crypto').webcrypto,
    LivekitClient: { ExternalE2EEKeyProvider: class {} },
  });
}

function track() {
  return { stopped: false, stop() { this.stopped = true; } };
}

test('only the current permitted host is audible and music volume is independent of speech', () => {
  const {MediaSession,publicationSlot}=media();
  assert.equal(publicationSlot({source:'microphone',trackName:'roomMusic'}),'roomMusic');
  assert.equal(publicationSlot({source:'microphone',trackName:'mic'}),'microphone');
  assert.equal(publicationSlot({source:'screen_share_audio',trackName:'roomMusic'}),'screen_share_audio');
  const session=new MediaSession({settings:{},allowed:id=>({speak:id!==3})});
  for (const id of [1,2,3]) {
    const peer={id,audio:{roomMusic:{},mic:{}}};
    session.peers.set(id,peer);
    session.applyPeerAudio(peer);
    assert.ok(peer.audio.roomMusic.muted);
  }
  const first=session.peers.get(1).audio;
  session.listenMusic(1,.2);
  session.setVolume(1,.7);
  assert.equal(first.mic.volume,.7);
  assert.equal(first.roomMusic.volume,.2);
  assert.ok(!first.roomMusic.muted);
  session.listenMusic(2,0);
  assert.ok(first.roomMusic.muted);
  assert.equal(session.peers.get(2).audio.roomMusic.volume,0);
  session.listenMusic(3,.8);
  assert.ok(session.peers.get(3).audio.roomMusic.muted);
  session.deafened=true;
  session.listenMusic(1,.9);
  assert.ok(first.roomMusic.muted);
});

test('a missing microphone allows listening, retry preserves mute and old device events are ignored', async () => {
  const sources = [];
  const { LocalMedia } = media({ async getUserMedia({ audio }) {
    if (audio.deviceId?.exact === 'gone') throw new DOMException('missing', 'OverconstrainedError');
    const raw = track();
    sources.push(raw);
    return { getAudioTracks: () => [raw] };
  } });
  const local = new LocalMedia(() => {});
  await local.openMic({ micId: 'gone' }, true);
  assert.ok(local.micUnavailable && local.muted && !local.tracks.mic);
  local.setMuted(false);
  assert.ok(local.muted);
  await local.openMic({});
  assert.equal(sources[0].enabled, false);
  const oldEnded = sources[0].onended;
  local.setMuted(false);
  await assert.rejects(local.openMic({ micId: 'gone' }), { name: 'OverconstrainedError' });
  assert.equal(local.tracks.mic, sources[0]);
  assert.ok(sources[0].enabled && !sources[0].stopped);
  await local.openMic({ micId: 'second' });
  oldEnded();
  assert.ok(sources[0].stopped && sources[1].enabled && !local.micUnavailable);
  local.setMuted(true);
  sources[1].onended();
  assert.ok(local.micUnavailable && !local.tracks.mic);
  await local.openMic({});
  assert.ok(local.muted && !sources[2].enabled);
  local.close();
  assert.ok(sources.every(t => t.stopped && !t.onended));
});

test('late microphone grants and denials do not affect a replacement or a closed call', async () => {
  let grant, deny;
  const { LocalMedia } = media({ getUserMedia: () => new Promise((resolve, reject) => {
    grant = t => resolve({ getAudioTracks: () => [t] });
    deny = reject;
  }) });
  const local = new LocalMedia(() => {});
  const pending = local.openMic({}, true);
  const oldDeny = deny;
  const next = local.openMic({ micId: 'other' });
  const selected = track();
  grant(selected);
  await next;
  oldDeny(new DOMException('denied', 'NotAllowedError'));
  await pending;
  assert.ok(!local.micUnavailable && local.tracks.mic === selected && selected.enabled);
  const closing = local.openMic({});
  local.close();
  const late = track();
  grant(late);
  await closing;
  assert.ok(late.stopped && selected.stopped && !local.tracks.mic);
});

test('an explicit camera never falls back to another device, stale grants and errors are discarded', async () => {
  const choices = [];
  const { LocalMedia } = media({ getUserMedia: ({ video }) => {
    const pending = Promise.withResolvers();
    choices.push({ ...pending, id: video.deviceId?.exact });
    return pending.promise;
  } });
  const local = new LocalMedia(() => {});
  const first = local.startCamera({ camId: 'desk' });
  assert.equal(choices[0].id, 'desk');
  local.stopCamera();
  const second = local.startCamera({ camId: 'laptop' });
  const lost = local.startCamera({ camId: 'absent' });
  const active = local.startCamera({ camId: 'last' });
  const current = track();
  choices[3].resolve({ getVideoTracks: () => [current] });
  await active;
  const stale = track();
  choices[0].resolve({ getVideoTracks: () => [stale] });
  choices[1].reject(Error('late error'));
  choices[2].reject(Error('late error'));
  await Promise.all([first, second, lost]);
  assert.ok(stale.stopped && !current.stopped);
  assert.equal(local.tracks.cam, current);
  const oldEnded = current.onended;
  const next = local.startCamera({});
  const replacement = track();
  choices[4].resolve({ getVideoTracks: () => [replacement] });
  await next;
  oldEnded();
  assert.equal(local.tracks.cam, replacement);
  local.close();
  assert.ok(replacement.stopped);
});

test('closing or stopping before screen permission arrives releases both raw tracks', async () => {
  for (const action of ['close', 'stopScreen']) {
    const video = track();
    const audio = track();
    let grant;
    const { LocalMedia } = media({ getDisplayMedia: () => new Promise(resolve => { grant = resolve; }) });
    const local = new LocalMedia(() => assert.fail('late capture published'));
    const pending = local.startScreen({ audio: true });
    await new Promise(resolve => setImmediate(resolve));
    local[action]();
    grant({ getVideoTracks: () => [video], getAudioTracks: () => [audio] });
    await pending;
    assert.ok(video.stopped && audio.stopped);
    assert.equal(local.screenOutCtx, null);
  }
});

test('an old display ending during a switch cannot cancel the next display request', async () => {
  const first = track();
  const firstAudio = track();
  const second = track();
  let grant;
  const { LocalMedia } = media({ getDisplayMedia: () => new Promise(resolve => { grant = resolve; }) });
  const local = new LocalMedia(() => {});
  const start = local.startScreen({ audio: true });
  await new Promise(resolve => setImmediate(resolve));
  grant({ getVideoTracks: () => [first], getAudioTracks: () => [firstAudio] });
  await start;
  const lateEnd = first.onended;
  const next = local.startScreen();
  await new Promise(resolve => setImmediate(resolve));
  lateEnd();
  assert.ok(firstAudio.stopped);
  grant({ getVideoTracks: () => [second], getAudioTracks: () => [] });
  await next;
  lateEnd();
  assert.equal(local.tracks.screen, second);
  assert.equal(second.stopped, false);
  local.close();
});

test('SFU unwatch mutes immediately and resubscribing cannot reuse a disconnected gain node', () => {
  const { MediaSession, SfuSession } = media();
  const options = { settings: {}, onChange() {}, onSpeaking() {} };
  const session = new SfuSession(options, new MediaSession(options));
  const remote = { identity: '12', trackPublications: new Map() };
  session.addRemote(remote);
  const peer = session.peers.get(12);
  const el = { pause() {} };
  let disconnected = 0;
  peer.audio.screenAudio = el;
  peer.screenGain = { gain: {}, disconnect() { disconnected++; } };
  session.setWatching(12, true);
  assert.equal(el.muted, false);
  session.setWatching(12, false);
  assert.equal(el.muted, true);
  session.setRemoteTrack(remote, 'screen_share_audio', null);
  assert.equal(disconnected, 1);
  assert.equal(peer.screenGain, null);
  let closed = false;
  session.screenAudioCtx = { async close() { closed = true; } };
  session.close();
  assert.ok(closed);
});

function voiceRoom() {
  const { MediaSession, SfuSession } = media();
  const options = { settings: {}, onChange() {}, onSpeaking() {} };
  return new SfuSession(options, new MediaSession(options));
}

const fixture = epoch => ({ epoch, key: Buffer.alloc(32, epoch).toString('base64') });

test('SFU applies one update per epoch even with concurrent notifications and late older responses', async () => {
  const s = voiceRoom();
  let writes = 0;
  let release;
  s.keyProvider = { async setKey() { writes++; await new Promise(resolve => setImmediate(resolve)); } };
  const old = s.refreshKey(() => new Promise(resolve => { release = resolve; }));
  await Promise.all([2, 2, 1, 3, 2].map(n => s.refreshKey(async () => fixture(n))));
  release(fixture(1));
  await old;
  assert.equal(writes, 2);
  assert.equal(s.keyEpoch, 3);
  s.close();
  await s.setKey(fixture(4));
  assert.equal(writes, 2);
});

test('SFU handles a brief network failure, but propagates permission and SDK errors', async () => {
  const s = voiceRoom();
  s.keyProvider = { async setKey() {} };
  let attempts = 0;
  await s.refreshKey(async () => {
    if (!attempts++) throw Object.assign(new Error('offline'), { network: true });
    return fixture(1);
  });
  assert.equal(s.keyEpoch, 1);
  assert.equal(attempts, 2);
  await assert.rejects(s.refreshKey(async () => { throw Object.assign(new Error('denied'), { status: 403 }); }), /denied/);
  s.keyProvider.setKey = async () => { throw new Error('SDK'); };
  await assert.rejects(s.refreshKey(async () => fixture(2)), /SDK/);
  assert.equal(s.keyEpoch, 1);
  s.close();
});

test('SFU does not open a room after leave or with missing or malformed keys', async () => {
  const s = voiceRoom();
  let release;
  const joining = s.connect({}, () => new Promise(resolve => { release = resolve; }));
  s.close();
  release(fixture(1));
  await joining;
  assert.equal(s.room, null);
  for (const invalid of [fixture(0), { epoch: 1, key: '' }, { epoch: 1, key: 'AQ==' }]) {
    const room = voiceRoom();
    await assert.rejects(room.connect({}, async () => invalid), /ключ/);
    assert.equal(room.room, null);
    room.close();
  }
});

test('SFU ignores late subscriptions and unsubscriptions after a participant or the local user leaves', () => {
  const session = voiceRoom();
  const remote = { identity: '18', trackPublications: new Map() };
  session.addRemote(remote);
  session.setWatching(18, true);
  session.removePeer(18);
  session.setRemoteTrack(remote, 'microphone', null);
  assert.equal(session.peers.size, 0);
  assert.equal(session.watching.size, 0);
  session.close();
  session.addRemote(remote);
  session.setRemoteTrack(remote, 'camera', track());
  assert.equal(session.peers.size, 0);
});

test('SFU drops the previous screen subscription when the presenter ends the share', () => {
  const session = voiceRoom();
  const remote = { identity: '18', trackPublications: new Map() };
  session.addRemote(remote);
  session.setWatching(18, true);
  session.applyVoiceState([{ userId: 18, screen: true }]);
  assert.ok(session.watching.has(18));
  session.applyVoiceState([{ userId: 18, screen: false }]);
  session.applyVoiceState([{ userId: 18, screen: true }]);
  assert.equal(session.watching.size, 0);
  session.close();
});

test('SFU restores only the same presentation and discards stale subscriptions', () => {
  const session = voiceRoom();
  const voice = { userId: 18, joinedAt: 1, screen: true, video: true };
  const makeRemote = (name, source = 'screen_share') => ({
    identity: '18',
    trackPublications: new Map([['track', {
      source, trackName: name, isSubscribed: false,
      setSubscribed(value) { this.isSubscribed = value; },
    }]]),
  });
  const first = makeRemote('screen:one');
  const current = new Map([['18', first]]);
  session.room = { remoteParticipants: current, async disconnect() {} };
  session.applyVoiceState([voice]);
  session.addRemote(first);
  session.setWatching(18, true);
  assert.ok(first.trackPublications.get('track').isSubscribed);
  session.removePeer(18, true);
  const resumed = makeRemote('screen:one');
  current.set('18', resumed);
  session.addRemote(resumed);
  assert.ok(resumed.trackPublications.get('track').isSubscribed);
  assert.ok(session.peers.get(18).media.screen);
  session.setRemoteTrack(first, 'screen_share', track());
  assert.equal(session.peers.get(18).tracks.screen, undefined);
  const next = makeRemote('screenAudio:two', 'screen_share_audio');
  current.set('18', next);
  session.addRemote(next);
  assert.ok(!session.watching.has(18));
  assert.ok(!next.trackPublications.get('track').isSubscribed);
  session.setWatching(18, true);
  session.removePeer(18, true);
  session.applyVoiceState([{ ...voice, joinedAt: 2 }]);
  assert.ok(!session.watching.has(18));
  session.close();
});
