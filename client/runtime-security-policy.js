'use strict';

const TEST_ONLY_ENV = ['SOZVON_UPDATE_TEST', 'LINK_PREVIEW_ALLOW_PRIVATE'];

/** Test switches must never weaken protections in an installed application. */
function applyRuntimeSecurityPolicy(env, isPackaged) {
  if (!isPackaged || !env || typeof env !== 'object') return [];
  const removed = [];
  for (const name of TEST_ONLY_ENV) {
    if (Object.prototype.hasOwnProperty.call(env, name)) {
      delete env[name];
      removed.push(name);
    }
  }
  return removed;
}

module.exports = { applyRuntimeSecurityPolicy, TEST_ONLY_ENV };
