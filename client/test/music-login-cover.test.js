const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const { createMusicPage } = require('../music-window');

const home = 'https://zvuk.com/';
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t,code='zv',ports=false) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let login;
  const views = new Set();
  class View extends EventEmitter {
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), {
        loadURL: async url => { this.url = url; },
        getURL: () => this.url,
        isLoadingMainFrame: () => false,
        setWindowOpenHandler() {},
        executeJavaScriptInIsolatedWorld: async () => this.state,
        isDestroyed: () => !!this.closed,
        close: () => { this.closed = true; },
      });
    }
    setBounds() {}
  }
  class Login extends View {
    constructor({ webPreferences }) {
      super();
      this.preferences=webPreferences;
      if (ports) this.webContents.postMessage=()=>{};
      this.storage = webPreferences.session;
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
  const messages=[];
  const parent={isDestroyed:()=>false,webContents:{send:type=>messages.push(type)}};
  const reopen=()=>page.connect(code,parent);
  assert.ok(reopen());
  assert.equal(views.size,code==='zv'?1:0);
  if(code==='ya')login.storage.cookies.get=async()=>[{domain:'.yandex.ru'}];
  return { login, views, messages, status: async () => (await page.status())[code],
    reopen, current:()=>login };
}

test('only the main Zvuk catalogue document accepts private profile probes',async t=>{
  const {login}=fixture(t);
  const {preload,sandbox,contextIsolation,nodeIntegration}=login.preferences;
  assert.ok(preload.endsWith('preload-login.js') && sandbox && contextIsolation && !nodeIntegration);
  const code=require('node:fs').readFileSync(preload,'utf8');
  for (const [url,main,allowed] of [[home,true,true],[home,false,false],['https://id.zvuk.com/',true,false],
      ['https://zvuk.com.invalid/',true,false],['http://zvuk.com/',true,false],['https://zvuk.com:8443/',true,false]]) {
    const ipcRenderer=new EventEmitter();
    const webFrame={executeJavaScriptInIsolatedWorld:async(world,[script],gesture)=>{
      assert.equal(world,997);assert.equal(gesture,false);assert.equal(script.code,'probe');
      return 'connected';
    }};
    vm.runInNewContext(code,{process:{isMainFrame:main},location:new URL(url),
      require(name){assert.equal(name,'electron');return {ipcRenderer,webFrame};}});
    assert.equal(ipcRenderer.listenerCount('login:profile'),Number(allowed));
    if(!allowed)continue;
    let response;
    const port={postMessage(data){response=data;}};
    ipcRenderer.emit('login:profile',{ports:[port]});
    assert.equal(ipcRenderer.listenerCount('login:profile'),0);
    await port.onmessage({data:{id:5,code:'probe'}});
    assert.equal(response.id,5);
    assert.equal(response.value,'connected');
  }
});
test('a login poll before DOM readiness never queues a script behind a slow resource',async t=>{
  const {login}=fixture(t,'zv',true);
  const wc=login.webContents;
  wc.isLoadingMainFrame=()=>true;
  login.state='connected';
  wc.emit('did-navigate',{},home,200);
  t.mock.timers.tick(500);
  await settle();
  assert.equal(login.isDestroyed(),false);
  wc.isLoadingMainFrame=()=>false;
  wc.emit('did-finish-load');
  await settle();
  assert.equal(login.isDestroyed(),true);
});
for(const code of ['ya','zv']) {
  test(code+' rechecks the same page after saving and closes only after the current profile is confirmed', async t=>{
    const {login,status,messages}=fixture(t,code);
    let release;
    login.storage.cookies.flushStore=()=>new Promise(resolve=>{release=resolve;});
    login.state='connected';
    login.navigate(login.url);
    await settle();
    login.state='challenge';
    release();
    await settle();
    assert.equal(await status(),code==='ya'?'verifyService':'challenge');
    assert.ok(!login.isDestroyed());
    assert.deepEqual(messages,[]);
    login.state='connected';
    login.storage.cookies.flushStore=async()=>{throw Error('test write error');};
    login.webContents.emit('did-finish-load');
    await settle();
    assert.equal(await status(),'unknown');
    assert.ok(!login.isDestroyed());
    assert.deepEqual(messages,[]);
    login.storage.cookies.flushStore=async()=>{};
    t.mock.timers.tick(500);
    await settle();
    assert.equal(await status(),'connected');
    assert.ok(login.isDestroyed());
    assert.deepEqual(messages,['music-page:connected']);
  });

  test(code+' a closed window cannot finish a later connection attempt',async t=>{
    const {login,reopen,current,messages,status}=fixture(t,code);
    let release;
    login.storage.cookies.flushStore=()=>new Promise(resolve=>{release=resolve;});
    login.state='connected';
    login.navigate(login.url);
    await settle();
    login.destroy();
    assert.ok(reopen());
    const next=current();
    next.state='challenge';
    next.navigate(next.url);
    release();
    await settle();
    assert.equal(await status(),code==='ya'?'verifyService':'challenge');
    assert.ok(!next.isDestroyed());
    assert.deepEqual(messages,[]);
  });
}

test('Yandex does not close a page if the session disappeared while it was saved',async t=>{
  const {login,messages}=fixture(t,'ya');
  login.storage.cookies.flushStore=async()=>{login.storage.cookies.get=async()=>[];};
  login.state='connected';
  login.navigate(login.url);
  await settle();
  assert.ok(!login.isDestroyed());
  assert.deepEqual(messages,[]);
});

test('confirmed main profile closes login and its remaining identity popup, not during a challenge',async t=>{
  const {login,status}=fixture(t);
  const child=Object.assign(new EventEmitter(),{webContents:{setWindowOpenHandler(){}},
    isDestroyed(){return !!this.closed;},destroy(){this.closed=true;this.emit('closed');}});
  login.webContents.emit('did-create-window',child);
  login.state='challenge';
  login.navigate(home,403);
  await settle();
  assert.equal(login.isDestroyed(),false);
  assert.equal(child.isDestroyed(),false);
  login.state='connected';
  login.webContents.emit('did-navigate-in-page');
  await settle();
  assert.equal(await status(),'connected');
  assert.ok(child.isDestroyed() && login.isDestroyed());
});

test('Zvuk incomplete shell cannot close login and a manual retry keeps the original window', async t => {
  const {login,views,status,reopen}=fixture(t);
  const button={offsetWidth:30,getClientRects:()=>[{}]};
  const css={sheet:null};
  let notifications=false;
  const document={body:{innerText:''},readyState:'complete',querySelectorAll(selector){
    if(selector.includes('link[rel')) return [css];
    if(selector.includes('notifications') && notifications) return [button];
    if(selector.includes('aria-label="Профиль"') || selector.includes('input,button')) return [button];
    return [];
  }};
  const world=vm.createContext({document,location:new URL(home),getComputedStyle:()=>({visibility:'visible'})});
  login.webContents.executeJavaScriptInIsolatedWorld=async (_, [{code}])=>vm.runInContext(code,world);
  login.navigate(home);
  await settle();
  assert.equal(await status(),'zvukAssets');
  assert.equal(views.size,0);
  assert.equal(reopen(),true);
  assert.equal(views.size,1);
  css.sheet={};
  login.navigate(home);
  await settle();
  assert.equal(await status(),'signingIn');
  assert.equal(login.isDestroyed(),false);
  notifications=true;
  login.webContents.emit('did-finish-load');
  await settle();
  assert.equal(await status(),'connected');
  assert.equal(login.isDestroyed(),true);
});

test('a completed background probe does not keep reporting a stale Zvuk challenge', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval']});
  let checks=0;
  class Probe {
    constructor(){
      checks++;
      this.webContents=Object.assign(new EventEmitter(),{
        getURL:()=>home, loadURL:async()=>{}, setWindowOpenHandler(){}, setAudioMuted(){},
        isDestroyed:()=>false, close(){}, executeJavaScriptInIsolatedWorld:async()=> 'challenge'
      });
    }
    setVisible(){}
    setBounds(){}
  }
  const page=createMusicPage({session:{fromPartition:()=>Object.assign(new EventEmitter(),{
    setPermissionRequestHandler(){},setPermissionCheckHandler(){},webRequest:{onBeforeRequest(){}},
    cookies:{async get({name}){return name==='zvuk_session_id'?[{domain:'zvuk.com'}]:[];},async flushStore(){}},
    flushStorageData(){},async clearCache(){}
  })},WebContentsView:Probe});
  t.after(()=>page.shutdown());
  page.account('https://app.example.org',1);
  await settle();
  t.mock.timers.tick(601);
  await settle();
  assert.equal((await page.status()).zv,'verifyZvuk');
  t.mock.timers.tick(61000);
  assert.equal((await page.status()).zv,'unknown');
  t.mock.timers.tick(61000);
  assert.equal((await page.status()).zv,'unknown');
  assert.equal(checks,1);
});

