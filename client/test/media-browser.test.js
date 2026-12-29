'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMediaBrowser, installed } = require('../media-browser');

const owner = 'a'.repeat(64), other = 'b'.repeat(64);
const home = 'https://vk.ru/music';
const bucket = { origins: new Set(['https://vk.ru']), auth: new Set(['https://id.vk.com']) };
const idle = () => new Promise(resolve => setImmediate(resolve));
function gate() {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  return { wait, release };
}
function fixture(t) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-browser-test-'));
  const f = { root, launches: [], signals: 0 };
  const driver = { async launchPersistentContext(directory, settings) {
    fs.mkdirSync(directory, { recursive: true });
    const ctx = new EventEmitter(), page = new EventEmitter(), cdp = new EventEmitter();
    const item = { directory, settings, ctx, page, cdp, url: 'about:blank', closes: 0, calls: 0 };
    f.launches.push(item);
    ctx.pages = () => [page];
    ctx.newCDPSession = async () => cdp;
    ctx.close = async () => { item.closes++; await item.closing?.wait; page.emit('close'); };
    page.context = () => ctx;
    page.url = () => item.url;
    page.mainFrame = () => page;
    page.isClosed = () => item.closes > 0;
    page.goto = async url => { item.url = url; page.emit('framenavigated', page); };
    page.addInitScript = async () => item.init?.wait;
    page.bringToFront = async () => {};
    cdp.send = async method => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: item.url } } };
      if (method === 'Page.createIsolatedWorld') {
        if (item.frameBusy) throw Error('Document replaced');
        return { executionContextId: 3 };
      }
      if (method === 'Runtime.evaluate') {
        item.calls++;
        await item.check?.wait;
        return { result: { value: item.state || 'connected' } };
      }
    };
    await f.launch?.wait;
    return ctx;
  } };
  const api = f.api = createMediaBrowser({ root: () => root, available: () => ['edge', 'chrome'], driver });
  api.account(owner);
  assert.ok(api.select('edge'));
  f.login = (code = 'vk', url = home) => api.connect(code, bucket, url, 'test', () => f.signals++);
  f.player = (code = 'vk', url = home) => api.player(code, bucket, url, () => {});
  f.poll = async () => { t.mock.timers.tick(700); await idle(); };
  t.after(async () => {
    f.launch?.release();
    for (const item of f.launches) { item.closing?.release(); item.check?.release(); item.init?.release(); }
    await api.reset();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return f;
}

test('only installed Windows browsers are offered and an invalid owner or service cannot open a profile', async t => {
  const env = { ProgramFiles: path.resolve('test-apps') };
  assert.deepEqual(installed('win32', env, file => file.endsWith('msedge.exe')), ['edge']);
  assert.deepEqual(installed('darwin', env, () => true), []);
  const f = fixture(t);
  for (const key of ['../vk', '', 'web', 'VK', 'sp', null, ['vk']]) {
    assert.equal(f.api.active(key), false);
    assert.equal(await f.login(key), false);
    assert.equal(await f.player(key), null);
    assert.equal(await f.api.forget(key), false);
    f.api.mark(key, 'connected');
    assert.equal(f.api.status(key), 'offline');
  }
  for (const id of [null, '../../', [owner], 'x'.repeat(64)]) {
    f.api.account(id);
    assert.equal(f.api.select('edge'), false);
    assert.equal(await f.login(), false);
  }
  assert.equal(f.launches.length, 0);
});

for (const kind of ['login', 'player']) test('changing account during ' + kind + ' startup discards late context', async t => {
  const f = fixture(t);
  f.launch = gate();
  const pending = f[kind]();
  await idle();
  assert.equal(f.launches.length, 1);
  f.api.account(other);
  assert.ok(f.api.select('chrome'));
  const fresh = f.login();
  await idle();
  assert.equal(f.launches.length, 1);
  f.launch.release();
  assert.equal(await pending, kind === 'login' ? false : null);
  assert.ok(await fresh);
  const [a, b] = f.launches;
  assert.equal(a.closes, 1);
  assert.equal(a.url, 'about:blank');
  assert.equal(a.settings.channel, 'msedge');
  assert.equal(b.settings.channel, 'chrome');
  assert.equal(b.directory, path.join(f.root, 'media-profiles', other, 'chrome', 'vk'));
  assert.equal(f.api.status('vk'), 'checking');
});

test('late successful probe cannot authenticate the next account or a later page at the same address', async t => {
  const f = fixture(t);
  assert.ok(await f.login());
  const [first] = f.launches;
  first.check = gate();
  await f.poll();
  await first.page.goto(home);
  first.check.release();
  await idle();
  await f.poll();
  assert.equal(f.api.status('vk'), 'signingIn');
  first.check = gate();
  await f.poll();
  f.api.account(other);
  assert.ok(f.api.select('edge'));
  first.check.release();
  await idle();
  assert.equal(first.closes, 1);
  assert.equal(f.api.status('vk'), 'offline');
  assert.equal(f.signals, 0);
  assert.equal(fs.existsSync(path.join(first.directory, 'sozvon-linked')), false);
});

test('logout during successful login waits for cookies to flush, then removes only that service', async t => {
  const f = fixture(t);
  assert.ok(await f.login());
  const [item] = f.launches;
  const sibling = path.join(item.directory, '..', 'ya');
  fs.mkdirSync(sibling);
  item.closing = gate();
  await f.poll();
  await f.poll();
  assert.equal(item.closes, 1);
  const deleting = f.api.forget('vk');
  assert.equal(await f.login(), false);
  assert.equal(await f.api.forget('vk'), false);
  assert.equal(f.api.status('vk'), 'offline');
  assert.ok(fs.existsSync(item.directory));
  item.closing.release();
  assert.ok(await deleting);
  assert.equal(f.signals, 0);
  assert.equal(fs.existsSync(item.directory), false);
  assert.ok(fs.existsSync(sibling));
});

test('VK login closes after two checks, opens the player in the same profile and forgets guest state', async t => {
  const f = fixture(t);
  assert.ok(await f.login());
  const [login] = f.launches;
  login.state = 'challenge';
  await f.poll();
  assert.equal(f.api.status('vk'), 'verifyService');
  login.state = 'connected';
  await f.poll();
  assert.equal(login.closes, 0);
  await f.poll();
  assert.equal(login.closes, 1);
  assert.equal(f.signals, 1);
  await f.api.reset();
  f.api.account(owner);
  assert.equal(f.api.status('vk'), 'saved');
  const view = await f.player();
  const player = f.launches[1];
  assert.equal(player.directory, login.directory);
  assert.equal(player.settings.headless, true);
  assert.equal(player.settings.chromiumSandbox, true);
  assert.ok(player.settings.args.includes('--mute-audio'));
  await view.webContents.loadURL(home);
  f.api.mark('vk', 'guest');
  await f.api.reset();
  f.api.account(owner);
  assert.equal(f.api.status('vk'), 'offline');
  await assert.rejects(view.webContents.loadURL(home));
});

for (const failure of ['navigation', 'crash']) test('login ' + failure + ' releases the browser and resets stale status', async t => {
  const f = fixture(t);
  assert.equal(await f.login('vk', 'https://vk.ru.example.org/'), false);
  assert.equal(await f.player('vk', 'https://user@vk.ru/music'), null);
  assert.ok(await f.login());
  const [item] = f.launches;
  await item.page.goto('https://id.vk.com/login');
  await f.poll();
  assert.equal(item.calls, 0);
  assert.ok(f.api.busy());
  if (failure === 'navigation') await item.page.goto('https://id.vk.com.other.example.org/login');
  else item.page.emit('crash');
  await idle();
  assert.equal(f.api.status('vk'), 'offline');
  assert.equal(f.api.busy(), false);
  assert.equal(item.closes, 1);
});

test('VK video reservation serializes browser reuse, cancellation and logout', async t => {
  const f = fixture(t);
  const video = gate();
  t.after(video.release);
  let closes = 0;
  const server = await f.api.reserveVideo(() => ({ closed: video.wait, close() { closes++; return video.wait; } }));
  assert.ok(server);
  assert.equal(await f.api.reserveVideo(() => assert.fail('second video')), null);
  assert.equal(await f.login(), false);
  assert.equal(await f.player(), null);
  assert.equal(f.api.select('chrome'), false);
  const deleting = f.api.forget('vk');
  await idle();
  assert.equal(closes, 1);
  assert.equal(await f.player(), null);
  video.release();
  assert.ok(await deleting);
  assert.ok(await f.login());
  assert.equal(closes, 1);
});

test('a failed frame lookup is retried and an unclosed login popup blocks confirmation', async t => {
  const f = fixture(t);
  assert.ok(await f.login());
  const [item] = f.launches;
  item.frameBusy = true;
  await f.poll();
  item.frameBusy = false;
  item.ctx.pages = () => [item.page, {}];
  await f.poll();
  await f.poll();
  assert.equal(f.signals, 0);
  assert.equal(item.calls, 2);
  item.ctx.pages = () => [item.page];
  await f.poll();
  assert.equal(f.signals, 0);
  await f.poll();
  assert.equal(f.signals, 1);
});

test('only active Yandex album ranges affect startup, recovery and decoder grace', async t=>{
  const f=fixture(t);
  const url='https://music.yandex.ru/album/1';
  const view=await f.api.player('ya',{origins:new Set([new URL(url).origin]),auth:new Set()},url,()=>{});
  const page=f.launches[0].page;
  const {AlbumTransfers}=require('../album-transfers');
  const p={requestedTrack:'4',albumTransfers:new AlbumTransfers(),streamRequests:new Map()};
  view.observeAlbum(p);
  p.albumTransfers.select('4',Date.now());
  function request(range,host='cdn.strm.yandex.net',error='net::ERR_CONNECTION_RESET'){
    const req={method:()=> 'GET',resourceType:()=> 'fetch',headers:()=>({range}),
      url:()=> 'https://'+host+'/synthetic?signature=test-only',failure:()=>({errorText:error})};
    page.emit('request',req);
    return req;
  }
  request(undefined);
  request('bytes=0-','strm.yandex.net.example.org');
  assert.equal(p.streamRequests.size,0);
  const first=request('bytes=0-');
  assert.equal(p.albumTransfers.inFlight(p,Date.now()+5200),true);
  assert.ok(!JSON.stringify([...p.streamRequests]).includes('test-only'));
  page.emit('requestfailed',first);
  assert.equal(p.streamTimeout,true);
  assert.equal(p.streamRequests.size,0);
  const retry=request('bytes=0-');
  page.emit('response',{request:()=>retry,status:()=>206});
  assert.equal(p.albumTransfers.inFlight(p,Date.now()+5000),true);
  page.emit('requestfinished',retry);
  assert.ok(p.lastRangeResponse>0);
  assert.equal(p.albumTransfers.inFlight(p,p.lastRangeResponse+3000),true);
  const stale=request('bytes=10-');
  p.streamRequests.clear();
  p.requestedTrack='2';
  p.albumTransfers.select('2',Date.now());
  p.streamTimeout=false;
  page.emit('requestfailed',stale);
  assert.equal(p.streamTimeout,false);
  await f.api.reset();
  request('bytes=0-');
  assert.equal(p.streamRequests.size,0);
});
