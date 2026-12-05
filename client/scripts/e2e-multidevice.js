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
      E2E_NAME: 'second-device',
      E2E_TRACE: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let childOutput = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => {
    childOutput = `${childOutput}${String(chunk)}`.slice(-4000);
  });
  const until = Date.now() + 90_000;
  while (Date.now() < until) {
    const data = readResult(resultFile);
    if (data?.ready) break;
    if (data?.error) throw new Error(`${data.error}; child output=${childOutput}`);
    if (child.exitCode !== null) throw new Error(`child exit ${child.exitCode}: ${childOutput.slice(-800)}`);
    await sleep(250);
  }
  if (!readResult(resultFile)?.ready) {
    child.kill();
    throw new Error(`child timeout: ${childOutput.slice(-800)}`);
  }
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

async function allRoomMessages(roomId, token, includeThreads = false) {
  const result = [];
  let before;
  while (true) {
    const query = new URLSearchParams({ limit: '50' });
    if (includeThreads) query.set('includeThreads', '1');
    if (before) query.set('before', String(before));
    const page = await api('GET', `/rooms/${roomId}/messages?${query}`, null, token);
    result.push(...page);
    if (page.length < 50) return result;
    before = Math.min(...page.map((message) => Number(message.id)));
  }
}

runTest(async () => {
  const suffix = crypto.randomBytes(3).toString('hex');
  const a = await register(`mda${suffix}`, 'Аня');
  const b = await register(`mdb${suffix}`, 'Боря');
  await befriend(a, b);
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
    // Убедимся, что начальный пустой room-scan закончился до создания старой
    // истории. Иначе проверка могла бы случайно пройти на первом запуске.
    await js(winB1, 'scheduleRoomHistoryBackfill(); true');
    await waitFor(winB1, 'e2ee.roomHistoryBackfillRuns.size === 0', 'первичный пустой скан истории завершился');
    // Оставляем B1 вне комнаты. Создаём 51 старый v4-конверт без accountCopies,
    // чтобы ключевая страница оказалась за пределами обычной последней страницы.
    await js(winB1, `selectContact(${a.user.id}); true`);
    // Socket room events are delivered even while another screen is selected.
    // Suppress ordinary live-message decryption on B1 so only the background
    // scanner can create these account copies in this test.
    await js(winB1, `window.__e2eDecryptMessages = decryptMessages; decryptMessages = (list, conv) => conv === roomConvOf(${roomId}) ? Promise.resolve() : window.__e2eDecryptMessages(list, conv); true`);
    const roomBaseline = await allRoomMessages(roomId, b.token);
    const baselineRoomId = Math.max(0, ...roomBaseline.map((message) => Number(message.id)));
    await js(winA, 'backfillRoomAccountCopy = () => {}; true');
    await js(
      winA,
      `window.__e2eLegacyIds = []; window.__e2eApiRequest = Api.request.bind(Api); Api.request = async (method, path, body, retry) => { const legacy = method === 'POST' && path === '/rooms/${roomId}/messages' && body?.enc?.v === 4; if (legacy) { window.__e2eLegacyEnvelope = { version: body.enc.v, copies: body.enc.accountCopies?.length || 0 }; body.enc.accountCopies = []; } const result = await window.__e2eApiRequest(method, path, body, retry); if (legacy) window.__e2eLegacyIds.push(Number(result.id)); return result; }; true`
    );
    await js(
      winA,
      `(async () => { const texts = Array.from({ length: 51 }, (_, i) => i === 50 ? 'история комнаты на новом устройстве' : 'legacy room page ' + String(i + 1).padStart(2, '0')); for (const text of texts) { const { body } = await encryptOutgoing(roomConvOf(${roomId}), { text }); if (body.enc?.v !== 4) throw new Error('старое сообщение не зашифровано v4: ' + text); await Api.post('/rooms/${roomId}/messages', body); } window.__e2eLegacyTexts = texts; return true; })()`
    );
    const storedRoomMessages = await allRoomMessages(roomId, b.token);
    const createdLegacyIds = JSON.parse(await js(winA, 'JSON.stringify(window.__e2eLegacyIds)'));
    const legacyMessageIds = new Set(createdLegacyIds.filter(Number.isSafeInteger));
    const legacyMessages = storedRoomMessages.filter((message) => legacyMessageIds.has(Number(message.id)));
    if (legacyMessages.length !== 51 || legacyMessages.some((message) => message.enc?.v !== 4 || message.enc.accountCopies?.length)) {
      const intercepted = await js(winA, 'JSON.stringify(window.__e2eLegacyEnvelope || null)');
      throw new Error(
        `Тест не создал 51 старый v4-конверт без аккаунтных копий: ${JSON.stringify({ baselineRoomId, responseIds: createdLegacyIds, count: storedRoomMessages.length, legacyCount: legacyMessages.length, last: storedRoomMessages.slice(-3).map((message) => ({ id: message.id, fromId: message.fromId, version: message.enc?.v, accountCopyUsers: message.enc?.accountCopies?.map((copy) => copy.userId) })), intercepted })}`
      );
    }
    await js(winB1, 'decryptMessages = window.__e2eDecryptMessages; true');
    // Не открываем комнату и не скроллим старые страницы на B1. Пусть первая
    // страница сканирования завершится, а запись на второй странице зависнет;
    // logout в этот момент должен оставить cursor на прошлом полном проходе.
    await js(winB1, `window.__e2eBackfillCount = 0; window.__e2eBackfillPage2Started = false; window.__e2eBackfillApiSeen = []; window.__e2eBackfillErrors = []; window.__e2eBackfillWritePaths = []; window.__e2eBackfillGate = new Promise((resolve) => { window.__e2eBackfillRelease = resolve; }); window.__e2eBackfillApi = Api.request.bind(Api); Api.request = async (method, path, body, retry) => { if (path.endsWith('/account-copy')) { window.__e2eBackfillCount++; window.__e2eBackfillWritePaths.push(path); } if (method === 'GET' && path.startsWith('/rooms/${roomId}/messages?')) window.__e2eBackfillApiSeen.push(path); if (method === 'GET' && path.startsWith('/rooms/${roomId}/messages?') && path.includes('before=')) { window.__e2eBackfillPage2Started = true; await window.__e2eBackfillGate; const error = new Error('E2E interrupted older-page fetch'); error.status = 503; throw error; } try { return await window.__e2eBackfillApi(method, path, body, retry); } catch (error) { if (path.endsWith('/account-copy')) window.__e2eBackfillErrors.push({ path, status: error?.status, message: error?.message }); throw error; } }; scheduleRoomHistoryBackfill(); true`);
    try {
      await waitFor(winB1, 'window.__e2eBackfillPage2Started === true', 'сканер завершил страницу 1 и запросил страницу 2', 90_000);
    } catch (error) {
      const diagnostic = await js(winB1, `JSON.stringify({ runs: e2ee.roomHistoryBackfillRuns.size, writes: window.__e2eBackfillCount, page2: window.__e2eBackfillPage2Started, cursor: localStorage.getItem(roomKeyBackfillCursor(serverScope(), state.me?.id, ${roomId})), pending: e2ee.accountCopyPending.size, first: window.__e2eBackfillApiSeen?.slice(0, 3), last: window.__e2eBackfillApiSeen?.slice(-3), lastWrites: window.__e2eBackfillWritePaths?.slice(-5), errors: window.__e2eBackfillErrors })`);
      throw new Error(`${error.message}; scanner diagnostic=${diagnostic}`);
    }
    const cursorState = JSON.parse(await js(winB1, `(async () => { const key = roomKeyBackfillCursor(serverScope(), state.me.id, ${roomId}); window.__e2eBackfillCursorKey = key; window.__e2eCursorAtInterruption = localStorage.getItem(key); return JSON.stringify({ key, cursor: window.__e2eCursorAtInterruption }); })()`));
    if (cursorState.cursor) throw new Error(`Сканер сохранил неполный cursor после страницы 1: ${JSON.stringify(cursorState)}`);
    const firstPageRoomMessages = await allRoomMessages(roomId, b.token);
    const firstPagePromoted = firstPageRoomMessages.filter((message) => legacyMessageIds.has(Number(message.id)) && message.enc.accountCopies?.some((copy) => Number(copy.userId) === b.user.id));
    if (firstPagePromoted.length < 50) throw new Error(`Перед прерыванием ожидались 50 записей первой страницы, получено ${firstPagePromoted.length}`);
    await js(winB1, 'window.__e2eBackfillRelease(); true');
    await waitFor(winB1, 'e2ee.roomHistoryBackfillRuns.size === 0', 'сканер завершился после временного 503 страницы 2', 15_000);
    const interruptedState = JSON.parse(await js(winB1, `JSON.stringify({ requests: window.__e2eBackfillCount, cursor: localStorage.getItem(window.__e2eBackfillCursorKey), signedIn: Boolean(state.me) })`));
    if (interruptedState.requests !== 50 || interruptedState.cursor !== cursorState.cursor || !interruptedState.signedIn) {
      throw new Error(`Прерывание сканера изменило cursor или сессию: ${JSON.stringify(interruptedState)}`);
    }
    console.log('✔ 503 на второй странице не сохраняет неполный cursor');

    // Повторяем scan без сброса профиля. Он должен пройти те же первые 50
    // идемпотентно и завершить миграцию старейшей страницы.
    await js(winB1, 'Api.request = window.__e2eBackfillApi; scheduleRoomHistoryBackfill(); true');
    const backfillDeadline = Date.now() + 90_000;
    let migratedRoomMessages = [];
    while (Date.now() < backfillDeadline) {
      migratedRoomMessages = await allRoomMessages(roomId, b.token);
      const migratedLegacyMessages = migratedRoomMessages.filter((message) => legacyMessageIds.has(Number(message.id)));
      if (migratedLegacyMessages.length === 51 && migratedLegacyMessages.every((message) => message.enc.accountCopies?.some((copy) => Number(copy.userId) === b.user.id))) break;
      await sleep(1000);
    }
    const migratedLegacyMessages = migratedRoomMessages.filter((message) => legacyMessageIds.has(Number(message.id)));
    if (migratedLegacyMessages.length !== 51 || !migratedLegacyMessages.every((message) => message.enc.accountCopies?.some((copy) => Number(copy.userId) === b.user.id))) {
      throw new Error(`Фоновый scanner не перенёс всю историю без открытия комнаты: ${JSON.stringify(migratedLegacyMessages.map((message) => ({ id: message.id, copies: message.enc?.accountCopies?.map((copy) => copy.userId) })))}`);
    }
    console.log('✔ фоновый сканер восстановил account-copy всех 51 старых сообщений без открытия комнаты');

    await waitFor(winB1, 'e2ee.roomHistoryBackfillRuns.size === 0', 'полный скан завершился перед проверкой cursor');
    const historyHighWatermark = Math.max(...migratedRoomMessages.map((message) => Number(message.id)));
    const initialCursor = JSON.parse(await js(winB1, `JSON.stringify({ key: window.__e2eBackfillCursorKey, cursor: localStorage.getItem(window.__e2eBackfillCursorKey) })`));
    if (Number(initialCursor.cursor) !== historyHighWatermark) {
      throw new Error(`Сканер должен сохранить newest high-watermark ${historyHighWatermark}: ${JSON.stringify(initialCursor)}`);
    }

    // На следующем запуске без новых сообщений достаточно одной актуальной
    // страницы; старые страницы не должны перечитываться до самого дна.
    await js(winB1, `window.__e2eCursorReads = 0; window.__e2eCursorWrites = 0; window.__e2eCursorApi = Api.request.bind(Api); Api.request = async (method, path, body, retry) => { if (method === 'GET' && path.startsWith('/rooms/${roomId}/messages?')) window.__e2eCursorReads++; if (method === 'POST' && path.endsWith('/account-copy')) window.__e2eCursorWrites++; return window.__e2eCursorApi(method, path, body, retry); }; scheduleRoomHistoryBackfill(); true`);
    await waitFor(winB1, 'e2ee.roomHistoryBackfillRuns.size === 0', 'повторный пустой проход завершился');
    const noOpScan = JSON.parse(await js(winB1, 'JSON.stringify({ reads: window.__e2eCursorReads, writes: window.__e2eCursorWrites })'));
    if (noOpScan.reads !== 1 || noOpScan.writes !== 0) throw new Error(`Повторный пустой проход должен читать 1 страницу без записей: ${JSON.stringify(noOpScan)}`);
    console.log('✔ сохранённый high-watermark ограничивает повторный проход одной страницей');

    // Добавляем одну новую legacy запись выше watermark, не открывая комнату.
    // Сканер должен обработать её, заметить прежнюю границу и завершить проход.
    await js(winB1, `decryptMessages = () => Promise.resolve(); true`);
    const newLegacyId = Number(await js(winA, `(async () => { const { body } = await encryptOutgoing(roomConvOf(${roomId}), { text: 'legacy room message after cursor' }); if (body.enc?.v !== 4) throw new Error('новое сообщение не v4'); body.enc.accountCopies = []; return (await Api.post('/rooms/${roomId}/messages', body)).id; })()`));
    if (!(newLegacyId > historyHighWatermark)) throw new Error(`Новая запись ${newLegacyId} не выше watermark ${historyHighWatermark}`);
    await waitFor(winB1, `(async () => { const rows = await Api.get('/rooms/${roomId}/messages?limit=50'); const row = rows.find((item) => Number(item.id) === ${newLegacyId}); return !row?.enc?.accountCopies?.some((copy) => Number(copy.userId) === ${b.user.id}); })()`, 'новая запись ещё не перенесена сканером');
    await js(winB1, `window.__e2eCursorReads = 0; window.__e2eCursorWrites = 0; scheduleRoomHistoryBackfill(); true`);
    await waitFor(winB1, 'e2ee.roomHistoryBackfillRuns.size === 0', 'сканирование новых сообщений завершилось');
    const newScan = JSON.parse(await js(winB1, 'JSON.stringify({ reads: window.__e2eCursorReads, writes: window.__e2eCursorWrites, cursor: localStorage.getItem(window.__e2eBackfillCursorKey) })'));
    if (newScan.reads !== 1 || newScan.writes !== 1 || Number(newScan.cursor) !== newLegacyId) throw new Error(`Новая запись должна мигрировать за одну страницу и обновить high-watermark: ${JSON.stringify(newScan)}`);
    console.log('✔ сканер переносит новые ID выше watermark и останавливается на старой границе');
    await js(winB1, 'window.__e2eCursorReads = 0; window.__e2eCursorWrites = 0; scheduleRoomHistoryBackfill(); true');
    await waitFor(winB1, 'e2ee.roomHistoryBackfillRuns.size === 0', 'финальный пустой проход завершился');
    const finalNoOp = JSON.parse(await js(winB1, 'JSON.stringify({ reads: window.__e2eCursorReads, writes: window.__e2eCursorWrites, cursor: localStorage.getItem(window.__e2eBackfillCursorKey) })'));
    if (finalNoOp.reads !== 1 || finalNoOp.writes !== 0 || Number(finalNoOp.cursor) !== newLegacyId) throw new Error(`Финальный проход должен быть одной страницей без изменения cursor: ${JSON.stringify(finalNoOp)}`);
    console.log('✔ после обновления границы последующий проход снова читает только одну страницу');

    // Thread replies are fetched through the opt-in recovery stream. Create
    // 51 synthetic reply rows from a valid legacy envelope; only the oldest
    // reply lacks an account copy, so scanner pagination/retry is tested while
    // the costly X3DH recovery operation runs once.
    const rootId = createdLegacyIds[0];
    const threadFixture = await js(winA, `(async () => { const { body } = await encryptOutgoing(roomConvOf(${roomId}), { text: 'legacy thread reply fixture' }); if (body.enc?.v !== 4) throw new Error('thread reply fixture is not v4'); body.threadRootId = ${rootId}; body.accountCopies = body.enc.accountCopies; return JSON.stringify(body); })()`);
    const threadBody = JSON.parse(threadFixture);
    const legacyThreadBody = structuredClone(threadBody);
    legacyThreadBody.enc.accountCopies = [];
    const legacyThreadReply = await api('POST', `/rooms/${roomId}/messages`, legacyThreadBody, a.token);
    const legacyThreadReplyId = Number(legacyThreadReply.id);
    for (let i = 0; i < 50; i++) {
      await api('POST', `/rooms/${roomId}/messages`, threadBody, a.token);
    }
    const threadRows = await allRoomMessages(roomId, b.token, true);
    const replyRows = threadRows.filter((message) => Number(message.threadRoot) === Number(rootId));
    if (replyRows.length !== 51 || !replyRows.some((message) => Number(message.id) === legacyThreadReplyId) || replyRows.filter((message) => message.enc.accountCopies?.some((copy) => Number(copy.userId) === b.user.id)).length !== 50) {
      throw new Error(`Fixture должен содержать 51 reply с одной старой копией без account key: ${JSON.stringify(replyRows.map((message) => ({ id: message.id, accountCopies: message.enc?.accountCopies?.map((copy) => copy.userId) })))}`);
    }
    await js(winB1, `window.__e2eThreadPage2 = false; window.__e2eThreadApi = Api.request.bind(Api); Api.request = async (method, path, body, retry) => { if (method === 'GET' && path.startsWith('/rooms/${roomId}/messages?') && path.includes('includeThreads=1') && path.includes('before=')) { window.__e2eThreadPage2 = true; const error = new Error('E2E thread page interruption'); error.status = 503; throw error; } return window.__e2eThreadApi(method, path, body, retry); }; scheduleRoomHistoryBackfill(); true`);
    await waitFor(winB1, 'window.__e2eThreadPage2 === true', 'thread scanner запросил старую страницу после 51 replies', 30_000);
    await waitFor(winB1, 'e2ee.roomHistoryBackfillRuns.size === 0', 'thread scan завершился после 503', 15_000);
    const threadInterrupted = JSON.parse(await js(winB1, `JSON.stringify({ cursor: localStorage.getItem(window.__e2eBackfillCursorKey), id: ${legacyThreadReplyId}, writes: window.__e2eBackfillCount })`));
    if (Number(threadInterrupted.cursor) !== newLegacyId) throw new Error(`Неудачная thread page продвинула cursor: ${JSON.stringify(threadInterrupted)}`);
    await js(winB1, 'Api.request = window.__e2eThreadApi; scheduleRoomHistoryBackfill(); true');
    await waitFor(winB1, `(async () => { const rows = await Api.get('/rooms/${roomId}/messages?limit=50&includeThreads=1&before=${legacyThreadReplyId + 1}'); const row = rows.find((message) => Number(message.id) === ${legacyThreadReplyId}); return row?.enc?.accountCopies?.some((copy) => Number(copy.userId) === ${b.user.id}); })()`, 'сканер перенёс старый ответ треда без открытия треда', 45_000);
    await waitFor(winB1, 'e2ee.roomHistoryBackfillRuns.size === 0', 'thread recovery завершился');
    console.log('✔ thread recovery находит reply за границей 50 сообщений и возобновляется после 503');

    // Keep the long recovery coverage independently runnable from later
    // multi-device presence checks, which use a separate runtime contract.
    if (process.env.E2E_HISTORY_ONLY === '1') return;

    // Чистое второе устройство восстанавливает аккаунтный ключ и может читать
    // старое сообщение за пределами обычной последней страницы истории.
    const b2 = await loginWithDevice(b.user.username, 'test-pass-1', DEVICE2_KEY);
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
    try {
      await waitFor(winA, peerPresence('idle'), 'статус idle после неактивности обоих устройств');
    } catch (error) {
      const diagnostic = JSON.parse(await js(winA, `JSON.stringify({ contactClasses: document.querySelector('#contact-list .contact[data-contact="${b.user.id}"] .status')?.className, contactStatusText: document.querySelector('#contact-list .contact[data-contact="${b.user.id}"] .status')?.textContent })`));
      const b1 = await js(winB1, `JSON.stringify({ socket: socket.ws?.readyState, retry: socket.retry, online: Api.online, status: state.me?.status, user: state.me?.id })`);
      const b2 = await second.command(`JSON.stringify({ socket: socket.ws?.readyState, retry: socket.retry, online: Api.online, status: state.me?.status, user: state.me?.id })`);
      const serverContact = (await api('GET', '/contacts', null, a.token)).find((contact) => Number(contact.id) === Number(b.user.id));
      throw new Error(`${error.message}; presence state=${JSON.stringify({ diagnostic, b1, b2, serverContact: serverContact && { status: serverContact.status, online: serverContact.online } })}`);
    }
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
      if (roomText === 'legacy room message after cursor') break;
      await sleep(250);
    }
    if (roomText !== 'legacy room message after cursor') {
      const state = await second.command(`JSON.stringify({
        historyCount: state.roomHistory.get(${roomId})?.length || 0,
        last: (() => { const m = state.roomHistory.get(${roomId})?.at(-1); return m && { fromId: m.fromId, id: m.id, locked: m.locked, hasPlain: Boolean(m.plain), version: m.enc?.v, accountCopies: m.enc?.accountCopies?.map((c) => c.userId) }; })(),
        lockedText: [...document.querySelectorAll('#room-messages .msg-locked')].map((el) => el.textContent),
      })`);
      throw new Error(`B2 не восстановил историю комнаты: ${state}`);
    }
    const oldestMessageId = Math.min(...legacyMessages.map((message) => Number(message.id)));
    const oldestReadState = JSON.parse(await second.command(
      `(async () => { const page = await Api.get('/rooms/${roomId}/messages?limit=50&before=${oldestMessageId + 1}'); const message = page.find((item) => Number(item.id) === ${oldestMessageId}); if (!message) throw new Error('самое старое сообщение не вернулось из API'); await decryptMessages([message], roomConvOf(${roomId})); return JSON.stringify({ text: message.plain?.text || null, locked: message.locked || null, accountCopy: message.enc?.accountCopies?.some((copy) => Number(copy.userId) === ${b.user.id}) || false }); })()`
    ));
    if (oldestReadState.text !== 'legacy room page 01' || oldestReadState.locked || !oldestReadState.accountCopy) {
      throw new Error(`B2 не расшифровал самое старое legacy-сообщение с серверной копией: ${JSON.stringify(oldestReadState)}`);
    }
    console.log('✔ чистый профиль восстановил ключ и прочитал самое старое сообщение за пределами последней страницы');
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
    second.close();
    second = null;
    await sleep(500); // исключить независимый room-event decrypt второго профиля

    // Logout while one account-copy request has reached the disposable server
    // and its response is held. That sent request may finish; locally queued
    // writes must not be sent with the logged-out account.
    await js(winB1, 'window.__e2eRealScheduleBackfill = scheduleRoomHistoryBackfill; scheduleRoomHistoryBackfill = () => {}; decryptMessages = () => Promise.resolve(); true');
    const logoutRaceIds = JSON.parse(await js(
      winA,
      `(async () => { const ids = []; for (const text of ['logout race legacy 1', 'logout race legacy 2']) { const { body } = await encryptOutgoing(roomConvOf(${roomId}), { text }); if (body.enc?.v !== 4) throw new Error('logout cancellation fixture is not v4'); body.enc.accountCopies = []; ids.push(Number((await Api.post('/rooms/${roomId}/messages', body)).id)); } return JSON.stringify(ids); })()`
    ));
    const serverCopiesBeforeLogout = (await allRoomMessages(roomId, b.token)).filter((row) => logoutRaceIds.includes(Number(row.id)));
    if (serverCopiesBeforeLogout.length !== 2 || serverCopiesBeforeLogout.some((row) => row.enc.accountCopies?.some((copy) => Number(copy.userId) === b.user.id))) {
      throw new Error(`Logout cancellation fixture should begin with two unpromoted server messages: ${JSON.stringify(serverCopiesBeforeLogout.map((row) => ({ id: row.id, accounts: row.enc?.accountCopies?.map((copy) => copy.userId) })))}`);
    }
    await js(
      winB1,
      `(async () => { localStorage.removeItem(roomKeyBackfillCursor(serverScope(), state.me.id, ${roomId})); window.__e2eBackfillCount = 0; window.__e2eBackfillStarted = false; window.__e2eBackfillFirstPath = ''; window.__e2eBackfillGate = new Promise((resolve) => { window.__e2eBackfillRelease = resolve; }); window.__e2eBackfillFetch = window.fetch.bind(window); window.fetch = async (input, init) => { const url = new URL(String(input), Api.base); if (url.pathname.endsWith('/account-copy')) { window.__e2eBackfillCount++; const response = await window.__e2eBackfillFetch(input, init); if (window.__e2eBackfillCount === 1) { window.__e2eBackfillFirstPath = url.pathname; window.__e2eBackfillStarted = true; await window.__e2eBackfillGate; } return response; } return window.__e2eBackfillFetch(input, init); }; window.__e2eBackfillGet = Api.get.bind(Api); Api.get = async (path) => { const rows = await window.__e2eBackfillGet(path); if (String(path).startsWith('/rooms/${roomId}/messages?') && Array.isArray(rows)) for (const row of rows) if ([${logoutRaceIds.join(',')}].includes(Number(row.id))) row.enc.accountCopies = []; return rows; }; scheduleRoomHistoryBackfill = window.__e2eRealScheduleBackfill; scheduleRoomHistoryBackfill(); return true; })()`
    );
    try {
      await waitFor(winB1, 'window.__e2eBackfillStarted === true', 'scanner начал account-copy перед logout', 20_000);
    } catch (error) {
      const state = await js(winB1, `(async () => { const rows = await Api.get('/rooms/${roomId}/messages?limit=50'); const selected = rows.filter((row) => [${logoutRaceIds.join(',')}].includes(Number(row.id))); return JSON.stringify({ ready: e2eeReady(), rooms: state.rooms.has(${roomId}), cursor: localStorage.getItem(roomKeyBackfillCursor(serverScope(), state.me?.id, ${roomId})), rows: selected.map((row) => ({ id: row.id, v: row.enc?.v, copies: row.enc?.copies?.map((copy) => ({ userId: copy.userId, deviceHash: copy.deviceHash })), accounts: row.enc?.accountCopies?.map((copy) => copy.userId) })) }); })()`);
      throw new Error(`${error.message}; logout fixture state=${state}`);
    }
    await js(winB1, 'logout(); true');
    if (await js(winB1, 'Api.token') !== '') throw new Error('logout оставил bearer token в памяти');
    await js(winB1, 'window.__e2eBackfillRelease(); true');
    await sleep(2500);
    const writesAfterLogout = await js(winB1, 'window.__e2eBackfillCount');
    if (writesAfterLogout !== 1) throw new Error(`После logout scanner отправил ${writesAfterLogout} запросов вместо одного уже начатого`);
    const firstInFlightId = Number((await js(winB1, 'window.__e2eBackfillFirstPath')).match(/\/messages\/(\d+)\/account-copy$/)?.[1]);
    const serverCopiesAfterLogout = (await allRoomMessages(roomId, b.token)).filter((row) => logoutRaceIds.includes(Number(row.id)));
    const promotedAfterLogout = serverCopiesAfterLogout.filter((row) => row.enc.accountCopies?.some((copy) => Number(copy.userId) === b.user.id)).map((row) => Number(row.id));
    if (serverCopiesAfterLogout.length !== 2 || promotedAfterLogout.length !== 1 || promotedAfterLogout[0] !== firstInFlightId) {
      throw new Error(`Logout should allow the one already-sent request ${firstInFlightId} to complete, but prevent the queued request: ${JSON.stringify({ promotedAfterLogout, rows: serverCopiesAfterLogout.map((row) => ({ id: row.id, accounts: row.enc?.accountCopies?.map((copy) => copy.userId) })) })}`);
    }
    console.log('✔ logout во время сканирования останавливает все ожидающие account-copy записи');
    await js(winB1, 'window.fetch = window.__e2eBackfillFetch; Api.get = window.__e2eBackfillGet; true');
    await js(winB1, `document.getElementById('server-url').value=${JSON.stringify(SERVER)}; document.getElementById('auth-username').value=${JSON.stringify(b.user.username)}; document.getElementById('auth-password').value='test-pass-1'; document.getElementById('auth-form').requestSubmit(); true`);
    try {
      await waitFor(winB1, `Boolean(Api.token) && Number(state.me?.id) === ${b.user.id} && !document.getElementById('main').classList.contains('hidden')`, 'новый вход восстановил bearer и прежний профиль');
    } catch (error) {
      const loginState = await js(winB1, `JSON.stringify({ token: Boolean(Api.token), base: Api.base, serverField: document.getElementById('server-url').value, username: document.getElementById('auth-username').value, me: state.me?.id || null, auth: !document.getElementById('auth-form').closest('.hidden'), mode: state.authMode, authError: document.getElementById('auth-error').textContent, mainHidden: document.getElementById('main').classList.contains('hidden'), e2eeSetup: !document.getElementById('e2ee-setup').classList.contains('hidden'), setupError: document.getElementById('e2ee-setup-error').textContent })`);
      throw new Error(`${error.message}; username=${b.user.username}; login state=${loginState}`);
    }
    if (!(await js(winB1, 'Boolean(Api.token)'))) throw new Error('успешный повторный вход не восстановил bearer token');
    console.log('✔ новый вход после logout устанавливает новую авторизованную сессию');

    await js(winB1, `(async () => { await logout(); await store.setSecret('session', { base: ${JSON.stringify(SERVER)}, token: 'e2e-revoked-token', remember: true }); location.reload(); return true; })()`);
    await waitFor(winB1, `!Api.token && !state.me && !document.getElementById('auth-form').closest('.hidden')`, '401 при восстановлении очищает bearer и показывает вход');
    const persistedAfter401 = await js(winB1, `store.getSecret('session', null)`);
    if (persistedAfter401) throw new Error('401 при запуске оставил сохранённую недействительную сессию');
    console.log('✔ 401 при восстановлении сессии удаляет сохранённый и in-memory bearer');

    await js(winB1, `document.getElementById('server-url').value=${JSON.stringify(SERVER)}; document.getElementById('auth-username').value=${JSON.stringify(b.user.username)}; document.getElementById('auth-password').value='test-pass-1'; document.getElementById('auth-form').requestSubmit(); true`);
    await waitFor(winB1, `Boolean(Api.token) && Number(state.me?.id) === ${b.user.id} && !document.getElementById('main').classList.contains('hidden')`, 'вход после 401 восстанавливает bearer и профиль');
    console.log('✔ вход после 401 создаёт новую авторизованную сессию');

    await js(winB1, 'logout()');
    const failedVaultLogin = await js(winB1, `(async () => { const original = store.setSecret; store.setSecret = async (key, value) => { if (key === 'session' && value?.token === 'e2e-vault-failure-token') throw new Error('simulated vault write failure'); return original(key, value); }; try { await finishLogin(${JSON.stringify(SERVER)}, { token: 'e2e-vault-failure-token', user: ${JSON.stringify(b.user)} }, 'test-pass-1'); } catch {} finally { store.setSecret = original; } return JSON.stringify({ token: Api.token, me: state.me?.id || null, mainHidden: document.getElementById('main').classList.contains('hidden') }); })()`);
    if (failedVaultLogin !== JSON.stringify({ token: '', me: null, mainHidden: true })) throw new Error(`ошибка записи vault активировала bearer или профиль: ${failedVaultLogin}`);
    console.log('✔ ошибка vault при входе не активирует bearer');
  } finally {
    second?.close();
    await sleep(1500);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});
