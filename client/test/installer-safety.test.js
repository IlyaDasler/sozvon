const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const buildDir = path.join(__dirname, '..', 'build');
const installer = fs.readFileSync(path.join(buildDir, 'installer.nsh'), 'utf8');
const freeFiles = fs.readFileSync(path.join(buildDir, 'free-files.ps1'), 'utf8');
const { isDisposableBuild, installedVersion } = require('../scripts/e2e-windows-update');
const { uninstallList } = require('../scripts/windows-uninstall-list');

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

test('real installer runs only on hosted Windows for main or a verified release', () => {
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_JOB: 'windows-installer', GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'IlyaDasler/sozvon',
    RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Windows', RUNNER_ARCH: 'X64', RUNNER_TEMP: 'temp'
  };
  assert.equal(isDisposableBuild(env), true);
  for (const key of Object.keys(env)) assert.equal(isDisposableBuild({ ...env, [key]: '' }), false, key);
  assert.equal(isDisposableBuild({ ...env, RUNNER_ENVIRONMENT: 'self-hosted' }), false);
  assert.equal(isDisposableBuild({ ...env, GITHUB_EVENT_NAME: 'pull_request' }), false);
  const release = { ...env, GITHUB_SHA: 'a'.repeat(40), VERIFIED_RELEASE_SHA: 'a'.repeat(40),
    GITHUB_REF: 'refs/tags/v' + require('../package.json').version };
  assert.equal(isDisposableBuild(release), true);
  assert.equal(isDisposableBuild({ ...release, VERIFIED_RELEASE_SHA: '' }), false);
  assert.equal(isDisposableBuild({ ...release, GITHUB_SHA: 'b'.repeat(40) }), false);
  assert.equal(isDisposableBuild({ ...release, GITHUB_REF: 'refs/tags/v0.0.0' }), false);
  assert.equal(isDisposableBuild({ ...release, RUNNER_ENVIRONMENT: 'self-hosted' }), false);
  const manual = { ...release, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main' };
  assert.equal(isDisposableBuild(manual), true);
  assert.equal(isDisposableBuild({ ...manual, GITHUB_REF: 'refs/heads/main-v2' }), false);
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
