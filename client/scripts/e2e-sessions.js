// Устройства: приложение подключается по одноразовому билету, список устройств в настройках, отключённое устройство
// выходит сразу, смена пароля не выбрасывает это устройство. Запуск (сервер должен работать): npx electron scripts/e2e-sessions.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { SERVER, api, register, js, waitFor, sleep, openClient, runTest, ACCEPT_DIALOGS } = require('./e2e-lib');

const DEVICE2_KEY = 'e2e-device-key-2';

async function loginWithDevice(username, password, deviceKey) {
  const res = await fetch(`${SERVER}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Key': deviceKey, 'X-Client-Version': '3.7.0' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `login ${res.status}`);
  return data;
}

function readResult(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

async function openSecondDevice(auth, dir) {
  const resultFile = path.join(dir, 'result.json');
  const commandFile = path.join(dir, 'command.json');
  fs.mkdirSync(path.join(dir, 'profile'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'session'), { recursive: true });
  const child = spawn(process.execPath, ['--no-sandbox', path.join(__dirname, 'e2e-device-child.js'), SERVER], {
    env: {
      ...process.env,
      SOZVON_E2E: '1',
      SOZVON_E2E_DEVICE_KEY: DEVICE2_KEY,
      SOZVON_E2E_USER_DATA: path.join(dir, 'profile'),
      SOZVON_E2E_SESSION_DATA: path.join(dir, 'session'),
      E2E_USER_DATA: path.join(dir, 'profile'),
      E2E_AUTH: JSON.stringify(auth),
      E2E_COMMAND_FILE: commandFile,
      E2E_RESULT_FILE: resultFile,
      E2E_NAME: 'second-device',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  const until = Date.now() + 40_000;
  while (Date.now() < until) {
    const result = readResult(resultFile);
    if (result?.ready) break;
    if (result?.error) throw new Error(result.error);
    if (child.exitCode !== null) throw new Error(`second device exited ${child.exitCode}: ${stderr.slice(-800)}`);
    await sleep(250);
  }
  if (!readResult(resultFile)?.ready) throw new Error(`second device timeout: ${stderr.slice(-800)}`);
  let sequence = 0;
  return {
    async command(code) {
      const id = ++sequence;
      fs.writeFileSync(commandFile, JSON.stringify({ id, type: 'js', code }));
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const result = readResult(resultFile);
        if (result?.id === id) {
          if (result.error) throw new Error(result.error);
          return result.result;
        }
        await sleep(100);
      }
      throw new Error('second device did not answer');
    },
    close() {
      try { fs.writeFileSync(commandFile, JSON.stringify({ id: 9999, type: 'close' })); } catch {}
      setTimeout(() => child.kill(), 500);
    },
  };
}

const online = `document.getElementById('conn-dot').classList.contains('ok')`;

runTest(async () => {
  const a = await register('ses', 'Аня');
  const win = await openClient('ses', a);
  await waitFor(win, online, 'на связи');

  const second = await loginWithDevice(a.user.username, 'test-pass-1', DEVICE2_KEY);
  const dir = fs.mkdtempSync(path.join(__dirname, '..', '.e2e-sessions-'));
  let other;
  try {
    other = await openSecondDevice(second, dir);
    const secondIsOnline = await other.command(`Boolean(state.me && document.getElementById('conn-dot').classList.contains('ok'))`);
    if (!secondIsOnline) throw new Error('второе устройство не подключилось');

    if ((await js(win, 'socket.ws.url')).includes('token=')) throw new Error('Токен в адресе соединения');
    console.log('✔ соединение — по билету, токена в адресе нет');

    await js(win, ACCEPT_DIALOGS);
    await js(win, `openSettings(); showSettingsTab('account'); true`);
    await waitFor(win, `document.querySelectorAll('#device-list .identity-row').length === 2`, 'два устройства в списке');
    if (!(await js(win, `document.getElementById('device-list').textContent.includes('это устройство')`))) throw new Error('Не отмечено это устройство');
    await js(win, `document.getElementById('devices-revoke').click(); true`);
    await waitFor(win, `document.getElementById('devices-revoke-error').textContent.includes('24 часов')`, 'защита от выхода на других устройствах сразу после входа');
    const sessionsAfterFreshRevoke = await js(win, `Api.get('/sessions').then((sessions) => sessions.length)`);
    if (sessionsAfterFreshRevoke !== 2) throw new Error(`Свежий вход завершил другие сессии: осталось ${sessionsAfterFreshRevoke}`);
    console.log('✔ свежий вход не позволяет завершить другие сессии в течение 24 часов');
    await js(win, `document.querySelector('#device-list .btn').click(); true`);
    const disconnectUntil = Date.now() + 8000;
    let disconnected = false;
    while (Date.now() < disconnectUntil) {
      if (await other.command(`document.getElementById('auth-error').textContent.includes('войдите заново') || !state.me`)) {
        disconnected = true;
        break;
      }
      await sleep(150);
    }
    if (!disconnected) throw new Error('отключённое устройство не вышло');
    const revokedBearer = await other.command('Api.token');
    if (revokedBearer !== '') throw new Error('отключённая сессия оставила bearer token в памяти');
    const revokedSession = await other.command('store.getSecret("session", null)');
    if (revokedSession) throw new Error('отключённая сессия осталась сохранённой после 401');
    await waitFor(win, `document.querySelectorAll('#device-list .identity-row').length === 1`, 'в списке одно устройство');
    console.log('✔ отключённое устройство выходит и очищает сохранённый/in-memory bearer');

    // Смена пароля через тот же settings flow, которым пользуется человек;
    // он также перевязывает защищённую копию E2EE ключа к новому паролю.
    await js(win, `openSettings('account'); true`);
    await waitFor(win, `!document.getElementById('settings').classList.contains('hidden') && document.querySelector('#settings .set-pane[data-pane="account"]:not(.hidden)')`, 'настройки аккаунта открыты');
    await js(win, `document.getElementById('set-cur-pass').value='test-pass-1'; document.getElementById('set-new-pass').value='новый-пароль-1'; document.getElementById('settings-form').requestSubmit(); true`);
    await waitFor(win, `document.getElementById('settings').classList.contains('hidden') && Api.token && Number(state.me?.id) === ${a.user.id}`, 'пароль обновлён и токен сохранён');
    if (!(await js(win, online))) throw new Error('Смена пароля оборвала это устройство');
    if (!(await js(win, `Api.get('/me').then((u) => u.id)`))) throw new Error('После смены пароля запросы не идут');
    console.log('✔ смена пароля не выбрасывает это устройство');

    const stateAfterVaultFailure = await js(win, `(async () => { const original = store.setSecret; store.setSecret = async (key, value) => { if (key === 'session' && value?.token === 'e2e-rotated-token') throw new Error('simulated vault write failure'); return original(key, value); }; try { await rememberToken('e2e-rotated-token'); } catch {} finally { store.setSecret = original; } return JSON.stringify({ token: Api.token, me: state.me?.id || null, mainHidden: document.getElementById('main').classList.contains('hidden'), authVisible: !document.getElementById('auth-form').closest('.hidden'), saved: await store.getSecret('session', null) }); })()`);
    if (stateAfterVaultFailure !== JSON.stringify({ token: '', me: null, mainHidden: true, authVisible: true, saved: null })) throw new Error(`ошибка записи rotated bearer не перевела профиль в безопасный sign-in: ${stateAfterVaultFailure}`);
    console.log('✔ ошибка vault после server-side ротации очищает профиль и показывает вход');
    await js(win, `document.getElementById('server-url').value=${JSON.stringify(SERVER)}; document.getElementById('auth-username').value=${JSON.stringify(a.user.username)}; document.getElementById('auth-password').value='новый-пароль-1'; document.getElementById('auth-form').requestSubmit(); true`);
    await waitFor(win, `Boolean(Api.token) && Number(state.me?.id) === ${a.user.id} && !document.getElementById('main').classList.contains('hidden')`, 'повторный вход после неудачной ротации');
    console.log('✔ повторный вход после неудачной ротации восстанавливает сессию');

    const retained = await loginWithDevice(a.user.username, 'новый-пароль-1', DEVICE2_KEY);
    const old = await js(win, 'Api.token');
    await js(win, "document.getElementById('logout-btn').onclick()");
    if (await js(win, "Boolean(Api.token || state.me)")) throw new Error('Профиль остался активным');
    if (await js(win, "store.getSecret('session', null)")) throw new Error('Сеанс остался на диске');
    const status = async (token, deviceKey) => (await fetch(SERVER + '/api/me', {
      headers: { Authorization: 'Bearer ' + token, 'X-Device-Key': deviceKey, 'X-Client-Version': '3.7.0' },
    })).status;
    if (await status(old, 'e2e-device-key') !== 401) throw new Error('После выхода сервер принимает прежний сеанс');
    if (await status(retained.token, DEVICE2_KEY) !== 200) throw new Error('Выход затронул другое устройство');
    console.log('✔ выход на одном устройстве завершает серверную сессию только этого устройства');
    await js(win, `document.getElementById('auth-username').value=${JSON.stringify(a.user.username)};
      document.getElementById('auth-password').value='новый-пароль-1';
      document.getElementById('auth-form').requestSubmit(); true`);
    await waitFor(win, 'Boolean(Api.token && Api.online && state.me && socket && e2eeReady())', 'подключение перед сменой сервера');
    const beforeSwitch = await js(win, 'Api.token');
    await js(win, "openSettings('account'); document.getElementById('server-change-btn').onclick()");
    if (!(await js(win, `!Api.token && !socket && !state.me && !state.contacts.size && !state.hubs.size && !e2eeReady()
      && !document.getElementById('server-field').closest('.hidden')`))) throw new Error('Смена сервера не закрыла старый профиль');
    if (await status(beforeSwitch, 'e2e-device-key') !== 401) throw new Error('Смена сервера сохранила активный сеанс');
    console.log('✔ смена сервера закрывает соединение и показывает форму с адресом');
  } finally {
    other?.close();
    await sleep(500);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});
