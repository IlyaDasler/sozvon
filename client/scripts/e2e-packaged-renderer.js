// Smoke-test the renderer loaded directly from a built app.asar without running
// the unsigned installer or touching the user's normal Electron profile.
const fs = require('node:fs');
const path = require('node:path');
const { register, openClient, waitFor, js, runTest } = require('./e2e-lib');

const archiveRoot = process.env.E2E_PACKAGED_ROOT;

runTest(async () => {
  if (!archiveRoot || !path.isAbsolute(archiveRoot) || !archiveRoot.endsWith('app.asar'))
    throw new Error('E2E_PACKAGED_ROOT must point to an absolute app.asar path');
  if (!fs.existsSync(archiveRoot)) throw new Error('The packaged app.asar does not exist');

  const { version } = JSON.parse(fs.readFileSync(path.join(archiveRoot, 'package.json'), 'utf8'));
  const expected = require('../package.json').version;
  if (version !== expected) throw new Error(`Expected packaged renderer ${expected}, got ${version}`);

  const account = await register(`packaged${Date.now().toString(36)}`, 'Проверка пакета');
  const win = await openClient('packaged-renderer', account, archiveRoot);
  await waitFor(win, `document.getElementById('conn-dot').classList.contains('ok')`, 'подключение packaged renderer');

  const state = JSON.parse(
    await js(
      win,
      `JSON.stringify({ title: document.title, ready: document.readyState, main: Boolean(document.querySelector('#main')), home: Boolean(document.querySelector('#home-nav')), friends: Boolean(document.querySelector('#friends-nav')) })`
    )
  );
  if (state.ready !== 'complete' || !state.title || !state.main || !state.home || !state.friends)
    throw new Error(`Packaged renderer did not reach the main UI: ${JSON.stringify(state)}`);

  console.log(`✔ app.asar ${version}: renderer loaded, connected and rendered the primary UI`);
});
