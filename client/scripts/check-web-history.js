// Optional Playwright check. Run via e2e-room-backfill-runner.js --web-history.
const assert = require('node:assert/strict');
const { assertE2EServerAllowed } = require('./e2e-target-policy');

async function openChat(page, peerId) {
  await page.waitForFunction(id => e2eeReady() && state.contacts.has(id) && Api.online, peerId);
  await page.evaluate(id => selectContact(id).then(() => true), peerId);
}

async function openAuth(browser, origin, publicKey, intercept) {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  // Only this disposable page trusts the temporary server's signing key.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (intercept && await intercept(route, url)) return;
    if (url.pathname !== '/web-identity.js') return route.continue();
    const response = await route.fetch();
    const body = (await response.text()).replace(/const serverKey = '[^']+';/, 'const serverKey = ' + JSON.stringify(publicKey) + ';');
    await route.fulfill({ response, body });
  });
  await page.goto(origin);
  assert.equal(await page.evaluate(() => SozvonBrowser.publicKey()), publicKey);
  return page;
}

async function checkStartup(browser, origin, publicKey) {
  let offline = true;
  let resume;
  const delayed = new Promise(resolve => { resume = resolve; });

  const page = await openAuth(browser, origin, publicKey, async (route, url) => {
    if (url.pathname === '/api/health' && offline) {
      await route.abort();
      return true;
    }
    if (url.pathname === '/api/oauth/providers') {
      await delayed;
    }
    return false;
  });
  try {
    await page.locator('#net-retry').waitFor({ state: 'visible' });
    offline = false;
    const loading = page.waitForRequest(origin + '/api/oauth/providers');
    await page.locator('#net-retry').click();
    await loading;
    await page.waitForFunction(() => net.reachable && !net.pendingBoot);
    assert.ok(await page.locator('#net-spinner').isVisible(), 'Пустое окно при ожидании способов входа');
    assert.ok(await page.locator('#auth').isHidden());
    resume();
    await page.locator('#auth-submit').waitFor({ state: 'visible' });
    assert.ok(await page.locator('#net-overlay').isHidden());
    console.log('✔ Автономный запуск, повтор подключения и задержка ответа сервера', browser.browserType().name());
  } finally {
    resume();
    await page.close();
  }
}

