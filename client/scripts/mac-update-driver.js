// The swap waits for this process to exit before replacing the bundle.
async function applyUpdate(mac, [version, base, app, , profileArg]) {
  const newApp = await mac.prepare({ version, base, onProgress() {} });
  // Only the loopback download needs test mode. Older releases also
  // selected different bundle verification rules if this flag stayed set.
  if (require.main === module) delete process.env.SOZVON_UPDATE_TEST;
  const readVersion = mac.bundleVersion || require('../mac-update').bundleVersion;
  const actual = readVersion(newApp);
  if (actual !== version) throw new Error('prepared version mismatch: ' + actual);
  return new Promise((resolve, reject) => {
    const result = mac.apply({
      newApp,
      app,
      profileArg,
      // Older updaters call onQuit synchronously, before returning the log path.
      onQuit: () => queueMicrotask(() => resolve(result.log)),
      onError: (message) => reject(new Error(message)),
    });
    if (!result.ok) reject(new Error(result.reason || 'apply rejected'));
  });
}

// Test only. Keep the actual AppleScript error handler, but never display
// an authorization prompt or request elevated privileges on a runner.
function stagingAppleScript(apple, cancel) {
  const request = /^  set outcome to do shell script (".*") with administrator privileges$/m;
  if (!request.test(apple)) throw Error('Unexpected authorization request');
  const fixture = apple.replace(request, cancel ? '  error number -128' : '  set outcome to do shell script $1');
  if (fixture.includes('administrator privileges') || (cancel && fixture.includes('do shell script'))) {
    throw Error('Unsafe macOS test fixture');
  }
  return fixture;
}

// Exercise the protected-folder preparation and handoff without asking for
// privileges in CI. Everything runs as the runner inside the disposable app.
async function exerciseStaging([version, , app, , zip, manifest, log, profileArg]) {
  const mac = require('../mac-update');
  const fs = require('node:fs');
  const { spawn } = require('node:child_process');
  const assert = require('node:assert/strict');
  assert.ok(process.getuid() > 0);
  const file = mac.manifestEntry(fs.readFileSync(manifest, 'utf8'), mac.assetName(version), version);
  const launch = (sha512, cancel = false) => new Promise((resolve) => {
    const script = mac.privilegedSwapScript({
      pid: process.pid, appDir: app, archive: zip, size: file.size, sha512, version, profileArg
    });
    const output = "'" + log.replaceAll("'", "'\\''") + "'";
    const fixture = script.replace(') </dev/null >/dev/null 2>&1 &', ') </dev/null >' + output + ' 2>&1 &');
    assert.notEqual(fixture, script);
    mac.launchPrivilegedSwap(fixture, {
      spawnProcess: (command, args, options) => {
        assert.equal(command, '/usr/bin/osascript');
        return spawn(command, ['-e', stagingAppleScript(args[1], cancel)], options);
      },
      onAuthorized: () => resolve('ready'),
      onDenied: () => resolve('cancelled'),
      onError: () => resolve('failed'),
    });
  });
  const oldVersion = mac.bundleVersion(app);
  assert.equal(await launch('invalid'), 'failed');
  assert.equal(mac.bundleVersion(app), oldVersion);
  assert.equal(fs.existsSync(log), false);
  const archive = fs.statSync(zip, { bigint: true });
  assert.equal(await launch(file.sha512, true), 'cancelled');
  assert.equal(mac.bundleVersion(app), oldVersion);
  assert.equal(fs.existsSync(log), false);
  assert.equal(fs.statSync(zip, { bigint: true }).ino, archive.ino);
  assert.equal(await launch(file.sha512), 'ready');
  assert.equal(mac.bundleVersion(app), oldVersion);
  return log;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const run = args[3] === '--test-staging' ? exerciseStaging(args) : applyUpdate(require(args[3] || '../mac-update'), args);
  run.then(
    (log) => console.log('SWAP_LOG=' + log + '\nAPPLY_ACCEPTED'),
    (error) => { console.error(error); process.exitCode = 1; }
  );
}

module.exports = applyUpdate;
module.exports.stagingAppleScript = stagingAppleScript;
