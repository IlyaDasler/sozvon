'use strict';
// Контракт автообновления macOS. Эти тесты обязаны проходить до любого релиза.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const mac = require('../mac-update');

test('инвариант автообновления macOS включён', () => {
  assert.equal(mac.MAC_UPDATE_INVARIANT.mustWork, true);
  assert.ok(mac.MAC_UPDATE_INVARIANT.covers.includes('permissions'));
  assert.ok(mac.MAC_UPDATE_INVARIANT.covers.includes('ui-recovery'));
});

test('архив выбирается по архитектуре', () => {
  assert.equal(mac.assetName('3.3.5', 'arm64'), 'Sozvon-3.3.5-arm64.zip');
  assert.equal(mac.assetName('3.3.5', 'x64'), 'Sozvon-3.3.5-x64.zip');
  assert.throws(() => mac.assetName('../3.3.5', 'arm64'), /Некорректная версия/);
  assert.throws(() => mac.assetName('3.3.5/../../outside', 'x64'), /Некорректная версия/);
});

test('канал обновлений не зависит от адреса сервера чатов', () => {
  assert.equal(mac.feedBase('https://135-106-226-12.sslip.io'), 'https://135-106-226-12.sslip.io/updates/mac');
  assert.equal(mac.feedBase('https://self-hosted.example'), 'https://135-106-226-12.sslip.io/updates/mac');
});

test('неподписанный локальный манифест разрешён только для e2e на loopback', () => {
  assert.equal(mac.isLocalTestFeed('http://127.0.0.1:43123', '1'), true);
  assert.equal(mac.isLocalTestFeed('http://127.0.0.1:43123', '0'), false);
  assert.equal(mac.isLocalTestFeed('http://192.168.1.5:43123', '1'), false);
  assert.equal(mac.isLocalTestFeed('https://updates.example', '1'), false);
});

test('manifestEntry читает size и sha512 только своей архитектуры', () => {
  const yaml = [
    'version: 3.3.5',
    'files:',
    '  - url: Sozvon-3.3.5-x64.zip',
    '    sha512: AAA',
    '    size: 111',
    '  - url: Sozvon-3.3.5-arm64.zip',
    '    sha512: BBB',
    '    size: 222',
  ].join('\n');
  assert.deepEqual(mac.manifestEntry(yaml, 'Sozvon-3.3.5-arm64.zip'), { size: 222, sha512: 'BBB' });
  assert.deepEqual(mac.manifestEntry(yaml, 'Sozvon-3.3.5-x64.zip'), { size: 111, sha512: 'AAA' });
  assert.equal(mac.manifestEntry(yaml, 'Sozvon-3.3.4-arm64.zip'), null);
});

test('macOS updater rejects a signed feed whose version differs from the selected candidate', () => {
  const yaml = [
    'version: 3.9.2',
    'files:',
    '  - url: Sozvon-3.9.1-arm64.zip',
    `    sha512: ${'A'.repeat(86)}==`,
    '    size: 120000000',
  ].join('\n');
  assert.throws(
    () => mac.manifestEntry(yaml, 'Sozvon-3.9.1-arm64.zip', '3.9.1'),
    /Версия в подписанном списке/,
  );
  assert.deepEqual(
    mac.manifestEntry(yaml, 'Sozvon-3.9.1-arm64.zip', '3.9.2'),
    { size: 120000000, sha512: `${'A'.repeat(86)}==` },
  );
});

test('bundleVersion validates the version embedded in the downloaded macOS app', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-version-'));
  const app = path.join(root, 'Sozvon.app');
  const contents = path.join(app, 'Contents');
  fs.mkdirSync(contents, { recursive: true });
  fs.writeFileSync(path.join(contents, 'Info.plist'), '<plist><dict><key>CFBundleShortVersionString</key><string>3.9.2</string></dict></plist>');
  try {
    assert.equal(mac.bundleVersion(app), '3.9.2');
    fs.writeFileSync(path.join(contents, 'Info.plist'), '<plist><dict></dict></plist>');
    assert.throws(() => mac.bundleVersion(app), /не найдена версия/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('bundlePath находит .app из Contents/MacOS', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-bundle-'));
  const bundle = path.join(root, 'Sozvon.app');
  const macos = path.join(bundle, 'Contents', 'MacOS');
  fs.mkdirSync(macos, { recursive: true });
  assert.equal(mac.bundlePath(path.join(macos, 'Sozvon')), bundle);
  fs.rmSync(root, { recursive: true, force: true });
});

test('рабочие папки обновления создаются уникальными и приватными', () => {
  const first = mac.createWorkDir();
  const second = mac.createWorkDir();
  try {
    assert.notEqual(first, second);
    assert.ok(fs.statSync(first).isDirectory());
    assert.ok(fs.statSync(second).isDirectory());
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(first).mode & 0o777, 0o700);
      assert.equal(fs.statSync(second).mode & 0o777, 0o700);
    }
  } finally {
    fs.rmSync(first, { recursive: true, force: true });
    fs.rmSync(second, { recursive: true, force: true });
  }
});

test('SHA-512 ZIP считается потоком без загрузки всего файла в память', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-hash-'));
  const file = path.join(root, 'update.zip');
  const payload = Buffer.alloc(2 * 1024 * 1024 + 37, 0x5a);
  fs.writeFileSync(file, payload);
  try {
    const expected = crypto.createHash('sha512').update(payload).digest('base64');
    assert.equal(await mac.hashFileSha512Base64(file), expected);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('установщик не запускает .app без метаданных проверенного архива', () => {
  let quitCalled = false;
  const result = mac.apply({ newApp: '/tmp/unverified/Sozvon.app', app: '/Applications/Sozvon.app', onQuit: () => { quitCalled = true; } });
  assert.deepEqual(result, { ok: false, reason: 'Не найдены проверенные данные обновления' });
  assert.equal(quitCalled, false);
});

test('macOS повторяет оборванную загрузку и убирает повреждённый архив', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-mac-download-'));
  const dest = path.join(root, 'update.zip');
  const bytes = Buffer.alloc(1024 * 1024, 97);
  const manifest = { size: bytes.length, sha512: crypto.createHash('sha512').update(bytes).digest('base64') };
  const oldMode = process.env.SOZVON_UPDATE_TEST;
  const requests = [];
  const server = require('node:http').createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/archive') {
      res.writeHead(302, { location: '/file' }).end();
      return;
    }
    res.writeHead(200, { 'Content-Length': bytes.length });
    if (requests.length === 2) {
      res.write(bytes.subarray(0, 16384), () => res.destroy());
      return;
    }
    res.end(req.url === '/file' ? bytes : Buffer.alloc(bytes.length, 98));
  });
  t.after(() => {
    server.close();
    if (oldMode === undefined) delete process.env.SOZVON_UPDATE_TEST;
    else process.env.SOZVON_UPDATE_TEST = oldMode;
    fs.rmSync(root, { force: true, recursive: true });
  });
  process.env.SOZVON_UPDATE_TEST = '1';
  server.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const progress = [];
  assert.equal(await mac.downloadVerified(base + '/archive', dest, manifest, p => progress.push(p)), bytes.length);
  assert.deepEqual(requests, ['/archive', '/file', '/archive', '/file']);
  assert.ok(progress.includes(0));
  assert.equal(progress.at(-1), 100);
  assert.ok(fs.readFileSync(dest).equals(bytes));
  fs.unlinkSync(dest);
  await assert.rejects(mac.downloadVerified(base + '/corrupt', dest, manifest), /контрольная сумма/);
  assert.deepEqual(requests.slice(4), ['/corrupt', '/corrupt']);
  assert.deepEqual(fs.readdirSync(root), []);
  fs.writeFileSync(dest, 'keep-me');
  await assert.rejects(mac.downloadVerified(base + '/file', dest, manifest), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(dest, 'utf8'), 'keep-me');
});

