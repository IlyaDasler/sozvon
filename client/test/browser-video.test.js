'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { start } = require('../browser-video');

const offer = 'v=0\r\nm=video 9 RTP/SAVPF 96\r\na=recvonly\r\nm=audio 9 RTP/SAVPF 111\r\na=recvonly\r\n';
const root = path.resolve('test-profiles');
const owner = 'a'.repeat(64);
const url = 'https://mover.uz/watch/SMmJDVGa';
const config = { offer, root, owner, engine: 'edge', url };
const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, options, delay) {
  const f = { stops: 0, closed: 0, pages: [] };
  const context = f.context = new EventEmitter();
  context.pages = () => f.pages.slice();
  context.close = async () => { f.closed++; context.emit('close'); };
  context.newPage = async () => {
    const tab = new EventEmitter();
    tab.goto = async href => { tab.href = href; };
    tab.context = () => context;
    tab.isClosed = () => false;
    tab.url = () => tab.href;
    tab.mainFrame = () => tab;
    tab.bringToFront = async () => { f.active = tab; };
    f.pages.push(tab);
    return tab;
  };
  const driver = { async launchPersistentContext(directory, settings) {
    f.directory = directory;
    f.settings = settings;
    if (delay) await delay;
    return context;
  } };
  f.service = await start({ ...config, ...options, stop: reason => { f.stops++; f.reason=reason; } }, driver);
  t.after(f.service.close);
  await tick();
  return f;
}

test('Edge opens a canonical watch link next to a private pairing page, no automatic capture', async t => {
  const f = await fixture(t);
  const [picker, source] = f.pages;
  assert.equal(f.settings.channel, 'msedge');
  assert.equal(f.settings.headless, false);
  assert.equal(f.settings.chromiumSandbox, true);
  assert.equal(f.settings.acceptDownloads, false);
  assert.equal(f.settings.permissions, undefined);
  assert.equal(f.settings.args, undefined);
  assert.equal(f.active, picker);
  assert.match(picker.url(), /^http:\/\/127\.0\.0\.1:\d+\/#[-_a-zA-Z0-9]{43}$/);
  assert.equal(source.url(), url);
  assert.equal(f.pages.length, 2);
  const doc = await (await fetch(picker.url())).text();
  assert.ok(doc.includes('<body data-managed>'));
  assert.ok(!doc.includes(url) && !doc.includes(owner));
  assert.equal(f.service.close(), f.service.closed);
  await f.service.closed;
  assert.equal(f.closed, 1);
  assert.equal(f.stops, 0);
  assert.equal(await f.service.answer, null);
});

function offerFrom(picker) {
  const { origin, hash } = new URL(picker.url());
  return fetch(origin + '/offer', { method: 'POST', body: '{}', headers: {
    Authorization: 'Bearer ' + hash.slice(1), Origin: origin, 'Content-Type': 'application/json'
  } });
}

test('a verification redirect keeps the same source, and expiry reports a timeout rather than user cancellation',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=await fixture(t);
  const source=f.pages[1];
  await source.goto('https://mover.uz/login');
  source.emit('framenavigated',source);
  await source.goto(url);
  source.emit('framenavigated',source);
  t.mock.timers.tick(119999);
  assert.equal(f.stops,0);
  assert.equal(f.pages[1],source);
  t.mock.timers.tick(1);
  await f.service.closed;
  assert.equal(await f.service.answer,null);
  assert.equal(f.stops,1);
  assert.equal(f.reason,'video-timeout');
});

test('a verification page, login popup, or other origin never gets a pairing grant', async t => {
  for (const destination of ['https://mover.uz/login', 'https://other.example.org/video',
    'https://id.vk.com/login', 'popup']) {
    const f = await fixture(t);
    if (destination === 'popup') await f.context.newPage();
    else await f.pages[1].goto(destination);
    assert.equal((await offerFrom(f.pages[0])).status, 403);
    await f.service.closed;
    assert.equal(f.stops, 1);
    assert.equal(await f.service.answer, null);
  }
});

test('VK can return from manual sign-in before preview, but navigating away after confirmation revokes sharing', async t => {
  const vk = 'https://vkvideo.ru/video-221726329_456240666';
  const f = await fixture(t, { url: vk });
  const [picker, source] = f.pages;
  await source.goto('https://id.vk.ru/login');
  source.emit('framenavigated', source);
  await source.goto(vk);
  assert.equal((await offerFrom(picker)).status, 200);
  source.emit('framenavigated', {});
  assert.equal(f.stops, 0);
  await source.goto('https://id.vk.ru/login');
  source.emit('framenavigated', source);
  await f.service.closed;
  assert.equal(f.stops, 1);
});

test('VK Video shares the VK directory only for a canonical clip and the same account and engine', async t => {
  const vk = await fixture(t, { url: 'https://vkvideo.ru/video-221726329_456240666' });
  assert.equal(vk.directory, path.join(root, 'media-profiles', owner, 'edge', 'vk'));
  const chrome = await fixture(t, { url: 'https://vkvideo.ru/clip42_7', engine: 'chrome' });
  assert.equal(chrome.settings.channel, 'chrome');
  assert.equal(chrome.directory, path.join(root, 'media-profiles', owner, 'chrome', 'vk'));
  const main = await fixture(t);
  const same = await fixture(t, { url: 'https://mover.uz/watch/Another' });
  const other = await fixture(t, { url: 'https://video.example.org/watch/movie' });
  const second = await fixture(t, { owner: 'b'.repeat(64) });
  assert.equal(main.directory, same.directory);
  assert.equal(new Set([vk, chrome, main, other, second].map(f => f.directory)).size, 5);
  assert.ok(!main.directory.includes('mover'));
});

test('rejects unsafe profiles and nonpublic URLs before launching anything', async () => {
  let count = 0;
  const driver = { launchPersistentContext() { count++; throw Error(); } };
  for (const opts of [{ owner: '../' }, { root: 'relative' }, { engine: 'whatever' },
    ...['https://vk.com/video1_2', 'https://vkvideo.ru/video1_2?access_key=hidden', 'https://mover.uz/login',
      'https://user:pwd@mover.uz/watch/demo', 'file:///local', 'http://127.0.0.1/secret',
      'https://mover.uz/watch/x#private', 'https://music.yandex.ru/album/1'].map(url => ({ url }))]) {
    await assert.rejects(start({ ...config, ...opts }, driver));
  }
  assert.equal(count, 0);
});

test('closing or crashing either tab revokes signalling and releases the profile once', async t => {
  for (const index of [0, 1]) for (const event of ['close', 'crash']) {
    const f = await fixture(t);
    f.pages[index].emit(event);
    f.pages[1-index].emit('close');
    await f.service.closed;
    assert.equal(f.closed, 1);
    assert.equal(f.stops, 1);
    assert.equal(await f.service.answer, null);
  }
});

test('cancellation while launching closes the late browser before releasing the profile', async t => {
  let release;
  const f = await fixture(t, {}, new Promise(resolve => { release = resolve; }));
  f.service.close();
  assert.equal(await f.service.answer, null);
  assert.equal(f.closed, 0);
  release();
  await f.service.closed;
  assert.equal(f.closed, 1);
  assert.equal(f.pages.length, 0);
  assert.equal(f.stops, 0);
});

test('a missing engine ends the request without silently using the default browser', async () => {
  let stops = 0;
  const service = await start({ ...config, stop() { stops++; } }, {
    async launchPersistentContext() { throw Error('not installed'); }
  });
  await service.closed;
  assert.equal(await service.answer, null);
  assert.equal(stops, 1);
});
