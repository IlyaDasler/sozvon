// Два устройства одного аккаунта: отдельный Electron-процесс с другим device key.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { SERVER, sleep } = require('./e2e-lib');
const { readE2EResult, writeE2EResult } = require('./e2e-result-file');

const DEVICE2_KEY = 'e2e-device-key-2';

async function openSecondDevice(username, password = 'test-pass-1', { waitForKey = true } = {}) {
  const dir = fs.mkdtempSync(path.join(process.env.SOZVON_E2E_USER_DATA, 'second-'));
  const resultFile = path.join(dir, 'result.json');
  const commandFile = path.join(dir, 'command.json');
  const userData = path.join(dir, 'profile');
  const sessionData = path.join(dir, 'session');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(sessionData, { recursive: true });
  const child = spawn(process.execPath, [path.join(__dirname, 'e2e-entry.js'), SERVER], {
    windowsHide: true,
    env: {
      ...process.env,
      SOZVON_E2E: '1',
      SOZVON_E2E_SCENARIO: 'e2e-device-child',
      SOZVON_E2E_DEVICE_KEY: DEVICE2_KEY,
      SOZVON_E2E_USER_DATA: userData,
      SOZVON_E2E_SESSION_DATA: sessionData,
      E2E_LOGIN: JSON.stringify({ username, password, waitForKey }),
      E2E_COMMAND_FILE: commandFile,
      E2E_RESULT_FILE: resultFile
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let childOutput = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      childOutput = `${childOutput}${String(chunk)}`.slice(-4000);
    });
  let error;
  child.once('error', (err) => {
    error = err;
  });
  const exited = new Promise((resolve) => child.once('close', resolve));
  async function close() {
    if (child.exitCode !== null || child.signalCode) return;
    writeE2EResult(commandFile, { type: 'close' });
    await Promise.race([exited, sleep(1500)]);
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exited;
  }
  async function waitResult(ready, timeout) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (error) throw error;
      const data = readE2EResult(resultFile);
      if (data?.error) throw new Error(data.error);
      if (data && ready(data)) return data;
      if (child.exitCode !== null || child.signalCode) throw new Error('Second device exited (' + (child.exitCode ?? child.signalCode) + '): ' + childOutput);
      await sleep(100);
    }
    throw new Error('Second device timeout: ' + childOutput);
  }
  try {
    await waitResult((result) => result.ready, 90_000);
  } catch (err) {
    await close();
    throw err;
  }
  let seq = 0;
  async function command(code) {
    const id = ++seq;
    if (!writeE2EResult(commandFile, { id, type: 'js', code })) throw new Error('Cannot send test command');
    return (await waitResult((data) => data.id === id, 30_000)).result;
  }
  return { command, close };
}

module.exports = { openSecondDevice, DEVICE2_KEY };
