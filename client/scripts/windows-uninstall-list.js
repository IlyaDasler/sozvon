'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Generate literal NSIS instructions from the packaged payload. Never trust a
// file list read from a writable installation at uninstall time.
function uninstallList(root) {
  const lines = [];
  function visit(dir, target) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!/^[\w.@ -]+$/.test(entry.name) || (!entry.isFile() && !entry.isDirectory())) {
        throw new Error(`Unsupported Windows package entry: ${entry.name}`);
      }
      const file = target + '\\' + entry.name;
      if (entry.isFile()) {
        lines.push(`Delete "${file}"`);
      } else {
        lines.push(`!insertmacro beginPackageDir "${file}"`);
        visit(path.join(dir, entry.name), file);
        lines.push(`RMDir "${file}"`, '${EndIf}');
      }
    }
  }
  for (const file of ['Sozvon.exe', 'resources/app.asar', 'resources/app-update.yml']) {
    if (!fs.statSync(path.join(root, file)).isFile()) throw new Error(`Missing package file: ${file}`);
  }
  // electron-builder injects this helper directly into the x64 archive and
  // copies it to win-unpacked only after compiling the uninstaller.
  if (!fs.existsSync(path.join(root, 'resources/elevate.exe'))) {
    lines.push('!insertmacro beginPackageDir "$INSTDIR\\resources"', 'Delete "$INSTDIR\\resources\\elevate.exe"', '${EndIf}');
  }
  visit(root, '$INSTDIR');
  return lines.join('\n') + '\n';
}

if (require.main === module) {
  fs.writeFileSync(process.argv[2], uninstallList(path.join(__dirname, '../dist/win-unpacked')));
}

module.exports = { uninstallList };
