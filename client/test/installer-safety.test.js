const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const buildDir = path.join(__dirname, '..', 'build');
const installer = fs.readFileSync(path.join(buildDir, 'installer.nsh'), 'utf8');
const freeFiles = fs.readFileSync(path.join(buildDir, 'free-files.ps1'), 'utf8');
const { isDisposableBuild, installedVersion } = require('../scripts/e2e-windows-update');
const { uninstallList } = require('../scripts/windows-uninstall-list');

test('migration snapshot survives replacement of both the archive and unpacked worker', async t => {
  const asar = require('@electron/asar');
  const { preserveLegacyClient } = require('../scripts/preserve-legacy-client');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sozvon-legacy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, 'Созвон тест');
  const archive = path.join(root, 'app.asar');
  const worker = file => path.join(file + '.unpacked', 'identity-worker.js');
  fs.mkdirSync(src);
  fs.mkdirSync(archive + '.unpacked');
  async function install(version) {
    fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({ version }));
    fs.writeFileSync(worker(archive), version);
    await asar.createPackage(src, archive);
  }
  await install('3.9.5');
  const copy = preserveLegacyClient(archive, root);
  await install('4.0.0');
  assert.equal(installedVersion(copy), '3.9.5');
  assert.equal(fs.readFileSync(worker(copy), 'utf8'), '3.9.5');
  assert.throws(() => preserveLegacyClient(archive, root), /EEXIST/);
  assert.throws(() => preserveLegacyClient(archive, src), /Expected the published 3\.9\.5 client/);
  asar.uncache(copy);
});

test('installer only closes the Sozvon.exe at the selected install path', () => {
  const ours = freeFiles.match(/function Ours\s*\{([\s\S]*?)\n\}/)?.[1] || '';
  assert.match(ours, /GetFullPath\(\(Join-Path \$root \$Exe\)\)/);
  assert.match(ours, /Equals\(\[IO\.Path\]::GetFullPath\(\$_\.ExecutablePath\), \$targetExe, \[StringComparison\]::OrdinalIgnoreCase\)/);
  assert.doesNotMatch(ours, /ExecutablePath\.StartsWith\(\$root/i);
  assert.doesNotMatch(ours, /\$Exe\s*-and\s*\$_\.Name\s*-eq\s*\$Exe/i);
  assert.match(freeFiles, /Если Windows не раскрыла ExecutablePath, безопаснее оставить процесс/);
});

test('installer does not use a global taskkill fallback when safe file checks fail', () => {
  assert.doesNotMatch(installer, /taskkill\s+\/F\s+\/IM/i);
  assert.match(installer, /Не удалось безопасно проверить файлы Созвона/);
});

test('real installer runs only on hosted Windows for stage, master or a verified release', () => {
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_JOB: 'windows-installer', GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/master', GITHUB_REPOSITORY: 'IlyaDasler/sozvon',
    GITHUB_SHA: 'a'.repeat(40), VERIFIED_BUILD_SHA: 'a'.repeat(40),
    RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Windows', RUNNER_ARCH: 'X64', RUNNER_TEMP: 'temp'
  };
  assert.equal(isDisposableBuild(env), true);
  for (const key of Object.keys(env)) assert.equal(isDisposableBuild({ ...env, [key]: '' }), false, key);
  assert.equal(isDisposableBuild({ ...env, RUNNER_ENVIRONMENT: 'self-hosted' }), false);
  assert.equal(isDisposableBuild({ ...env, GITHUB_EVENT_NAME: 'pull_request' }), false);
  const dispatch = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch' };
  assert.equal(isDisposableBuild(dispatch), true);
  for (const build of [env, dispatch]) {
    assert.equal(isDisposableBuild({ ...build, GITHUB_REF: 'refs/heads/stage' }), true);
    for (const branch of ['main', 'main-v2', 'mobile-app', 'mobile-stage3']) {
      assert.equal(isDisposableBuild({ ...build, GITHUB_REF: 'refs/heads/' + branch }), false);
    }
  }
  assert.equal(isDisposableBuild({ ...dispatch, GITHUB_SHA: 'b'.repeat(40) }), false);
  assert.equal(isDisposableBuild({ ...dispatch, VERIFIED_BUILD_SHA: undefined }), false);
  const release = { ...env, VERIFIED_BUILD_SHA: undefined, VERIFIED_RELEASE_SHA: 'a'.repeat(40),
    GITHUB_REF: 'refs/tags/v' + require('../package.json').version };
  assert.equal(isDisposableBuild(release), true);
  assert.equal(isDisposableBuild({ ...release, VERIFIED_RELEASE_SHA: '' }), false);
  assert.equal(isDisposableBuild({ ...release, GITHUB_SHA: 'b'.repeat(40) }), false);
  assert.equal(isDisposableBuild({ ...release, GITHUB_REF: 'refs/tags/v0.0.0' }), false);
  assert.equal(isDisposableBuild({ ...release, RUNNER_ENVIRONMENT: 'self-hosted' }), false);
  const manual = { ...release, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/master' };
  assert.equal(isDisposableBuild(manual), true);
  assert.equal(isDisposableBuild({ ...manual, GITHUB_REF: 'refs/heads/stage' }), false);
  assert.equal(isDisposableBuild({ ...manual, VERIFIED_RELEASE_SHA: undefined }), false);
});

test('NSIS only removes literal package files, including the archive-only helper', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sozvon-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'resources'));
  for (const file of ['Sozvon.exe', 'resources/app.asar', 'resources/app-update.yml']) {
    fs.writeFileSync(path.join(root, file), '');
  }
  const list = uninstallList(root);
  assert.match(list, /Delete "\$INSTDIR\\resources\\elevate\.exe"/);
  assert.match(list, /Delete "\$INSTDIR\\resources\\app\.asar"/);
  assert.doesNotMatch(installer + list, /RMDir\s+\/r|Delete .*\*/i);
  assert.doesNotMatch(installer, /DeleteRegValue.*UninstallString/);
  fs.writeFileSync(path.join(root, '$INSTDIR'), '');
  assert.throws(() => uninstallList(root), /Unsupported/);
});

