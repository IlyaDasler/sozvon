const assert = require('node:assert/strict');
const { BrowserWindow } = require('electron');
const { register, befriend, openClient, closeClient, js, waitFor, runTest, SERVER } = require('./e2e-lib');

async function browser(partition) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error(details.message.slice(0, 170));
  });
  await win.loadURL(SERVER + '/');
  assert.equal(await js(win, 'typeof window.desktop'), 'undefined');
  // The disposable local server signs device bundles with a test-only key.
  await js(win, `SozvonBrowser.publicKey = () => ${JSON.stringify(process.env.SOZVON_UPDATE_PUBLIC_KEY)}; true`);
  return win;
}

async function login(win, username) {
  await waitFor(win, 'Boolean(window.Api && Api.base)', 'web boot', 7000);
  const ready = await js(win, `(async () => {
    const password = 'test-pass-1';
    const response = await Api.post(keyBackupPath('/login'), { includeKeyBackup: true, username: ${JSON.stringify(username)}, password });
    await finishLogin(location.origin, response, password);
    return initialE2eeSetup;
  })()`);
  if (!ready) throw new Error('Восстановление ключа: ' + await js(win, 'lastKeyBackupError'));
}

async function chat(win, id) {
  await waitFor(win, `e2eeReady() && state.contacts.has(${id}) && Api.online`, 'профиль и контакты', 10000);
  await js(win, `selectContact(${id}).then(() => true)`);
}
async function send(win, text) {
  await js(win, `dmComposer.area.value = ${JSON.stringify(text)}; dmComposer.submit().then(() => true)`);
  assert.equal(await js(win, 'dmComposer.area.value'), '');
}
async function received(win, id, text) {
  try {
    await waitFor(win, `state.history.get(${id})?.some(m => m.plain?.text === ${JSON.stringify(text)} && m.enc?.v === 3)`, text, 10000);
  } catch (error) {
    const status = await js(win, `({ web: isWeb, history: state.history.get(${id})?.map(m => [m.enc?.v, !!m.plain, m.locked]) })`);
    throw new Error(error.message + ' ' + JSON.stringify(status));
  }
}

async function interruptedFirstLogin() {
  const account = await register('retrykey', 'Повтор входа');
  const first = await browser('interrupted-setup');
  const other = await browser('after-interrupted-setup');
  try {
    await js(first, `(() => {
      const request = window.fetch;
      window.setupWrites = [];
      window.fetch = async (url, opts) => {
        if (opts?.method !== 'PUT' || !String(url).endsWith('/api/me/key')) return request(url, opts);
        const body = JSON.parse(opts.body);
        setupWrites.push([body.publicKey, body.keyBackup.ct]);
        if (setupWrites.length === 1) return new Response('{}', { status: 503 });
        const response = await request(url, opts);
        if (response.ok && setupWrites.length === 2) throw new TypeError('lost acknowledgement');
        return response;
      };
    })()`);
    await login(first, account.user.username);
    assert.ok(await js(first, `setupWrites.length === 2 && setupWrites[0][0] === state.me.publicKey &&
      setupWrites[1][0] === state.me.publicKey && setupWrites[0][1] === setupWrites[1][1] && e2eeReady()`));
    await waitFor(other, 'Boolean(window.Api && Api.base)', 'web boot');
    await js(other, `(async () => {
      const request = window.fetch;
      const password = 'test-pass-1';
      const username = ${JSON.stringify(account.user.username)};
      const result = await Api.post('/login', { username, password });
      window.readAttempts = 0;
      window.fetch = async (url, opts) => {
        if (String(url).includes('/api/key-backup/read') && ++readAttempts === 1) {
          return new Response('{"ct":"partial');
        }
        return request(url, opts);
      };
      try {
        await finishLogin(location.origin, result, password);
        await initialE2eeSetup;
      } finally { window.fetch = request; }
    })()`);
    assert.equal(await js(other, 'readAttempts'), 2);
    assert.ok(await js(other, "e2eeReady() && $('e2ee-setup').classList.contains('hidden')"));
    assert.equal(await js(other, 'e2ee.identity.publicKey'), await js(first, 'e2ee.identity.publicKey'));
  } finally {
    await Promise.all([closeClient(first), closeClient(other)]);
  }
  console.log('✔ обрыв до записи и после неё сохранил один ключ, доступный на втором устройстве');
}

