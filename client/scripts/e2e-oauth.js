// Сквозной тест входа через Яндекс и регистрации по почте в интерфейсе приложения.
// Поднимает свой сервер и поддельные сервисы входа; браузер пользователя заменяет обычный HTTP-запрос.
// Запуск: npx electron scripts/e2e-oauth.js   (E2E_SHOTS=папка — сохранить скриншоты)
process.env.SOZVON_E2E = '1';
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { clientRoot } = require('./e2e-client-root');
const { listenForOAuth } = require(path.join(clientRoot, 'oauth-loopback'));
const { registerVault } = require(path.join(clientRoot, 'vault'));
const { registerDeviceKey } = require(path.join(clientRoot, 'device-key'));
const { registerIdentityVault } = require(path.join(clientRoot, 'identity-vault'));

const serverDir = path.join(__dirname, '..', '..', 'server-go');
const workspace = path.join(__dirname, '..');
const profileDir = process.env.SOZVON_E2E_USER_DATA || path.join(workspace, `.e2e-oauth-profile-${process.pid}`);
const sessionDir = process.env.SOZVON_E2E_SESSION_DATA || path.join(profileDir, 'session');
fs.mkdirSync(profileDir, { recursive: true });
fs.mkdirSync(sessionDir, { recursive: true });
app.setPath('userData', profileDir);
app.setPath('sessionData', sessionDir);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function reservePort() {
  const listener = net.createServer();
  return new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const { port } = listener.address();
      listener.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function testTelegram() {
  const updates = [];
  let resetCode;
  let deliveries = 0;
  const chat = { id: 7001, type: 'private' };
  const from = { id: chat.id, is_bot: false };
  return {
    confirm(link) {
      const token = new URL(link).searchParams.get('start');
      if (!token) throw new Error('В ссылке нет заявки на подтверждение');
      updates.push(
        { update_id: 1, message: { from, chat, text: '/start ' + token } },
        { update_id: 2, message: { from, chat, contact: { user_id: chat.id, phone_number: '+79990000001' } } },
      );
    },
    async code() {
      for (let i = 0; i < 50 && !resetCode; i++) await sleep(100);
      if (!resetCode) throw new Error('Бот не прислал код для привязанного номера');
      if (deliveries !== 1) throw new Error('Бот дублировал код сброса');
      return resetCode;
    },
    async handle(req, res) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const params = JSON.parse(body || '{}');
      let result;
      if (req.url.endsWith('/getMe')) result = { id: 123, username: 'sozvon_test_bot', is_bot: true };
      else if (req.url.endsWith('/getUpdates')) {
        await sleep(150);
        result = updates.filter(item => item.update_id >= params.offset);
      } else if (req.url.endsWith('/sendMessage')) {
        if (params.chat_id === chat.id && params.text.startsWith('Код сброса пароля')) {
          deliveries++;
          resetCode = params.text.match(/\b\d{6}\b/)?.[0];
        }
        result = { message_id: 42 };
      } else return res.writeHead(404).end();
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' }).end(JSON.stringify({ ok: true, result }));
    },
  };
}

function startMockOAuth() {
  const telegram = testTelegram();
  const mock = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/bot123:test/')) return telegram.handle(req, res);
    if (url.pathname === '/yandex/authorize') {
      const callback = new URL(url.searchParams.get('redirect_uri'));
      callback.searchParams.set('code', 'e2e-oauth-code');
      callback.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { Location: callback.toString() }).end();
      return;
    }
    if (url.pathname === '/yandex/token' && req.method === 'POST') {
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: 'e2e-oauth-token' }));
      return;
    }
    if (url.pathname === '/yandex/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        id: 'e2e-yandex-user',
        login: 'ivan.petrov',
        display_name: 'Иван Петров',
      }));
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve, reject) => {
    mock.once('error', reject);
    mock.listen(0, '127.0.0.1', () => resolve({
      telegram,
      base: `http://127.0.0.1:${mock.address().port}`,
      close: () => new Promise((done) => mock.close(done)),
    }));
  });
}

