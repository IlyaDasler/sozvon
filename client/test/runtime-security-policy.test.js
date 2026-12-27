'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { applyRuntimeSecurityPolicy } = require('../runtime-security-policy');

test('packaged runtime removes E2E switches that weaken update and preview protections', () => {
  const env = {
    SOZVON_UPDATE_TEST: '1',
    LINK_PREVIEW_ALLOW_PRIVATE: '1',
    SOZVON_E2E: '1',
    SOZVON_E2E_DEVICE_KEY: 'shared-test-key',
    KEEP_NORMAL_SETTING: 'yes',
  };

  const removed = applyRuntimeSecurityPolicy(env, true);

  assert.deepEqual(removed, [
    'SOZVON_UPDATE_TEST',
    'LINK_PREVIEW_ALLOW_PRIVATE',
    'SOZVON_E2E',
    'SOZVON_E2E_DEVICE_KEY',
  ]);
  assert.deepEqual(env, { KEEP_NORMAL_SETTING: 'yes' });
});

test('unpackaged test runs keep the explicit E2E switches', () => {
  const env = {
    SOZVON_UPDATE_TEST: '1',
    LINK_PREVIEW_ALLOW_PRIVATE: '1',
    SOZVON_E2E: '1',
    SOZVON_E2E_DEVICE_KEY: 'shared-test-key',
  };

  assert.deepEqual(applyRuntimeSecurityPolicy(env, false), []);
  assert.deepEqual(env, {
    SOZVON_UPDATE_TEST: '1',
    LINK_PREVIEW_ALLOW_PRIVATE: '1',
    SOZVON_E2E: '1',
    SOZVON_E2E_DEVICE_KEY: 'shared-test-key',
  });
});
