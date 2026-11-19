'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { applyRuntimeSecurityPolicy } = require('../runtime-security-policy');

test('packaged runtime removes E2E switches that weaken update and preview protections', () => {
  const env = {
    SOZVON_UPDATE_TEST: '1',
    LINK_PREVIEW_ALLOW_PRIVATE: '1',
    KEEP_NORMAL_SETTING: 'yes',
  };

  const removed = applyRuntimeSecurityPolicy(env, true);

  assert.deepEqual(removed, ['SOZVON_UPDATE_TEST', 'LINK_PREVIEW_ALLOW_PRIVATE']);
  assert.deepEqual(env, { KEEP_NORMAL_SETTING: 'yes' });
});

test('unpackaged test runs keep the explicit E2E switches', () => {
  const env = { SOZVON_UPDATE_TEST: '1', LINK_PREVIEW_ALLOW_PRIVATE: '1' };

  assert.deepEqual(applyRuntimeSecurityPolicy(env, false), []);
  assert.deepEqual(env, { SOZVON_UPDATE_TEST: '1', LINK_PREVIEW_ALLOW_PRIVATE: '1' });
});
