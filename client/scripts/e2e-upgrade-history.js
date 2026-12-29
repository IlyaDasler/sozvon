// E2E_OLD points at client/ next to server-go/ from v3.9.5.
const fs = require('node:fs');
const path = require('node:path');
const { assertPackagedStorage, SERVER, api, register, befriend, openClient, js, waitFor, runTest, sleep, screenshot } = require('./e2e-lib');
const { openSecondDevice } = require('./second-device');

const file = process.env.E2E_HISTORY_FILE;
const messages = ['до обновления', 'ответ до обновления'];
const payload = 'данные зашифрованного файла 3.9.5';

const draft = 'ещё не отправлено';
const draftUpgrade = ['draft-seed', 'draft-verify'].includes(process.env.E2E_HISTORY_STAGE);

async function login(root, account, persistUpgrade) {
  const win = await openClient(account.user.username, null, root, { persistUpgrade, serverUrl: SERVER, waitReady: false });
  await waitFor(win, "document.querySelector('.screen:not(.hidden)')?.id === 'auth'", 'форма входа до обновления');
  await signIn(win, account.user.username);
  return win;
}

async function signIn(win, username) {
  await js(win, `
    document.getElementById('auth-username').value = ${JSON.stringify(username)};
    document.getElementById('auth-password').value = 'test-pass-1';
    document.getElementById('auth-remember').checked = true;
    document.getElementById('auth-form').requestSubmit(); true
  `);
  await waitFor(win, "document.getElementById('conn-dot').classList.contains('ok') && e2eeReady()", 'вход в тестовый аккаунт');
  await js(win, 'initialE2eeSetup.then(() => true)');
}

const roomTexts = ['Исходное сообщение 3.9.5', 'Ответ из обсуждения 3.9.5'];
const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

async function seedRoom(win, alice, bob) {
  const hub = await api('POST', '/hubs', { name: 'Переезд' }, alice.token);
  await api('POST', `/hubs/${hub.id}/members`, { userId: bob.user.id }, alice.token);
  const room = await api('POST', '/rooms', { hubId: hub.id, name: 'Архив', kind: 'text', memberIds: [bob.user.id] }, alice.token);
  const rootId = await js(win, `(async () => {
    const blob = new Blob([Uint8Array.from(atob('${gif}'), c => c.charCodeAt(0))], { type: 'image/gif' });
    await Api.upload('PUT', '/me/banner', blob);
    await Api.upload('PUT', '/contacts/${bob.user.id}/wallpaper', blob);
    await refreshHubs();
    await refreshRooms();
    const id = ${room.id};
    const texts = ${JSON.stringify(roomTexts)};
    const send = async (text, threadRootId) => {
      const { body } = await encryptOutgoing(roomConvOf(id), { text });
      if (threadRootId) body.threadRootId = threadRootId;
      const saved = await Api.post('/rooms/' + id + '/messages', body);
      if (!saved.enc || saved.text === text) throw Error('Ожидалось зашифрованное сообщение в комнате');
      return saved.id;
    };
    const rootId = await send(texts[0]);
    await send(texts[1], rootId);
    return rootId;
  })()`);
  return { roomId: room.id, rootId };
}

async function verifyRoom(command, { roomId, rootId, peerId }) {
  const urls = await command(`[state.me.bannerUrl, state.contacts.get(${peerId})?.wallpaperUrl]`);
  for (const [i, folder] of ['banners', 'wallpapers'].entries()) {
    if (!urls[i]?.startsWith('/api/' + folder + '/')) throw Error('Нет ссылки на ' + folder);
    const res = await fetch(SERVER + urls[i], { redirect: 'error' });
    if (!res.ok || res.headers.get('content-type') !== 'image/gif' ||
        Buffer.from(await res.arrayBuffer()).toString('base64') !== gif) throw Error('Не восстановлено изображение ' + folder);
  }
  await command(`(async () => {
    await refreshHubs();
    await refreshRooms();
    await openRoom(${roomId});
    return true;
  })()`);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await command(`document.querySelector('#room-messages .msg-text')?.textContent === ${JSON.stringify(roomTexts[0])}`)) {
      await command(`openThread({id:${rootId}}, {kind:'room',roomId:${roomId}}).then(() => true)`);
      const rows = await command(`Array.from(document.querySelectorAll('#thread-list .msg-text'), el => el.textContent)`);
      if (JSON.stringify(rows) !== JSON.stringify(roomTexts)) throw Error('Не восстановлено обсуждение 3.9.5');
      return;
    }
    await sleep(200);
  }
  throw Error('Не восстановлено исходное сообщение комнаты 3.9.5');
}