async function waitFor(win, expr, what, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await win.webContents.executeJavaScript(expr)) return;
    await sleep(200);
  }
  throw new Error(`Не дождались: ${what}`);
}

async function shot(win, name) {
  if (!process.env.E2E_SHOTS) return;
  // Скрытое окно перерисовывается не сразу — просим кадр явно
  win.webContents.invalidate();
  await sleep(1200);
  const image = await win.webContents.capturePage();
  fs.writeFileSync(path.join(process.env.E2E_SHOTS, `${name}.png`), image.toPNG());
}

// Нажимает кнопку по тексту, как это сделал бы человек
const click = (win, selector, text) =>
  win.webContents.executeJavaScript(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.includes(${JSON.stringify(text)})).click()`
  );

registerVault();
registerDeviceKey();
registerIdentityVault();
ipcMain.handle('update:status', () => ({ state: 'idle', current: require('../package.json').version }));
ipcMain.handle('update:public-key', () => process.env.SOZVON_UPDATE_PUBLIC_KEY);
ipcMain.handle('update:verify-key-history', (_event, entryHash, signature) => {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(process.env.SOZVON_UPDATE_PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.from(String(entryHash)), key, Buffer.from(String(signature), 'base64'));
  } catch {
    return false;
  }
});
ipcMain.handle('system:theme', () => ({ accent: '', dark: true }));
ipcMain.handle('games:running', () => []);
ipcMain.handle('ptt:names', () => []);

async function webOAuth(serverUrl, expectedKey) {
  const browser = new BrowserWindow({
    show: false,
    webPreferences: { partition: 'web-oauth', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const js = (expr) => browser.webContents.executeJavaScript(expr);
  const requests = browser.webContents.session.webRequest;
  const trace = [];
  const allowed = new Set(['/api/oauth/yandex/web', '/api/oauth/yandex/callback', '/api/oauth/web/exchange', '/api/health', '/api.mjs', '/app.js', '/']);
  function record(info) {
    const path = new URL(info.url).pathname;
    if (allowed.has(path)) trace.push([path, info.error || info.statusCode, info.responseHeaders?.['Content-Type']?.[0]]);
  }
  requests.onCompleted(record);
  requests.onErrorOccurred(record);
  const enter = async () => {
    trace.length = 0;
    await browser.loadURL(serverUrl + '/api/oauth/yandex/web');
    try {
      await waitFor(browser, "state.me?.username === 'ivan.petrov' && !location.search", 'вход в браузере через Яндекс');
    } catch (error) {
      const flags = await js(`({ api: !!window.Api, secure: isSecureContext, online: navigator.onLine,
        pending: net.pendingBoot, reachable: net.reachable, hasQuery: !!location.search,
        error: !!$('auth-error').textContent, hasUser: !!state.me, hasKey: e2eeReady() })`);
      throw new Error(error.message + ' ' + JSON.stringify({ flags, trace }));
    }
  };
  const verify = async () => {
    await waitFor(browser, "e2eeReady() && $('e2ee-setup').classList.contains('hidden')", 'ключ в веб-клиенте');
    if (await js('e2ee.identity.publicKey') !== expectedKey) throw new Error('Веб-клиент открыл другой ключ');
  };
  try {
    await enter();
    await waitFor(browser, "!$('e2ee-setup').classList.contains('hidden')", 'подтверждение пароля на новом устройстве');
    await js("$('e2ee-password').value = 'secret-pass1'; $('e2ee-unlock-btn').click(); true");
    await verify();
    await js('logout()');
    await enter();
    await verify();
    console.log('✔ новый браузер открывает прежний ключ после подтверждения пароля, повторный вход через Яндекс без запроса');
  } finally {
    browser.destroy();
  }
}

async function phoneJourney(win, telegram) {
  const js = code => win.webContents.executeJavaScript(code);
  await js('initialE2eeSetup');
  await js('logout()');
  await js(`(() => {
    setAuthMode('register');
    $('auth-email').value = '8 (999) 000-00-01';
    $('auth-display').value = 'phone-one';
    $('auth-password').value = 'first-phone-password';
    $('auth-invite').value = 'friends';
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (String(args[0]).endsWith('/phone/signup/status') && (await response.clone().json()).status === 'ready') {
        window.fetch = original;
        window.lostConfirmation = true;
        throw new TypeError('simulated dropped response');
      }
      return response;
    };
    $('auth-form').requestSubmit();
  })()`);
  await waitFor(win, 'Boolean(phoneSignup?.deepLink)', 'ссылка на тестового бота');
  telegram.confirm(await js('phoneSignup.deepLink'));
  await waitFor(win, "window.lostConfirmation && state.me?.username === 'phone-one' && e2eeReady()", 'вход после потери подтверждения');
  const account = await js('initialE2eeSetup.then(ok => ok && { id: state.me.id, key: e2ee.identity.publicKey })');
  if (!account?.key) throw new Error('После обрыва не сохранён ключ');
  await js('logout()');
  await js(`setAuthMode('reset');
    $('auth-email').value = '8 (999) 000-00-01';
    $('auth-password').value = 'second-phone-password';
    (() => {
      const original = window.fetch;
      let first;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (!String(args[0]).endsWith('/password/phone/start')) return response;
        const {id, secret, deepLink, expiresAt} = await response.clone().json();
        if (!first) {
          first = {id, secret, deepLink, expiresAt};
          throw new TypeError('simulated dropped reset response');
        }
        window.fetch = original;
        window.resumedPhoneReset = id === first.id && secret === first.secret && deepLink === first.deepLink && expiresAt === first.expiresAt;
        return response;
      };
    })();
    $('auth-form').requestSubmit(); true`);
  await waitFor(win, "phoneResetSignup && !$('phone-reset-code-field').classList.contains('hidden')", 'сброс через код бота');
  if (!await js('window.resumedPhoneReset')) throw new Error('Повтор запроса заменил заявку Telegram');
  const code = await telegram.code();
  await js(`$('phone-reset-code').value = ${JSON.stringify(code)}; $('auth-form').requestSubmit(); true`);
  await waitFor(win, "state.me?.username === 'phone-one' && e2eeReady()", 'вход после сброса через Telegram');
  const key = await js('initialE2eeSetup.then(ok => ok && e2ee.identity.publicKey)');
  if (account.key !== key || account.id !== await js('state.me.id')) throw new Error('При сбросе ключ аккаунта изменился');
  console.log('✔ тестовый Telegram, обрывы при регистрации и запросе кода, повторный вход и сброс по коду сохранили профиль и ключ');
}

async function run(mailFile, serverUrl, telegram) {
  // Вместо браузера: переходим по ссылке входа, поддельный сервис сразу перенаправляет на localhost
  ipcMain.handle('oauth', async (_e, authUrl) => {
    const pending = await listenForOAuth(authUrl);
    await fetch(authUrl, { redirect: 'follow' });
    return pending.result;
  });

  const ses = session.fromPartition('e2e-oauth');
  const win = new BrowserWindow({
    // E2E_SHOW=1 — показать окно: скриншоты скрытого окна иногда отстают на кадр
    show: process.env.E2E_SHOW === '1',
    width: 1100,
    height: 720,
    webPreferences: {
      session: ses,
      preload: path.join(clientRoot, 'preload.js'),
      additionalArguments: [`--sozvon-app-version=${require('../package.json').version}`],
      contextIsolation: true,
    },
  });
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') console.error(`[renderer] ${event.message}`);
  });
  await win.loadFile(path.join(clientRoot, 'renderer', 'index.html'));
  await win.webContents.executeJavaScript(
    `localStorage.clear(); document.getElementById('server-url').value = '${serverUrl}';
     document.getElementById('server-url').dispatchEvent(new Event('change')); true`
  );
  const providerButtons = '#oauth-buttons .oauth-btn';
  await waitFor(win, `document.querySelector('${providerButtons}')?.textContent.includes('Яндекс')`, 'кнопка Яндекса');
  if (await win.webContents.executeJavaScript(`document.querySelectorAll('${providerButtons}').length !== 1`))
    throw new Error('В списке OAuth ожидался только Яндекс');
  if (await win.webContents.executeJavaScript(`[...document.querySelectorAll('.oauth-btn')].some((b) => /Google|VK/.test(b.textContent))`))
    throw new Error('Кнопки Google или VK всё ещё на экране');
  await shot(win, 'oauth-login');
  console.log('✔ провайдер OAuth — Яндекс, Google и VK убраны');

  // Вход через Яндекс без профиля: приложение просит только код приглашения, повторно входить не нужно
  await click(win, providerButtons, 'Яндекс');
  await waitFor(
    win,
    `Boolean(state.pendingSignup) && document.getElementById('auth-subtitle').textContent.includes('подтверждён') &&
     document.getElementById('username-field').classList.contains('hidden') &&
     !document.getElementById('invite-field').classList.contains('hidden')`,
    'экран ввода кода приглашения'
  );
  await shot(win, 'oauth-pending');
  console.log('✔ после входа через Яндекс приложение просит только код приглашения');

  await win.webContents.executeJavaScript(`document.getElementById('auth-invite').value = 'wrong'; true`);
  await click(win, '#auth-submit', 'Создать профиль');
  await waitFor(win, `document.getElementById('auth-error').textContent.includes('Неверный код')`, 'ошибка неверного кода');
  console.log('✔ с неверным кодом профиль не создаётся');

  await win.webContents.executeJavaScript(`document.getElementById('auth-invite').value = 'friends'; true`);
  await click(win, '#auth-submit', 'Создать профиль');
  await waitFor(win, `!document.getElementById('main').classList.contains('hidden')`, 'вход в приложение');
  const me = await win.webContents.executeJavaScript('state.me');
  if (me.username !== 'ivan.petrov' || me.displayName !== 'Иван Петров') throw new Error(`Не тот профиль: ${JSON.stringify(me)}`);
  console.log(`✔ регистрация через Яндекс: профиль «${me.displayName}», логин ${me.username}`);

  // Аватарка: рисуем картинку 640×480 и загружаем тем же кодом, что и кнопка «Загрузить фото»
  await win.webContents.executeJavaScript('openSettings()');
  await win.webContents.executeJavaScript(`(async () => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 480;
    const g = c.getContext('2d'); g.fillStyle = '#ff7a00'; g.fillRect(0, 0, 640, 480);
    g.fillStyle = '#1b2a6b'; g.beginPath(); g.arc(320, 240, 170, 0, Math.PI * 2); g.fill();
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const upload = uploadAvatar(new File([blob], 'photo.png', { type: 'image/png' }));
    while (!cropOpen()) await new Promise((r) => setTimeout(r, 20));
    document.getElementById('crop-ok').click();
    await upload;
  })()`);
  await waitFor(win, `/^\\/api\\/avatars\\/[a-f0-9]{32}\\.webp$/.test(state.me.avatarUrl || '')`, 'загрузка аватарки');
  const avatarOk = await win.webContents.executeJavaScript(`(async () => {
    const res = await fetch(Api.base + state.me.avatarUrl);
    const bmp = await createImageBitmap(await res.blob());
    const el = document.getElementById('set-avatar');
    const css = getComputedStyle(el);
    return res.ok && bmp.width === 256 && bmp.height === 256 && el.textContent === '' &&
      css.backgroundImage.includes(state.me.avatarUrl) && css.backgroundSize === 'cover';
  })()`);
  if (!avatarOk) throw new Error('Аватарка не отдаётся или не 256×256');
  await shot(win, 'oauth-settings');
  await win.webContents.executeJavaScript('closeSettings()');
  console.log('✔ аватарка загружена, обрезана до 256×256 и показана в профиле');

  // Почта привязывается к профилю, как Яндекс: адрес, код из письма
  {
    const set = (id, value) => win.webContents.executeJavaScript(`document.getElementById('${id}').value = ${JSON.stringify(value)}; true`);
    await win.webContents.executeJavaScript('openSettings()');
    await waitFor(win, `[...document.querySelectorAll('.identity-row')].some((r) => r.textContent.includes('Почта') && r.textContent.includes('не привязана'))`, 'строка почты в настройках');
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('.identity-row')].find((r) => r.textContent.includes('Почта')).querySelector('button').click(); true`);
    await set('link-email', 'Ivan@Mail.ru');
    await win.webContents.executeJavaScript(`document.getElementById('link-send').click(); true`);
    await waitFor(win, `document.getElementById('link-hint').textContent.includes('Код отправлен')`, 'письмо для привязки');
    const lines = fs.readFileSync(mailFile, 'utf8').trim().split('\n').map(JSON.parse);
    await set('link-code', lines.filter((l) => l.purpose === 'link' && l.to === 'ivan@mail.ru').at(-1).code);
    await set('link-new-password', 'secret-pass1');
    await win.webContents.executeJavaScript(`document.getElementById('link-confirm').click(); true`);
    await waitFor(win, `state.me.email === 'ivan@mail.ru' || Boolean(document.getElementById('settings-error').textContent)`, 'ответ привязки почты');
    if (await win.webContents.executeJavaScript(`state.me.email !== 'ivan@mail.ru'`)) {
      throw new Error(`Почта не привязалась: ${await win.webContents.executeJavaScript(`document.getElementById('settings-error').textContent`)}`);
    }
    await waitFor(win, `state.me.email === 'ivan@mail.ru' && !document.getElementById('link-confirm').disabled`, 'завершение привязки и сохранение ключа');
    await waitFor(win, `e2eeReady() && state.me.publicKey === e2ee.identity.publicKey`, 'ключ создан после задания пароля');
    const keyBackup = await win.webContents.executeJavaScript(`Api.post('/key-backup/read', { password: 'secret-pass1' })`);
    if (!keyBackup?.ct) throw new Error('После привязки почты не появилась зашифрованная резервная копия ключа');
    await shot(win, 'settings-email');
    await win.webContents.executeJavaScript('closeSettings()');
    console.log('✔ почта привязывается к профилю в настройках по коду из письма');
  }

  const beforeOAuth = await win.webContents.executeJavaScript('e2ee.identity.publicKey');
  // Выходим и входим заново через Яндекс — должен открыться тот же профиль
  await win.webContents.executeJavaScript(`document.getElementById('logout-btn').click(); true`);
  await click(win, providerButtons, 'Яндекс');
  await waitFor(win, `state.me?.username === 'ivan.petrov'`, 'вход через Яндекс');
  await waitFor(win, 'e2eeReady() && state.me?.publicKey', 'ключ после повторного входа через Яндекс');
  const afterOAuth = await win.webContents.executeJavaScript('initialE2eeSetup.then(ok => ok && e2ee.identity.publicKey)');
  if (!beforeOAuth || beforeOAuth !== afterOAuth) throw new Error('Вход через Яндекс не восстановил прежний ключ');
  console.log('✔ вход через Яндекс возвращает тот же профиль и ключ без повторного ввода пароля');

  await webOAuth(serverUrl, beforeOAuth);

  // Регистрация по своей почте: код приходит в письме (здесь — в файл), его вводят и создают аккаунт
  const set = (id, value) => win.webContents.executeJavaScript(`document.getElementById('${id}').value = ${JSON.stringify(value)}; true`);
  const lastCode = (purpose) => {
    const lines = fs.existsSync(mailFile) ? fs.readFileSync(mailFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
    return lines.filter((l) => l.purpose === purpose).at(-1)?.code;
  };
  await win.webContents.executeJavaScript(`document.getElementById('logout-btn').click(); true`);
  await click(win, '#auth-toggle', 'Зарегистрироваться');
  await waitFor(
    win,
    `!document.getElementById('email-field').classList.contains('hidden') && !document.getElementById('code-field').classList.contains('hidden') &&
     document.getElementById('username-field').classList.contains('hidden')`,
    'поля регистрации по почте'
  );
  await set('auth-email', 'Anna@Mail.ru');
  await set('auth-display', 'Аня');
  await set('auth-password', 'secret-pass1');
  await set('auth-invite', 'friends');
  await click(win, '#auth-submit', 'Создать аккаунт'); // кода ещё нет — отправляет его
  await waitFor(win, `document.getElementById('code-hint').textContent.includes('Код отправлен')`, 'письмо с кодом');
  await shot(win, 'email-register');
  await set('auth-code', lastCode('register'));
  await click(win, '#auth-submit', 'Создать аккаунт');
  await waitFor(win, `state.me?.email === 'anna@mail.ru' && state.me.displayName === 'Аня'`, 'регистрация по почте');
  console.log(`✔ регистрация по почте с кодом из письма: логин ${await win.webContents.executeJavaScript('state.me.username')}`);

  await waitFor(win, 'e2eeReady() && state.me?.publicKey', 'ключ перед сбросом пароля');
  const originalKey = await win.webContents.executeJavaScript('initialE2eeSetup.then(ok => ok && e2ee.identity.publicKey)');
  if (!originalKey) throw new Error('Резервная копия до сброса пароля не создана');

  // Вход по почте и смена забытого пароля
  await win.webContents.executeJavaScript(`document.getElementById('logout-btn').click(); true`);
  await set('auth-username', 'anna@mail.ru');
  await click(win, '#auth-forgot', 'Забыли пароль');
  await waitFor(win, `state.authMode === 'reset' && document.getElementById('auth-email').value === 'anna@mail.ru'`, 'экран смены пароля');
  await set('auth-password', 'newpass1');
  await click(win, '#auth-submit', 'Сменить пароль');
  await waitFor(win, `document.getElementById('code-hint').textContent.includes('подтверждённую почту')`, 'ответ на запрос сброса пароля');
  const resetCode = lastCode('reset');
  if (!/^\d{6}$/.test(resetCode || '')) throw new Error('В тестовой почте нет кода сброса пароля');
  await set('auth-code', resetCode);
  await click(win, '#auth-submit', 'Сменить пароль');
  await waitFor(win, `state.me?.email === 'anna@mail.ru'`, 'вход после смены пароля');
  await waitFor(win, 'e2eeReady() && state.me?.publicKey', 'ключ после сброса пароля');
  const restored = await win.webContents.executeJavaScript('initialE2eeSetup.then(ok => ok && e2ee.identity.publicKey)');
  if (restored !== originalKey) throw new Error('После сброса пароля не обновилась копия прежнего ключа');
  const checked = await win.webContents.executeJavaScript(`(async () => {
    const backup = await fetchKeyBackup('newpass1');
    if (!backup || backup.needsRewrap) return false;
    const candidate = await identityProvider().unwrapBackup(identityContext(), backup, 'newpass1', state.me.id);
    await identityProvider().discardBackup(candidate.candidateToken);
    return candidate.publicKey;
  })()`);
  if (checked !== originalKey) throw new Error('Новый пароль не открывает прежний ключ');
  console.log('✔ после сброса по письму новый пароль открывает ту же копию ключа');
  await win.webContents.executeJavaScript(`document.getElementById('logout-btn').click(); true`);
  await set('auth-username', 'anna@mail.ru');
  await set('auth-password', 'newpass1');
  await click(win, '#auth-submit', 'Войти');
  await waitFor(win, `state.me?.email === 'anna@mail.ru'`, 'вход по почте с новым паролем');
  console.log('✔ «Забыли пароль?» меняет пароль по коду из письма, вход по почте работает');
  await phoneJourney(win, telegram);
}