async function simultaneousFirstLogin() {
  const newcomer = await register('twins', 'Два устройства');
  const twins = await Promise.all([browser('twin1'), browser('twin2')]);
  const pending = [];
  const timeout = setTimeout(() => { for (const resume of pending.splice(0)) resume({ cancel: true }); }, 15000);
  for (const win of twins) {
    win.webContents.session.webRequest.onBeforeRequest({ urls: ['*://*/api/me/key*'] }, (details, callback) => {
      if (details.method !== 'PUT') return callback({});
      pending.push(callback);
      if (pending.length === 2) {
        clearTimeout(timeout);
        for (const resume of pending) resume({});
      }
    });
  }
  try {
    await Promise.all(twins.map(win => login(win, newcomer.user.username)));
    const keys = await Promise.all(twins.map(win => js(win, 'e2eeReady() && state.me.publicKey === e2ee.identity.publicKey && state.me.publicKey')));
    assert.equal(pending.length, 2);
    assert.ok(keys[0] && keys[0] === keys[1]);
  } finally {
    clearTimeout(timeout);
    for (const win of twins) win.webContents.session.webRequest.onBeforeRequest(null);
    await Promise.all(twins.map(win => closeClient(win)));
  }
  console.log('✔ два одновременных первых входа используют один ключ без замены');
}