test('slow Zvuk application scripts warm the cache without authorizing playback or delaying cleanup',async t=>{
  t.mock.timers.enable({apis:['setInterval','setTimeout']});
  let probe,request,complete,next=0;
  const storage=Object.assign(new EventEmitter(),{
    setPermissionRequestHandler(){},setPermissionCheckHandler(){},
    cookies:{async get({name}){return name==='zvuk_session_id'?[{domain:'zvuk.com'}]:[];},async flushStore(){}},
    webRequest:{onBeforeRequest(fn){request=fn;},onCompleted(fn){complete=fn;}},
    async clearCache(){},flushStorageData(){}
  });
  class Probe {
    constructor(){
      probe=this.webContents=Object.assign(new EventEmitter(),{
        id:++next,getURL:()=>home,loadURL:async()=>{},setWindowOpenHandler(){},
        setAudioMuted(value){assert.equal(value,true);},closed:false,
        close(){this.closed=true;},isDestroyed(){return this.closed;},
        executeJavaScriptInIsolatedWorld:async()=>probe.state
      });
    }
    setVisible(value){assert.equal(value,false);}
    setBounds(){}
  }
  const stores=new Map();
  const p=createMusicPage({session:{fromPartition:name=>{
    if (!stores.has(name)) stores.set(name,Object.assign(new EventEmitter(),storage));
    return stores.get(name);
  }},WebContentsView:Probe});
  t.after(()=>p.shutdown());
  for (const id of [1,2,3,4]) {
    p.account('https://app.example.org',id);
    await settle();
    assert.equal(probe.id,id);
    const url='https://cdn-new.zvuk.com/app.js';
    request({webContentsId:probe.id,id,url,resourceType:'script'},r=>assert.equal(r.cancel,false));
    request({webContentsId:probe.id,id:44,url:home+'sound.mp3',resourceType:'media'},r=>assert.equal(r.cancel,true));
    if (id===1) complete({id,webContentsId:probe.id});
    t.mock.timers.tick(18001);
    await settle();
    assert.equal((await p.status()).zv,'unknown');
    assert.equal(probe.closed,id===1);
    if (id===2) {
      complete({id,webContentsId:probe.id});
      probe.state='connected';
      probe.emit('dom-ready');
      await settle();
      assert.equal((await p.status()).zv,'connected');
    }
    if (id===3) t.mock.timers.tick(24001);
    if (id===4) await p.clearCache();
    assert.equal(probe.closed,true);
  }
});

