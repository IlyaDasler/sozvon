// Новый вход по паролю сам забирает ключ шифрования с сервера — без кода переноса.
// Запуск: node scripts/e2e-room-backfill-runner.js e2e-key-backup
const { SERVER, js, waitFor, openClient, register, closeClient, runTest } = require('./e2e-lib');

const { openSecondDevice } = require('./second-device');

const login = async (name, username, opts, password = 'test-pass-1') => {
  const win = await openClient(name, null, undefined, { ...opts, waitReady: false });
  await waitFor(win, `document.querySelector('.screen:not(.hidden)')?.id === 'auth'`, `${name}: форма входа`);
  await js(win,
    `document.getElementById('auth-username').value=${JSON.stringify(username)};` +
    `document.getElementById('auth-password').value=${JSON.stringify(password)};` +
    `document.getElementById('auth-form').requestSubmit(); true`
  );
  await waitFor(win, `Boolean(e2ee.identity?.publicKey) && Boolean(state.me?.publicKey)`, `${name}: ключ`);
  await js(win, `initialE2eeSetup`);
  return win;
};

async function checkAutomaticRestore(device, expectedKey) {
  const result = await device.command(`({
    key: e2ee.identity.publicKey,
    prompted: !$('e2ee-setup').classList.contains('hidden'),
    requests: performance.getEntriesByType('resource').map(e => new URL(e.name).pathname).filter(path => ['/api/login', '/api/key-backup/read'].includes(path))
  })`);
  if (result.key !== expectedKey || result.prompted || result.requests.join(',') !== '/api/login') {
    throw new Error('Восстановление не завершилось за один вход: ' + result.requests.join(','));
  }
}

async function checkPhoneFlows() {
  const account = await register('phone', 'Номер');
  const win = await openClient('phone-confirmation', null, undefined, { serverUrl: SERVER, waitReady: false });
  await waitFor(win, "document.querySelector('.screen:not(.hidden)')?.id === 'auth'", 'вход по телефону');
  const result = await js(win, `(async () => {
    const post = Api.post;
    const signup = { base: Api.base, phone: '8 (999) 000-00-01', id: 'pending', secret: 'test', password: 'test-pass-1' };
    const credentials = { username: ${JSON.stringify(account.user.username)}, password: signup.password };
    const cancelled = await post('/login', credentials);
    let release;
    try {
      Api.post = (path, body) => {
        if (path === '/phone/signup/status') return new Promise(resolve => { release = resolve; });
        if (path === '/phone/signup/cancel') return Promise.resolve({ ok: true });
        return post(path, body);
      };
      setAuthMode('register');
      phoneSignup = signup;
      const response = pollPhone();
      setAuthMode('login');
      release({ status: 'ready', ...cancelled });
      await response;
      if (Api.token || state.me) return 'cancel activated the profile';
      const previous = { ...Api, token: cancelled.token };
      try {
        await previous.request('GET', '/me');
        return 'stale session still active';
      } catch (error) {
        if (error.status !== 401) throw error;
      }
      setAuthMode('register');
      const retry = { ...signup, expiresAt: Math.floor(Date.now() / 1000) + 60 };
      phoneSignup = retry;
      let attempts = 0;
      Api.post = async (path, body) => {
        if (path === '/phone/signup/status') return { status: 'used', userId: cancelled.user.id };
        if (path === '/login') {
          attempts++;
          if (body.username !== '+79990000001' || body.password !== credentials.password ||
              body.expectedUserId !== cancelled.user.id) throw Error('signup resume contract');
          return post(path, { ...body, username: credentials.username });
        }
        return post(path, body);
      };
      await pollPhone();
      if (attempts !== 1 || phoneSignup || state.me?.id !== cancelled.user.id || !await initialE2eeSetup) return 'lost signup response';
      const firstKey = e2ee.identity.publicKey;
      await logout();
      Api.post = (path, body) => {
        if (path === '/password/phone/reset') {
          if (!body.signIn || body.password !== credentials.password || body.code !== '123456') throw Error('reset contract');
          return post('/login', credentials);
        }
        return post(path, body);
      };
      setAuthMode('reset');
      phoneResetSignup = signup;
      $('auth-password').value = credentials.password;
      await finishPhoneReset(signup, '123456');
      if (!Api.token || state.me?.id !== cancelled.user.id || $('auth-password').value) return 'reset did not sign in';
      if (!(await initialE2eeSetup) || !e2eeReady() || firstKey !== e2ee.identity.publicKey) return 'identity missing';
      return 'ok';
    } finally { Api.post = post; }
  })()`);
  if (result !== 'ok') throw new Error(result);
  await closeClient(win);
  console.log('✔ отмена регистрации отзывает сеанс, повтор после обрыва и подтверждённый сброс открывают тот же профиль и ключ');
}