async function seed() {
  const root = draftUpgrade ? require('./e2e-client-root').clientRoot : path.resolve(process.env.E2E_LEGACY_ASAR || process.env.E2E_OLD);
  const version = require(path.join(root, 'package.json')).version;
  if (draftUpgrade ? !/^4\./.test(version) : version !== '3.9.5') throw new Error('Unexpected seed version ' + version);
  const alice = await register('upga', 'Alice');
  const bob = await register('upgb', 'Bob');
  await befriend(alice, bob);
  const a = await login(root, alice, true);
  const b = await login(root, bob, false);
  const room = draftUpgrade ? {} : await seedRoom(a, alice, bob);
  for (const [win, peer] of [[a, bob], [b, alice]]) {
    await waitFor(win, `state.contacts.has(${peer.user.id})`, 'список друзей ' + version);
    await js(win, `selectContact(${peer.user.id}).then(() => true)`);
  }
  await js(a, `dmComposer.addFiles([new File([${JSON.stringify(payload)}], 'архив.txt', { type: 'text/plain' })]); true`);
  await waitFor(a, 'dmComposer.files.length === 1 && Boolean(dmComposer.files[0].attachment)', 'вложение ' + version);
  for (const [from, to, sender, text] of [[a, b, alice, messages[0]], [b, a, bob, messages[1]]]) {
    await js(from, `dmComposer.area.value = ${JSON.stringify(text)}; dmComposer.submit().then(() => true)`);
    await waitFor(to, `state.history.get(${sender.user.id})?.some(m => m.enc?.v === 3 && m.plain?.text === ${JSON.stringify(text)})`, 'зашифрованное сообщение ' + version);
  }
  await js(a, `dmComposer.area.value = ${JSON.stringify(draft)};
    dmComposer.area.dispatchEvent(new Event('input')); true`);
  if (draftUpgrade) await checkDraft(a, bob.user.id);
  else if (!await js(a, `Boolean(JSON.parse(localStorage.getItem('session'))?.vault) &&
    draftTexts()[dmComposer.draftKey] === ${JSON.stringify(draft)}`)) throw Error('Нет сохранённого входа или черновика 3.9.5');
  a.webContents.session.flushStorageData();
  const publicKey = await js(a, 'e2ee.identity.publicKey');
  fs.writeFileSync(file, JSON.stringify({ ...room, publicKey, username: alice.user.username, peerId: bob.user.id }), { flag: 'wx' });
  console.log('✔ ' + version + ' передала два зашифрованных сообщения в обе стороны');
}

async function checkDraft(win, peerId) {
  const ok = await js(win, `(async () => {
    await draftWrites;
    const key = draftsStoreKey();
    const saved = await store.getSecret(key, {});
    const text = ${JSON.stringify(draft)};
    return Api.base === ${JSON.stringify(SERVER)} && dmComposer.draftKey === 'dm:${peerId}' &&
      dmComposer.area.value === text && saved[dmComposer.draftKey] === text &&
      Boolean(JSON.parse(localStorage.getItem('session'))?.vault) &&
      Boolean(JSON.parse(localStorage.getItem(key))?.vault);
  })()`);
  if (!ok) throw Error('Не восстановлен зашифрованный черновик в исходном диалоге');
}