app.whenReady().then(async () => {
  let dataDir;
  let mailFile;
  let mock;
  let server;
  let serverOutput = '';
  let code = 0;
  try {
    dataDir = fs.mkdtempSync(path.join(workspace, '.e2e-oauth-data-'));
    mailFile = path.join(dataDir, 'mail.jsonl');
    const signing = crypto.generateKeyPairSync('ed25519');
    const signingKeyPath = path.join(dataDir, 'update-signing-key.pem');
    fs.writeFileSync(signingKeyPath, signing.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    process.env.SOZVON_UPDATE_PUBLIC_KEY = signing.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    mock = await startMockOAuth();
    const port = await reservePort();
    const serverUrl = `http://127.0.0.1:${port}`;
    const serverEnv = {
      ...process.env,
      PORT: String(port),
      LISTEN_ADDR: `127.0.0.1:${port}`,
      DATA_DIR: dataDir,
      WEB_DIR: path.join(__dirname, '..', 'renderer'),
      INVITE_CODE: 'friends',
      AUTH_RATE_LIMIT: '100',
      MAIL_TEST_FILE: mailFile,
      OAUTH_TEST_BASE: mock.base,
      TELEGRAM_BOT_TOKEN: '123:test',
      TELEGRAM_API_BASE: mock.base,
      UPDATE_SIGNING_KEY: signingKeyPath,
      YANDEX_CLIENT_ID: 'e2e-client',
      YANDEX_CLIENT_SECRET: 'e2e-secret',
      TEMP: dataDir,
      TMP: dataDir,
      ...(process.env.RUNNER_ENVIRONMENT === 'github-hosted' ? {} : { GOCACHE: path.join(dataDir, 'go-cache') }),
    };
    const serverExe = path.join(dataDir, 'sozvon-e2e-server.exe');
    // A cold Go build can take longer than Chromium's network service watchdog.
    await promisify(execFile)('go', ['build', '-tags=e2e', '-o', serverExe, '.'], {
      cwd: serverDir, env: serverEnv, windowsHide: true, timeout: 180_000,
    });
    const serverLogPath = path.join(dataDir, 'server.log');
    const serverLogFd = fs.openSync(serverLogPath, 'a');
    server = spawn(serverExe, [], {
      cwd: serverDir,
      env: serverEnv,
      // Binding is loopback-only above; write logs to disk so no pipe can
      // block this Electron process while the renderer scenarios run.
      stdio: ['ignore', serverLogFd, serverLogFd],
      windowsHide: true,
    });
    fs.closeSync(serverLogFd);
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      if (server.exitCode !== null) break;
      ready = await fetch(`${serverUrl}/api/health`).then((r) => r.ok, () => false);
      if (!ready) await sleep(250);
    }
    if (!ready) {
      serverOutput = fs.existsSync(serverLogPath) ? fs.readFileSync(serverLogPath, 'utf8').slice(-4000) : '';
      throw new Error(`Go API не запустился для OAuth E2E${serverOutput ? `: ${serverOutput}` : ''}`);
    }
    await run(mailFile, serverUrl, mock.telegram);
    console.log('\nВсе проверки пройдены');
  } catch (err) {
    console.error('✖', err.message);
    code = 1;
  } finally {
    if (server && server.exitCode === null) {
      server.kill();
      await Promise.race([once(server, 'exit'), sleep(2000)]);
    }
    if (mock) await mock.close();
    await sleep(500);
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
    app.exit(code);
  }
});