test('Zvuk ignores a completed hidden check only after confirming the profile', async t => {
  const { login, status } = fixture(t);
  const frame = { offsetWidth: 320, offsetHeight: 160, getClientRects: () => [{}] };
  const profile = { getClientRects: () => [{}] };
  const password = { getClientRects: () => [{}], get value() { throw Error('Must never read password'); } };
  let visibility = 'visible', signedIn = true, passwordShown = false;
  const document = {
    body: { innerText: '' },
    querySelectorAll(selector) {
      if (selector.includes('captcha')) return [frame];
      if (selector.includes('type="password"') && passwordShown) return [password];
      if (selector.includes('Аватар пользователя') && signedIn) return [profile];
      if (selector.startsWith('input,button') && passwordShown) return [{ ...profile, offsetWidth: 100 }];
      return [];
    },
  };
  const world = vm.createContext({ location: new URL(home), document,
    getComputedStyle: n => ({ visibility: n === frame ? visibility : 'visible' }) });
  login.webContents.executeJavaScriptInIsolatedWorld = async (_, [{ code }]) => vm.runInContext(code, world);
  const check = async expected => {
    login.webContents.emit('did-finish-load');
    await settle();
    assert.equal(await status(), expected);
  };
  login.navigate(home, 403);
  await settle();
  assert.equal(await status(), 'challenge');
  visibility = 'hidden';
  document.body.innerText = 'Разверните картинку горизонтально';
  await check('challenge');
  document.body.innerText = '';
  passwordShown = true;
  await check('signingIn');
  assert.equal(login.isDestroyed(), false);
  signedIn = false;
  passwordShown = false;
  await check('signingIn');
  assert.equal(login.isDestroyed(), false);
  signedIn = true;
  await check('connected');
  assert.ok(login.isDestroyed());
});

