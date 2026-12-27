const test = require('node:test');
const assert = require('node:assert/strict');
const { chooseIdentityRecovery, identityCreationNeedsPassword } = require('../renderer/e2ee-recovery-policy');

test('uses a backup matching the published account key', () => {
  assert.equal(
    chooseIdentityRecovery({
      serverKey: 'server',
      backup: { publicKey: 'server' },
      local: { publicKey: 'old' },
      backupPresent: true
    }),
    'backup'
  );
});

test('uses a local identity only when it matches the published account key', () => {
  assert.equal(chooseIdentityRecovery({ serverKey: 'server', local: { publicKey: 'server' } }), 'local');
  assert.equal(
    chooseIdentityRecovery({ serverKey: 'server', local: { publicKey: 'other' }, backupPresent: true }),
    'blocked'
  );
});

test('does not generate or replace identity when an existing backup cannot be opened', () => {
  assert.equal(chooseIdentityRecovery({ backupPresent: true }), 'blocked');
  assert.equal(chooseIdentityRecovery({ local: { publicKey: 'local' }, backupPresent: true }), 'blocked');
});

test('generates identity only for a genuinely new account with no backup', () => {
  assert.equal(chooseIdentityRecovery(), 'generate');
});

test('restored session asks for the account password before publishing a first identity key', () => {
  assert.equal(identityCreationNeedsPassword({ hasPassword: true }), true);
  assert.equal(identityCreationNeedsPassword({ hasPassword: true, password: 'provided' }), false);
  assert.equal(identityCreationNeedsPassword({ hasPassword: true, serverKey: 'published' }), false);
  assert.equal(identityCreationNeedsPassword({ hasPassword: true, localKey: 'local' }), false);
  assert.equal(identityCreationNeedsPassword({ hasPassword: false }), false);
});

test('a failed backup read never looks like an absent backup', () => {
  assert.equal(chooseIdentityRecovery({ backupReadFailed: true }), 'blocked');
  assert.equal(
    chooseIdentityRecovery({ serverKey: '', local: { publicKey: 'local' }, backupReadFailed: true }),
    'blocked'
  );
  assert.equal(
    chooseIdentityRecovery({ serverKey: 'server', local: { publicKey: 'server' }, backupReadFailed: true }),
    'local'
  );
});
