// Сквозной тест шифрования переписки: сервер получает и хранит только шифр, собеседники читают;
// в комнате новичок получает ключ и читает историю, выгнанный не читает новое; ключ переносится
// на второе устройство кодом. Запуск (сервер должен работать): npx electron scripts/e2e-e2ee.js [адрес сервера]
const { SERVER, api, befriend, register, js, waitFor, sleep, openClient, screenshot, runTest } = require('./e2e-lib');

const lastText = (box) => `[...document.querySelectorAll('#${box} .msg-text')].at(-1)?.textContent`;
const send = (win, form, input, text) =>
  js(win, `document.getElementById('${input}').value = ${JSON.stringify(text)}; document.getElementById('${form}').requestSubmit(); true`);
const sendDm = (win, text) => send(win, 'message-form', 'message-input', text);
const sendRoom = (win, text) => send(win, 'room-message-form', 'room-message-input', text);

runTest(async () => {
  const a = await register('ea', 'Аня');
  const b = await register('eb', 'Боря');
  const c = await register('ec', 'Вика');
  await befriend(a, b);
  const winA = await openClient('ea', a);
  const winB = await openClient('eb', b);
  // При первом входе ключ создаётся сам, без вопросов
  for (const [win, u] of [[winA, a], [winB, b]]) await waitFor(win, `e2eeReady() && state.me.publicKey === e2ee.identity.publicKey`, `${u.user.displayName}: свой ключ`);
  console.log('✔ при первом входе у каждого появился свой ключ');
  // Сессия e2e создана сразу с токеном, без пароля; сохраняем копию так же, как это делает обычный вход по паролю.
  if (!(await js(winA, `backupKeyWithPassword('test-pass-1')`))) throw new Error('не удалось сохранить резервную копию ключа');

  // Личная переписка: сервер получает заглушку и шифр, Боря читает текст
  await js(winA, `selectContact(${b.user.id})`);
  await js(winB, `selectContact(${a.user.id})`);
  await sendDm(winA, 'секрет-111 **жирно**');
  await waitFor(winB, `${lastText('messages')} === 'секрет-111 жирно'`, 'Боря прочитал');
  await waitFor(winA, `${lastText('messages')} === 'секрет-111 жирно'`, 'Аня видит своё');
  const onServer = await api('GET', `/messages/${b.user.id}`, null, a.token);
  const last = onServer.at(-1);
  if (JSON.stringify(onServer).includes('секрет-111')) throw new Error('Сервер хранит текст сообщения');
  if (last.enc?.v !== 3 || !last.enc?.copies?.[0]?.ratchet?.ct || !last.text.startsWith('🔒')) {
    throw new Error(`Личное сообщение ушло не через v3 (v=${last.enc?.v ?? 'нет'}, copies=${last.enc?.copies?.length ?? 0}, placeholder=${JSON.stringify(last.text?.slice(0, 8))})`);
  }
  console.log('✔ личное сообщение: на сервере только шифр, собеседник читает');
  await waitFor(winB, `Object.keys(localStorage).some((k) => k.includes('v2plain'))`, 'v2 cache записан');
  // The key may be ready well before /contacts. Hold the list until the
  // navigation request to exercise that order without relying on fixed sleeps.
  const requests = winB.webContents.session.webRequest;
  const held = [];
  requests.onBeforeRequest({ urls: ['*://*/api/contacts'] }, (details, callback) => {
    if (details.method === 'GET') held.push(callback);
    else callback({});
  });
  try {
    const loaded = require('node:events').once(winB.webContents, 'did-finish-load', { signal: AbortSignal.timeout(20000) });
    winB.webContents.reload();
    await loaded;
    await waitFor(winB, `e2eeReady() && state.me.publicKey === e2ee.identity.publicKey && document.getElementById('conn-dot').classList.contains('ok')`, 'ключ после reload');
    for (let i = 0; !held.length && i < 50; i++) await sleep(100);
    if (!held.length || await js(winB, `state.contacts.has(${a.user.id})`)) throw new Error('Не удалось задержать список друзей');
    await js(winB, `window.slowClick = selectContact(${a.user.id}); showFriendsTab('all'); true`);
  } finally {
    requests.onBeforeRequest(null);
    for (const resume of held) resume({});
  }
  await waitFor(winB, `state.contacts.has(${a.user.id})`, 'список друзей после reload');
  if (!(await js(winB, `window.slowClick.then(() => !state.selectedId && !state.selectedRoomId && friendsTab === 'all')`)))
    throw new Error('Поздний ответ вернул пользователя в прежний чат');
  // Repeat with the same list order, this time without changing tabs.
  await js(winB, `state.contacts.clear(); selectContact(${a.user.id}).then(() => true)`);
  await waitFor(winB, `!$('chat').classList.contains('hidden') && ${lastText('messages')} === 'секрет-111 жирно'`, 'история после задержки списка друзей', 7000);
  console.log('✔ история v3 открылась после reload при задержке списка друзей');
  // Код шифрования в карточке профиля: у Ани про Борю и у Бори про Аню — один и тот же
  const cardCode = async (win, userId) => {
    await js(win, `openProfileCard(${userId}, document.getElementById('peer-avatar')); true`);
    await waitFor(win, `/\\d{4} \\d{4}/.test(document.querySelector('#profile-card .pc-keycode-value')?.textContent || '')`, 'код в карточке');
    const code = await js(win, `document.querySelector('#profile-card .pc-keycode-value').textContent`);
    await js(win, `closeProfileCard(); true`);
    return code;
  };
  const codeAB = await cardCode(winA, b.user.id);
  if (codeAB !== (await cardCode(winB, a.user.id))) throw new Error('Коды шифрования у собеседников разные');
  console.log('✔ код шифрования в карточке профиля совпадает у обоих');

  // Файл: на сервере зашифрованные байты, у Бори — исходный файл
  await js(winA, `dmComposer.addFiles([new File(['файл-секрет-222'], 'план.txt', { type: 'text/plain' })]); true`);
  await waitFor(winA, `dmComposer.files.length === 1 && dmComposer.files.every((f) => f.attachment)`, 'загрузка файла');
  await sendDm(winA, 'держи файл');
  await waitFor(winB, `[...document.querySelectorAll('#messages .file-card')].at(-1)?.textContent.includes('план.txt')`, 'карточка файла у Бори');
  const stored = (await api('GET', `/messages/${b.user.id}`, null, a.token)).at(-1).attachments[0];
  const raw = await (await fetch(`${SERVER}${stored.url}`)).arrayBuffer();
  if (Buffer.from(raw).includes(Buffer.from('файл-секрет-222')) || stored.name.includes('план')) throw new Error('Сервер видит файл или его имя');
  await waitFor(winB, `[...document.querySelectorAll('#messages .file-card a')].at(-1)?.href.startsWith('blob:')`, 'файл расшифрован');
  const fileText = await js(winB, `fetch([...document.querySelectorAll('#messages .file-card a')].at(-1).href).then((r) => r.text())`);
  if (fileText !== 'файл-секрет-222') throw new Error(`Боря скачал не то: ${fileText}`);
  console.log('✔ файл: на сервере шифр без имени, собеседник скачивает исходный');

  // Комната: Аня и Боря пишут, Вика приходит позже и читает историю
  const hub = await api('POST', '/hubs', { name: 'Тайный клуб' }, a.token);
  await api('POST', `/hubs/${hub.id}/invites`, { userIds: [b.user.id] }, a.token);
  await api('POST', `/hub-invites/${hub.id}/accept`, null, b.token);
  const room = await api('POST', '/rooms', { name: 'шифры', kind: 'text', hubId: hub.id }, a.token);
  for (const win of [winA, winB]) await waitFor(win, `Boolean(roomById(${room.id}))`, 'комната у всех');
  await js(winA, `selectRoom(${room.id})`);
  await js(winB, `selectRoom(${room.id})`);
  await sendRoom(winA, 'комната-333');
  await waitFor(winB, `${lastText('room-messages')} === 'комната-333'`, 'Боря прочитал в комнате');
  if (JSON.stringify(await api('GET', `/rooms/${room.id}/messages`, null, b.token)).includes('комната-333')) throw new Error('Сервер хранит текст комнаты');

  await befriend(a, c);
  await api('POST', `/hubs/${hub.id}/invites`, { userIds: [c.user.id] }, a.token);
  await api('POST', `/hub-invites/${hub.id}/accept`, null, c.token);
  await api('POST', `/rooms/${room.id}/members`, { userId: c.user.id }, a.token).catch(() => {});
  const winC = await openClient('ec', c);
  await waitFor(winC, `e2eeReady() && Boolean(roomById(${room.id}))`, 'Вика в комнате');
  await js(winC, `selectRoom(${room.id})`);
  await sleep(1200);
  if ((await js(winC, `${lastText('room-messages')}`)) === 'комната-333') throw new Error('Новичок прочитал v4-историю до входа');
  // Гибрид: старые v1 читаются, v4 до входа — нет. Новое сообщение после входа должно читаться.
  await sendRoom(winA, 'комната-после-входа');
  await waitFor(winC, `${lastText('room-messages')} === 'комната-после-входа'`, 'Вика читает новое после входа', 20000);
  console.log('✔ комната: v4 до входа недоступен, новое после входа читается');

  // Вику выгнали — новое v4-сообщение ей больше не адресовано.
  await api('DELETE', `/rooms/${room.id}/members/${c.user.id}`, null, a.token);
  await waitFor(winA, `!roomById(${room.id}).members.some((m) => m.id === ${c.user.id})`, 'Вика вне комнаты у Ани');
  await sendRoom(winA, 'после-кика-444');
  await waitFor(winB, `${lastText('room-messages')} === 'после-кика-444'`, 'Боря читает новое');
  await sleep(1200);
  if ((await js(winC, `${lastText('room-messages')}`)) === 'после-кика-444') throw new Error('Выгнанная прочитала новое v4-сообщение');
  console.log('✔ после кика новое v4-сообщение выгнанной недоступно');

  // Второе устройство Ани: вход по паролю — ключ восстанавливается из серверной копии сам, без кодов переноса
  const winA2 = await openClient('ea2', null, undefined, { waitReady: false, serverUrl: SERVER });
  await waitFor(winA2, `!document.getElementById('auth').classList.contains('hidden')`, 'вход на втором устройстве');
  await js(winA2, `document.getElementById('auth-username').value = ${JSON.stringify(a.user.username)}; document.getElementById('auth-password').value = 'test-pass-1'; document.getElementById('auth-form').requestSubmit(); true`);
  await waitFor(winA2, `e2eeReady() && !document.getElementById('main').classList.contains('hidden')`, 'ключ восстановлен по паролю', 20000);
  if (!(await js(winA2, `document.getElementById('e2ee-setup').classList.contains('hidden')`))) throw new Error('показано окно ручного переноса ключа');
  await js(winA2, `selectContact(${b.user.id})`);
  await waitFor(winA2, `[...document.querySelectorAll('#messages .msg-text')].some((t) => t.textContent === 'секрет-111 жирно')`, 'второе устройство читает');
  console.log('✔ ключ восстанавливается на втором устройстве по паролю, переписка читается');
  await sleep(200);
});
