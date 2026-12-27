'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { verifyReleaseVersion } = require('../scripts/verify-release-version');

test('branch and pull-request refs do not require a release version match', () => {
  assert.deepEqual(verifyReleaseVersion('3.8.7', 'refs/heads/master'), { isReleaseTag: false });
  assert.deepEqual(verifyReleaseVersion('3.8.7', ''), { isReleaseTag: false });
});

test('matching release tag is accepted', () => {
  assert.deepEqual(verifyReleaseVersion('3.9.0', 'refs/tags/v3.9.0'), { isReleaseTag: true, version: '3.9.0' });
});

test('release tag with stale or malformed client version fails closed', () => {
  assert.throws(() => verifyReleaseVersion('3.8.7', 'refs/tags/v3.9.0'), /does not match/);
  assert.throws(() => verifyReleaseVersion('3.9.0', 'refs/tags/v'), /does not match/);
});
