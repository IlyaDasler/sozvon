const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const source = readFileSync(require.resolve('../renderer/studio/online.js'), 'utf8');
const deck = readFileSync(require.resolve('../renderer/studio/deck.js'), 'utf8');

function fixture(settings = new Map(), id = 2) {
  const sent = [], panels = [], tracks = [];
  const local = { tracks: {}, replace(name, value) { this.tracks[name] = value; } };
  const voice = { roomId: 7, joined: true, roomVideo: true, owlInvited: true, session: { local } };
  const resource = 'film:https://video.example/clip.mp4';
  const frame = Object.assign(new EventTarget(), {
    tagName: 'VIDEO', isConnected: true, volume: .25, currentTime: 0, duration: 80, readyState: 0, videoWidth: 640,
    paused: true, error: null, loads: 0, plays: 0, src: 'sozvon-preview://media/?url=clip',
    classList: { contains: () => false }, style: { removeProperty(name) { delete this[name]; } },
    load() { this.loads++; this.currentTime = 0; this.error = null; this.readyState = 0; },
    async play() { this.plays++; this.paused = false; },
    after(node) { panels.push(node); },
    fire(type) { this.dispatchEvent(new Event(type)); },
    fail(code = 4) { this.error = { code }; this.fire('error'); },
    captureStream() {
      const picture = { kind: 'video', readyState: 'live', stop() { this.readyState = 'ended'; } };
      tracks.push(picture);
      const sound = { kind: 'audio', readyState: 'live', stop() { this.readyState = 'ended'; } };
      return { getVideoTracks: () => [picture], getAudioTracks: () => [sound], getTracks: () => [picture, sound] };
    },
  });
  let tick;
  const window = {
    addEventListener() {},
    OwlPlaylist: { close() { assert.fail('an error dismissed the film'); } }, ChannelOwl: { allowed: () => true },
  };
  const state = { room: voice, me: { id } };
  vm.runInNewContext(deck + '\n' + source, {
    window, document: {}, state, socket: { send(msg) { sent.push(msg); } },
    Api: { base: 'test' }, store: { get: (name, fallback) => settings.get(name) ?? fallback, set: (k,v) => settings.set(k,v) },
    performance: { now: () => 500 }, crypto: { randomUUID: () => 'film' }, roomById: () => ({ hubId: 3 }),
    $: () => ({ querySelector: () => ({}), classList: { toggle() {}, add() {} }, replaceChildren() {} }),
    setInterval(fn) { tick = fn; }, clearInterval() { tick = null; }, clearTimeout() {},
    el: (_, props, ...children) => ({ ...props, children, style: {}, remove() { panels.splice(panels.indexOf(this), 1); } }),
    smallButton: (textContent, cls, onclick) => ({ textContent, onclick }),
  });
  return { frame, sent, tracks, voice, resource, panels, state, tick: () => tick?.(), api: window.OwlOnline };
}

test('Прямой файл в личном плеере остаётся доступен при ошибке, повтор только по нажатию', () => {
  const { api, frame, panels } = fixture();
  const release = api.bindPersonalFilm(frame);
  const url = frame.src;
  frame.fail();
  frame.fail();
  assert.equal(panels.length, 1);
  const retry = panels[0].children[1];
  assert.equal(retry.textContent, 'Повторить');
  assert.equal(frame.loads, 0);
  assert.equal(frame.plays, 0);
  retry.onclick();
  retry.onclick();
  assert.equal(frame.loads, 1);
  assert.equal(frame.plays, 1);
  assert.equal(frame.src, url);
  assert.equal(panels.length, 0);
  frame.fail(3);
  const old = panels[0].children[1];
  release();
  old.onclick();
  frame.fail();
  assert.equal(panels.length, 0);
  assert.equal(frame.loads, 1);
});

