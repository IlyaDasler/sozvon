const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { applyWindowsAppId } = require('../windows-app-id');
const pkg = require('../package.json');

function calls({ platform = 'win32', isPackaged = true, name = pkg.name, version = '4.0.0' } = {}) {
  const ids = [];
  applyWindowsAppId({
    isPackaged,
    getVersion: () => version,
    setAppUserModelId: id => ids.push(id),
  }, platform, { name });
  return ids;
}

test('Windows uses the NSIS shortcut ID before Electron ready even without packaged build metadata', () => {
  assert.deepEqual(calls(), [pkg.build.appId]);
  const source = fs.readFileSync(require.resolve('../main.js'), 'utf8');
  const init = source.indexOf("require('./windows-app-id').applyWindowsAppId(app)");
  assert.ok(init >= 0 && init < source.indexOf('app.whenReady()'));
});

test('the production Windows ID is not applied to development, test, preview, beta or other platforms', () => {
  for (const options of [
    { isPackaged: false }, { name: 'sozvon-preview4' }, { version: '4.0.0-test.136' },
    { version: '4.0.0-beta.1' }, { platform: 'darwin' }, { platform: 'linux' },
  ]) assert.deepEqual(calls(options), []);
});