// Exercise 3.9.5's actual preload and renderer with the existing encrypted profile.
// Only the native updater is simulated. Never invoke a real installation here.
async function requireUpdate() {
  const { ipcMain } = require('electron');
  const root = path.resolve(process.env.E2E_LEGACY_ASAR || process.env.E2E_OLD);
  const win = await openClient('required', null, root, { persistUpgrade: true, waitReady: false });
  const visible = id => `!document.getElementById('${id}').classList.contains('hidden')`;
  await waitFor(win, visible('version-gate'), 'предупреждение о прекращении поддержки');
  if (!await js(win, `window.desktop.version === '3.9.5' &&
      document.getElementById('version-gate-meta').textContent.includes('4.0.0') &&
      Boolean(JSON.parse(localStorage.getItem('session'))?.vault)`))
    throw Error('Нет сохранённого сеанса или неверный минимум в сообщении 3.9.5');

  const { version } = require('../package.json');
  const { releaseNotes, verifyReleaseNotes } = require('./prepare-release-notes');
  let notes = releaseNotes(version);
  if (process.env.E2E_PACKAGED_ROOT) {
    const dist = process.env.SOZVON_PACKAGE_DIR || path.resolve(__dirname, '../dist');
    const manifest = process.platform === 'darwin' ? 'latest-mac.yml' : 'latest.yml';
    const feed = require('js-yaml').load(fs.readFileSync(path.join(dist, manifest), 'utf8'));
    if (feed.version !== version) throw Error('Неверная версия в ' + manifest);
    verifyReleaseNotes(feed, version);
    notes = feed.releaseNotes;
  }
  const calls = [];
  for (const action of ['check', 'download', 'install']) {
    ipcMain.on('update:' + action, event => {
      if (event.sender === win.webContents) calls.push(action);
    });
  }
  async function expectAction(action) {
    for (let i = 0; i < 80 && !calls.length; i++) await sleep(50);
    if (calls.length !== 1 || calls.shift() !== action) throw Error('Нет однократного запроса ' + action);
  }
  async function clickUpdate(id) {
    // The shipped 3.9.5 re-enables its check button on an eight-second timer.
    const timeout = id === 'version-gate-update' ? 12000 : 5000;
    await waitFor(win, `(() => {
      const el = document.getElementById('${id}');
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      return !el.disabled && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })()`, 'доступная кнопка ' + id, timeout);
    await js(win, `document.getElementById('${id}').click()`);
  }
  await clickUpdate('version-gate-update');
  await expectAction('check');
  win.webContents.send('update', { state: 'available', current: '3.9.5', version, notes });
  await waitFor(win, visible('update-modal'), 'описание обновления');
  if (!await js(win, `document.getElementById('update-notes').textContent === ${JSON.stringify(notes.replace(/\r\n/g, '\n').trim())} &&
      document.getElementById('update-modal').classList.contains('required') &&
      document.getElementById('version-gate').classList.contains('hidden')`))
    throw Error('Нет описания или перекрываются окна обновления');
  await screenshot(win, 'upgrade-notes-395');
  // 3.9.5 applies .required to the outer modal but styles the inner card.
  // Neither dismissal should restore API access or erase the saved session.
  for (const id of ['update-later', 'update-skip']) {
    if (!await js(win, `document.getElementById('${id}').getClientRects().length > 0`)) continue;
    await clickUpdate(id);
    if (await js(win, visible('update-modal'))) throw Error('Не закрылось окно обновления 3.9.5');
    const status = await js(win, "Api.get('/me').then(() => 200, err => err.status)");
    if (status !== 426 || !await js(win, `${visible('version-gate')} && Boolean(JSON.parse(localStorage.getItem('session'))?.vault)`))
      throw Error('После отказа от обновления нет 426, предупреждения или сохранённого сеанса');
    await clickUpdate('version-gate-update');
    await waitFor(win, visible('update-modal'), 'повторное открытие обновления');
    console.log('✔ 3.9.5 после ' + id + ' снова получила 426 и открыла обновление без потери сеанса');
  }
  await clickUpdate('update-now');
  await expectAction('download');
  win.webContents.send('update', { state: 'ready', version });
  await expectAction('install');
  win.webContents.session.flushStorageData();
  console.log('✔ 3.9.5 получила обязательное обновление от API, показала описание и запросила загрузку и установку');
}

