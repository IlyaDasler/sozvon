'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Windows installer asks Sozvon to close cleanly and never force-kills it', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'build', 'free-files.ps1'), 'utf8');

  assert.match(script, /\.CloseMainWindow\(\)/);
  assert.match(script, /closeRequested\.ContainsKey/);
  assert.match(script, /exit 3/);
  assert.doesNotMatch(script, /Stop-Process|taskkill|TerminateProcess|\-Verb\s+RunAs/i);
});

test('Windows installer refuses to continue when file-lock checks fail', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'build', 'free-files.ps1'), 'utf8');

  assert.match(script, /\$ErrorActionPreference\s*=\s*'Stop'/);
  assert.match(script, /RmStartSession failed/);
  assert.match(script, /RmRegisterResources failed/);
  assert.match(script, /RmGetList failed/);
  assert.match(script, /dirItem\.PSIsContainer/);
});
