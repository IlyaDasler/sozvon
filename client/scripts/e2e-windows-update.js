'use strict';

// NSIS writes uninstall keys and shortcuts even with /D. This check is only
// for the disposable Windows build VM, never a developer or self-hosted PC.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const asar = require('@electron/asar');
const { fetchSignedManifest, signedManifestUpdateInfo, isSafeReleaseVersion } = require('../update-signature');
const { comparePayload } = require('./check-nsis-payload');
const { downloadVerified, hashFileSha512Base64 } = require('../mac-update');
const pkg = require('../package.json');
const { waitForStartup } = require('./check-startup');

function isDisposableBuild(env) {
  const master = env.GITHUB_REF === 'refs/heads/master';
  const buildBranch = master || env.GITHUB_REF === 'refs/heads/stage';
  if (!/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || '')) return false;
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const push = env.GITHUB_EVENT_NAME === 'push';
  const build = env.VERIFIED_BUILD_SHA === env.GITHUB_SHA && buildBranch && (push || manual);
  const release = env.VERIFIED_RELEASE_SHA === env.GITHUB_SHA &&
    ((push && env.GITHUB_REF === 'refs/tags/v' + pkg.version) || (manual && master));
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_JOB === 'windows-installer' &&
    (build || release) &&
    env.GITHUB_REPOSITORY === 'IlyaDasler/sozvon' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.RUNNER_OS === 'Windows' && env.RUNNER_ARCH === 'X64' && !!env.RUNNER_TEMP;
}

function powershell(script, target) {
  return execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', env: { ...process.env, TEST_APP: target }, timeout: 60000,
  }).trim();
}

function installedVersion(archive) {
  // The old and new archives share a filename, but not their header offsets.
  asar.uncache(archive);
  return JSON.parse(asar.extractFile(archive, 'package.json')).version;
}

function checkInstall(dir, version) {
  const archive = path.join(dir, 'resources', 'app.asar');
  assert.equal(installedVersion(archive), version);
  assert.ok(fs.existsSync(path.join(dir, 'Uninstall Sozvon.exe')));
  const installed = powershell(`
    $ErrorActionPreference = 'Stop'
    $key = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\c80a8855-d6c4-524e-9522-b8e5985180de'
    if ($key.DisplayIcon -ne ($env:TEST_APP + ',0')) { throw 'Wrong registered executable' }
    $key.DisplayVersion
  `, path.join(dir, 'Sozvon.exe'));
  assert.equal(installed, version);
  return archive;
}

