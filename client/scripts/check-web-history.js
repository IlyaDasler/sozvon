// Optional Playwright check. Run via e2e-room-backfill-runner.js --web-history.
const assert = require('node:assert/strict');
const { assertE2EServerAllowed } = require('./e2e-target-policy');

async function openChat(page, peerId) {
  await page.waitForFunction(id => e2eeReady() && state.contacts.has(id) && Api.online, peerId);
  await page.evaluate(id => selectContact(id).then(() => true), peerId);
}

async function signIn(browser, origin, publicKey, username, password, peerId) {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  // Only this disposable page trusts the temporary server's signing key.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== '/web-identity.js') return route.continue();
    const response = await route.fetch();
    const body = (await response.text()).replace(/const serverKey = '[^']+';/, 'const serverKey = ' + JSON.stringify(publicKey) + ';');
    await route.fulfill({ response, body });
  });
  await page.goto(origin);
  assert.equal(await page.evaluate(() => SozvonBrowser.publicKey()), publicKey);
  await page.locator('#auth-username').fill(username);
  await page.locator('#auth-password').fill(password);
  await page.locator('#auth-submit').click();
  await openChat(page, peerId);
  return page;
}

async function send(page, text) {
  await page.locator('#message-input').fill(text);
  await page.locator('#message-form button.send').click();
  await page.waitForFunction(() => dmComposer.area.value === '');
}

async function read(page, peerId, text) {
  await page.waitForFunction(([id, expected]) =>
    state.history.get(id)?.some(m => m.plain?.text === expected && m.enc?.v === 3), [peerId, text]);
  await page.locator('#messages').getByText(text, { exact: true }).first().waitFor({ state: 'visible' });
}

async function checkWebHistory(base, publicKey, inviteCode, post) {
  const origin = assertE2EServerAllowed(base, false);
  const { firefox, webkit } = require('playwright');
  const password = 'test-pass-1';
  const register = username => post(origin, '/register', { username, displayName: username, password, inviteCode });
  const a = await register('e2e_alpha');
  const b = await register('e2e_beta');
  await post(origin, '/contacts', { username: b.user.username }, a.token);
  await post(origin, '/friend-requests/' + a.user.id + '/accept', null, b.token);

  const browsers = [];
  try {
    for (const engine of [firefox, webkit]) {
      const browser = await engine.launch({ headless: true });
      browsers.push(browser);
      console.log(engine.name(), browser.version());
    }
    const [ff, wk] = browsers;
    const login = (browser, user, peer) => signIn(browser, origin, publicKey, user.username, password, peer.id);
    const keyOf = page => page.evaluate(() => e2ee.identity.publicKey);
    const x = await login(ff, a.user, b.user);
    const y = await login(wk, b.user, a.user);
    const ka = await keyOf(x);
    const kb = await keyOf(y);
    assert.ok(ka && kb && ka !== kb);
    const first = 'Сообщение из Firefox';
    const second = 'Ответ из WebKit';
    await send(x, first);
    await read(y, a.user.id, first);
    await send(y, second);
    await read(x, b.user.id, second);
    console.log('✔ Вход, контакты и обмен зашифрованными сообщениями');
    await x.context().close();
    await y.context().close();

    for (const [browser, user, peer, expected] of [[wk, a.user, b.user, ka], [ff, b.user, a.user, kb]]) {
      const page = await login(browser, user, peer);
      for (const reload of [false, true]) {
        if (reload) {
          await page.reload();
          await openChat(page, peer.id);
        }
        assert.equal(await keyOf(page), expected);
        await read(page, peer.id, first);
        await read(page, peer.id, second);
      }
      console.log('✔ Исходный ключ и оба сообщения в новом профиле и после перезагрузки', browser.browserType().name());
    }
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
  }
}

module.exports = { checkWebHistory };