test('Zvuk player never confirms a profile behind a visible check even with preloaded media', async t => {
  const frame = { offsetWidth: 300, offsetHeight: 150, getClientRects: () => [{}] };
  const document = {
    body: { innerText: '' }, addEventListener() {}, dispatchEvent() {},
    querySelectorAll(selector) {
      if (selector.includes('captcha')) return [frame];
      if (selector.includes('Аватар пользователя')) return [{ getClientRects: () => [{}] }];
      if (selector === 'audio,video') return [{ tagName: 'AUDIO', readyState: 2, paused: true }];
      return [];
    },
  };
  const url = home + 'track/42';
  const world = vm.createContext({ location: new URL(url), document, Event, getComputedStyle: () => ({ visibility: 'visible' }) });
  let wc;
  class View {
    constructor() {
      this.webContents = wc = Object.assign(new EventEmitter(), {
        loadURL: async () => {}, getURL: () => url, setWindowOpenHandler() {}, setAudioMuted() {},
        executeJavaScriptInIsolatedWorld: async (_, [{ code }]) => vm.runInContext(code, world),
        isDestroyed: () => false, isLoadingMainFrame: () => false, close() {},
      });
    }
    setBounds() {}
    setVisible() {}
  }
  const session = { fromPartition: () => Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} },
    flushStorageData() {}, cookies: { async get() { return []; }, async flushStore() {} }, async clearCache() {},
  }) };
  const page = createMusicPage({ WebContentsView: View, session });
  t.after(() => page.shutdown());
  page.account('https://app.example.org', 1);
  const parent = Object.assign(new EventEmitter(), { isDestroyed: () => false, getContentSize: () => [1200,860],
    webContents: { getZoomFactor: () => 1 }, contentView: { addChildView() {}, removeChildView() {} } });
  const id = require('node:crypto').randomUUID();
  assert.ok(await page.open(url, parent, { id, viewer: true, resource: 'zv:track/42' }));
  wc.emit('dom-ready');
  const sample = () => page.clock(id, { playing: false, position: 0 });
  const challenge = await sample();
  assert.ok(challenge.challenge && !challenge.linked);
  frame.offsetHeight = 0;
  const result = await sample();
  assert.ok(!result.challenge && result.linked);
});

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
  assert.equal(await status(), 'signingIn');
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
