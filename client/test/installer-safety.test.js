const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const buildDir = path.join(__dirname, '..', 'build');
const installer = fs.readFileSync(path.join(buildDir, 'installer.nsh'), 'utf8');
const freeFiles = fs.readFileSync(path.join(buildDir, 'free-files.ps1'), 'utf8');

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