// Check the external map against the final installer, including any signing changes.
async function verifyBlockMap(file) {
  const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap');
  const { gunzipSync } = require('node:zlib');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sozvon-map-'));
  try {
    const rebuilt = path.join(dir, 'expected.blockmap');
    const info = await buildBlockMap(file, 'gzip', rebuilt);
    const read = name => gunzipSync(fs.readFileSync(name), { maxOutputLength: 16 * 1024 * 1024 });
    assert.ok(read(rebuilt).equals(read(file + '.blockmap')), 'Block map does not match the final installer');
    return info;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Use the real electron-updater staging layout and metadata, but serve only
// the candidate from this build. This helper never launches the executable.
async function stageCandidate(dist, local, fromVersion, config) {
  const { NsisUpdater } = require('electron-updater');
  const { configureWindowsUpdater } = require('../update-state');
  const text = fs.readFileSync(path.join(dist, 'latest.yml'), 'utf8');
  const info = require('js-yaml').load(text);
  assert.ok(require('../update-signature').updateInfoMatchesSignedManifest(info, text));
  require('./prepare-release-notes').verifyReleaseNotes(info, pkg.version);
  const name = `Sozvon-Setup-${pkg.version}.exe`;
  assert.equal(info.version, pkg.version);
  assert.equal(info.files.length, 1);
  const [asset] = info.files;
  assert.equal(asset.url, name);
  const current = path.join(dist, name);
  assert.equal(fs.statSync(current).size, asset.size);
  const map = await verifyBlockMap(current);
  assert.equal(map.sha512, asset.sha512);
  assert.equal(map.size, asset.size);

  const updater = new NsisUpdater(null, { version: fromVersion, baseCachePath: local, appUpdateConfigPath: config });
  updater.logger = null;
  updater.autoInstallOnAppQuit = false;
  const feed = 'https://example.invalid/updates/win';
  configureWindowsUpdater(updater, path.dirname(config), feed);
  const pending = path.join(local, 'sozvon-updater', 'pending');
  for (const dir of [path.dirname(pending), pending]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat) {
      assert.ok(stat.isDirectory(), 'Expected an ordinary cache directory');
      if (dir === pending) assert.deepEqual(fs.readdirSync(dir), [], 'Expected an empty pending cache');
    }
  }
  updater.httpExecutor = {
    async download(url, destination, options) {
      assert.equal(url.href, feed + '/' + name);
      assert.equal(options.sha512, asset.sha512);
      assert.equal(path.dirname(destination), pending);
      await fs.promises.copyFile(current, destination, fs.constants.COPYFILE_EXCL);
    },
  };
  await updater.doDownloadUpdate({
    updateInfoAndProvider: { info, provider: await updater.clientPromise },
    disableDifferentialDownload: true,
    disableWebInstaller: updater.disableWebInstaller,
    requestHeaders: {},
  });
  const staged = path.join(pending, name);
  assert.equal(updater.installerPath, staged);
  assert.equal(await hashFileSha512Base64(staged), asset.sha512);
  assert.ok(fs.existsSync(path.join(pending, 'update-info.json')));
  return { staged, sha512: asset.sha512 };
}

async function exerciseUpdate() {
  const root = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'sozvon-upgrade-'));
  const dir = path.join(root, 'Созвон тест');
  const exe = path.join(dir, 'Sozvon.exe');
  const feed = pkg.build.win.publish[0].url;
  const manifest = signedManifestUpdateInfo(await fetchSignedManifest(feed, 'latest.yml'));
  assert.ok(isSafeReleaseVersion(manifest.version));
  const name = `Sozvon-Setup-${manifest.version}.exe`;
  const asset = manifest.files.find((file) => file.url === name);
  assert.ok(asset);
  const old = path.join(root, name);
  const dist = process.env.SOZVON_PACKAGE_DIR ? path.resolve(process.env.SOZVON_PACKAGE_DIR) : path.resolve(__dirname, '../dist');
  const local = process.env.LOCALAPPDATA;
  assert.ok(local && path.isAbsolute(local));
  powershell(`
    $id = 'c80a8855-d6c4-524e-9522-b8e5985180de'
    foreach ($hive in 'HKLM:', 'HKCU:') {
      if ((Test-Path "$hive\\Software\\$id") -or
          (Test-Path "$hive\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\$id")) {
        throw 'Expected a clean Windows image'
      }
    }
    if (Get-Process Sozvon -ErrorAction SilentlyContinue) { throw 'Unexpected running client' }
  `, exe);
  await downloadVerified(`${feed}/${name}`, old, asset);
  const options = { timeout: 120000, windowsHide: true, stdio: 'ignore' };
  // /D must be the final argument and must not be quoted by child_process.
  execFileSync(old, ['/S', '/currentuser', `/D=${dir}`], { ...options, windowsVerbatimArguments: true });
  const previous = checkInstall(dir, manifest.version);
  const legacy = manifest.version === '3.9.5'
    ? require('./preserve-legacy-client').preserveLegacyClient(previous, root) : '';
  const { staged, sha512 } = await stageCandidate(dist, local, manifest.version, path.join(dir, 'resources', 'app-update.yml'));
  const notes = ['personal.txt', 'resources/notes.txt', '.sozvon-write-test'].map((f) => path.join(dir, f));
  for (const note of notes) fs.writeFileSync(note, 'keep', { flag: 'wx' });
  console.log(`NSIS: installed ${manifest.version}, updating in place to ${pkg.version}`);
  const since = Date.now();
  // Exercise the same verified handoff that the installed client uses.
  const { startWindowsInstaller } = require('../update-state');
  const { once } = require('node:events');
  const child = await startWindowsInstaller({ file: staged, digest: sha512, version: pkg.version }, pkg.version);
  try {
    const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(options.timeout) });
    assert.equal(code, 0, 'Windows update installer failed');
  } finally {
    child.unref();
  }
  const candidate = path.join(dist, 'win-unpacked');
  const checked = await comparePayload(candidate, dir, { installed: true });
  const archive = checkInstall(dir, pkg.version);
  for (const note of notes) assert.equal(fs.readFileSync(note, 'utf8'), 'keep', path.basename(note));
  const pid = powershell(`
    $ErrorActionPreference = 'Stop'
    for ($i = 0; $i -lt 40; $i++) {
      $client = Get-CimInstance Win32_Process -Filter "Name='Sozvon.exe'" |
        Where-Object { $_.ExecutablePath -eq $env:TEST_APP -and $_.CommandLine -match '--updated' -and $_.CommandLine -notmatch '--type=' } |
        Select-Object -First 1
      if ($client) {
        $p = Get-Process -Id $client.ProcessId
        if ($p.WaitForExit(6000)) { throw 'Updated process exited during startup' }
        $p.Id
        exit 0
      }
      Start-Sleep -Milliseconds 750
    }
    throw 'Updated application did not relaunch'
  `, exe);
  assert.match(pid, /^\d+$/);
  await waitForStartup({ pid: Number(pid), version: pkg.version, since });
  powershell(`
    $p = Get-Process -Id ${pid} -ErrorAction Stop
    if ($p.Path -ne $env:TEST_APP -or $p.MainWindowHandle -eq [IntPtr]::Zero -or !$p.Responding -or $p.WaitForExit(3000)) {
      throw 'Expected a responsive application window after upgrade'
    }
  `, exe);
  const info = path.join(path.dirname(staged), 'update-info.json');
  for (let i = 0; i < 80 && (fs.existsSync(staged) || fs.existsSync(info)); i++) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(!fs.existsSync(staged) && !fs.existsSync(info), 'Staged copy remains after confirmed startup');
  assert.equal(await hashFileSha512Base64(path.join(local, 'sozvon-updater', 'installer.exe')), sha512);
  console.log('NSIS: staging copy removed, differential base verified');
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `installed=${archive}\nlegacy=${legacy}\n`);
  }
  console.log(`NSIS: ${manifest.version} → ${pkg.version}, relaunch PID ${pid}, verified ${checked} files including ${path.basename(archive)} and preserved personal files`);
}

if (require.main === module) {
  if (process.platform === 'win32' && isDisposableBuild(process.env)) {
    exerciseUpdate().catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  } else {
    throw new Error('Installer must be tested on a disposable Windows runner for the verified commit');
  }
}

module.exports = { isDisposableBuild, installedVersion, stageCandidate, verifyBlockMap };