async function signIn(browser, origin, publicKey, username, password, peerId) {
  const page = await openAuth(browser, origin, publicKey);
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

async function checkPhoneRetry(browser, origin, publicKey) {
  const requests = [];
  let cancelled = 0;
  const page = await openAuth(browser, origin, publicKey, async (route, url) => {
    if (url.pathname === '/api/phone/signup/cancel') {
      cancelled++;
      await route.fulfill({ json: { ok: true } });
    } else if (url.pathname === '/api/password/phone/start') {
      requests.push(route.request().postDataJSON().requestId);
      if (requests.length === 1) await route.abort();
      else await route.fulfill({ json: {
        id: 'temporary', secret: 'local-only', botUsername: 'test_bot', telegramCode: true,
        deepLink: 'https://t.me/test_bot?start=abcdefghijklmnopqrstuvwxyz123456',
        expiresAt: Math.floor(Date.now() / 1000) + 600,
      } });
    } else return false;
    return true;
  });
  try {
    await page.locator('#auth-forgot').click();
    await page.locator('#auth-email').fill('+79990000001');
    await page.locator('#auth-password').fill('changed-pass-2');
    for (let i = 0; i < 2; i++) {
      await page.locator('#auth-submit').click();
      await page.locator('#phone-reset-code').waitFor({ state: 'visible' });
      const response = page.waitForResponse(origin + '/api/phone/signup/cancel');
      await page.locator('#phone-reset-cancel').click();
      await response;
      assert.ok(await page.locator('#phone-reset').isHidden());
      assert.ok(await page.locator('#auth-email').isEnabled());
    }
    assert.equal(cancelled, 2);
    assert.equal(requests.length, 3);
    assert.ok(requests.every(id => /^[a-f0-9]{48}$/.test(id)));
    assert.ok(requests[0] === requests[1] && requests[2] !== requests[1], 'Неверное продолжение отменённой заявки');
    console.log('✔ Обрыв при запросе кода Telegram, повтор и новая заявка после отмены', browser.browserType().name());
  } finally {
    await page.close();
  }
}

async function checkEmailReset(browser, origin, publicKey, invite, mailFile, email) {
  let resetRequests = 0;
  const page = await openAuth(browser, origin, publicKey, async (route, url) => {
    if (url.pathname !== '/api/password/code' || ++resetRequests !== 1) return false;
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.abort();
    return true;
  });
  const fill = (name, value) => page.locator('#auth-' + name).fill(value);
  const submit = () => page.locator('#auth-submit').click();
  const confirm = async purpose => {
    await page.locator('#auth-send-code').click();
    if (purpose === 'reset') {
      await page.waitForFunction(() => !$('auth-send-code').disabled && $('auth-error').textContent);
    } else {
      await page.waitForFunction(() => $('code-hint').textContent.length > 0 && !authCodeForm.pending());
    }
    const outbox = require('node:fs').readFileSync(mailFile, 'utf8').trim().split('\n').map(JSON.parse);
    const messages = outbox.filter(item => item.to === email && item.purpose === purpose);
    assert.equal(messages.length, 1, 'Expected one ' + purpose + ' message in local outbox');
    await fill('code', messages[0].code);
    if (purpose === 'reset') {
      const result = page.waitForResponse(origin + '/api/password/code');
      await page.locator('#auth-send-code').click();
      const retry = await result;
      await page.waitForFunction(() => !authCodeForm.pending());
      assert.ok(await page.evaluate(() => $('auth-code').value.length === 6), 'При повторе стёрт введённый код');
      assert.equal(retry.status(), 200);
      assert.equal(resetRequests, 2);
      const mail = require('node:fs').readFileSync(mailFile, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(mail.filter(item => item.to === email && item.purpose === purpose).length, 1);
    }
    await submit();
    await page.waitForFunction(address => state.me?.email === address && e2eeReady() && Api.online, email);
    return page.evaluate(async () => (await initialE2eeSetup) && e2ee.identity.publicKey);
  };
  await page.locator('#auth-toggle').click();
  await fill('email', email.toUpperCase());
  await fill('display', 'Сова');
  await fill('invite', invite);
  await fill('password', 'initial-pass-1');
  const original = await confirm('register');
  assert.ok(original);
  await page.evaluate(async () => { await logout(); });
  await fill('username', email);
  await page.locator('#auth-forgot').click();
  assert.equal(await page.locator('#auth-email').inputValue(), email);
  await fill('password', 'changed-pass-2');
  const restored = await confirm('reset');
  assert.ok(restored && restored === original, 'Identity changed after email recovery');
  await page.evaluate(async () => { await logout(); });
  await fill('username', email);
  await fill('password', 'changed-pass-2');
  await submit();
  await page.waitForFunction(address => state.me?.email === address && e2eeReady() && Api.online, email);
  assert.ok(await page.evaluate(key => key === e2ee.identity.publicKey, original), 'Identity changed on next sign-in');
  await page.context().close();
  console.log('✔ Регистрация, сброс и вход с новым паролем сохранили ключ', browser.browserType().name(), email.split('@')[1]);
}

const keyOf = page => page.evaluate(() => e2ee.identity.publicKey);

async function checkWebRefresh(page, peerId, expected) {
  // Use the ordinary focus check. A release must not dismiss a draft.
  const current = 'v' + require('../package.json').version;
  const previous = 'v3.9.5';
  await page.locator('#message-input').fill('Отправлю после звонка');
  await page.evaluate(version => {
    sessionStorage.setItem('sozvonWebRelease', version);
    document.activeElement?.blur();
  }, previous);
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const marker = page.waitForResponse(r => new URL(r.url()).pathname === '/.release');
  await focus();
  const response = await marker;
  assert.equal(response.status(), 200);
  assert.equal(response.headers()['cache-control'], 'no-store');
  assert.equal((await response.text()).trim(), current);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#message-input').inputValue(), 'Отправлю после звонка');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('sozvonWebRelease')), previous);
  await page.locator('#message-input').fill('');
  await page.evaluate(() => document.activeElement?.blur());
  await Promise.all([page.waitForEvent('domcontentloaded'), focus()]);
  await openChat(page, peerId);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('sozvonWebRelease')), current);
  assert.equal(await keyOf(page), expected);
}

