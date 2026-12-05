'use strict';

const TEST_ONLY_ENV = [
  'SOZVON_UPDATE_TEST',
  'LINK_PREVIEW_ALLOW_PRIVATE',
  'SOZVON_E2E',
  'SOZVON_E2E_DEVICE_KEY',
];

/** Test switches must never weaken protections in an installed application. */
function applyRuntimeSecurityPolicy(env, isPackaged) {
  if (!isPackaged || !env || typeof env !== 'object') return [];
  const removed = [];
  for (const name of TEST_ONLY_ENV) {
    if (Object.hasOwn(env, name)) {
      delete env[name];
      removed.push(name);
    }
  }
  return removed;
}

module.exports = { applyRuntimeSecurityPolicy, TEST_ONLY_ENV };