async function verifyHistory(command, peerId) {
  await command(`selectContact(${peerId}).then(() => true)`);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const { visible, fileReady } = await command(`({
      visible: Array.from(document.querySelectorAll('#messages .msg-text'), el => el.textContent),
      fileReady: document.querySelector('#messages .file-card a')?.href.startsWith('blob:') === true
    })`);
    if (JSON.stringify(visible) === JSON.stringify(messages) && fileReady) {
      const content = await command("fetch(document.querySelector('#messages .file-card a').href).then(r => r.text())");
      if (content !== payload) throw new Error('Вложение отличается от исходного');
      if (!await command("document.getElementById('e2ee-setup').classList.contains('hidden')")) throw new Error('Запрошен ручной перенос');
      return;
    }
    await sleep(200);
  }
  throw new Error('После миграции восстановлена не вся переписка');
}

async function verifyExistingProfile({ username, peerId, publicKey }) {
  const profile = process.env.SOZVON_E2E_USER_DATA;
  for (const name of ['device-key.bin', 'e2ee-identity-v2.bin']) {
    if (!fs.statSync(path.join(profile, name)).size) throw Error('Не сохранены данные устройства');
  }
  const rotated = process.env.E2E_RESTORE_BACKUP === '1' && process.env.E2E_ROTATE_SESSION_SECRET === '1';
  const upgraded = await openClient('upgraded', null, undefined, { persistUpgrade: true, waitReady: !rotated });
  if (rotated) {
    await waitFor(upgraded, `document.querySelector('.screen:not(.hidden)')?.id === 'auth' &&
      document.getElementById('auth-error').textContent.includes('Сессия истекла') &&
      !Api.token && JSON.parse(localStorage.getItem('session')) === null`, 'завершение прежнего сеанса');
    await signIn(upgraded, username);
  }
  await waitFor(upgraded, 'e2eeReady()', 'открытие ключа в сохранённом профиле');
  if (!await js(upgraded, `state.me.username === ${JSON.stringify(username)} &&
     e2ee.identity.publicKey === ${JSON.stringify(publicKey)} &&
     document.getElementById('e2ee-setup').classList.contains('hidden')`))
    throw Error('Не восстановлен исходный профиль');
  await verifyHistory(code => js(upgraded, code), peerId);
  if (draftUpgrade) {
    await checkDraft(upgraded, peerId);
    return upgraded;
  }
  // 3.9.5 indexed drafts by numeric user ID alone. The fixture runs on a
  // custom server, so a legacy draft must not be shown to this server.
  if (await js(upgraded, 'dmComposer.area.value')) throw Error('Чужой черновик перешёл на другой сервер');
  return upgraded;
}

async function verify() {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { publicKey, username, peerId } = data;
  const upgraded = await verifyExistingProfile(data);
  await verifyRoom(code => js(upgraded, code), data);
  console.log(process.env.E2E_ROTATE_SESSION_SECRET === '1'
    ? '✔ Старый сеанс отклонён, после повторного входа сохранены ключ, сообщения и вложение'
    : '✔ Вход 3.9.5, ключ, сообщения и вложение сохранились после перезапуска без ввода пароля');
  const clean = await openSecondDevice(username, 'test-pass-1');
  try {
    if (await clean.command('e2ee.identity.publicKey') !== publicKey) throw new Error('Исходный ключ изменился');
    await verifyHistory(code => clean.command(code), peerId);
    await verifyRoom(code => clean.command(code), data);
    console.log('✔ В обоих профилях открылись зашифрованное обсуждение 3.9.5, GIF в профиле и обои чата');
    console.log('✔ 4.0 на чистом устройстве восстановила исходный ключ, оба сообщения по порядку и байты вложения');
  } finally {
    await clean.close();
  }
}

runTest(async () => {
  if (!file) throw new Error('Запускайте через e2e-room-backfill-runner.js');
  const stage = process.env.E2E_HISTORY_STAGE;
  const archive = stage === 'verify' || draftUpgrade ? process.env.E2E_PACKAGED_ROOT : process.env.E2E_LEGACY_ASAR;
  if (archive) assertPackagedStorage(archive);
  if (stage === 'seed' || stage === 'draft-seed') return seed();
  if (stage === 'draft-verify') {
    await verifyExistingProfile(JSON.parse(fs.readFileSync(file, 'utf8')));
    console.log('✔ 4.x после перезапуска сохранила вход, ключ, оба сообщения, вложение и зашифрованный черновик ЛС');
    return;
  }
  if (stage === 'required') return requireUpdate();
  return verify();
});
