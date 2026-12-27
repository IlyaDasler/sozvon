'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hashFileSha512Base64 } = require('../mac-update');

// Check the bytes inside the locally built installer, even on a workstation
// where running NSIS would replace the user's installation and shortcuts.
async function comparePayload(expected, extracted, { installed = false } = {}) {
  function files(root) {
    return fs.readdirSync(root, { recursive: true }).filter((name) => {
      const entry = fs.lstatSync(path.join(root, name));
      if (entry.isDirectory()) return false;
      if (!entry.isFile()) throw Error('Unexpected package entry: ' + name);
      return true;
    });
  }
  // An installed directory can contain user files and the generated uninstaller.
  // Never traverse personal directories or read outside the package through a junction.
  const remaining = installed ? null : new Set(files(extracted));
  const names = files(expected);
  for (const name of names) {
    if (installed) {
      let target = extracted;
      for (const component of name.split(path.sep)) {
        target = path.join(target, component);
        const entry = fs.lstatSync(target, { throwIfNoEntry: false });
        if (!entry) throw Error('Missing after installation: ' + name);
        if (entry.isSymbolicLink()) throw Error('Unexpected installed link: ' + name);
      }
    } else if (!remaining.delete(name)) throw Error('Missing from installer: ' + name);
    const [a, b] = await Promise.all([expected, extracted].map((dir) => hashFileSha512Base64(path.join(dir, name))));
    if (a !== b) throw Error('Installer contents differ: ' + name);
  }
  if (remaining?.size) throw Error('Unexpected installer files: ' + [...remaining].join(', '));
  return names.length;
}

async function extractNsisPayload(installer, dest) {
  const { getPath7za } = require('app-builder-lib/out/toolsets/7zip');
  const tool = await getPath7za();
  execFileSync(tool, ['x', '-t7z', '-y', '-o' + dest, '--', installer], {
    windowsHide: true,
    timeout: 120000,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

async function checkNsisPayload(installer, expected) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-payload-'));
  try {
    await extractNsisPayload(installer, temp);
    return await comparePayload(expected, temp);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

module.exports = { checkNsisPayload, comparePayload, extractNsisPayload };
