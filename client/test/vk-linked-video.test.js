'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createMusicPage } = require('../music-window');
const { createMediaBrowser } = require('../media-browser');
const { parse } = require('../renderer/music-links');

const music = 'https://vk.ru/music/playlist/42_7';
const video = 'https://vkvideo.ru/video-221726329_456240666';

function fixture(t, options = {}) {
  const stores = new Map();
  // Electron returns the same object for the same partition. Its webRequest
  // handler is shared too, so checking directory names alone is insufficient.
  const session = { fromPartition(name) {
    if (!stores.has(name)) {
      const store = Object.assign(new EventEmitter(), {
        name, cookies: { async flushStore() {} },
        async clearCache() {}, async clearStorageData() {}, flushStorageData() {},
        setPermissionCheckHandler() {}, setPermissionRequestHandler() {},
        webRequest: { onBeforeRequest(fn) { store.check = fn; } }
      });
      stores.set(name, store);
    }
    return stores.get(name);
  } };
  let latest;
  class View {
    constructor({ webPreferences }) {
      this.webContents = latest = Object.assign(new EventEmitter(), {
        session: webPreferences.session, async loadURL(url) { this.url = url; },
        getURL() { return this.url; }, isDestroyed: () => false,
        setAudioMuted() {}, setWindowOpenHandler() {}, close() {}
      });
    }
    setVisible(value) { this.visible = value; }
    getVisible() { return this.visible; }
    setBounds() {}
  }
  const parent = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, contentView: { addChildView() {}, removeChildView() {} },
    getContentSize: () => [1100, 900],
    webContents: { isDestroyed: () => false, getZoomFactor: () => 1, send() {} }
  });
  const player = createMusicPage({ WebContentsView: View, session, ...options });
  t.after(() => player.shutdown());
  return {
    player,
    requester: parent.webContents,
    parent,
    account: id => player.account('https://app.example.org', id),
    async open(url, viewer = false) {
      latest = null;
      const resource = parse(url).resource;
      const result = await player.open(url, parent, {
        id: randomUUID(), resource, viewer, roomVideo: !viewer && url === video, roomAudio: !viewer && url === music
      });
      if (!result && viewer) { assert.equal(latest, null); return null; }
      assert.ok(result);
      const { session: store, url: actualURL } = latest;
      const allowed = await new Promise(resolve => store.check({ resourceType: 'mainFrame', url: actualURL }, resolve));
      assert.equal(allowed.cancel, false, 'navigation to the selected media must still be allowed');
      player.close();
      return store;
    }
  };
}

test('Edge and Chrome use the VK account selected in settings, but never start a browser for a guest', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-linked-video-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const browser = createMediaBrowser({ root: () => base, available: () => ['edge', 'chrome'] });
  const calls = [];
  const app = fixture(t, { browser, startBrowserTab(offer, stop, url, owner, engine) {
    const call = { offer, url, owner, engine, closed: false };
    calls.push(call);
    let finish;
    return {
      answer: Promise.resolve('answer'),
      async setPlaying(playing) { call.playing = playing; return true; },
      closed: new Promise(resolve => { finish = resolve; }),
      close() { call.closed = true; finish(); }
    };
  } });
  const { player, requester, parent } = app;
  let grant;
  const open = async (viewer, url = video) => {
    const id = randomUUID();
    const resource = (parse(url) || require('../renderer/music-links').publicPage(url)).resource;
    const ready = await player.open(url, parent, { id, viewer, resource, roomVideo: !viewer });
    if (!viewer) assert.deepEqual(ready, { roomVideo: true });
    player.place(id, { x: 10, y: 120, width: 720, height: 360 });
    grant = [id, requester, randomUUID()];
    return player.browserSource(...grant, 'offer');
  };
  app.account(17);
  assert.ok(player.selectBrowser('edge'));
  assert.equal(await open(true), null);
  assert.equal(calls.length, 0);
  assert.equal(await open(false), 'answer');
  assert.equal(calls[0].engine, 'edge');
  assert.equal(calls[0].url, video);
  assert.equal(await player.browserPlaying(grant[0], requester, randomUUID(), false), false);
  assert.equal(await player.browserPlaying(grant[0], {}, grant[2], false), false);
  assert.equal(calls[0].playing, undefined);
  assert.equal(await player.browserPlaying(...grant, false), true);
  assert.equal(calls[0].playing, false);
  assert.equal(browser.busy(), true);
  assert.equal(player.selectBrowser('chrome'), false);
  app.account(18);
  assert.equal(calls[0].closed, true);
  assert.equal(await player.browserPlaying(...grant, true), false);
  assert.equal(browser.choices().engine, 'builtin');
  assert.ok(player.selectBrowser('chrome'));
  assert.equal(await open(false), 'answer');
  assert.equal(calls[1].engine, 'chrome');
  assert.notEqual(calls[1].owner, calls[0].owner);
  app.account(17);
  assert.equal(calls[1].closed, true);
  assert.equal(browser.choices().engine, 'edge');
  const publicVideo = 'https://mover.uz/watch/SMmJDVGa';
  assert.equal(await open(false, publicVideo), 'answer');
  assert.equal(calls[2].url, publicVideo);
  assert.equal(calls[2].owner, calls[0].owner);
  assert.equal(calls[2].engine, 'edge');
  assert.equal(browser.busy(), false);
  player.close();
  assert.equal(calls[2].closed, true);
});

for (const first of [music, video]) {
  test('VK host reuses one account partition, starting with ' + (first === music ? 'music' : 'video'), async t => {
    const app = fixture(t);
    app.account(17);
    const linked = await app.open(first);
    assert.match(linked.name, /^persist:music-v1-[0-9a-f]{64}-vk$/);
    for (const [url, cancel] of [
      ['https://id.vk.ru/login', false], ['https://login.vk.com/authorize', false],
      ['https://id.vk.ru.other.example.org/login', true], ['https://vkvideo.ru.evil.org/video', true],
      ['https://id.zvuk.com/login', true], ['https://visitor@vkvideo.ru/video', true], ['http://vk.ru/music', true]
    ]) {
      const request = await new Promise(resolve => linked.check({ resourceType: 'mainFrame', url }, resolve));
      assert.equal(request.cancel, cancel, url);
    }
    assert.equal(await app.open(first === video ? music : video), linked);
    assert.equal(await app.open(first), linked);
    const guest = await app.open(video, true);
    if (guest) {
      assert.doesNotMatch(guest.name, /^persist:/);
      assert.notEqual(await app.open(video, true), guest);
    }
    assert.equal(await app.open(video), linked);
    app.account(18);
    const other = await app.open(video);
    assert.notEqual(other, linked);
    assert.equal(await app.open(music), other);
    app.account(17);
    assert.equal(await app.open(video), linked);
  });
}
