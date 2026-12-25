const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { e2eMissingPrerequisites, e2eSafetyHazards, e2eScenarioPreflight } = require('../e2e-safety-policy');

test('hidden E2E preflight detects real-device capture, visible windows, and system clipboard use', () => {
  assert.deepEqual(e2eSafetyHazards("process.env.E2E_REAL_DEVICES = '1';"), ['real camera/microphone/screen capture']);
  assert.deepEqual(e2eSafetyHazards('user32.keybd_event();'), ['synthetic system keyboard input']);
  assert.deepEqual(e2eSafetyHazards('winB.show();'), ['visible application window']);
  assert.deepEqual(e2eSafetyHazards('showE2EWindow(winB);'), []);
  assert.deepEqual(e2eSafetyHazards('showE2EWindow(winB);', { env: { E2E_SHOW: '1' } }), [
    'visible application window'
  ]);
  assert.deepEqual(e2eSafetyHazards('new BrowserWindow({ show: true });'), ['visible application window']);
  assert.deepEqual(e2eSafetyHazards("require('./e2e-lib'); openClient();", { env: { E2E_SHOW: '1' } }), [
    'visible application window'
  ]);
  assert.deepEqual(e2eSafetyHazards("require('./e2e-lib'); openClient();", { env: { E2E_REAL_DEVICES: '1' } }), [
    'real camera/microphone/screen capture'
  ]);
  assert.deepEqual(e2eSafetyHazards("const { clipboard } = require('electron'); clipboard.clear();"), [
    'system clipboard'
  ]);
  assert.deepEqual(e2eSafetyHazards('const x = 1; runTest(async () => {});'), []);
});

test('button audit preflight blocks the OS screen picker but permits a safe named subset', () => {
  const source = `const screens = [
    { name: 'друзья: в сети', enter: tab('online') },
    { name: 'голос: выбор экрана', enter: () => toggleScreen(); await navigator.mediaDevices.getDisplayMedia({ video: true }); }
  ];`;
  assert.deepEqual(e2eSafetyHazards(source, { scenario: 'e2e-buttons', env: {} }), [
    'real screen capture or OS display picker'
  ]);
  assert.deepEqual(e2eSafetyHazards(source, { scenario: 'e2e-buttons', env: { E2E_ONLY: 'друзья' } }), []);
  assert.deepEqual(e2eSafetyHazards(source, { scenario: 'e2e-buttons', env: { E2E_ONLY: 'выбор экрана' } }), [
    'real screen capture or OS display picker'
  ]);
  assert.deepEqual(
    e2eSafetyHazards("{ name: 'канал: голосовая комната (вне голоса)', enter: room(voice.id) }", {
      scenario: 'e2e-buttons',
      env: { E2E_ONLY: 'канал:' }
    }),
    ['voice-room screen-sharing controls']
  );
});

test('web screen-stop mock is allowed without media capture; real capture remains blocked', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'e2e-screen-web-stop.js'), 'utf8');
  assert.deepEqual(e2eSafetyHazards(source, { scenario: 'e2e-screen-web-stop', env: {} }), []);
  assert.deepEqual(
    e2eSafetyHazards(`${source}\nawait navigator.mediaDevices.getDisplayMedia({ video: true });`, {
      scenario: 'e2e-screen-web-stop',
      env: {}
    }),
    ['real screen capture or OS display picker']
  );
});

test('SFU E2E refuses to start without its local LiveKit configuration', () => {
  assert.deepEqual(e2eMissingPrerequisites('e2e-sfu', {}), ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']);
  assert.deepEqual(
    e2eMissingPrerequisites('e2e-sfu', {
      LIVEKIT_URL: 'ws://127.0.0.1:7880',
      LIVEKIT_API_KEY: 'devkey',
      LIVEKIT_API_SECRET: 'secret'
    }),
    []
  );
  assert.deepEqual(e2eMissingPrerequisites('e2e-call', {}), []);
});

test('SFU media-only mode strips only the explicitly guarded real screen-capture block', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'e2e-sfu.js'), 'utf8');
  assert.deepEqual(e2eSafetyHazards(source, { scenario: 'e2e-sfu', env: {} }), [
    'real screen capture or OS display picker'
  ]);
  assert.deepEqual(e2eSafetyHazards(source, { scenario: 'e2e-sfu', env: { E2E_SFU_SKIP_SCREEN: '1' } }), []);
  assert.ok(
    e2eSafetyHazards(source.replace('/* E2E_REAL_SCREEN_END */', ''), {
      scenario: 'e2e-sfu',
      env: { E2E_SFU_SKIP_SCREEN: '1' }
    }).includes('SFU screen-capture guard markers')
  );
});

test('shared E2E runner blocks hazardous scripts and helper-only processes before launch', () => {
  const capture = 'runTest(async () => { await navigator.mediaDevices.getDisplayMedia({ video: true }); });';
  assert.equal(e2eScenarioPreflight('e2e-demo', capture, { env: {} }).ok, false);
  assert.equal(e2eScenarioPreflight('e2e-demo', capture, { env: { E2E_ALLOW_UNSAFE_DESKTOP_TESTS: '1' } }).ok, true);
  assert.deepEqual(
    e2eScenarioPreflight('e2e-device-child', 'app.whenReady()', {
      env: {},
      helperScripts: new Set(['e2e-device-child'])
    }),
    { ok: false, reason: 'helper process is not a standalone scenario' }
  );
  assert.equal(e2eScenarioPreflight('../main', 'app.whenReady()', { env: {} }).ok, false);
});

test('E2E API helpers stay on loopback and log to files without opening a Windows firewall prompt', () => {
  for (const name of ['e2e-oauth.js', 'e2e-room-backfill-runner.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', name), 'utf8');
    assert.match(
      source,
      /LISTEN_ADDR:\s*`127\.0\.0\.1:\$\{port\}`/,
      `${name} must bind the disposable API to loopback`
    );
    assert.match(
      source,
      /stdio:\s*\['ignore',\s*\w+,\s*\w+\]/,
      `${name} must not pipe server logs through a blocked E2E runner`
    );
    assert.match(source, /windowsHide:\s*true/, `${name} must not show a backend console window on Windows`);
  }
});

test('syntax errors fail before Electron starts, even with desktop tests enabled', () => {
  const malformed = 'runTest(async () => {\n  const value = await js(win, `broken` syntax);\n});';
  const result = e2eScenarioPreflight('e2e-sessions', malformed, { env: { E2E_ALLOW_UNSAFE_DESKTOP_TESTS: '1' } });
  assert.equal(result.ok, false);
  assert.match(result.reason, /e2e-sessions\.js:2: SyntaxError/);
  assert.equal(e2eScenarioPreflight('e2e-demo', 'throw Error("must not execute"); runTest(() => {});').ok, true);
});

test('all E2E scripts parse before a desktop run', () => {
  const scripts = path.join(__dirname, '..', 'scripts');
  for (const name of fs.readdirSync(scripts).filter((name) => /^e2e-.*\.js$/.test(name))) {
    const source = fs.readFileSync(path.join(scripts, name), 'utf8');
    assert.doesNotThrow(() => require('node:vm').compileFunction(source, [], { filename: name }), name);
  }
});
