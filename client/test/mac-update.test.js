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

test('macOS updater E2E uses the same unsigned bundle format as production', () => {
  const runner = fs.readFileSync(path.join(__dirname, '../scripts/e2e-mac-update.js'), 'utf8');
  assert.doesNotMatch(runner, /codesign', \['--force', '--deep', '--sign', '-', newApp\]/);
  assert.match(runner, /намеренно остаётся неподписанным/);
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

function preparedUpdater(files, spawn) {
  const context = {
    module: {}, Buffer, process: { pid: 123 },
    require(name) {
      if (name === 'node:fs') return { ...files, constants: fs.constants };
      if (name === 'node:child_process') return { spawn };
      return require('node:module').createRequire(require.resolve('../mac-update'))(name);
    }
  };
  const source = fs.readFileSync(require.resolve('../mac-update'), 'utf8');
  const prepared = require('node:vm').runInNewContext(source + '\npreparedUpdates', context);
  const newApp = '/tmp/prepared/Sozvon.app';
  prepared.set(newApp, { dir: '/tmp/prepared', zip: '/tmp/prepared/archive.zip', sha512: 'expected', size: 1234, version: '4.0.0' });
  return { updater: context.module.exports, prepared, newApp };
}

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
    requests[0].child.stdout.emit('data', 'cancelled\n');
    requests[0].child.emit('close', 0);
    assert.equal(exits, 0);
    assert.equal(cancelled, 1);
    assert.deepEqual(removed, []);
    change = action;
    if (action === 'retry') {
      assert.ok(updater.apply(options).pendingAuthorization);
      assert.deepEqual(requests[1].args, requests[0].args);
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

test('macOS installers use a private rollback directory and reject ambiguous bundles', () => {
  const script = mac.privilegedSwapScript({
    pid: 123, appDir: '/Applications/Sozvon.app', archive: '/tmp/test.zip', size: 12, sha512: 'test', version: '4.0.0'
  });
  assert.doesNotMatch(script, /-quit|\$APP\.old/);
  assert.match(script, /\[ "\$#" -eq 1 \]/);
  assert.match(script, /mktemp -d .*\.sozvon-restore/);
  assert.match(script, /sudo -u "#\$CONSOLE_UID" \/usr\/bin\/open/);
});

for (const outcome of ['success', 'invalid signature', 'open rejected', 'no process', 'early exit', 'wrong bundle']) {
  test(`macOS file swap — ${outcome}`, (t) => {
    const failLaunch = outcome !== 'success';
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
    const script = mac.swapScript({
      pid: 2147483647, appDir: app, newApp: 'stage/update.app', log: 'swap.log', workDir: 'stage'
    });
    // Model only the macOS-specific system calls. Execute the real swap and rollback in the fixture.
    const processList = {
      success: 'echo "   543  $EXECUTABLE"',
      'open rejected': ':',
      'no process': ':',
      'early exit': '[ -f first ] || { touch first; echo "   543  $EXECUTABLE"; }',
      'wrong bundle': 'echo "   543  /Other.app/Contents/MacOS/Sozvon"'
    };
    const invalid = outcome === 'invalid signature';
    const fixture = script.replace(/verify_release_signature\(\) \{[\s\S]*?\n\}/, `verify_release_signature() { return ${invalid ? 1 : 0}; }`)
      .replace(/launch_app\(\) \{[\s\S]*?\n\}/, 'launch_app() { cat "$APP/version" >> launches; echo "$*" >> args; ' +
        (outcome === 'open rejected' ? 'grep -q previous "$APP/version";' : 'return 0;') + ' }')
      .replace('/bin/ps -axww -o pid=,comm=', () => '( ' + processList[outcome] + ' )')
      .replaceAll('/bin/sleep', ':')
      .replaceAll('/usr/bin/awk', 'awk')
      .replaceAll('/usr/bin/mktemp', 'mktemp');
    const result = spawnSync(shell, ['-s'], { cwd: root, input: fixture, encoding: 'utf8', windowsHide: true });
    const log = fs.readFileSync(path.join(root, 'swap.log'), 'utf8');
    assert.equal(result.status, failLaunch ? 1 : 0, log);
    assert.equal(fs.readFileSync(path.join(root, app, 'version'), 'utf8'), failLaunch ? 'previous' : 'new');
    assert.equal(fs.readFileSync(path.join(root, app + '.old', 'version'), 'utf8'), 'unrelated');
    assert.equal(result.stdout, invalid ? '' : 'SOZVON_SWAP_READY\n');
    if (invalid) {
      assert.equal(fs.existsSync(path.join(root, 'launches')), false);
      assert.equal(fs.existsSync(path.join(root, 'stage')), false);
      return;
    }
    assert.equal(fs.readFileSync(path.join(root, 'launches'), 'utf8'), failLaunch ? 'newprevious' : 'new');
    assert.equal(fs.readFileSync(path.join(root, 'args'), 'utf8').trim(), failLaunch ? '--args --sozvon-update-recovered' : '');
    assert.equal(fs.existsSync(path.join(root, 'stage')), false);
    assert.ok(!fs.readdirSync(root).some((name) => name.startsWith('.sozvon-restore')));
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
    apply: ({ app, newApp, onQuit }) => {
      assert.equal(app, '/tmp/previous.app');
      assert.equal(newApp, '/tmp/new.app');
      setImmediate(onQuit);
      return { ok: true, log: '/tmp/test.log' };
    }
  };
  const args = ['4.0.0', 'http://127.0.0.1:8080', '/tmp/previous.app'];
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
  const write = list => fs.writeFileSync(feed, 'version: 4.0.0\nfiles:\n' + list.join('\n') +
    '\npath: Sozvon-4.0.0-x64.zip\nsha512: ' + firstHash + '\n');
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
