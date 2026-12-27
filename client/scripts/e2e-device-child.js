process.env.SOZVON_E2E = '1';
const { app } = require('electron');
const fs = require('node:fs');
const { writeE2EResult } = require('./e2e-result-file');

const { openClient, js, waitFor, SERVER } = require('./e2e-lib');

const commandFile = process.env.E2E_COMMAND_FILE;
const resultFile = process.env.E2E_RESULT_FILE;

function write(payload) {
  // This helper must never create `undefined.tmp` in the checkout when launched
  // without the parent runner's result-file contract.
  if (!writeE2EResult(resultFile, payload)) {
    process.exitCode = 1;
    app.quit();
    return false;
  }
  return true;
}

app.whenReady().then(async () => {
  const { username, password, waitForKey = true } = JSON.parse(process.env.E2E_LOGIN);
  const win = await openClient('second-device', null, undefined, { serverUrl: SERVER, waitReady: false });
  await waitFor(win, "document.querySelector('.screen:not(.hidden)')?.id === 'auth'", 'форма входа');
  await js(win, `
    document.getElementById('auth-username').value = ${JSON.stringify(username)};
    document.getElementById('auth-password').value = ${JSON.stringify(password)};
    document.getElementById('auth-form').requestSubmit(); true
  `);
  const keyState = waitForKey ? 'e2eeReady()' : "!document.getElementById('e2ee-setup').classList.contains('hidden')";
  await waitFor(win, "document.getElementById('conn-dot').classList.contains('ok') && " + keyState, 'вход с другого устройства', 30000);
  await js(win, 'initialE2eeSetup');
  write({ ready: true });
  setInterval(async () => {
    if (!commandFile || !fs.existsSync(commandFile)) return;
    let command;
    try { command = JSON.parse(fs.readFileSync(commandFile, 'utf8')); } catch { return; }
    try { fs.unlinkSync(commandFile); } catch {}
    if (command.type === 'close') {
      write({ id: command.id, result: true });
      app.quit();
      return;
    }
    try {
      write({ id: command.id, result: await js(win, command.code) });
    } catch (error) {
      write({ id: command.id, error: String(error?.message || error) });
    }
  }, 150).unref();
}).catch((error) => {
  write({ error: String(error?.stack || error) });
  app.quit();
});
