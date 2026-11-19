const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { atomicReplaceFile } = require('../atomic-file');

test('atomic file write replaces existing content without an unlink gap', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-atomic-file-'));
  try {
    const destination = path.join(directory, 'secret.bin');
    fs.writeFileSync(destination, 'old key');
    atomicReplaceFile(destination, 'new key');
    assert.equal(fs.readFileSync(destination, 'utf8'), 'new key');
    assert.deepEqual(fs.readdirSync(directory), ['secret.bin']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('atomic file write failure preserves the previous destination', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-atomic-file-'));
  try {
    const destination = path.join(directory, 'existing-directory');
    fs.mkdirSync(destination);
    assert.throws(() => atomicReplaceFile(destination, 'replacement'));
    assert.equal(fs.statSync(destination).isDirectory(), true);
    assert.deepEqual(fs.readdirSync(directory), ['existing-directory']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
