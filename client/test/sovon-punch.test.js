const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { trustedIpcMain } = require('../ipc-policy');

const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
test('Sovon aims at the native Mac close control even without a Windows overlay', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '../renderer/studio/sovon-temper.js'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8');
  const locate = renderer.slice(renderer.indexOf('function closeTarget()'), renderer.indexOf('const reduced='));
  let bridge, zoom=1;
  const electron = {
    contextBridge: { exposeInMainWorld(key, api) { if (key === 'desktop') bridge = api; } },
    webFrame: { getZoomFactor: () => zoom },
  };
  vm.runInNewContext(preload, {require: () => electron, process: {platform:'darwin', argv:['--sozvon-close-center=20,20']}});
  const target = vm.runInNewContext('('+locate.trim()+')', {
    bridge, innerWidth:1440, document:{getElementById:()=>{throw Error('wrong control');}},
  });
  assert.deepEqual({...target()},{x:20,y:20});
  zoom=1.25;
  assert.deepEqual({...target()},{x:16,y:16});
  const win = {bridge:{platform:'win32'}, innerWidth:1280, navigator:{}, document:{getElementById:()=>null}};
  const windowsTarget=vm.runInNewContext('('+locate.trim()+')',win);
  assert.equal(windowsTarget().x,1280-32*.71);
  win.innerWidth=1920;
  assert.equal(windowsTarget().x,1920-32*.71);
  win.document.getElementById=()=>({getBoundingClientRect:()=>({left:1870,top:0,width:50,height:32})});
  assert.deepEqual({...windowsTarget()},{x:1895,y:16});
});
function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}

function fixture() {
  let time = 0;
  const handlers = new Map();
  const mainIpc = trustedIpcMain({
    handle: (name, fn) => handlers.set(name, fn),
    on: (name, fn) => handlers.set(name, fn),
  }, event => event.trusted);
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(), isVisible: () => true, isMinimized: () => false,
    isFocused: () => true, isDestroyed: () => false,
    close: () => win.emit('close', { preventDefault() {} }),
    hide: () => win.emit('hide'),
  });
  const context = {
    mainIpc, win, quitting: false, authLocked: false, interactive: true,
    mainRendererLoadFailed: false, performance: { now: () => time },
    quitCount: 0, app: { quit() { context.quitCount++; } },
    musicPage: { reset() {} }, clearScreenCapture() {},
  };
  vm.runInNewContext([
    section('function registerSovonGesture(', '\n}'),
    '}',
    section('function quitApp()', '\n}'),
    '}',
    section('const resetSovonGesture =', "mainIpc.on('window:auth-mode'"),
    section("win.on('close', (event)", 'win.webContents.setWindowOpenHandler'),
  ].join('\n'), context);
  const invoke = (name, ...args) => handlers.get(name)({ trusted: true }, ...args);
  const tap = () => invoke('sovon:tap');
  function series(count = 100) {
    for (let i = 1; i <= count; i++) {
      time += 75;
      assert.equal(tap(), i);
    }
  }
  return { context, win, handlers, invoke, tap, series, punch: () => invoke('sovon:punch'),
    wait: ms => { time += ms; } };
}

test('only 100 trusted taps arm the gesture, with gaps strictly below four seconds', () => {
  const f = fixture();
  assert.throws(() => f.handlers.get('sovon:tap')({ trusted: false }), /Untrusted/);
  assert.equal(f.invoke('sovon:tap', 100), 0);
  f.context.mainRendererLoadFailed = true;
  assert.equal(f.tap(), 0);
  f.context.mainRendererLoadFailed = false;
  f.series(98);
  f.wait(3999);
  assert.equal(f.tap(), 99);
  f.wait(4000);
  assert.equal(f.punch(), false);
  assert.equal(f.tap(), 1);
  assert.equal(f.context.quitCount, 0);
});

test('the login form can trigger the gesture before startup reporting on the trusted main page', () => {
  const f = fixture();
  f.context.interactive = false;
  f.context.authLocked = true;
  f.series();
  f.wait(3000);
  assert.equal(f.punch(), true);
  assert.equal(f.context.quitCount, 1);
});

for (const delay of [2500, 12000]) {
  test(`a punch at ${delay} ms exits once and extra taps do not change the deadline`, () => {
    const f = fixture();
    f.series();
    f.wait(2499);
    assert.equal(f.punch(), false);
    assert.equal(f.tap(), 0);
    f.wait(delay - 2499);
    assert.throws(() => f.handlers.get('sovon:punch')({ trusted: false }), /Untrusted/);
    assert.equal(f.invoke('sovon:punch', delay), false);
    assert.equal(f.punch(), true);
    assert.equal(f.punch(), false);
    assert.equal(f.context.quitCount, 1);
    assert.equal(f.context.quitting, true);
  });
}

test('expired punch cannot exit, the next tap starts a new series', () => {
  const f = fixture();
  f.series();
  f.wait(12001);
  assert.equal(f.punch(), false);
  assert.equal(f.tap(), 1);
  assert.equal(f.context.quitCount, 0);
});

test('hiding to tray, minimizing, reloading and renderer loss cancel the armed gesture', () => {
  for (const reset of [
    f => f.invoke('window:close'),
    f => f.win.emit('minimize'),
    f => f.win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }),
    f => f.win.webContents.emit('render-process-gone'),
  ]) {
    const f = fixture();
    f.series();
    reset(f);
    f.context.interactive = true;
    f.context.mainRendererLoadFailed = false;
    f.wait(3000);
    assert.equal(f.punch(), false);
    assert.equal(f.tap(), 1);
    assert.equal(f.context.quitCount, 0);
  }
});

test('a valid punch waits for music cache shutdown through the regular quit path', async () => {
  const f = fixture();
  const app = new EventEmitter();
  let release, quit = false;
  app.quit = () => {
    let blocked = false;
    app.emit('before-quit', { preventDefault() { blocked = true; } });
    if (!blocked) quit = true;
  };
  Object.assign(f.context, {
    app, setTimeout, clearTimeout, closePip() {},
    musicPage: { shutdown: () => new Promise(resolve => { release = resolve; }) },
  });
  vm.runInNewContext(section('let cacheShutdown', "app.on('session-end'"), f.context);
  f.series();
  f.wait(3000);
  assert.equal(f.punch(), true);
  assert.equal(quit, false);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(quit, true);
});

test('preload exposes only argument-free Sovon invokes', async () => {
  let desktop;
  const electron = {
    contextBridge: { exposeInMainWorld(key, api) { if (key === 'desktop') desktop = api; } },
    ipcRenderer: { invoke: async (...args) => args },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8'), {
    require: () => electron, process: { argv: [] },
  });
  assert.deepEqual(await desktop.sovonTap(100), ['sovon:tap']);
  assert.deepEqual(await desktop.sovonPunch(3000), ['sovon:punch']);
});