runTest(async () => {
  const username = `keybackup_${Date.now().toString(36).slice(-6)}`;
  const known = await fetch(`${SERVER}/api/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'test-pass-1', displayName: 'Key Backup', inviteCode: process.env.E2E_INVITE }),
  });
  if (!known.ok) throw new Error(`register ${known.status}: ${await known.text()}`);

  const primary = await login('key-backup-a', username, { serverUrl: SERVER });
  const firstKey = await js(primary, `e2ee.identity.publicKey`);
  await checkPhoneFlows();
  const token = await js(primary, `Api.token`);
  const base = await js(primary, `Api.base`);
  const backup = await fetch(`${base}/api/key-backup/read`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'e2e-device-key', 'X-Client-Version': '3.7.0', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ password: 'test-pass-1' }),
  });
  if (!backup.ok) throw new Error(`key-backup ${backup.status}`);
  const blob = await backup.json();
  if (!blob.ct || blob.ct.includes('privateJwk')) throw new Error('ключ уехал на сервер в открытом виде');

  // Simulate the confirmed Telegram callback. Key publication, backup and
  // subsequent login all use the real local API and independent vaults.
  const link = await register('link', 'Привязка');
  const oauth = await openClient('link', link, undefined, { skipE2EE: true });
  const linkedKey = await js(oauth, `(async () => {
    await initialE2eeSetup;
    const user = { ...state.me, hasPhone: true, hasPassword: true };
    const post = Api.post;
    try {
      Api.post = (path, body) => path === '/me/phone/status' ? Promise.resolve({ status: 'ready', user }) : post(path, body);
      state.me.hasPassword = false;
      phoneLink = { id: 'pending', secret: 'test', needsPassword: true, password: 'test-pass-1' };
      await pollPhoneLink();
      return e2eeReady() && user.id === state.me.id && state.me.publicKey === e2ee.identity.publicKey && state.me.publicKey;
    } finally { Api.post = post; }
  })()`);
  if (!linkedKey || linkedKey === firstKey) throw new Error('Для нового аккаунта не создан отдельный ключ');
  await closeClient(oauth);
  const linked = await openSecondDevice(link.user.username);
  try {
    await checkAutomaticRestore(linked, linkedKey);
  } finally {
    await linked.close();
  }
  console.log('✔ первый пароль при привязке телефона создал отдельный ключ и копию для нового устройства');

  const fresh = await openSecondDevice(username);
  try {
    await checkAutomaticRestore(fresh, firstKey);
  } finally {
    await fresh.close();
  }
  console.log('✔ новый вход по паролю восстановил тот же ключ автоматически');
  await js(primary, `openSettings('account');
    document.getElementById('set-cur-pass').value = 'test-pass-1';
    document.getElementById('set-new-pass').value = 'second-password-2';
    document.getElementById('settings-form').requestSubmit(); true`);
  await waitFor(primary, `document.getElementById('settings').classList.contains('hidden')`, 'смена пароля');
  const restored = await openSecondDevice(username, 'second-password-2');
  try {
    await checkAutomaticRestore(restored, firstKey);
    await js(primary, `openSettings('account');
      $('delete-account-btn').click();
      $('delete-password').value = 'second-password-2';
      $('delete-confirm').value = 'УДАЛИТЬ';
      $('delete-account-confirm').onclick()`);
    const isolated = await js(primary, `!$('recovery').classList.contains('hidden') &&
      !$('delete-password').value && !socket && !e2eeReady() && !Api.online`);
    if (!isolated) throw new Error('В режиме восстановления остались активные данные или подключение');
    const remote = await restored.command(`(async () => {
      for (let i = 0; i < 50; i++) {
        if (!socket && !e2eeReady() && !$('recovery').classList.contains('hidden')) return true;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return false;
    })()`);
    if (!remote) throw new Error('Второй клиент не перешёл в режим восстановления');
    await js(primary, "$('recovery-btn').onclick()");
    await waitFor(primary, "Api.online && e2eeReady() && $('recovery').classList.contains('hidden')", 'подключение после восстановления');
    if (await js(primary, 'e2ee.identity.publicKey') !== firstKey) throw new Error('Изменился ключ восстановленного аккаунта');
    console.log('✔ оба клиента остановили чат, восстановление вернуло исходный ключ');
  } finally {
    await restored.close();
  }
  console.log('✔ новый пароль восстанавливает прежний ключ в чистом профиле');
});
