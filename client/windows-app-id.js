// electron-builder strips build.appId from the packaged package.json.
// The production ID must match the one NSIS writes to the Start menu shortcut.
const WINDOWS_APP_ID = 'ru.ilyadasler.sozvon';

function applyWindowsAppId(app, platform = process.platform, pkg = require('./package.json')) {
  if (platform !== 'win32' || !app.isPackaged || pkg.name !== 'sozvon') return;
  if (!/^\d+\.\d+\.\d+$/.test(app.getVersion())) return;
  app.setAppUserModelId(WINDOWS_APP_ID);
}

module.exports = { applyWindowsAppId };