test('Прямой файл использует громкость профиля и восстанавливает mute в личном плеере и комнате', () => {
  const settings = new Map();
  const personal = fixture(settings);
  const close = personal.api.bindPersonalFilm(personal.frame);
  assert.equal(personal.frame.volume, .28);
  personal.frame.volume = .43;
  personal.frame.fire('volumechange');
  close();
  personal.frame.volume = .97;
  personal.frame.fire('volumechange');
  const host = fixture(settings);
  const detach = host.api.attach(host.frame, host.voice, false, host.resource);
  assert.equal(host.frame.volume, .43);
  host.frame.muted = true;
  host.frame.fire('volumechange');
  host.api.deafen(true);
  host.api.deafen(false);
  assert.equal(host.frame.muted, true);
  detach();
  const next = fixture(settings);
  const release = next.api.bindPersonalFilm(next.frame);
  assert.equal(next.frame.muted, true);
  next.frame.muted = false;
  next.frame.volume = .15;
  next.frame.fire('volumechange');
  next.state.me.id = 3;
  next.frame.volume = .8;
  next.frame.fire('volumechange');
  release();
  for (const [id, expected] of [[2,.15], [3,.28]]) {
    const user = fixture(settings, id);
    const unbind = user.api.bindPersonalFilm(user.frame);
    assert.equal(user.frame.volume, expected);
    assert.equal(user.frame.muted, false);
    unbind();
  }
});

test('Уровень, mute и временное отключение звука ведущего не выключают передаваемую дорожку', () => {
  const settings = new Map();
  const { api, voice, resource, frame, sent } = fixture(settings);
  const release = api.attach(frame, voice, false, resource);
  frame.readyState = 4;
  frame.paused = false;
  frame.fire('playing');
  api.receive(voice, { type: 'room:online', playback: { ...sent.at(-1), host: 2 } });
  const sound = voice.session.local.tracks.roomMusic;
  frame.volume = .07;
  frame.fire('volumechange');
  api.deafen(true);
  frame.fire('volumechange');
  assert.equal(frame.muted, true);
  assert.deepEqual([...settings.values()], [7]);
  api.deafen(false);
  frame.fire('volumechange');
  assert.equal(frame.muted, false);
  for (const [volume, muted] of [[.07,true], [0,false]]) {
    Object.assign(frame, { volume, muted });
    frame.fire('volumechange');
    assert.deepEqual([...settings.values()], [0]);
    assert.equal(voice.session.local.tracks.roomMusic, sound);
    assert.equal(sound.enabled, true);
    assert.equal(sent.length, 1);
  }
  frame.paused = true;
  frame.fire('pause');
  assert.equal(sound.enabled, false);
  release();
});

test('Ошибка ведущего снимает повреждённый поток, а ручной повтор восстанавливает позицию и передачу', () => {
  const { api, voice, resource, frame, sent, panels, tracks, tick } = fixture();
  const release = api.attach(frame, voice, false, resource);
  frame.currentTime = 17;
  frame.readyState = 4;
  frame.paused = false;
  frame.fire('playing');
  const ack = () => api.receive(voice, { type: 'room:online', playback: { ...sent.at(-1), host: 2 } });
  ack();
  assert.equal(voice.session.local.tracks.roomVideo, tracks[0]);
  frame.fail(2);
  tick();
  assert.equal(frame.loads, 0);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].stop, true);
  assert.equal(tracks[0].readyState, 'ended');
  assert.equal(voice.session.local.tracks.roomVideo, null);
  api.receive(voice, { type: 'room:online', playback: null });
  panels[0].children[1].onclick();
  frame.readyState = 1;
  frame.fire('loadedmetadata');
  assert.equal(frame.currentTime, 17);
  frame.readyState = 4;
  frame.fire('playing');
  ack();
  assert.equal(sent.at(-1).position, 17000);
  assert.equal(sent.at(-1).playing, true);
  assert.equal(voice.session.local.tracks.roomVideo, tracks[1]);
  release();
  assert.equal(tracks[1].readyState, 'ended');
});

test('Повтор у зрителя не запускает общую трансляцию и не снимает общую паузу', () => {
  const { api, voice, resource, frame, sent, panels } = fixture();
  const release = api.attach(frame, voice, true, resource);
  frame.fail();
  panels[0].children[1].onclick();
  assert.equal(frame.loads, 1);
  assert.equal(frame.plays, 0);
  assert.equal(sent.length, 0);
  release();
});