async function checkWebHistory(base, publicKey, inviteCode, post, mailFile, fixture) {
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
    for (const browser of browsers) {
      await checkStartup(browser, origin, publicKey);
      await checkPhoneRetry(browser, origin, publicKey);
    }
    const checkHistory = require('./check-history-window');
    for (const browser of browsers) {
      const page = await signIn(browser, origin, publicKey, 'history_reader', password, fixture.peer);
      await page.waitForFunction(id => state.rooms.has(id), fixture.roomId);
      for (const kind of ['dm', 'room']) {
        const id = kind === 'dm' ? fixture.peer : fixture.roomId;
        if (kind === 'room') await page.evaluate(id => selectRoom(id).then(() => true), id);
        await page.evaluate(checkHistory, { kind, id, first: fixture[kind], web: browser.browserType().name() });
        console.log('✔ 100 000 сообщений, переподключение, прокрутка и возврат', browser.browserType().name(), kind);
      }
      await page.context().close();
    }
    const [ff, wk] = browsers;
    await checkEmailReset(ff, origin, publicKey, inviteCode, mailFile, '12345678901@gmail.com');
    await checkEmailReset(wk, origin, publicKey, inviteCode, mailFile, '12345678902@yandex.ru');
    const login = (browser, user, peer) => signIn(browser, origin, publicKey, user.username, password, peer.id);
    const x = await login(ff, a.user, b.user);
    const y = await login(wk, b.user, a.user);
    for (const page of [x, y]) {
      const audioFallback = await page.evaluate(async () => {
        const original = window.Audio;
        const oldContext = window.AudioContext;
        const elements = [];
        const probe = new Tone();
        try {
          window.AudioContext = undefined;
          window.Audio = function () {
            const audio = new original();
            audio.muted = true;
            elements.push(audio);
            return audio;
          };
          probe.loop('ring');
          const played = await Promise.race([
            probe.blip('notify', '', soundLevel('notify'), 'classic'),
            new Promise(resolve => setTimeout(() => resolve(0), 4000)),
          ]);
          return { played: played > 0, count: elements.length,
            urls: elements.map(audio => audio.getAttribute('src')), supportsWav: !!elements[0].canPlayType('audio/wav') };
        } finally {
          probe.stop();
          probe.stopEffects();
          window.AudioContext = oldContext;
          window.Audio = original;
          if (elements.some(audio => !audio.paused || audio.hasAttribute('src'))) throw Error('Playback not stopped');
        }
      });
      assert.equal(audioFallback.count, 2);
      if (audioFallback.supportsWav) assert.ok(audioFallback.played, JSON.stringify(audioFallback));
      console.log('✔ Сигналы без Web Audio и их остановка', page.context().browser().browserType().name(), audioFallback);
      const recovered = await page.evaluate(async () => {
        const input = { readyState: 'live', stop() { this.readyState = 'ended'; } };
        let denied = true;
        const devices = { async getUserMedia({ audio }) {
          if (audio.deviceId?.exact !== 'test-headset') throw new Error('Unexpected microphone');
          if (denied) throw new DOMException('Denied', 'NotAllowedError');
          return { getAudioTracks: () => [input] };
        } };
        const local = new LocalMedia(() => {});
        const settings = { micId: 'test-headset', noiseLevel: 0 };
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices });
        try {
          await local.openMic(settings, true);
          if (!local.micUnavailable || !local.muted || local.tracks.mic) return false;
          denied = false;
          await local.openMic(settings);
          if (local.micUnavailable || input.enabled || local.tracks.mic !== input) return false;
          local.setMuted(false);
          input.onended();
          return local.micUnavailable && local.muted && !local.tracks.mic && input.readyState === 'ended';
        } finally {
          local.close();
          delete navigator.mediaDevices;
        }
      });
      assert.equal(recovered, true);
      console.log('✔ Отказ, повтор и отключение выбранного микрофона на имитации устройства', page.context().browser().browserType().name());
      const result = await page.evaluate(async () => {
        if (!window.AudioContext || !window.AudioWorkletNode) {
          const raw = {
            async applyConstraints(value) { this.options = value; },
            stop() { this.stopped = true; },
          };
          const capture = async () => ({ getAudioTracks: () => [raw] });
          Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: capture } });
          try {
            const mic = await openMicrophone({ noiseLevel: 3 });
            const meter = new LevelMeter(null);
            meter.stop();
            mic.stop();
            return raw.stopped && raw.options?.noiseSuppression ? 'fallback' : 'error';
          } finally {
            delete navigator.mediaDevices;
          }
        }
        const ctx = new AudioContext({ sampleRate: 48000 });
        const source = ctx.createMediaStreamDestination();
        const raw = source.stream.getAudioTracks()[0];
        try {
          const mic = await denoiseTrack(raw, 3);
          mic.setLevel(1);
          mic.setLevel(2);
          const live = mic.track.readyState === 'live';
          mic.stop();
          return live && raw.readyState === 'ended' && mic.track.readyState === 'ended';
        } finally {
          raw.stop();
          await ctx.close();
        }
      });
      assert.ok(result === true || result === 'fallback');
      console.log(result === true ? '✔ Смена уровня и освобождение дорожек' : '✔ Нет AudioContext, проверен запрос запасного фильтра на имитации микрофона', page.context().browser().browserType().name());
    }
    for (const [page, user, peer] of [[x, a.user, b.user], [y, b.user, a.user]]) {
      const draft = 'Черновик из 3.9.5';
      await page.evaluate(({ id, peerId, draft }) => {
        localStorage.setItem('drafts:' + id, JSON.stringify({ ['dm:' + peerId]: draft }));
      }, { id: user.id, peerId: peer.id, draft });
      await page.reload();
      await openChat(page, peer.id);
      assert.equal(await page.locator('#message-input').inputValue(), draft);
      assert.ok(await page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem(draftsStoreKey()));
        const legacy = 'drafts:' + state.me.id;
        return Boolean(saved?.vault) && (legacy === draftsStoreKey() || localStorage.getItem(legacy) === null);
      }), 'Legacy draft not migrated to encrypted storage');
      await page.locator('#message-input').fill('Новая редакция');
      await page.evaluate(async () => { await draftWrites; });
      await page.reload();
      await openChat(page, peer.id);
      assert.equal(await page.locator('#message-input').inputValue(), 'Новая редакция');
      console.log('✔ Восстановление и защита черновика 3.9.5', page.context().browser().browserType().name());
    }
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
      await checkWebRefresh(page, peer.id, expected);
      console.log('✔ Обновление веб-клиента дождалось очистки черновика и сохранило ключ', browser.browserType().name());
      await page.evaluate(async () => {
        const response = new Response(JSON.stringify({ minClient: '4.0.2', updateRequired: true }), { status: 426 });
        try {
          await Api.responseData(response, () => {});
        } catch (error) {
          if (error.status !== 426) throw error;
        }
      });
      const refresh = page.locator('#version-gate-update');
      assert.equal(await refresh.innerText(), 'Обновить страницу');
      await Promise.all([page.waitForEvent('domcontentloaded'), refresh.click()]);
      await openChat(page, peer.id);
      assert.equal(await page.locator('#version-gate').isVisible(), false);
      assert.equal(await keyOf(page), expected);
      await read(page, peer.id, first);
      await read(page, peer.id, second);
      console.log('✔ После ответа 426 кнопка обновила страницу, ключ и история сохранены', browser.browserType().name());
    }
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
  }
}

module.exports = { checkWebHistory };
