'use strict';

// Exercise the real NSIS macros without installing anything, touching the
// registry, or invoking an uninstaller from an existing machine.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const client = path.join(__dirname, '..');
const payload = path.join(client, 'dist', 'win-unpacked');
const compiler = process.argv[2];
if (process.platform !== 'win32' || !compiler) throw new Error('Expected Windows and the path to makensis.exe');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Созвон cleanup-'));
const build = path.join(client, 'build');
const command = { windowsHide: true, cwd: root, timeout: 30000 };

try {
  const script = path.join(root, 'test.nsi');
  const exe = path.join(root, 'test.exe');
  fs.writeFileSync(script, `
    Unicode true
    SilentInstall silent
    RequestExecutionLevel user
    OutFile "${exe}"
    !include "LogicLib.nsh"
    !define PROJECT_DIR "${client}"
    !define BUILD_RESOURCES_DIR "${build}"
    !define UNINSTALL_FILENAME "Uninstall Sozvon.exe"
    !include "${build}\\installer.nsh"
    !macro uninstallOldVersion KEY
      SetErrorLevel 81
      Quit
    !macroend
    Section
      !include "${build}\\update-in-place.nsh"
      !insertmacro uninstallOldVersion SHELL_CONTEXT
      StrCpy $INSTDIR "$EXEDIR\\fixture"
      IfFileExists "$EXEDIR\\update\\Sozvon.exe" 0 cleanup
        SetOutPath "$INSTDIR"
        CopyFiles /SILENT "$EXEDIR\\update\\*" $OUTDIR
        IfErrors 0 done
        SetErrorLevel 82
        Quit
      cleanup:
      !insertmacro customRemoveFiles
      done:
    SectionEnd
  `);
  execFileSync(compiler, ['/V2', '/WX', '/INPUTCHARSET', 'UTF8', script], command);
  const fixture = path.join(root, 'fixture');
  const outside = path.join(root, 'sibling');
  const file = (target) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'marker');
  };
  const check = (status) => {
    const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File',
      path.join(build, 'free-files.ps1'), '-Dir', fixture, '-Exe', 'Sozvon.exe', '-Seconds', '1'], command);
    assert.equal(result.status, status, result.error?.message || result.stderr?.toString());
  };
  const files = fs.readdirSync(payload, { recursive: true }).filter((f) => fs.statSync(path.join(payload, f)).isFile());
  assert.ok(files.includes('Sozvon.exe') && files.includes('resources\\app.asar'));
  files.push('Uninstall Sozvon.exe');
  for (const f of files) file(path.join(fixture, f));
  check(0);
  const update = path.join(root, 'update');
  for (const name of ['Sozvon.exe', 'resources\\app.asar']) {
    file(path.join(update, name));
    fs.writeFileSync(path.join(update, name), '4.0');
  }
  const note = path.join(fixture, 'resources', 'user.txt');
  file(note);
  execFileSync(exe, [], command);
  assert.equal(fs.readFileSync(note, 'utf8'), 'marker');
  for (const name of ['Sozvon.exe', 'resources\\app.asar']) {
    assert.equal(fs.readFileSync(path.join(fixture, name), 'utf8'), '4.0');
  }
  fs.unlinkSync(note);
  fs.renameSync(update, path.join(root, 'applied'));
  execFileSync(exe, [], command);
  if (fs.existsSync(fixture)) {
    const remaining = fs.readdirSync(fixture, { recursive: true });
    assert.fail(`Left ${remaining.length} entries: ${remaining.slice(0, 8).join(', ')}`);
  }
  for (const f of ['Sozvon.exe', 'personal.txt', 'resources\\app.asar', 'resources\\notes.txt']) file(path.join(fixture, f));
  file(path.join(outside, 'identity-worker.js'));
  const junction = path.join(fixture, 'resources', 'app.asar.unpacked');
  fs.symlinkSync(outside, junction, 'junction');
  check(2);
  execFileSync(exe, [], command);
  assert.ok(!fs.existsSync(path.join(fixture, 'Sozvon.exe')));
  assert.ok(!fs.existsSync(path.join(fixture, 'resources', 'app.asar')));
  for (const f of ['fixture\\personal.txt', 'fixture\\resources\\notes.txt', 'sibling\\identity-worker.js']) {
    assert.equal(fs.readFileSync(path.join(root, f), 'utf8'), 'marker');
  }
  console.log(`NSIS: ${files.length} package files removed, unrelated files and junction target preserved`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
