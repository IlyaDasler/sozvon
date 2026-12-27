'use strict';

// Exercise the real NSIS macros without installing anything, touching the
// registry, or invoking an uninstaller from an existing machine.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { comparePayload, extractNsisPayload } = require('./check-nsis-payload');

const client = path.join(__dirname, '..');
const dist = process.env.SOZVON_PACKAGE_DIR ? path.resolve(process.env.SOZVON_PACKAGE_DIR) : path.join(client, 'dist');
const payload = path.join(dist, 'win-unpacked');
if (process.platform !== 'win32') throw new Error('Expected Windows');

async function run() {
  const compiler = process.argv[2]
    ? { path: process.argv[2] }
    : await require('app-builder-lib/out/toolsets/windows').getMakeNsisPath();
  await checkCleanup(compiler);
}

async function checkCleanup(compiler) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Созвон cleanup-'));
  const build = path.join(client, 'build');
  const command = { windowsHide: true, cwd: root, timeout: 30000 };

  try {
    const script = path.join(root, 'test.nsi');
    const version = require('../package.json').version;
    const exe = path.join(root, `Sozvon-Setup-${version}.exe`);
    fs.writeFileSync(script, `
      Unicode true
      SilentInstall silent
      RequestExecutionLevel user
      OutFile "${exe}"
      !include "LogicLib.nsh"
      !define PROJECT_DIR "${client}"
      !define APP_64 "${path.join(dist, 'fixture.nsis.7z')}"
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
          StrCpy $0 100
        waitForClient:
          IfFileExists "$EXEDIR\\handoff-ok" proceed
          Sleep 100
          IntOp $0 $0 - 1
          IntCmp $0 0 expired expired waitForClient
        expired:
          SetErrorLevel 83
          Quit
        proceed:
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
    execFileSync(compiler.path, ['/V2', '/WX', '/INPUTCHARSET', 'UTF8', script], {
      ...command, env: { ...process.env, ...compiler.env },
    });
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
    const installer = path.join(dist, `Sozvon-Setup-${require('../package.json').version}.exe`);
    await extractNsisPayload(installer, update);
    await comparePayload(payload, update);
    const notes = ['personal.txt', 'resources/user.txt', 'resources/app.asar.unpacked/notes.txt'];
    for (const note of notes) file(path.join(fixture, note));
    const { snapshotDownload } = require('../download-verifier');
    const { startWindowsInstaller } = require('../update-state');
    const child = await startWindowsInstaller(snapshotDownload({ version, downloadedFile: exe }), version);
    try {
      fs.writeFileSync(path.join(root, 'handoff-ok'), '');
      const [code] = await require('node:events').once(child, 'exit', { signal: AbortSignal.timeout(command.timeout) });
      assert.equal(code, 0, 'NSIS handoff failed');
    } finally {
      child.unref();
    }
    const checked = await comparePayload(payload, fixture, { installed: true });
    assert.equal(checked, files.length - 1);
    console.log(`NSIS: ${checked} package files replaced and verified`);
    for (const note of notes) {
      const target = path.join(fixture, note);
      assert.equal(fs.readFileSync(target, 'utf8'), 'marker');
      fs.unlinkSync(target);
    }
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
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
