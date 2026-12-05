// Окно входа через Яндекс внутри приложения: после ответа сервиса закрывается само,
// а если его закрыть до входа — вход отменяется. Сервис входа поддельный, на этом же компьютере.
// Запуск: npx electron scripts/e2e-oauth-window.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { listenForOAuth, openOAuthWindow, opensInApp } = require('../oauth-loopback');

// This standalone test does not go through run-e2e.js, so isolate every
// Electron write path instead of touching the user's shared %APPDATA% profile.
const runnerUserData = process.env.SOZVON_E2E_USER_DATA;
const runnerSessionData = process.env.SOZVON_E2E_SESSION_DATA;
const standaloneProfile = runnerUserData ? null : path.join(__dirname, '..', `.e2e-oauth-window-${process.pid}`);
const userData = runnerUserData || standaloneProfile;
const sessionData = runnerSessionData || path.join(userData, 'session-data');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(sessionData, { recursive: true });
app.setPath('userData', userData);
app.setPath('sessionData', sessionData);
app.setPath('cache', userData);
process.on('exit', () => {
  if (!standaloneProfile) return;
  try {
    fs.rmSync(standaloneProfile, { recursive: true, force: true });
  } catch {}
});

const PROVIDER = 3301;
const CALLBACK = 3302;
const authUrl = (state) =>
  `http://127.0.0.1:${PROVIDER}/authorize?state=${state}&redirect_uri=${encodeURIComponent(`http://127.0.0.1:${CALLBACK}/callback`)}`;

app.on('window-all-closed', () => {}); // не выходить, когда окно входа закрылось

app.whenReady().then(async () => {
  try {
    if (!opensInApp('https://oauth.yandex.ru/authorize?x=1'))
      throw new Error('Вход через Яндекс должен открываться в окне приложения');
    console.log('✔ вход через Яндекс открывается в окне приложения');

    // Поддельный сервис: /authorize показывает кнопку «Войти», она ведёт на адрес возврата с кодом
    const provider = http
      .createServer((req, res) => {
        const url = new URL(req.url, `http://127.0.0.1:${PROVIDER}`);
        const back = `${url.searchParams.get('redirect_uri')}?code=abc&state=${url.searchParams.get('state')}`;
        res
          .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          .end(`<a id="login" href="${back}">Войти</a>`);
      })
      .listen(PROVIDER, '127.0.0.1');

    // 1. Человек вошёл — окно закрылось само, приложение получило код
    let pending = await listenForOAuth(authUrl('one'));
    openOAuthWindow(authUrl('one'), pending, null, { show: false });
    const authWin = () => BrowserWindow.getAllWindows()[0];
    for (
      let i = 0;
      i < 50 &&
      !(await authWin()
        ?.webContents.executeJavaScript('Boolean(document.getElementById("login"))')
        .catch(() => false));
      i++
    )
      await new Promise((r) => setTimeout(r, 100));
    await authWin().webContents.executeJavaScript('document.getElementById("login").click()');
    const params = await pending.result;
    if (params.code !== 'abc' || params.state !== 'one') throw new Error(`Не тот ответ: ${JSON.stringify(params)}`);
    await new Promise((r) => setTimeout(r, 500));
    if (BrowserWindow.getAllWindows().length) throw new Error('Окно входа не закрылось');
    console.log('✔ после входа окно закрывается само, код получен');

    // 2. Окно закрыли, не войдя, — вход отменён
    pending = await listenForOAuth(authUrl('two'));
    openOAuthWindow(authUrl('two'), pending, null, { show: false });
    await new Promise((r) => setTimeout(r, 800));
    authWin().close();
    const outcome = await pending.result.then(
      () => 'вошли',
      (err) => err.message
    );
    if (outcome !== 'Вход отменён') throw new Error(`Ожидали отмену, получили: ${outcome}`);
    console.log('✔ закрытое окно отменяет вход');

    provider.close();
    console.log('\nВсе проверки пройдены');
    app.exit(0);
  } catch (err) {
    console.error('✖', err.message);
    app.exit(1);
  }
});
