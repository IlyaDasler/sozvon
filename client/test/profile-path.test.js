const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { profileUserDataPath } = require('../profile-path');

test('profile names stay scoped to the Sozvon app data directory', () => {
  const appData = 'C:\\Users\\tester\\AppData\\Roaming';
  assert.equal(profileUserDataPath(appData, '--profile=friend_2'), path.join(appData, 'Sozvon-friend_2'));
  assert.equal(profileUserDataPath(appData, '--profile=e2e-tray'), path.join(appData, 'Sozvon-e2e-tray'));
});

test('profile path traversal and malformed profile arguments are ignored', () => {
  const appData = 'C:\\Users\\tester\\AppData\\Roaming';
  for (const argument of [
    '--profile=../outside',
    '--profile=..\\outside',
    '--profile=friend/../../outside',
    '--profile=C:\\outside',
    '--profile=',
    `--profile=${'a'.repeat(41)}`,
    '--profile=friend name',
  ]) {
    assert.equal(profileUserDataPath(appData, argument), null, argument);
  }
  assert.equal(profileUserDataPath(appData, '--other=friend'), null);
});
