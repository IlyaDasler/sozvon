// Два устройства одного аккаунта: отдельный Electron-процесс с другим device key.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { SERVER, api, befriend, register, js, waitFor, sleep, openClient, runTest } = require('./e2e-lib');

const DEVICE2_KEY = 'e2e-device-key-2';

async function loginWithDevice(username, password, deviceKey) {
  const res = await fetch(`${SERVER}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Key': deviceKey, 'X-Client-Version': '3.7.0' },
    body: JSON.stringify({ username, password })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `login ${res.status}`);
  return data;
}

function readResult(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function createSecondDevice(auth, dir) {
  const resultFile = path.join(dir, 'result.json');
  const commandFile = path.join(dir, 'command.json');
  const userData = path.join(dir, 'profile');
  const sessionData = path.join(dir, 'session');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(sessionData, { recursive: true });
  const child = spawn(process.execPath, ['--no-sandbox', path.join(__dirname, 'e2e-device-child.js'), SERVER], {
    env: {
      ...process.env,
      SOZVON_E2E: '1',
      SOZVON_E2E_DEVICE_KEY: DEVICE2_KEY,
      SOZVON_E2E_USER_DATA: userData,
      SOZVON_E2E_SESSION_DATA: sessionData,
      E2E_AUTH: JSON.stringify(auth),
      E2E_COMMAND_FILE: commandFile,
      E2E_RESULT_FILE: resultFile,
      E2E_NAME: 'second-device'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  const until = Date.now() + 40_000;
  while (Date.now() < until) {
    const data = readResult(resultFile);
    if (data?.ready) break;
    if (data?.error) throw new Error(data.error);
    if (child.exitCode !== null) throw new Error(`child exit ${child.exitCode}: ${stderr.slice(-800)}`);
    await sleep(250);
  }
  if (!readResult(resultFile)?.ready) throw new Error(`child timeout: ${stderr.slice(-800)}`);
  let seq = 0;
  async function command(code) {
    const id = ++seq;
    fs.writeFileSync(commandFile, JSON.stringify({ id, type: 'js', code }));
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const data = readResult(resultFile);
      if (data?.id === id) {
        if (data.error) throw new Error(data.error);
        return data.result;
      }
      await sleep(100);
    }
    throw new Error('второе устройство не ответило');
  }
  return {
    command,
    close() {
      try {
        fs.writeFileSync(commandFile, JSON.stringify({ id: 9999, type: 'close' }));
      } catch {}
      setTimeout(() => child.kill(), 500);
    }
  };
}

const lastText = (box) => `[...document.querySelectorAll('#${box} .msg-text')].at(-1)?.textContent`;
const sendDm = (win, text) =>
  js(
    win,
    `document.getElementById('message-input').value = ${JSON.stringify(text)}; document.getElementById('message-form').requestSubmit(); true`
  );
const lastRoomText = `[...document.querySelectorAll('#room-messages .msg-text')].at(-1)?.textContent`;

runTest(async () => {
  const suffix = crypto.randomBytes(3).toString('hex');
  const a = await register(`mda${suffix}`, 'Аня');
  const b = await register(`mdb${suffix}`, 'Боря');
  await befriend(a, b);
  const b2 = await loginWithDevice(b.user.username, 'test-pass-1', DEVICE2_KEY);
  const dir = fs.mkdtempSync(path.join(__dirname, '..', '.e2e-md-'));
  let second = null;
  try {
    const winA = await openClient('mda', a);
    const winB1 = await openClient('mdb1', b);
    for (const [win, name] of [
      [winA, 'A'],
      [winB1, 'B1']
    ]) {
      await waitFor(win, `e2eeReady() && state.me.publicKey === e2ee.identity.publicKey`, `${name}: ключ`);
    }
    if (!(await js(winB1, `backupKeyWithPassword('test-pass-1')`))) throw new Error('B1: не сохранил backup');
    await js(
      winB1,
      `window.__e2eOriginalRequest = Api.request.bind(Api); window.__e2eBlockRoomBackfill = true; window.__e2eBlockedBackfills = 0; Api.request = async (method, path, body, retry) => { if (window.__e2eBlockRoomBackfill && path.endsWith('/account-copy')) { window.__e2eBlockedBackfills++; const error = new Error('E2E delayed legacy backfill'); error.status = 403; throw error; } return window.__e2eOriginalRequest(method, path, body, retry); }; true`
    );
    await js(winA, `selectContact(${b.user.id})`);
    await js(winB1, `selectContact(${a.user.id})`);
    await sendDm(winA, 'на два устройства');
    await waitFor(winB1, `${lastText('messages')} === 'на два устройства'`, 'B1 прочитал');

    const hub = await api('POST', '/hubs', { name: 'Cross-device' }, a.token);
    await api('POST', `/hubs/${hub.id}/invites`, { userIds: [b.user.id] }, a.token);
    await api('POST', `/hub-invites/${hub.id}/accept`, null, b.token);
    await waitFor(
      winA,
      `state.hubs.get(${hub.id})?.members.some((m) => m.id === ${b.user.id})`,
      'канал синхронизировался у отправителя'
    );
    await waitFor(
      winB1,
      `state.hubs.get(${hub.id})?.members.some((m) => m.id === ${b.user.id})`,
      'канал синхронизировался у B1'
    );
    await js(winA, `openHub(${hub.id}); openRoomCreate('voice')`);
    await js(
      winA,
      `document.getElementById('room-name').value = 'Cross-device room'; document.getElementById('room-create-submit').click(); true`
    );
    await waitFor(
      winA,
      `state.selectedRoomId && roomById(state.selectedRoomId)?.name === 'Cross-device room'`,
      'комната создана'
    );
    const roomId = await js(winA, 'state.selectedRoomId');
    await waitFor(
      winB1,
      `roomById(${roomId})?.members.some((m) => m.id === ${b.user.id})`,
      'комната синхронизировалась у B1'
    );
    await js(winB1, `selectRoom(${roomId})`);
    await js(winA, `selectRoom(${roomId})`);
    const prekeyState = JSON.parse(
      await js(
        winA,
        `(async () => { const publicKey = await window.desktop.update.publicKey(); return JSON.stringify(await Promise.all(roomById(${roomId}).members.map(async (m) => {
      try {
        const p = await Api.get('/users/' + m.id + '/prekeys');
        const device = p.devices?.[0];
        const verified = device ? await window.desktop.identity.x3dhVerify({ identityPublic: p.identityPublic, signedPrekeyPublic: device.signedPrekeyPublic, signature: device.signature, createdAt: device.createdAt }, publicKey) : false;
        return { userId: m.id, hasIdentity: Boolean(p.identityPublic), devices: p.devices?.length || 0, verified };
      }
      catch (e) { return { userId: m.id, error: e.message, status: e.status }; }
    }))); })()`
      )
    );
    if (prekeyState.some((item) => item.error || !item.verified))
      throw new Error(`Room prekeys are not verifiable: ${JSON.stringify(prekeyState)}`);
    // Оставляем B1 вне комнаты, чтобы сначала зафиксировать серверный старый
    // конверт без accountCopies, а затем отдельно проверить его lazy backfill.
    await js(winB1, `selectContact(${a.user.id}); true`);
    await js(winA, 'backfillRoomAccountCopy = () => {}; true');
    await js(
      winA,
      `window.__e2eApiRequest = Api.request.bind(Api); Api.request = async (method, path, body, retry) => { if (method === 'POST' && path === '/rooms/${roomId}/messages' && body?.enc?.v === 4) { window.__e2eLegacyEnvelope = { version: body.enc.v, copies: body.enc.accountCopies?.length || 0 }; body.enc.accountCopies = []; } return window.__e2eApiRequest(method, path, body, retry); }; true`
    );
    await js(
      winA,
      `document.getElementById('room-message-input').value = 'история комнаты на новом устройстве'; document.getElementById('room-message-form').requestSubmit(); true`
    );
    await waitFor(winA, `${lastRoomText} === 'история комнаты на новом устройстве'`, 'сообщение комнаты у отправителя');

    const storedRoomMessages = await api('GET', `/rooms/${roomId}/messages`, null, b.token);
    const roomEnvelope = storedRoomMessages.at(-1)?.enc;
    if (roomEnvelope?.v !== 4 || roomEnvelope.accountCopies?.length) {
      const intercepted = await js(winA, 'JSON.stringify(window.__e2eLegacyEnvelope || null)');
      throw new Error(
        `Тест не создал старый v4-конверт без аккаунтной копии: ${JSON.stringify({ last: storedRoomMessages.slice(-3).map((message) => ({ id: message.id, fromId: message.fromId, version: message.enc?.v, accountCopyUsers: message.enc?.accountCopies?.map((copy) => copy.userId) })), intercepted })}`
      );
    }
    await waitFor(winB1, 'window.__e2eBlockedBackfills > 0', 'старое устройство отложило account-copy');
    await js(winB1, 'window.__e2eBlockRoomBackfill = false; true');
    await js(winB1, `selectRoom(${roomId}); true`);
    await js(
      winB1,
      `(async () => { const m = state.roomHistory.get(${roomId})?.find((item) => item.enc?.v === 4 && item.enc?.accountCopies?.length === 0); if (!m) throw new Error('старое сообщение не найдено на B1'); delete m.plain; delete m.locked; await decryptMessages([m], roomConvOf(${roomId})); return Boolean(m.plain); })()`
    );
    await waitFor(
      winB1,
      `${lastRoomText} === 'история комнаты на новом устройстве'`,
      'сообщение комнаты у B1 после открытия комнаты'
    );
    await waitFor(
      winB1,
      `state.roomHistory.get(${roomId})?.some((m) => m.plain?.text === 'история комнаты на новом устройстве' && m.enc.accountCopies?.some((copy) => copy.userId === ${b.user.id}))`,
      'B1 добавил аккаунтную копию старого сообщения'
    );

    // После lazy backfill от старого устройства чистый профиль должен восстановить
    // аккаунтный ключ и прочитать уже существующую историю.
    second = await createSecondDevice(b2, dir);
    const readyUntil = Date.now() + 20_000;
    while (Date.now() < readyUntil) {
      if (await second.command('Boolean(e2eeReady() && state.me.publicKey === e2ee.identity.publicKey)')) break;
      await sleep(250);
    }
    const readyState = await second.command(`JSON.stringify({
      ready: e2eeReady(), hasPassword: Boolean(state.me?.hasPassword), hasPublishedKey: Boolean(state.me?.publicKey),
      setupVisible: !document.getElementById('e2ee-setup').classList.contains('hidden'),
      setupError: document.getElementById('e2ee-setup-error').textContent,
    })`);
    if (!JSON.parse(readyState).ready) throw new Error(`B2 не восстановил ключ на чистом профиле: ${readyState}`);

    // Account presence aggregates activity across both live desktop devices.
    const peerPresence = (status) =>
      `Boolean(document.querySelector('#contact-list .contact[data-contact="${b.user.id}"] .status.s-${status}'))`;
    await waitFor(winA, peerPresence('online'), 'оба устройства пользователя онлайн');
    await js(winB1, `socket.send({ type: 'status:auto', idle: true }); true`);
    await waitFor(winA, peerPresence('online'), 'первое устройство idle не скрывает активное второе');
    await second.command(`socket.send({ type: 'status:auto', idle: true }); true`);
    await waitFor(winA, peerPresence('idle'), 'статус idle после неактивности обоих устройств');
    await js(winB1, `socket.send({ type: 'status:auto', idle: false }); true`);
    await waitFor(winA, peerPresence('online'), 'возврат одного устройства снимает общий idle');
    await js(winB1, `setMyStatus('dnd'); true`);
    await waitFor(winA, peerPresence('dnd'), 'ручной DND виден другу');
    await second.command(`socket.send({ type: 'status:auto', idle: true }); true`);
    await waitFor(winA, peerPresence('dnd'), 'автособытие второго устройства не затирает DND');
    await js(winB1, `setMyStatus('online'); socket.send({ type: 'status:auto', idle: false }); true`);
    await second.command(`socket.send({ type: 'status:auto', idle: false }); true`);
    await waitFor(winA, peerPresence('online'), 'возврат к общему статусу онлайн');
    console.log('✔ статус агрегируется между двумя устройствами и сохраняет ручной DND');

    await second.command(`selectContact(${a.user.id})`);
    const dmDeadline = Date.now() + 15_000;
    let b2text;
    while (Date.now() < dmDeadline) {
      b2text = await second.command(`[...document.querySelectorAll('#messages .msg-text')].at(-1)?.textContent`);
      if (b2text === 'на два устройства') break;
      await sleep(250);
    }
    if (b2text !== 'на два устройства') {
      const state = await second.command(`JSON.stringify({
        historyCount: state.history.get(${a.user.id})?.length || 0,
        last: (() => { const m = state.history.get(${a.user.id})?.at(-1); return m && { id: m.id, locked: m.locked, hasPlain: Boolean(m.plain), version: m.enc?.v }; })(),
      })`);
      throw new Error(`B2 не восстановил историю личного чата: ${state}`);
    }
    await second.command(`selectRoom(${roomId})`);
    const roomDeadline = Date.now() + 15_000;
    let roomText;
    while (Date.now() < roomDeadline) {
      roomText = await second.command(`[...document.querySelectorAll('#room-messages .msg-text')].at(-1)?.textContent`);
      if (roomText === 'история комнаты на новом устройстве') break;
      await sleep(250);
    }
    if (roomText !== 'история комнаты на новом устройстве') {
      const state = await second.command(`JSON.stringify({
        historyCount: state.roomHistory.get(${roomId})?.length || 0,
        last: (() => { const m = state.roomHistory.get(${roomId})?.at(-1); return m && { fromId: m.fromId, id: m.id, locked: m.locked, hasPlain: Boolean(m.plain), version: m.enc?.v, accountCopies: m.enc?.accountCopies?.map((c) => c.userId) }; })(),
        lockedText: [...document.querySelectorAll('#room-messages .msg-locked')].map((el) => el.textContent),
      })`);
      throw new Error(`B2 не восстановил историю комнаты: ${state}`);
    }
    await js(winA, `selectContact(${b.user.id})`);
    await second.command(
      `(async () => { await selectContact(${a.user.id}); document.getElementById('message-input').value = 'ответ со второго'; document.getElementById('message-form').requestSubmit(); return true; })()`
    );
    const replyDeadline = Date.now() + 12_000;
    let replyOnA;
    while (Date.now() < replyDeadline) {
      replyOnA = await js(winA, lastText('messages'));
      if (replyOnA === 'ответ со второго') break;
      await sleep(250);
    }
    if (replyOnA !== 'ответ со второго') {
      const b2State = await second.command(
        `JSON.stringify({ selectedId: state.selectedId, e2eeReady: e2eeReady(), input: document.getElementById('message-input').value, sendDisabled: document.querySelector('#message-form button[type="submit"]')?.disabled, toast: document.querySelector('.toast')?.textContent, last: (() => { const m = state.history.get(${a.user.id})?.at(-1); return m && { id: m.id, fromId: m.fromId, locked: m.locked, hasPlain: Boolean(m.plain), text: m.plain?.text }; })() })`
      );
      const aState = await js(
        winA,
        `JSON.stringify((state.history.get(${b.user.id}) || []).slice(-2).map((m) => ({ id: m.id, fromId: m.fromId, locked: m.locked, hasPlain: Boolean(m.plain), text: m.plain?.text })))`
      );
      throw new Error(`Ответ с B2 не появился: A=${aState}; B2=${b2State}`);
    }
    console.log('✔ чистое устройство восстановило историю DM и комнаты и отправило ответ');
  } finally {
    second?.close();
    await sleep(1500);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});