test('NSIS uses the current archive directory, including paths with spaces', (t) => {
  const { execFileSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'Созвон пакет-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const payload = path.join(root, 'win-unpacked');
  fs.mkdirSync(path.join(payload, 'resources'), { recursive: true });
  for (const file of ['Sozvon.exe', 'resources/app.asar', 'resources/app-update.yml', 'only-here.txt']) {
    fs.writeFileSync(path.join(payload, file), 'test');
  }
  const output = path.join(root, 'package.nsh');
  assert.match(installer, /windows-uninstall-list\.js" "\$\{packageList\}" "\$\{APP_64\}"/);
  execFileSync(process.execPath, [
    require.resolve('../scripts/windows-uninstall-list'), output, path.join(root, 'app.nsis.7z'),
  ]);
  assert.equal(fs.readFileSync(output, 'utf8'), uninstallList(payload));
});

test('reject missing, extra and changed files inside the installer', async (t) => {
  const { comparePayload } = require('../scripts/check-nsis-payload');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sozvon-compare-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = path.join(root, 'expected');
  const extracted = path.join(root, 'extracted');
  for (const dir of [original, extracted]) fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  const app = 'resources/app.asar';
  fs.writeFileSync(path.join(original, app), 'four');
  await assert.rejects(comparePayload(original, extracted), /Missing/);
  fs.writeFileSync(path.join(extracted, app), 'zero');
  await assert.rejects(comparePayload(original, extracted), /differ/);
  fs.writeFileSync(path.join(extracted, app), 'four');
  assert.equal(await comparePayload(original, extracted), 1);
  fs.writeFileSync(path.join(extracted, 'extra.exe'), 'test');
  await assert.rejects(comparePayload(original, extracted), /Unexpected/);
});

test('Windows upgrade checks every packaged file, while keeping unrelated files', async (t) => {
  const { comparePayload } = require('../scripts/check-nsis-payload');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sozvon-installed-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const candidate = path.join(root, 'package');
  const installed = path.join(root, 'Созвон тест');
  const native = 'resources/app.asar.unpacked/native/capture/build/Release/sozvon_capture.node';
  for (const dir of [candidate, installed]) {
    fs.mkdirSync(path.dirname(path.join(dir, native)), { recursive: true });
    fs.writeFileSync(path.join(dir, native), 'capture4');
    fs.writeFileSync(path.join(dir, 'Sozvon.exe'), 'app');
  }
  fs.writeFileSync(path.join(installed, 'resources/personal.txt'), 'keep');
  const check = () => comparePayload(candidate, installed, { installed: true });
  assert.equal(await check(), 2);
  fs.writeFileSync(path.join(installed, native), 'capture3');
  await assert.rejects(check(), /differ: .*sozvon_capture/);
  fs.unlinkSync(path.join(installed, native));
  await assert.rejects(check(), /Missing.*sozvon_capture/);
  const old = path.join(installed, 'resources');
  const moved = path.join(root, 'outside');
  fs.renameSync(old, moved);
  fs.writeFileSync(path.join(moved, path.relative('resources', native)), 'capture4');
  fs.symlinkSync(moved, old, 'junction');
  await assert.rejects(check(), /Unexpected installed link/);
  fs.unlinkSync(old);
  fs.renameSync(moved, old);
  assert.equal(fs.readFileSync(path.join(installed, 'resources/personal.txt'), 'utf8'), 'keep');
});

test('upgrade check reads the new ASAR layout after replacement at the same path', async (t) => {
  const asar = require('@electron/asar');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sozvon-archive-'));
  const archive = path.join(root, 'app.asar');
  const source = path.join(root, 'source');
  t.after(() => {
    asar.uncache(archive);
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(source);
  for (const version of ['3.9.5', '4.0.0']) {
    fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ version }));
    if (version === '4.0.0') fs.writeFileSync(path.join(source, 'added.js'), 'module.exports = {};');
    await asar.createPackage(source, archive);
    assert.equal(installedVersion(archive), version);
  }
});
