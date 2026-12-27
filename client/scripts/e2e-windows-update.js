'use strict';

// NSIS writes uninstall keys and shortcuts even with /D. This check is only
// for the disposable Windows build VM, never a developer or self-hosted PC.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const asar = require('@electron/asar');
const { fetchSignedManifest, signedManifestUpdateInfo, isSafeReleaseVersion } = require('../update-signature');
const { downloadVerified, hashFileSha512Base64 } = require('../mac-update');
const pkg = require('../package.json');

function isDisposableBuild(env) {
  const main = env.GITHUB_REF === 'refs/heads/main';
  const release = /^[a-f0-9]{40}$/.test(env.VERIFIED_RELEASE_SHA || '') &&
    env.VERIFIED_RELEASE_SHA === env.GITHUB_SHA &&
    ((env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/tags/v' + pkg.version) ||
      (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && main));
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_JOB === 'windows-installer' &&
    ((env.GITHUB_EVENT_NAME === 'push' && main) || release) &&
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
  const dist = path.resolve(__dirname, '../dist');
  const current = path.join(dist, `Sozvon-Setup-${pkg.version}.exe`);
  assert.ok(fs.existsSync(current));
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
  checkInstall(dir, manifest.version);
  const notes = ['personal.txt', 'resources/notes.txt', '.sozvon-write-test'].map((f) => path.join(dir, f));
  for (const note of notes) fs.writeFileSync(note, 'keep', { flag: 'wx' });
  console.log(`NSIS: installed ${manifest.version}, updating in place to ${pkg.version}`);
  execFileSync(current, ['--updated', '/S', '--force-run'], options);
  for (const relative of ['Sozvon.exe', 'resources/app.asar', 'resources/app-update.yml']) {
    assert.equal(await hashFileSha512Base64(path.join(dir, relative)),
      await hashFileSha512Base64(path.join(dist, 'win-unpacked', relative)), relative);
  }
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
  console.log(`NSIS: ${manifest.version} → ${pkg.version}, relaunch PID ${pid}, verified ${path.basename(archive)} and personal files`);
}

if (require.main === module) {
  if (process.platform === 'win32' && isDisposableBuild(process.env)) {
    exerciseUpdate().catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  } else if (Object.hasOwn(process.env, 'VERIFIED_RELEASE_SHA')) {
    throw new Error('Release installer must be tested on a disposable Windows runner for the verified commit');
  }
}

module.exports = { isDisposableBuild, installedVersion };