runTest(async () => {
  const a = await register('web1', 'Аня');
  const b = await register('web2', 'Боря');
  await befriend(a, b);
  const alice = await openClient('web1', a);
  const bob = await openClient('web2', b);
  await interruptedFirstLogin();
  await simultaneousFirstLogin();
  await chat(alice, b.user.id);
  await chat(bob, a.user.id);
  await send(alice, 'до открытия вкладки');
  await received(bob, a.user.id, 'до открытия вкладки');
  // A legacy desktop can publish its key before its encrypted backup is available.
  const delayed = await browser('web-delayed-backup');
  await waitFor(delayed, 'Boolean(window.Api && Api.base)', 'web boot');
  await js(delayed, `(async () => {
    const password = 'test-pass-1';
    const result = await Api.post('/login', { username: ${JSON.stringify(b.user.username)}, password });
    const post = Api.post;
    Api.post = async (path, body) => {
      if (path.startsWith('/key-backup/read')) throw Object.assign(Error('pending'), { status: 404 });
      return post(path, body);
    };
    try {
      await finishLogin(location.origin, result, password);
      await initialE2eeSetup;
    } finally { Api.post = post; }
  })()`);
  assert.equal(await js(delayed, "$('e2ee-setup').classList.contains('hidden')"), true);
  await waitFor(delayed, "Api.online && !e2eeReady()", 'ожидание копии без создания другого ключа');
  assert.equal(await js(bob, "uploadKeyBackup('test-pass-1')"), true);
  await waitFor(delayed, "e2eeReady() && $('e2ee-setup').classList.contains('hidden')", 'автоматическое получение запоздавшей копии', 6000);
  assert.equal(await js(delayed, 'e2ee.identity.publicKey'), await js(bob, 'e2ee.identity.publicKey'));
  await chat(delayed, a.user.id);
  await received(delayed, a.user.id, 'до открытия вкладки');
  await closeClient(delayed);
  console.log('✔ копия появилась после входа, история открылась без повторного ввода пароля');

  // Lose the notification while disconnected, after the first timed retry.
  const interrupted = await browser('web-interrupted-backup');
  await waitFor(interrupted, 'Boolean(window.Api && Api.base)', 'web boot');
  await js(interrupted, `(async () => {
    const password = 'test-pass-1';
    const result = await Api.post('/login', { username: ${JSON.stringify(b.user.username)}, password });
    const request = window.fetch;
    window.readAttempts = 0;
    window.fetch = async (url, opts) => {
      if (String(url).includes('/api/key-backup/read') && ++readAttempts <= 3) {
        return new Response('{}', { status: 503 });
      }
      return request(url, opts);
    };
    await finishLogin(location.origin, result, password);
    await initialE2eeSetup;
  })()`);
  await waitFor(interrupted, 'Api.online && readAttempts === 3 && !e2eeReady()', 'сбой первого фонового чтения', 6000);
  await js(interrupted, 'setServerReachable(false); true');
  assert.equal(await js(bob, "uploadKeyBackup('test-pass-1')"), true);
  await js(interrupted, 'checkServerNow()');
  await waitFor(interrupted, "Api.online && e2eeReady() && $('e2ee-setup').classList.contains('hidden')", 'ключ сразу после переподключения', 5000);
  assert.equal(await js(interrupted, 'readAttempts'), 4);
  await chat(interrupted, a.user.id);
  await received(interrupted, a.user.id, 'до открытия вкладки');
  await closeClient(interrupted);
  console.log('✔ после переподключения открылась переписка, даже если уведомление о копии пропущено');

  const web = await browser('web-only');
  await login(web, b.user.username);
  assert.equal(await js(web, "performance.getEntriesByType('resource').some(e => e.name.includes('/api/key-backup/read'))"), false);
  await chat(web, a.user.id);
  await received(web, a.user.id, 'до открытия вкладки');
  assert.equal(await js(web, 'e2ee.identity.publicKey'), await js(bob, 'e2ee.identity.publicKey'));
  console.log('✔ новый браузер восстановил историю десктопа');
  const requests = web.webContents.session.webRequest;
  requests.onBeforeRequest({ urls: ['*://*/api/health*'] }, (_details, done) => done({ cancel: true }));
  try {
    await web.loadURL(SERVER + '/');
    await waitFor(web, "net.pendingBoot && !$('net-retry').classList.contains('hidden')", 'обрыв при запуске');
  } finally {
    requests.onBeforeRequest(null);
  }
  await js(web, `(() => {
    SozvonBrowser.publicKey = () => ${JSON.stringify(process.env.SOZVON_UPDATE_PUBLIC_KEY)};
    const request = window.fetch;
    window.fetch = async (url, opts) => {
      if (!String(url).endsWith('/api/me')) return request(url, opts);
      window.fetch = request;
      window.failedProfile = true;
      return new Response('{}', { status: 503 });
    };
    $('net-retry').click();
  })()`);
  await waitFor(web, "window.failedProfile && net.pendingBoot && !Api.token && net.reachable === false", 'сохранение входа при 503 профиля', 3500);
  await js(web, "$('net-retry').click(); true");
  await waitFor(web, "Api.online && !net.pendingBoot && e2eeReady()", 'повтор после обрыва при запуске', 5000);
  await chat(web, a.user.id);
  await received(web, a.user.id, 'до открытия вкладки');
  console.log('✔ ручная проверка связи продолжила запуск с сохранённой перепиской');
  await send(web, 'ответ из браузера');
  await received(alice, b.user.id, 'ответ из браузера');
  const tab = await browser('web-only');
  await chat(tab, a.user.id);
  await received(tab, a.user.id, 'до открытия вкладки');
  assert.equal(await js(tab, 'deviceHash()'), await js(web, 'deviceHash()'));
  assert.equal(await js(tab, 'JSON.stringify(localStorage).includes("privateJwk")'), false);
  await send(alice, 'доставка на открытые устройства');
  await received(tab, a.user.id, 'доставка на открытые устройства');
  await received(web, a.user.id, 'доставка на открытые устройства');
  await received(bob, a.user.id, 'доставка на открытые устройства');
  console.log('✔ десктоп и две вкладки читают один диалог');
  assert.equal(await js(web, "Boolean(JSON.parse(localStorage.getItem('session')).vault)"), true);
  const c = await register('web3', 'Вера');
  await befriend(a, c);
  const first = await browser('first-in-web');
  await login(first, c.user.username);
  const firstKey = await js(first, 'e2ee.identity.publicKey');
  await chat(alice, c.user.id);
  await chat(first, a.user.id);
  await send(alice, 'первый вход из браузера');
  await received(first, a.user.id, 'первый вход из браузера');
  await closeClient(first);
  const fresh = await openClient('fresh-desktop', null, undefined, { serverUrl: SERVER, waitReady: false });
  await waitFor(fresh, 'document.querySelector(".screen:not(.hidden)")?.id === "auth"', 'форма входа');
  await js(fresh, `document.getElementById('auth-username').value = ${JSON.stringify(c.user.username)};
    document.getElementById('auth-password').value = 'test-pass-1';
    document.getElementById('auth-form').requestSubmit(); true`);
  await chat(fresh, a.user.id);
  assert.equal(await js(fresh, 'e2ee.identity.publicKey'), firstKey);
  await received(fresh, a.user.id, 'первый вход из браузера');
  console.log('✔ новый десктоп восстановил ключ и прочитал историю после первого входа в браузере');

  const visitor = await browser('visitor');
  await js(visitor, "document.getElementById('auth-remember').checked = false; true");
  await login(visitor, a.user.username);
  assert.equal(await js(visitor, "localStorage.getItem('session') === null && Boolean(JSON.parse(sessionStorage.getItem('session')).vault)"), true);
  await closeClient(visitor);
  const reopened = await browser('visitor');
  assert.equal(await js(reopened, "store.getSecret('session', null)"), null);
  console.log('✔ временный вход хранится только до закрытия вкладки');
  await js(tab, "logout().then(() => true)");
  await waitFor(web, '!Api.token && !state.me', 'выход в соседней вкладке', 5000);
  await login(tab, a.user.username);
  await chat(tab, b.user.id);
  await js(web, "logout().then(() => true)");
  assert.equal(await js(tab, "store.getSecret('session', null).then(s => s?.token === Api.token)"), true);
  console.log('✔ выход из старой вкладки не сбрасывает новый профиль');
});
