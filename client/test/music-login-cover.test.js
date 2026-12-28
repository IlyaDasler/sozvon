const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createMusicPage } = require('../music-window');

const home = 'https://zvuk.com/';
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let login;
  const views = new Set();
  class View extends EventEmitter {
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), {
        loadURL: async url => { this.url = url; },
        getURL: () => this.url,
        setWindowOpenHandler() {},
        executeJavaScriptInIsolatedWorld: async () => this.state,
        isDestroyed: () => !!this.closed,
        close: () => { this.closed = true; },
      });
    }
    setBounds() {}
  }
  class Login extends View {
    constructor() {
      super();
      login = this;
      this.contentView = { addChildView: view => views.add(view), removeChildView: view => views.delete(view) };
    }
    isDestroyed() { return !!this.closed; }
    destroy() { this.closed = true; this.emit('closed'); }
    getContentSize() { return [900, 720]; }
    focus() {}
    navigate(url, status = 200) {
      this.url = url;
      this.webContents.emit('did-navigate', {}, url, status, '');
      this.webContents.emit('dom-ready');
    }
  }
  const session = { fromPartition: () => Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} },
    flushStorageData() {}, cookies: { async get() { return []; }, async flushStore() {} }, async clearCache() {},
  }) };
  const page = createMusicPage({ WebContentsView: View, BrowserWindow: Login, session });
  t.after(() => page.shutdown());
  page.account('https://app.example.org', 1);
  assert.ok(page.connect('zv', { isDestroyed: () => false }));
  assert.equal(views.size, 1);
  return { login, views, status: async () => (await page.status()).zv };
}

test('Zvuk shows trusted pages independently of selectors and never restores the splash over a challenge', async t => {
  const { login, views, status } = fixture(t);
  login.navigate('https://zvuk.com.example.org/');
  assert.equal(views.size, 1);
  assert.equal(await status(), 'checking');
  login.state = '';
  login.navigate(home);
  assert.equal(views.size, 0);
  await settle();
  assert.equal(await status(), 'signingIn');
  login.state = 'challenge';
  login.navigate(home, 403);
  await settle();
  assert.equal(await status(), 'challenge');
  login.state = '';
  t.mock.timers.tick(31000);
  await settle();
  assert.equal(views.size, 0);
  assert.equal(login.isDestroyed(), false);
  login.navigate('https://id.zvuk.com/login');
  assert.equal(await status(), 'zvukId');
  login.state = 'connected';
  login.navigate(home);
  await settle();
  assert.ok(login.isDestroyed());
  assert.equal(await status(), 'connected');
});

test('Zvuk keeps retry after failed main loads and ignores stale profile results for the same URL', async t => {
  const { login, views, status } = fixture(t);
  let finish;
  login.state = new Promise(resolve => { finish = resolve; });
  login.navigate(home);
  login.webContents.emit('did-fail-load', {}, -105, '', home, false);
  assert.equal(views.size, 0);
  login.webContents.emit('did-fail-load', {}, -105, '', home, true);
  assert.equal(await status(), 'loginFailed');
  const retry = () => [...views][0].webContents.emit('will-navigate', { preventDefault() {} });
  retry();
  assert.equal(await status(), 'checking');
  login.navigate(home, 502);
  assert.equal(await status(), 'loginFailed');
  retry();
  login.state = '';
  login.navigate(home);
  finish('connected');
  await settle();
  assert.equal(views.size, 0);
  assert.equal(login.isDestroyed(), false);
  assert.equal(await status(), 'signingIn');
});

test('Zvuk DOM readiness exposes a working page even when the profile probe throws, but never hides a network error', async t => {
  const { login, views, status } = fixture(t);
  login.webContents.executeJavaScriptInIsolatedWorld = async () => { throw new Error('page changed'); };
  login.webContents.emit('dom-ready');
  await settle();
  assert.equal(views.size, 0);
  assert.equal(await status(), 'signingIn');
  login.webContents.emit('did-fail-load', {}, -202, '', home, true);
  login.webContents.emit('dom-ready');
  assert.equal(views.size, 1);
  assert.equal(await status(), 'loginFailed');
});
