// Test processes have no operator to dismiss Electron's default error dialog.
const { app } = require('electron');
const { diagnosticText } = require('../diagnostic-text');
const { writeE2EResult } = require('./e2e-result-file');

let failed = false;
function fail(reason) {
  if (failed) return;
  failed = true;
  const message = diagnosticText(reason?.stack || reason).slice(0, 4000);
  writeE2EResult(process.env.E2E_RESULT_FILE, { status: 'failed', error: message });
  try {
    require('node:fs').writeSync(2, `${message}\n`);
  } catch {
    // The launcher can disappear first. Never try to report a broken pipe to the same pipe.
  }
  app.exit(1);
}

process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
process.stdout?.on('error', fail);
process.stderr?.on('error', fail);
try {
  const scenario = process.env.SOZVON_E2E_SCENARIO;
  if (!/^e2e-[a-z0-9-]+$/.test(scenario) || scenario === 'e2e-entry') throw Error('Invalid E2E scenario');
  require(`./${scenario}.js`);
} catch (error) {
  fail(error);
}
