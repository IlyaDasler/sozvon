const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { writeStartupReady, writeUpdateStatus } = require('../main-log');
const { waitForStartup } = require('../scripts/check-startup');

test('only an interactive window of the new process confirms relaunch', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-started-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'update.log');
  const launch = { pid: process.pid, version: '4.0.0', since: Date.now() };
  const reject = change => assert.rejects(waitForStartup({ ...launch, ...change }, file, 0), /не подтвердил/);
  await reject();
  writeUpdateStatus(file, { state: 'ready', version: launch.version });
  writeStartupReady(file, '3.9.5');
  await reject();
  fs.appendFileSync(file, new Date().toISOString() + ' {"state":"window-ready"\n');
  await reject();
  assert.ok(writeStartupReady(file, launch.version));
  await reject({ pid: process.pid + 1 });
  await reject({ since: Date.now() + 1000 });
  await waitForStartup(launch, file, 0);
});

test('rollback requires the restored profile and an explicit recovery launch', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-rollback-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'update.log');
  const launch = { pid: process.pid, version: '4.0.0', since: Date.now(), recovered: true };
  writeStartupReady(file, launch.version, []);
  await assert.rejects(waitForStartup(launch, file, 0), /не подтвердил/);
  writeStartupReady(file, launch.version, ['--sozvon-update-recovered', '--profile=work']);
  await waitForStartup(launch, file, 0);
  await assert.rejects(waitForStartup(launch, path.join(dir, 'other.log'), 0), /не подтвердил/);
});

test('macOS reports a rollback once when the restored window becomes interactive', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../main.js'), 'utf8');
  const start = source.indexOf('let recoveryNoticePending');
  const end = source.indexOf('win.loadFile(', start);
  const events = [];
  let visible = false;
  let show, ready;
  const context = {
    process: { platform: 'darwin', argv: ['--sozvon-update-recovered'] },
    mainIpc: { on(event, handler) { assert.equal(event, 'window:started'); ready = handler; } },
    show: false,
    win: { once(event, handler) { assert.equal(event, 'startup-screen'); this.startupHandler = handler; },
      emit(event) { assert.equal(event, 'startup-screen'); this.startupHandler(); },
      on(event, handler) { assert.equal(event, 'show'); show = handler; },
      isDestroyed: () => false, isVisible: () => visible },
    app: { getPath: () => '/test', getVersion: () => '4.0.0' },
    path, mainRendererLoadFailed: false, writeStartupReady: () => true,
    updateStatus: { state: 'available', version: '4.0.1' },
    toPage(channel, status) { events.push([channel, { ...status }]); }
  };
  require('node:vm').runInNewContext(source.slice(start, end), context);
  ready();
  assert.equal(events.length, 0);
  visible = true;
  show();
  show();
  ready();
  assert.deepEqual(events, [['update', { state: 'available', version: '4.0.1', current: '4.0.0', recovered: true }]]);
  assert.equal(context.updateStatus.recovered, undefined);
});

for (const platform of ['mac', 'windows']) {
  test(`${platform} verifies the upgraded UI before accepting the installed files`, () => {
    const runner = fs.readFileSync(path.resolve(__dirname, '../scripts/e2e-' + platform + '-update.js'), 'utf8');
    assert.match(runner, /const since = Date.now\(\);[\s\S]+await waitForStartup\(\{ pid[\s\S]*?version[\s\S]*?since \}\)/);
  });
}
