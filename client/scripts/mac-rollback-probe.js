// Force only the candidate's Launch Services request to fail. The updater
// still checks both signatures, moves both bundles, then reopens the original.
const assert = require('node:assert/strict');
const mac = require('../mac-update');

function rollbackProbe(options) {
  const script = mac.swapScript(options);
  const launch = 'launch_app --args "--sozvon-update-launch=$LAUNCH_ID"';
  assert.equal(script.split(launch).length, 2, 'Expected one candidate launch');
  return script.replace(launch, 'false');
}

module.exports = rollbackProbe;