test('swap-скрипт ждёт выхода, умеет root-запуск и возвращает приложение пользователю', () => {
  const script = mac.swapScript({ pid: 123, appDir: '/Applications/Sozvon.app', newApp: '/tmp/new/Sozvon.app', log: '/tmp/swap.log', archive: '/tmp/stage/update.zip' });
  assert.match(script, /kill -0 "\$PID"/);
  assert.match(script, /launchctl asuser/);
  assert.match(script, /rm -rf "\$OLD"/);
  assert.match(script, /rm -f '\/tmp\/stage\/update\.zip'/);
  assert.match(script, /PID=123/);
});

test('macOS updater accepts signed-manifest payloads without Apple Developer ID and preserves valid signatures', () => {
  const regular = mac.swapScript({ pid: 123, appDir: '/Applications/Sozvon.app', newApp: '/tmp/new/Sozvon.app', log: '/tmp/swap.log', archive: '/tmp/stage/update.zip' });
  const privileged = mac.privilegedSwapScript({ pid: 123, appDir: '/Applications/Sozvon.app', archive: '/tmp/stage/update.zip', size: 1024, sha512: 'hash', version: '3.8.7' });
  for (const script of [regular, privileged]) {
    assert.match(script, /code object is not signed at all/);
    assert.match(script, /Authority=Developer ID Application:/);
    assert.match(script, /TeamIdentifier=/);
    assert.match(script, /codesign --verify --deep --strict/);
    assert.match(script, /Team ID обновления не совпадает/);
    assert.match(script, /не удалось проверить подпись новой копии — возвращаем старую/);
    assert.match(script, /mv "\$OLD" "\$APP"/);
    const developerIdGate = script.indexOf("Authority=Developer ID Application:");
    const adhocGate = script.indexOf("Signature=adhoc");
    const unsignedGate = script.indexOf("code object is not signed at all");
    const fallbackSigning = script.indexOf('codesign --force --deep --sign - "$candidate"');
    assert.ok(developerIdGate >= 0 && adhocGate > developerIdGate && unsignedGate > adhocGate && fallbackSigning > unsignedGate);
    assert.ok(script.indexOf('return 0', developerIdGate) < unsignedGate, 'Developer ID bundles must pass through unchanged before the unsigned fallback');
    assert.doesNotMatch(script, /xattr -dr com\.apple\.quarantine/);
    assert.ok(script.indexOf('verify_release_signature "$NEW"') < script.indexOf('mv "$NEW" "$APP"'));
  }
});

test('macOS updater accepts an unsigned bundle only after signed-manifest hash validation', () => {
  const script = mac.swapScript({ pid: 123, appDir: '/Applications/Sozvon.app', newApp: '/tmp/new/Sozvon.app', log: '/tmp/swap.log' });
  assert.match(script, /code object is not signed at all/);
  assert.match(script, /codesign --verify --deep --strict "\$candidate"/);
  assert.match(script, /Authority=Developer ID Application:/);
  assert.match(script, /Team ID обновления не совпадает с установленной копией/);
});

