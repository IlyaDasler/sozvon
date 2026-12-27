// Устройства: приложение подключается по одноразовому билету, список устройств в настройках, отключённое устройство
// выходит сразу, смена пароля не выбрасывает это устройство. Запуск: node scripts/e2e-room-backfill-runner.js e2e-sessions
const { openSecondDevice, DEVICE2_KEY } = require('./second-device');
const { SERVER, api, register, js, waitFor, sleep, openClient, runTest, ACCEPT_DIALOGS } = require('./e2e-lib');

const online = `document.getElementById('conn-dot').classList.contains('ok')`;

runTest(async () => {
  const a = await register('ses', 'Аня');
  const win = await openClient('ses', a);
  await waitFor(win, online, 'на связи');

  let other;
  try {
    other = await openSecondDevice(a.user.username);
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

    const retained = await other.command(`Api.post('/login', { username: ${JSON.stringify(a.user.username)}, password: 'новый-пароль-1' }).then(s => s.token)`);
    const old = await js(win, 'Api.token');
    await js(win, `(() => {
      const save = store.setSecret;
      store.setSecret = async function (...args) {
        await new Promise(resolve => { window.finishLogout = resolve; });
        store.setSecret = save;
        return save.apply(this, args);
      };
      for (const id of ['messages', 'room-messages', 'tf-secret', 'tf-recovery', 'admin-content']) $(id).textContent = 'private';
      $('set-new-pass').value = 'private';
      $('auth-password').nextElementSibling.click();
      if ($('auth-password').type !== 'text') throw new Error('Показ пароля не включился');
      window.logoutDone = $('logout-btn').onclick();
    })()`);
    await waitFor(win, '!!window.finishLogout', 'запись в хранилище');
    const cleared = await js(win, `!state.me && !Api.token && !$('set-new-pass').value &&
      $('auth-password').type === 'password' &&
      $('main').classList.contains('hidden') && !$('auth').classList.contains('hidden') &&
      ['messages', 'room-messages', 'tf-secret', 'tf-recovery', 'admin-content'].every(id => !$(id).textContent)`);
    await js(win, 'finishLogout(); window.logoutDone');
    if (!cleared) throw new Error('В ожидании хранилища остались данные прошлого профиля');
    if (await js(win, "Boolean(Api.token || state.me)")) throw new Error('Профиль остался активным');
    if (await js(win, "store.getSecret('session', null)")) throw new Error('Сеанс остался на диске');
    const status = async (token, deviceKey) => (await fetch(SERVER + '/api/me', {
      headers: { Authorization: 'Bearer ' + token, 'X-Device-Key': deviceKey, 'X-Client-Version': '3.7.0' },
    })).status;
    if (await status(old, 'e2e-device-key') !== 401) throw new Error('После выхода сервер принимает прежний сеанс');
    if (await status(retained, DEVICE2_KEY) !== 200) throw new Error('Выход затронул другое устройство');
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

    await js(win, `(async () => {
      const request = window.fetch;
      const before = localStorage.getItem('session');
      try {
        for (const payload of ['{"token":', '{}', '{"user":{"id":1}}', '{"token":"fixture","user":{}}']) {
          let writes = 0;
          window.fetch = async (url, opts) => {
            if (new URL(url).pathname === '/api/login') {
              writes++;
              return new Response(payload);
            }
            throw new Error('unexpected request');
          };
          $('auth-username').value = 'demo';
          $('auth-password').value = 'test-pass-1';
          await $('auth-form').onsubmit({ preventDefault() {} });
          if (writes !== 1 || Api.token || state.me || !document.getElementById('auth-error').textContent ||
              localStorage.getItem('session') !== before) throw Error('Неполный ответ входа изменил профиль');
        }
      } finally { window.fetch = request; }
    })()`);
    console.log('✔ неполный ответ входа не создаёт сеанс и не повторяет отправку пароля');

    const clearedAuth = await js(win, `(async () => {
      const current = Api.base;
      const alternate = current.replace('127.0.0.1', 'localhost');
      if (current === alternate) throw Error('different local origin required');
      const fields = ['auth-username','auth-email','auth-password','auth-code','auth-invite','auth-totp','phone-reset-code'];
      for (const mode of ['reset', 'register', 'invite']) {
        const previous = Api.base;
        const pending = { id: 'pending', secret: 'mock', base: previous, phone: '+79990000001' };
        if (mode === 'invite') showPendingSignup('mock-ticket', 'yandex');
        else {
          setAuthMode(mode);
          if (mode === 'reset') phoneResetSignup = pending;
          else phoneSignup = pending;
        }
        for (const field of fields) $(field).value = 'mock';
        $('server-url').value = previous === current ? alternate : current;
        $('server-url').onchange();
        if (state.authMode !== 'login' || phoneSignup || phoneResetSignup || state.pendingSignup ||
            fields.some(id => $(id).value) || $('auth-submit').disabled) return mode;
      }
      return 'ok';
    })()`);
    if (clearedAuth !== 'ok') throw new Error('смена сервера оставила незавершённый вход: ' + clearedAuth);
    console.log('✔ при смене сервера сброшены заявка Telegram, коды и приглашение Яндекса');
  } finally {
    await other?.close();
  }
});