test('macOS checks the extracted release signature without re-signing the test fixture', () => {
  const checker = fs.readFileSync(path.join(__dirname, '../scripts/check-package-mac.js'), 'utf8');
  assert.match(checker, /codesign', \['--verify', '--deep', '--strict', app\]/);
  const runner = fs.readFileSync(path.join(__dirname, '../scripts/e2e-mac-update.js'), 'utf8');
  assert.doesNotMatch(runner, /codesign', \['--force', '--deep', '--sign', '-', newApp\]/);
  assert.doesNotMatch(runner, /process\.env\.SOZVON_UPDATE_TEST\s*=/);
  const installed = runner.slice(runner.indexOf('function checkInstalledClient('), runner.indexOf('function appPid('));
  for (const scenario of ['e2e-packaged-renderer', 'e2e-oauth', 'e2e-update', 'e2e-multidevice', 'e2e-hub-layout', 'e2e-call-multi-device', 'e2e-reconnect-access', 'e2e-settings-media', 'e2e-screen-stream', 'e2e-noise', 'e2e-compat', 'e2e-upgrade-history']) {
    assert.equal(installed.split(`'${scenario}'`).length - 1, 1, scenario);
  }
  assert.match(installed, /E2E_REAL_DEVICES: '0'/);
  assert.match(runner, /legacyArchive = require\('\.\/preserve-legacy-client'\)\.preserveLegacyClient\(archive, root\)/);
  assert.match(runner, /checkInstalledClient\(installedApp, legacyArchive\)/);
  assert.match(installed, /E2E_LEGACY_ASAR: legacyArchive/);
  assert.match(installed, /for \(const mode of \['upgrade', 'restore', 'rotate'\]\)/);
  assert.match(installed, /E2E_RESTORE_BACKUP: mode === 'upgrade' \? '0' : '1'/);
  assert.match(installed, /E2E_ROTATE_SESSION_SECRET: mode === 'rotate' \? '1' : '0'/);
  assert.match(runner, /E2E_PACKAGED_ROOT: path\.join\(app, 'Contents', 'Resources', 'app.asar'\)/);
});

test('macOS updater E2E selects its previous release from the signed production feed', () => {
  const runner = fs.readFileSync(path.join(__dirname, '../scripts/e2e-mac-update.js'), 'utf8');
  assert.match(runner, /fetchSignedManifest\(productionFeed, 'latest-mac\.yml'\)/);
  assert.match(runner, /signedManifestUpdateInfo\(previousManifestText\)/);
  assert.match(runner, /mac\.downloadVerified\(previousZipUrl, previousZip, previousAsset\)/);
  assert.doesNotMatch(runner, /api\.github\.com\/repos\/IlyaDasler\/sozvon\/releases/);
});

function authorizationChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  return child;
}

test('updater waits for the helper exit status even if stdout closes first', () => {
  const { spawnSync } = require('node:child_process');
  // Run with no other event-loop handles, just like the staged updater driver.
  const result = spawnSync(process.execPath, ['-e', `
    const { spawn } = require('node:child_process');
    const mac = require(${JSON.stringify(require.resolve('../mac-update'))});
    mac.launchPrivilegedSwap('test', {
      spawnProcess: (_cmd, _args, options) => spawn(process.execPath, ['-e',
        "process.stdout.write('ready', () => { process.stdout.destroy(); setTimeout(() => process.exit(0), 250); })"
      ], { ...options, windowsHide: true }),
      onAuthorized: () => console.log('accepted'),
      onError: () => { process.exitCode = 1; },
    });
  `], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'accepted');
});

test('staging on Mac simulates cancelling the prompt, then retries without elevation', () => {
  const { stagingAppleScript } = require('../scripts/mac-update-driver');
  const child = authorizationChild();
  let request;
  mac.launchPrivilegedSwap('test staging', {
    spawnProcess: (_cmd, args) => { request = args[1]; return child; }
  });
  const denied = stagingAppleScript(request, true);
  assert.match(denied, /try\s+error number -128\s/);
  assert.match(denied, /on error number -128\s+return "cancelled"/);
  assert.doesNotMatch(denied, /do shell script|administrator privileges/);
  assert.equal(stagingAppleScript(request, false), request.replace(' with administrator privileges', ''));
  assert.throws(() => stagingAppleScript('unknown', true));
  assert.throws(() => stagingAppleScript(request + '\n' + request, false));
  child.emit('close', 1);
});

test('отмена запроса прав macOS возвращает ошибку ровно один раз', () => {
  const child = authorizationChild();
  let command = '';
  let authorized = 0;
  let errors = 0;
  mac.launchPrivilegedSwap('signed updater payload', {
    spawnProcess: (executable, args, options) => {
      assert.equal(executable, '/usr/bin/osascript');
      assert.deepEqual(options, { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
      command = args[1];
      return child;
    },
    onAuthorized: () => authorized++,
    onError: () => errors++,
  });
  assert.match(command, /with administrator privileges/);
  assert.match(command, /outcome ends with "SOZVON_SWAP_READY"/);
  assert.equal(Buffer.from(/printf %s ([A-Za-z0-9+/=]+)/.exec(command)[1], 'base64').toString(), 'signed updater payload');
  assert.equal(authorized, 0);
  child.stdout.emit('data', 'cancelled\n');
  child.emit('close', 0);
  child.emit('error', Error('late event'));
  assert.equal(authorized, 0);
  assert.equal(errors, 1);
});

function preparedUpdater(files, spawn, timers = { setTimeout, clearTimeout }, localArchive = false) {
  const context = {
    module: {}, Buffer, URL, AbortController, process: { pid: 123, arch: 'x64', env: {} }, ...timers,
    require(name) {
      if (localArchive && name === './update-signature') return { isSafeReleaseVersion: () => true, fetchSignedManifest: async () => 'fixture' };
      if (name === 'node:fs') return { ...files, constants: fs.constants };
      if (name === 'node:child_process') return { spawn };
      return require('node:module').createRequire(require.resolve('../mac-update'))(name);
    }
  };
  const source = fs.readFileSync(require.resolve('../mac-update'), 'utf8');
  const feed = localArchive ? `
    downloadVerified = async () => {};
    manifestEntry = () => ({ sha512: 'expected', size: 1024 * 1024 });
  ` : '';
  const prepared = require('node:vm').runInNewContext(source + feed + '\npreparedUpdates', context);
  const newApp = '/tmp/prepared/Sozvon.app';
  prepared.set(newApp, { dir: '/tmp/prepared', zip: '/tmp/prepared/archive.zip', sha512: 'expected', size: 1234, version: '4.0.0' });
  return { updater: context.module.exports, prepared, newApp };
}

test('macOS cancels an active ZIP transfer on quit without requesting it again', { timeout: 5000 }, async t => {
  const size = 1024 * 1024;
  const name = mac.assetName('4.0.0');
  const hash = crypto.createHash('sha512').update('test').digest('base64');
  const oldMode = process.env.SOZVON_UPDATE_TEST;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-cancel-'));
  const requests = [];
  const server = require('node:http').createServer((req, res) => {
    requests.push(req.url);
    if (req.url.endsWith('latest-mac.yml')) {
      res.end(`version: 4.0.0\nfiles:\n  - url: ${name}\n    sha512: ${hash}\n    size: ${size}\npath: ${name}\nsha512: ${hash}\n`);
      return;
    }
    res.writeHead(200, { 'Content-Length': size });
    res.write(Buffer.alloc(32768));
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
    if (oldMode === undefined) delete process.env.SOZVON_UPDATE_TEST;
    else process.env.SOZVON_UPDATE_TEST = oldMode;
    fs.rmSync(root, { force: true, recursive: true });
  });
  t.mock.method(os, 'tmpdir', () => root);
  process.env.SOZVON_UPDATE_TEST = '1';
  server.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  await assert.rejects(mac.prepare({
    version: '4.0.0', base: 'http://127.0.0.1:' + server.address().port,
    onProgress: () => mac.discardPendingDownloads(),
  }), /отменена/);
  assert.equal(requests.length, 2);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('macOS avoids a second download on disk errors and preserves preexisting files', async (t) => {
  const { Writable } = require('node:stream');
  const bytes = Buffer.alloc(1024 * 1024, 97);
  const manifest = { size: bytes.length, sha512: crypto.createHash('sha512').update(bytes).digest('base64') };
  let requests = 0;
  const server = require('node:http').createServer((_req, res) => {
    requests++;
    res.end(bytes);
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/archive';
  for (const code of ['ENOSPC', 'EDQUOT', 'EEXIST']) {
    const removed = [];
    const { updater } = preparedUpdater({
      createWriteStream() {
        const out = new Writable({
          write(_chunk, _encoding, done) { done(Object.assign(new Error('raw error'), { code })); }
        });
        if (code !== 'EEXIST') process.nextTick(() => out.emit('open'));
        return out;
      },
      rmSync(file) { removed.push(file); },
    }, null, { setTimeout, clearTimeout, process: { env: { SOZVON_UPDATE_TEST: '1' } } });
    const before = requests;
    await assert.rejects(updater.downloadVerified(url, 'test.zip', manifest),
      code === 'EEXIST' ? { code } : /места на диске/);
    assert.equal(requests - before, 1, code);
    assert.deepEqual(removed, code === 'EEXIST' ? [] : ['test.zip']);
  }
});

test('macOS low storage before download or during extraction is actionable and cleans up', async () => {
  for (const failure of ['mkdir', 'download', 'extract']) {
    const removed = [];
    let spawned = false;
    const { updater } = preparedUpdater({
      mkdtempSync() {
        if (failure === 'mkdir') throw Object.assign(new Error('private path'), { code: 'ENOSPC' });
        return '/tmp/staging';
      },
      chmodSync() {},
      statfsSync: () => ({ bsize: 4096, bavail: failure === 'download' ? 100 : 10000 }),
      statSync: () => ({ size: 1024 * 1024 }),
      openSync: () => 1, closeSync() {}, readSync: (_, head) => head.write('PK'),
      rmSync: (dir) => removed.push(dir),
    }, () => {
      spawned = true;
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      setImmediate(() => {
        child.stderr.emit('data', Buffer.from('ditto: private path: No space'));
        child.stderr.emit('data', Buffer.from(' left on device'));
        child.emit('close', 1);
      });
      return child;
    }, { setTimeout, clearTimeout }, true);
    await assert.rejects(updater.prepare({ version: '4.0.0' }), error =>
      /места на диске/.test(error.message) && !error.message.includes('private path'));
    assert.equal(spawned, failure === 'extract');
    assert.deepEqual(removed, failure === 'mkdir' ? [] : ['/tmp/staging']);
  }
});

test('macOS stops extracting on quit, bounds a stalled ditto and can retry', async () => {
  const events = [];
  let child;
  const { updater } = preparedUpdater({
    mkdtempSync: () => '/tmp/staging', chmodSync() {},
    statSync: () => ({ size: 1024 * 1024 }),
    openSync: () => 1, closeSync() {}, readSync: (_, head) => head.write('PK'),
    readdirSync: () => [{ name: 'Sozvon.app', isDirectory: () => true }],
    readFileSync: () => '<key>CFBundleShortVersionString</key><string>4.0.0</string>',
    rmSync: () => events.push('cleanup'),
  }, (file, args, options) => {
    assert.equal(file, '/usr/bin/ditto');
    assert.deepEqual([...args], ['-x', '-k', path.join('/tmp/staging', 'Sozvon-4.0.0-x64.zip'), path.join('/tmp/staging', 'app')]);
    assert.equal(options.timeout, 120_000);
    assert.equal(options.killSignal, 'SIGKILL');
    child = new EventEmitter();
    child.kill = signal => events.push(signal);
    return child;
  }, { setTimeout, clearTimeout }, true);
  const extract = () => updater.prepare({ version: '4.0.0' });
  const pending = assert.rejects(extract(), /отменена/);
  await new Promise(resolve => setImmediate(resolve));
  updater.discardPendingDownloads();
  assert.deepEqual(events, ['SIGKILL', 'cleanup']);
  child.emit('close', 0);
  await pending;

  const stalled = assert.rejects(extract(), /время распаковки/);
  await new Promise(resolve => setImmediate(resolve));
  child.emit('close', null, 'SIGKILL');
  await stalled;
  const retry = extract();
  await new Promise(resolve => setImmediate(resolve));
  child.emit('close', 0);
  const bundle = await retry;
  assert.equal(bundle, path.join('/tmp/staging', 'app', 'Sozvon.app'));
  updater.discardPendingDownloads();
  assert.deepEqual(events, ['SIGKILL', 'cleanup', 'cleanup']);
  updater.discard(bundle);
  assert.equal(events.length, 4);
});

test('обычная установка ждёт подтверждения проверки до закрытия клиента', () => {
  for (const result of ['verified', 'empty', 'incomplete', 'failed', 'pipe error']) {
    const child = authorizationChild();
    const events = [];
    child.unref = () => events.push('detach');
    const { updater, newApp, prepared } = preparedUpdater({
      accessSync() {}, mkdirSync() {}, writeFileSync() {},
      lstatSync() { return { isDirectory: () => true }; },
      readFileSync() { return '<key>CFBundleShortVersionString</key><string>4.0.0</string>'; },
      rmSync() { events.push('cleanup'); },
    }, (command, args, options) => {
      assert.equal(command, '/bin/sh');
      assert.equal(options.stdio[1], 'pipe');
      return child;
    });
    const request = updater.apply({
      newApp, app: '/Applications/Sozvon.app',
      onQuit: () => events.push('quit'), onError: () => events.push('error')
    });
    assert.ok(request.pendingLaunch);
    updater.discard(newApp);
    assert.ok(prepared.has(newApp));
    assert.equal(updater.apply({ newApp, app: '/Applications/Sozvon.app' }).ok, false);
    child.emit('spawn');
    if (result !== 'empty') child.stdout.emit('data', 'SOZVON_SWAP_');
    assert.deepEqual(events, []);
    if (result === 'failed') child.emit('error', Error('spawn failed'));
    if (result === 'pipe error') child.stdout.emit('error', Error('pipe closed'));
    if (result === 'verified') child.stdout.emit('data', 'READY\n');
    child.stdout.emit('end');
    assert.deepEqual(events, result === 'verified' ? ['detach', 'quit'] : ['cleanup', 'error']);
    child.emit('close', 1);
    assert.equal(events.length, 2);
    assert.equal(prepared.size, 0);
  }
});

test('зависшая подготовка без запроса прав не закрывает клиент даже при запоздалом подтверждении', () => {
  const child = authorizationChild();
  const events = [];
  let expire;
  const deadlines = new Set();
  child.kill = signal => events.push(signal);
  const { updater, newApp, prepared } = preparedUpdater({
    accessSync() {}, mkdirSync() {}, writeFileSync() {},
    lstatSync() { return { isDirectory: () => true }; },
    readFileSync() { return '<key>CFBundleShortVersionString</key><string>4.0.0</string>'; },
    rmSync() { events.push('cleanup'); },
  }, () => child, {
    setTimeout(callback, ms) {
      if (ms === 120_000) expire = callback;
      else assert.equal(ms, 5000);
      deadlines.add(ms);
      return ms;
    },
    clearTimeout(id) { deadlines.delete(id); },
  });
  const result = updater.apply({
    newApp, app: '/Applications/Sozvon.app',
    onQuit: () => events.push('quit'), onError: () => events.push('error')
  });
  assert.ok(result.pendingLaunch);
  expire();
  assert.deepEqual([...deadlines], [5000]);
  child.stdout.emit('data', 'SOZVON_SWAP_READY\n');
  child.stdout.emit('end');
  child.emit('close', 0);
  assert.deepEqual(events, ['SIGTERM', 'cleanup', 'error']);
  assert.equal(deadlines.size, 0);
  assert.equal(prepared.size, 0);
});

test('после отмены установка повторяется только с доступным архивом', () => {
  for (const action of ['retry', 'exit', 'missing', 'short', 'symlink', 'missing bundle', 'wrong version']) {
    const newApp = '/tmp/prepared/Sozvon.app';
    const app = '/Applications/Sozvon.app';
    const removed = [];
    const requests = [];
    let change;
    const files = {
      accessSync() {
        if (change !== 'missing bundle' && change !== 'wrong version') throw Object.assign(Error('protected'), { code: 'EACCES' });
      },
      mkdirSync() {}, writeFileSync() {},
      lstatSync(file) {
        if (file === newApp) return { isDirectory: () => change !== 'missing bundle' };
        if (change === 'missing') throw Object.assign(Error('missing'), { code: 'ENOENT' });
        return { isFile: () => change !== 'symlink', size: change === 'short' ? 100 : 1234 };
      },
      readFileSync() { return '<key>CFBundleShortVersionString</key><string>3.9.5</string>'; },
      rmSync(dir) { removed.push(dir); }
    };
    const { updater, prepared } = preparedUpdater(files, (command, args) => {
      assert.equal(command, '/usr/bin/osascript');
      const child = authorizationChild();
      requests.push({ child, args });
      return child;
    });
    let exits = 0;
    let cancelled = 0;
    const options = { app, newApp, onQuit() { exits++; }, onAuthorizationDenied() { cancelled++; } };
    assert.ok(updater.apply(options).pendingAuthorization);
    updater.discard(newApp);
    assert.equal(updater.apply(options).ok, false);
    assert.equal(requests.length, 1);
    requests[0].child.stdout.emit('data', 'cancelled\n');
    requests[0].child.emit('close', 0);
    assert.equal(exits, 0);
    assert.equal(cancelled, 1);
    assert.deepEqual(removed, []);
    change = action;
    if (action === 'retry') {
      assert.ok(updater.apply(options).pendingAuthorization);
      // Only the launch identifier may change between authorization attempts.
      const scripts = requests.map(({ args }) => Buffer.from(args[1].match(/printf %s ([A-Za-z0-9+/=]+)/)[1], 'base64').toString());
      const id = /^LAUNCH_ID=[a-f0-9]{32}$/m;
      for (const script of scripts) assert.match(script, id);
      assert.notEqual(scripts[0].match(id)[0], scripts[1].match(id)[0]);
      assert.equal(scripts[0].replace(id, ''), scripts[1].replace(id, ''));
      requests[1].child.stdout.emit('data', 'ready\n');
      requests[1].child.emit('close', 0);
      assert.equal(exits, 1);
    } else if (action !== 'exit') {
      assert.equal(updater.apply(options).ok, false, action);
      assert.equal(requests.length, 1);
      assert.equal(exits, 0);
    }
    updater.discard(newApp);
    assert.deepEqual(removed, action === 'retry' ? [] : ['/tmp/prepared']);
    assert.equal(prepared.size, 0);
  }
});

test('приложение закрывается только после успешной авторизации и запуска фонового обновлятора', () => {
  const child = authorizationChild();
  let authorized = 0;
  let errors = 0;
  mac.launchPrivilegedSwap('signed updater payload', {
    spawnProcess: () => child,
    onAuthorized: () => authorized++,
    onError: () => errors++,
  });
  child.emit('exit', 0);
  assert.equal(authorized, 0);
  child.stdout.emit('data', 'rea');
  child.stdout.emit('data', 'dy\n');
  child.emit('close', 0);
  child.emit('error', new Error('late duplicate event'));
  assert.equal(authorized, 1);
  assert.equal(errors, 0);
});

test('обрыв связи с osascript не закрывает работающую копию macOS', () => {
  const child = authorizationChild();
  const events = [];
  mac.launchPrivilegedSwap('test', {
    spawnProcess: () => child,
    onAuthorized: () => events.push('quit'),
    onError: () => events.push('error'),
  });
  child.stdout.emit('data', 'ready');
  child.stdout.emit('error', new Error('pipe closed'));
  child.emit('close', 0);
  assert.deepEqual(events, ['error']);
});

test('ошибка запуска системного запроса обрабатывается ровно один раз', () => {
  const child = authorizationChild();
  let errors = 0;
  mac.launchPrivilegedSwap('signed updater payload', {
    spawnProcess: () => child,
    onError: () => errors++,
  });
  child.emit('error', new Error('osascript unavailable'));
  child.emit('close', 1);
  assert.equal(errors, 1);
});

test('macOS keeps the app open on missing acknowledgement or preparation error', () => {
  for (const [response, code] of [['', 0], ['failed', 0], ['ready', 1], ['cancelled', 1], ['not ready', 0]]) {
    const child = authorizationChild();
    const events = [];
    mac.launchPrivilegedSwap('test', {
      spawnProcess: () => child,
      onAuthorized: () => events.push('quit'),
      onDenied: () => events.push('retry'),
      onError: () => events.push('error'),
    });
    child.stdout.emit('data', response);
    child.emit('close', code);
    assert.deepEqual(events, ['error']);
  }
});

test('macOS checks only other processes from the same application before asking for privileges', async () => {
  const app = path.resolve("User's Apps", 'Sozvon.app');
  const exe = path.join(app, 'Contents', 'MacOS', 'Sozvon');
  const run = (output, error) => mac.checkOtherProfiles(app, (command, args, options, done) => {
    assert.equal(command, '/bin/ps');
    assert.deepEqual(args, ['-axww', '-o', 'pid=,comm=']);
    assert.ok(options.timeout > 0);
    done(error, output);
  });
  const own = '  ' + process.pid + '    ' + exe + '\n';
  const other = process.pid + 1;
  assert.equal(await run(own + other + '  /Other.app/Contents/MacOS/Sozvon\n' + other + '  ' + exe + ' Helper'), '');
  assert.match(await run(own + other + '  ' + exe + '\n'), /другом профиле/);
  assert.match(await run(own, Error('timeout')), /Не удалось проверить/);
  assert.match(await run(''), /Не удалось проверить/);
});

test('macOS relaunch keeps the selected profile and checks its own window log', () => {
  for (const generate of [mac.swapScript, mac.privilegedSwapScript]) {
    const options = { pid: 123, appDir: 'App.app', newApp: 'New.app', version: '4.0.0', archive: 'new.zip', log: 'swap.log' };
    const custom = generate({ ...options, profileArg: '--profile=work_2' });
    assert.match(custom, /^PROFILE='--profile=work_2'$/m);
    assert.ok(custom.includes(path.join('Sozvon-work_2', 'update.log')));
    assert.ok(custom.includes('set -- "$@" "$PROFILE"'));
    const regular = generate({ ...options, profileArg: '--profile=../other' });
    assert.match(regular, /^PROFILE=''$/m);
    assert.ok(regular.includes(path.join('Sozvon', 'update.log')));
    assert.ok(!regular.includes('../other'));
    assert.ok(generate({ ...options, version: '4.0.0-beta.1' }).includes(path.join('Sozvon Beta', 'update.log')));
  }
});

test('macOS installers use a private rollback directory and reject ambiguous bundles', () => {
  const script = mac.privilegedSwapScript({
    pid: 123, appDir: '/Applications/Sozvon.app', archive: '/tmp/test.zip', size: 12, sha512: 'test', version: '4.0.0'
  });
  assert.doesNotMatch(script, /-quit|\$APP\.old/);
  assert.match(script, /\[ "\$#" -eq 1 \]/);
  assert.match(script, /mktemp -d .*\.sozvon-restore/);
  assert.match(script, /sudo -u "#\$CONSOLE_UID" \/usr\/bin\/open/);
});

for (const outcome of ['success', 'rollback probe', 'transient ps failure', 'restart during check', 'unknown launch state', 'no window', 'stale window', 'other process', 'other version', 'open rejected but running', 'slow window', 'closed after window', 'invalid signature', 'open rejected', 'no process', 'early exit', 'wrong bundle', 'old process alive', 'second profile', 'reopened by user', 'process check unavailable', 'lost staged app', 'interrupted move', 'invalid after move', 'no backup space', 'partial copy', 'invalid staged copy', 'interrupted preparation']) {
  test(`macOS file swap — ${outcome}`, (t) => {
    const unknown = ['unknown launch state', 'open rejected but running', 'no window', 'stale window', 'other process', 'other version'].includes(outcome);
    const failLaunch = !['success', 'slow window', 'transient ps failure', 'restart during check'].includes(outcome);
    const { spawnSync } = require('node:child_process');
    const shell = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/sh';
    if (!fs.existsSync(shell)) return t.skip('POSIX shell unavailable');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-swap-test-'));
    t.after(() => fs.rmSync(root, { force: true, recursive: true }));
    const app = "Sozvon's Test.app";
    for (const [dir, label] of [[app, 'previous'], [app + '.old', 'unrelated'], ['stage/update.app', 'new']]) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.writeFileSync(path.join(root, dir, 'version'), label);
    }
    const probe = outcome === 'rollback probe';
    const generate = probe ? require('../scripts/mac-rollback-probe') : mac.swapScript;
    const options = {
      profileArg: probe ? '--profile=qa-7' : undefined,
      pid: 2147483647, version: '4.0.0', readyLog: "User's update.log", appDir: app, newApp: 'stage/update.app', log: 'swap.log', workDir: 'stage'
    };
    const script = generate(options);
    // Model only the macOS-specific system calls. Execute the real swap and rollback in the fixture.
    const launchId = script.match(/^LAUNCH_ID=([a-f0-9]{32})$/m)?.[1];
    assert.ok(launchId);
    if (!['no window', 'open rejected but running'].includes(outcome)) {
      const file = path.join(root, outcome === 'slow window' ? 'delayed' : "User's update.log");
      const id = outcome === 'stale window' ? 'f'.repeat(32) : launchId;
      const version = outcome === 'other version' ? '3.9.5' : '4.0.0';
      assert.ok(require('../main-log').writeStartupReady(file, version, ['--sozvon-update-launch=' + id]));
      const pid = outcome === 'other process' ? 100 : outcome === 'restart during check' ? 615 : 543;
      const line = fs.readFileSync(file, 'utf8').replace('"pid":' + process.pid + ',', '"pid":' + pid + ',');
      fs.writeFileSync(file, line);
    }
    const processList = {
      'open rejected but running': 'echo "   543  $EXECUTABLE"',
      'no window': 'echo "   543  $EXECUTABLE"',
      'other process': 'echo "   543  $EXECUTABLE"',
      'other version': 'echo "   543  $EXECUTABLE"',
      'stale window': 'echo "   543  $EXECUTABLE"',
      'slow window': 'if [ -f first ]; then [ ! -f delayed ] || mv delayed "$READY_LOG"; else touch first; fi; echo "   543  $EXECUTABLE"',
      'closed after window': '[ -f first ] || { touch first; echo "   543  $EXECUTABLE"; }',
      success: 'echo "   543  $EXECUTABLE"',
      'transient ps failure': 'if [ ! -f first ]; then touch first; exit 1; fi; echo "   543  $EXECUTABLE"',
      'restart during check': 'if [ ! -f first ]; then touch first; echo "   543  $EXECUTABLE"; else echo "   615  $EXECUTABLE"; fi',
      'unknown launch state': 'if [ -f first ]; then exit 1; fi; touch first; echo "   543  $EXECUTABLE"',
      'reopened by user': 'echo "   612  $EXECUTABLE"',
      'process check unavailable': 'exit 1',
      'open rejected': ':',
      'no process': ':',
      'early exit': '[ -f first ] || { touch first; echo "   543  $EXECUTABLE"; }',
      'wrong bundle': 'echo "   543  /Other.app/Contents/MacOS/Sozvon"'
    };
    const invalid = outcome === 'invalid signature';
    const preflightFailed = invalid || ['no backup space', 'partial copy', 'invalid staged copy', 'interrupted preparation', 'second profile'].includes(outcome);
    const lost = outcome === 'lost staged app';
    const stopped = outcome === 'interrupted move';
    const postMove = outcome === 'invalid after move';
    const oldAlive = outcome === 'old process alive';
    const interrupted = outcome === 'reopened by user' || outcome === 'process check unavailable';
    const afterExit = interrupted ? processList[outcome] : 'if [ -e launches ]; then ' + (processList[outcome] || ':') + '; fi';
    const beforeExit = 'echo "  $PID    $EXECUTABLE"' + (outcome === 'second profile' ? '; echo "  612  $EXECUTABLE"' : '');
    const processes = 'if [ "$#" -gt 0 ]; then ' + beforeExit + '; else ' + afterExit + '; fi';
    const verify = outcome === 'invalid staged copy' ? '[ "$1" != "$BACKUP/incoming.app" ]' : postMove ? '[ "$1" != "$APP" ]' : 'return ' + (invalid ? 1 : 0);
    const fixture = (script, processes) => script.replace(/verify_release_signature\(\) \{[\s\S]*?\n\}/, `verify_release_signature() { ${verify}; }`)
      .replace('BACKUP=$(/usr/bin/mktemp', outcome === 'no backup space' ? 'BACKUP=$(false ' : 'BACKUP=$(/usr/bin/mktemp')
      .replace('/bin/mv "$NEW" "$BACKUP/incoming.app"', outcome === 'partial copy'
        ? '(mkdir "$BACKUP/incoming.app"; touch "$BACKUP/incoming.app/partial"; exit 1)'
        : '/bin/mv "$NEW" "$BACKUP/incoming.app"')
      .replace('NEW="$BACKUP/incoming.app"', line => outcome === 'interrupted preparation' ? line + '\nkill -TERM "$$"' : line)
      .replace('/bin/kill -0 "$PID"', oldAlive ? 'true' : 'false')
      .replace('/bin/mv "$NEW" "$APP"', (move) => {
        if (stopped) return 'kill -TERM "$$"\n' + move;
        if (lost) return 'mv "$NEW" "$WORK/missing.app"\n' + move;
        return move;
      })
      .replace(/  if \[ "\$\(\/usr\/bin\/id -u\)" = 0 \]; then\n    \/bin\/launchctl[\s\S]*?\n\}/, '  cat "$APP/version" >> launches; echo "$*" >> args; ' +
        (outcome.startsWith('open rejected') ? 'grep -q previous "$APP/version";' : 'return 0;') + ' }')
      .replace('/bin/ps -axww -o pid=,comm=', () => ' ' + processes + ' ')
      .replaceAll('/bin/sleep', ':')
      .replace('[ "$count" -lt 80 ]', '[ "$count" -lt 6 ]')
      .replaceAll('/usr/bin/grep', 'grep')
      .replaceAll('/usr/bin/id -u', 'echo 501')
      .replaceAll('/usr/bin/awk', 'awk')
      .replaceAll('/usr/bin/mktemp', 'mktemp');
    const runSwap = input => spawnSync(shell, ['-s'], { cwd: root, input, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const result = runSwap(fixture(script, processes));
    const log = fs.readFileSync(path.join(root, 'swap.log'), 'utf8');
    if (unknown) {
      assert.notEqual(result.status, 0, log);
      assert.equal(fs.readFileSync(path.join(root, 'launches'), 'utf8'), 'new');
      assert.equal(fs.readFileSync(path.join(root, app, 'version'), 'utf8'), 'new');
      const backup = fs.readdirSync(root).find(name => name.startsWith('.sozvon-restore.'));
      assert.ok(backup, log);
      assert.equal(fs.readFileSync(path.join(root, backup, 'previous.app', 'version'), 'utf8'), 'previous');
      assert.equal(fs.existsSync(path.join(root, 'stage')), false);
      assert.doesNotMatch(log, /новая версия запущена/);
      return;
    }
    if (stopped) assert.notEqual(result.status, 0, log);
    else assert.equal(result.status, failLaunch ? 1 : 0, log);
    assert.equal(fs.readFileSync(path.join(root, app, 'version'), 'utf8'), failLaunch ? 'previous' : 'new');
    assert.equal(fs.readFileSync(path.join(root, app + '.old', 'version'), 'utf8'), 'unrelated');
    assert.equal(result.stdout, preflightFailed ? '' : 'SOZVON_SWAP_READY\n');
    if (preflightFailed || oldAlive || interrupted) {
      assert.ok(!fs.readdirSync(root).some(name => name.startsWith('.sozvon-restore')));
      assert.equal(fs.existsSync(path.join(root, 'launches')), false);
      assert.equal(fs.existsSync(path.join(root, 'stage')), false);
      return;
    }
    assert.equal(fs.readFileSync(path.join(root, 'launches'), 'utf8'), postMove || lost || stopped || probe ? 'previous' : failLaunch ? 'newprevious' : 'new');
    const args = fs.readFileSync(path.join(root, 'args'), 'utf8').trim().split('\n');
    if (failLaunch) assert.equal(args.pop(), '--args --sozvon-update-recovered' + (probe ? ' --profile=qa-7' : ''));
    if (probe) {
      assert.deepEqual(args, []);
      assert.ok(!fs.existsSync(path.join(root, 'stage')));
      // Retain the rollback launch arguments and the prior startup record.
      // Only a new launch in the same profile can complete the retry.
      fs.mkdirSync(path.join(root, options.newApp), { recursive: true });
      fs.writeFileSync(path.join(root, options.newApp, 'version'), 'retry');
      const retry = mac.swapScript(options);
      const next = retry.match(/^LAUNCH_ID=([a-f0-9]{32})$/m)?.[1];
      assert.ok(next && next !== launchId);
      const ready = path.join(root, options.readyLog);
      const previous = fs.readFileSync(ready, 'utf8');
      fs.appendFileSync(ready, previous.replace(launchId, next).replace('"pid":543,', '"pid":615,'));
      const retried = runSwap(fixture(retry, 'if grep -q ' + next + ' args; then echo "   615  $EXECUTABLE"; fi'));
      assert.equal(retried.status, 0, fs.readFileSync(path.join(root, 'swap.log'), 'utf8'));
      assert.equal(fs.readFileSync(path.join(root, 'launches'), 'utf8'), 'previousretry');
      assert.equal(fs.readFileSync(path.join(root, app, 'version'), 'utf8'), 'retry');
      assert.deepEqual(fs.readFileSync(path.join(root, 'args'), 'utf8').trim().split('\n'), [
        '--args --sozvon-update-recovered --profile=qa-7',
        '--args --sozvon-update-launch=' + next + ' --profile=qa-7'
      ]);
    }
    if (!(postMove || lost || stopped || probe)) assert.deepEqual(args, ['--args --sozvon-update-launch=' + launchId]);
    assert.equal(fs.existsSync(path.join(root, 'stage')), false);
    assert.ok(!fs.readdirSync(root).some((name) => name.startsWith('.sozvon-restore')));
  });
}

for (const outcome of ['wrong size', 'wrong digest', 'wrong version', 'two apps', 'invalid signature', 'destination full', 'second profile', 'success', 'failed launch']) {
  test(`macOS protected staging — ${outcome}`, t => {
    const { spawnSync } = require('node:child_process');
    const shell = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/sh';
    if (!fs.existsSync(shell)) return t.skip('POSIX shell unavailable');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-protected-'));
    t.after(() => fs.rmSync(root, { force: true, recursive: true }));
    fs.mkdirSync(path.join(root, 'Installed.app'));
    fs.writeFileSync(path.join(root, 'Installed.app', 'version'), 'old');
    const bytes = Buffer.from('local test archive');
    fs.writeFileSync(path.join(root, 'update.zip'), bytes);
    const script = mac.privilegedSwapScript({
      pid: 123, appDir: 'Installed.app', archive: 'update.zip', version: '4.0.0', readyLog: 'update.log',
      size: outcome === 'wrong size' ? 1 : bytes.length,
      sha512: outcome === 'wrong digest' ? 'invalid' : crypto.createHash('sha512').update(bytes).digest('base64')
    });
    const launchId = script.match(/^LAUNCH_ID=([a-f0-9]{32})$/m)[1];
    assert.ok(require('../main-log').writeStartupReady(path.join(root, 'update.log'), '4.0.0', ['--sozvon-update-launch=' + launchId]));
    // Model macOS tools and join the background helper before inspecting our
    // private fixture. No privilege elevation or calls to installed apps.
    const fixture = script
      .replace('/usr/bin/stat -f %u /dev/console', 'echo 501')
      .replace('/usr/bin/mktemp -d /private/tmp/sozvon-update.XXXXXX', 'mktemp -d ./stage.XXXXXX')
      .replace('/bin/mv "$NEW" "$BACKUP/incoming.app"', outcome === 'destination full'
        ? '(mkdir "$BACKUP/incoming.app"; touch "$BACKUP/incoming.app/partial"; exit 1)'
        : '/bin/mv "$NEW" "$BACKUP/incoming.app"')
      .replace('/usr/bin/stat -f %z "$STAGE/archive.zip"', 'wc -c < "$STAGE/archive.zip" | tr -d " "')
      .replace('/usr/bin/openssl', 'openssl')
      .replace('/usr/bin/base64', 'base64')
      .replace('/usr/bin/tr', 'tr')
      .replace(/^\/usr\/bin\/ditto .*$/m, 'mkdir "$STAGE/unpacked/New.app"; echo new > "$STAGE/unpacked/New.app/version"' +
        (outcome === 'two apps' ? '; mkdir "$STAGE/unpacked/Other.app"' : ''))
      .replace(/^ACTUAL_VERSION=.*$/m, outcome === 'wrong version' ? 'ACTUAL_VERSION=3.9.5' : 'ACTUAL_VERSION=4.0.0')
      .replace(/verify_release_signature\(\) \{[\s\S]*?\n\}/, 'verify_release_signature() { return ' + (outcome === 'invalid signature' ? 1 : 0) + '; }')
      .replace('/bin/kill -0 "$PID"', 'false')
      .replace(/app_pid\(\) \{[\s\S]*?\n\}/, outcome === 'second profile'
        ? 'app_pid() { echo 612; }'
        : outcome === 'failed launch'
        ? 'app_pid() { return 0; }'
        : 'app_pid() { if [ -e launches ]; then echo ' + process.pid + '; fi; }')
      .replaceAll('/usr/bin/id -u', 'echo 501')
      .replaceAll('/usr/bin/grep', 'grep')
      .replaceAll('/bin/sleep', ':')
      .replace('[ "$count" -lt 80 ]', '[ "$count" -lt 5 ]')
      .replace(/launch_app\(\) \{[\s\S]*?\n\}/, 'launch_app() { cat "$APP/version" >> launches; return 0; }')
      .replaceAll('/usr/bin/mktemp', 'mktemp')
      .replace('echo SOZVON_SWAP_READY', 'echo SOZVON_SWAP_READY\nwait "$!"');
    assert.doesNotMatch(fixture, /\/private\/tmp|\/usr\/bin\/open\b|\/dev\/console/);
    const result = spawnSync(shell, ['-s'], { cwd: root, input: fixture, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.ifError(result.error);
    const rejection = {
      'second profile': /открыт другой экземпляр/,
      'wrong size': /размер архива не совпадает/,
      'wrong digest': /контрольная сумма архива не совпадает/,
      'wrong version': /версия приложения не совпадает/,
      'two apps': /ожидалось одно приложение/,
      'invalid signature': /не удалось проверить скачанное приложение/
    }[outcome];
    if (rejection) assert.match(result.stdout, rejection);
    const handedOff = outcome === 'success' || outcome === 'failed launch';
    assert.equal(result.status, outcome === 'success' ? 0 : 1, result.stdout + result.stderr);
    assert.equal(result.stdout.includes('SOZVON_SWAP_READY'), handedOff, result.stdout);
    const launches = path.join(root, 'launches');
    if (handedOff) assert.equal(fs.readFileSync(launches, 'utf8').trim(), outcome === 'success' ? 'new' : 'new\nold');
    else assert.equal(fs.existsSync(launches), false);
    assert.equal(fs.readFileSync(path.join(root, 'Installed.app', 'version'), 'utf8').trim(), outcome === 'success' ? 'new' : 'old');
    assert.deepEqual(fs.readdirSync(root).filter(name => /^stage\.|^\.sozvon-restore\./.test(name)), []);
  });
}

test('macOS E2E child verifies the prepared bundle and returns the actual log path', async () => {
  const run = require('../scripts/mac-update-driver');
  const updater = {
    prepare: async ({ version, base }) => {
      assert.equal(version, '4.0.0');
      assert.equal(base, 'http://127.0.0.1:8080');
      return '/tmp/new.app';
    },
    bundleVersion: () => '4.0.0',
    apply: ({ app, newApp, profileArg, onQuit }) => {
      assert.equal(profileArg, '--profile=qa-7');
      assert.equal(app, '/tmp/previous.app');
      assert.equal(newApp, '/tmp/new.app');
      setImmediate(onQuit);
      return { ok: true, log: '/tmp/test.log' };
    }
  };
  const args = ['4.0.0', 'http://127.0.0.1:8080', '/tmp/previous.app', '', '--profile=qa-7'];
  assert.equal(await run(updater, args), '/tmp/test.log');
  // 3.9.2 did not export bundleVersion and requested quit before returning the log path.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-mac-driver-'));
  const legacy = {
    prepare: () => path.join(root, 'Sozvon.app'),
    apply: ({ onQuit }) => {
      onQuit();
      return { ok: true, log: '/tmp/legacy.log' };
    }
  };
  try {
    const contents = path.join(root, 'Sozvon.app', 'Contents');
    fs.mkdirSync(contents, { recursive: true });
    fs.writeFileSync(path.join(contents, 'Info.plist'), '<key>CFBundleShortVersionString</key><string>4.0.0</string>');
    assert.equal(await run(legacy, args), '/tmp/legacy.log');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  updater.bundleVersion = () => '3.9.5';
  await assert.rejects(run(updater, args), /version mismatch/);
});

test('read-only Mac report identifies a legacy copy without exposing its path or files', t => {
  const { spawnSync } = require('node:child_process');
  const shell = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/sh';
  if (!fs.existsSync(shell)) return t.skip('POSIX shell unavailable');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-mac-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = "Private User's Mac/Sozvon.app";
  const resources = path.join(root, app, 'Contents', 'Resources');
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(resources, 'app.asar'), 'private bytes');
  const script = fs.readFileSync(path.join(__dirname, '../scripts/diagnose-mac-update.sh'), 'utf8')
    .replace('/usr/bin/uname -s', 'echo Darwin')
    .replace('/usr/sbin/sysctl -n hw.optional.arm64', 'echo 1')
    .replace('/usr/bin/file -b "$exe"', 'echo x86_64')
    .replace('/usr/bin/codesign', 'false')
    .replace(/read_key\(\) \{[\s\S]*?\n\}/, 'read_key() { if [ "$1" = CFBundleIdentifier ]; then echo ru.ilyadasler.sozvon; else echo 3.9.0; fi; }');
  const result = spawnSync(shell, ['-s', '--', app], { cwd: root, input: script, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /3\.9\.0[\s\S]*Developer ID/);
  assert.match(result.stdout, /Apple Silicon[\s\S]*x86_64/);
  assert.match(result.stdout, /app-update\.yml — отсутствует/);
  assert.doesNotMatch(result.stdout, /Private User|private bytes/);
  assert.deepEqual(fs.readdirSync(resources), ['app.asar']);
});

test('a read-only image is not mistaken for an install that can request admin access', () => {
  const bundle = path.join('Applications', 'Sozvon.app', 'Contents', 'MacOS', 'Sozvon');
  const fail = code => () => { throw Object.assign(new Error(code), { code }); };
  assert.equal(mac.readOnlyInstall('/private/var/folders/abc/AppTranslocation/UUID/d/Sozvon.app/Contents/MacOS/Sozvon'), true);
  assert.equal(mac.readOnlyInstall(bundle, fail('EROFS')), true);
  assert.equal(mac.readOnlyInstall(bundle, fail('EACCES')), false);
  assert.equal(mac.readOnlyInstall(bundle, fail('EPERM')), false);
  assert.equal(mac.readOnlyInstall(path.join('Volumes', 'External', bundle), () => {}), false);
});

test('mac feed binds ZIP and DMG files for both architectures before sign-off', async (t) => {
  const check = require('../scripts/check-mac-feed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = ['x64.zip', 'arm64.zip', 'x64.dmg', 'arm64.dmg'].map(suffix => {
    const url = 'Sozvon-4.0.0-' + suffix;
    fs.writeFileSync(path.join(dir, url), suffix);
    const digest = crypto.createHash('sha512').update(suffix).digest('base64');
    return `  - url: ${url}\n    size: ${suffix.length}\n    sha512: ${digest}`;
  });
  const feed = path.join(dir, 'latest-mac.yml');
  const firstHash = crypto.createHash('sha512').update('x64.zip').digest('base64');
  const notes = require('../scripts/prepare-release-notes').releaseNotes('4.0.0');
  const write = (list, description = notes) => fs.writeFileSync(feed, 'version: 4.0.0\nfiles:\n' + list.join('\n') +
    '\npath: Sozvon-4.0.0-x64.zip\nsha512: ' + firstHash + '\n' +
    (description === null ? '' : 'releaseNotes: ' + JSON.stringify(description) + '\n'));
  for (const description of [null, '', 'Исправления и улучшения.', notes.slice(0, 60)]) {
    write(files, description);
    await assert.rejects(check(dir, '4.0.0'), /Описание обновления/);
  }
  write(files);
  await check(dir, '4.0.0');
  await assert.rejects(check(dir, '4.0.1'), /версии/);
  write(files.slice(0, -1));
  await assert.rejects(check(dir, '4.0.0'), /arm64.dmg/);
  write([...files, files[0]]);
  await assert.rejects(check(dir, '4.0.0'), /x64.zip/);
  write([...files, files[0].replace('x64.zip', 'older.zip')]);
  await assert.rejects(check(dir, '4.0.0'), /посторонние/);
  write(files);
  fs.appendFileSync(feed, 'version: 4.0.0\n');
  await assert.rejects(check(dir, '4.0.0'), /duplicated mapping key/);
  write(files);
  fs.writeFileSync(path.join(dir, 'Sozvon-4.0.0-x64.zip'), 'xxx.zip');
  await assert.rejects(check(dir, '4.0.0'), /SHA-512/);
});
