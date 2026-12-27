// Из корня репозитория распаковать git archive v3.9.5 client/renderer client/preload.js client/package.json.
// Из client: E2E_OLD=/path/to/old/client node scripts/e2e-room-backfill-runner.js e2e-compat
const path = require('node:path');
const { openSecondDevice } = require('./second-device');
const { SERVER, api, befriend, register, js, waitFor, sleep, openClient, closeClient, runTest } = require('./e2e-lib');

const OLD = path.resolve(process.env.E2E_LEGACY_ASAR || process.env.E2E_OLD || '');

// Звонок у старых версий устроен по-разному: до 1.5 — state.call.call (VoiceCall), с 1.5 — state.call.session
const connected = `(() => {
  const c = state.call;
  if (!c) return false;
  return c.session ? c.phase === 'connected' : c.call?.state === 'connected';
})()`;

const audioBytes = (win) =>
  js(
    win,
    `(async () => {
      const c = state.call;
      const pcs = c.session ? [...c.session.peers.values()].map((p) => p.link.pc) : [c.call.pc];
      let bytes = 0;
      for (const pc of pcs) (await pc.getStats()).forEach((s) => { if (s.type === 'inbound-rtp' && s.kind === 'audio') bytes += s.bytesReceived; });
      return bytes;
    })()`
  );

async function checkAudio(winA, winB, what) {
  const before = [await audioBytes(winA), await audioBytes(winB)];
  await sleep(2000);
  const after = [await audioBytes(winA), await audioBytes(winB)];
  if (!(after[0] > before[0] && after[1] > before[1])) throw new Error(`${what}: звук не идёт (${before} -> ${after})`);
}

async function call(from, to, toUser, label) {
  await js(from, `selectContact(${toUser.user.id}).then(() => startCall())`);
  await waitFor(to, `!document.getElementById('incoming').classList.contains('hidden')`, `${label}: входящий звонок`);
  await js(to, 'acceptIncoming()');
  await waitFor(from, connected, `${label}: соединение у звонящего`, 20000);
  await waitFor(to, connected, `${label}: соединение у отвечающего`, 20000);
  await checkAudio(from, to, label);
  // До 1.5 динамик играет первую звуковую дорожку из потока — это должен быть голос, а не пустой звук экрана
  for (const win of [from, to]) {
    const ok = await js(
      win,
      `(() => {
        if (state.call.session) return true;
        const played = document.getElementById('remote-audio').srcObject?.getAudioTracks()[0];
        return played === state.call.call.pc.getTransceivers()[0].receiver.track;
      })()`
    );
    if (!ok) throw new Error(`${label}: старая версия играет не ту дорожку`);
  }
  console.log(`✔ ${label}: соединились, звук идёт в обе стороны`);
}

async function checkMixedThread(oldWin, newWin, roomId, token) {
  const clients = [oldWin, newWin];
  for (const win of clients) {
    await js(win, `openRoom(${roomId}); true`);
    await waitFor(win, `state.selectedRoomId === ${roomId} && !roomComposer.area.disabled`, 'чат голосовой комнаты');
  }
  const texts = ['Сообщение из 3.9.5', 'Ответ из 4.0', 'Ответ из 3.9.5'];
  await js(oldWin, `roomComposer.area.value = ${JSON.stringify(texts[0])}; roomComposer.submit().then(() => true)`);
  const root = `state.roomHistory.get(${roomId})?.find(m => m.enc && m.plain?.text === ${JSON.stringify(texts[0])})`;
  await waitFor(newWin, '!!' + root, 'сообщение старого клиента в новом');
  const rootId = await js(newWin, root + '.id');
  const visible = "Array.from(document.querySelectorAll('#thread-list .msg-text'), el => el.textContent)";
  for (const win of clients) {
    await js(win, `openThread({id:${rootId}}, {roomId:${roomId}}).then(() => true)`);
    await waitFor(win, visible + '[0] === ' + JSON.stringify(texts[0]), 'исходное сообщение обсуждения');
  }
  for (const [index, from] of [[1, newWin], [2, oldWin]]) {
    await js(from, `document.getElementById('thread-input').value = ${JSON.stringify(texts[index])};
      document.getElementById('thread-form').requestSubmit(); true`);
    const expected = JSON.stringify(texts.slice(0, index + 1));
    for (const win of clients) {
      await waitFor(win, `JSON.stringify(${visible}) === JSON.stringify(${expected})`,
        'оба клиента получили ответ ' + index);
    }
  }
  const stored = await api('GET', '/rooms/' + roomId + '/messages/' + rootId + '/thread', null, token);
  if (stored.length !== texts.length || stored.some(row => !row.enc || texts.includes(row.text))) {
    throw Error('Ожидались три зашифрованных сообщения');
  }
  for (const win of clients) await js(win, 'closeThread(); true');
  console.log('✔ В чате голосовой комнаты 3.9.5 и 4.0 прочитали исходное сообщение и оба зашифрованных ответа');
}

runTest(async () => {
  if (!process.env.E2E_OLD) throw new Error('Укажите папку старой версии в E2E_OLD');
  if (require(path.join(OLD, 'package.json')).version !== '3.9.5') throw Error('Для сравнения нужен клиент из v3.9.5');
  const fresh = await register('cn', 'Новая');
  const old = await register('co', 'Старая');
  await befriend(fresh, old);

  const winNew = await openClient('cn', fresh);
  const winOld = await openClient('co', old, OLD);
  console.log('✔ обе версии вошли и подключились');

  for (const [win, contact] of [[winNew, old], [winOld, fresh]]) {
    await waitFor(win, `state.contacts.has(${contact.user.id})`, 'список друзей');
    await js(win, `selectContact(${contact.user.id}).then(() => true)`);
  }
  for (const [from, to, sender, text] of [
    [winOld, winNew, old, 'из 3.9'],
    [winNew, winOld, fresh, 'из 4.0'],
  ]) {
    await js(from, `dmComposer.area.value = ${JSON.stringify(text)}; dmComposer.submit().then(() => true)`);
    await waitFor(to, `state.history.get(${sender.user.id})?.some(m => m.enc?.v === 3 && m.plain?.text === ${JSON.stringify(text)})`, 'переписка ' + text);
  }
  console.log('✔ обе версии читают зашифрованные сообщения друг друга');

  // Новая звонит старой; посреди звонка новая включает камеру — у старой звук не должен пропасть
  await call(winNew, winOld, old, 'новая → старая');
  await js(winNew, 'toggleCamera()');
  await sleep(2500);
  if (!(await js(winOld, connected))) throw new Error('После включения камеры у старой версии оборвался звонок');
  await checkAudio(winNew, winOld, 'после включения камеры');
  console.log('✔ камера у новой версии не ломает звонок со старой');
  await js(winNew, 'hangup()');
  await waitFor(winOld, 'state.call === null', 'завершение у старой');

  // Старая звонит новой
  await sleep(500);
  await call(winOld, winNew, fresh, 'старая → новая');
  await js(winOld, 'hangup()');
  await waitFor(winNew, 'state.call === null', 'завершение у новой');
  console.log('✔ звонок завершается у обеих');

  const hub = await api('POST', '/hubs', { name: 'Совместимость' }, fresh.token);
  await api('POST', `/hubs/${hub.id}/invites`, { userIds: [old.user.id] }, fresh.token);
  await api('POST', `/hub-invites/${hub.id}/accept`, null, old.token);
  const room = await api('POST', '/rooms', { name: 'Голосовая', kind: 'voice', hubId: hub.id }, fresh.token);
  for (const win of [winNew, winOld]) {
    await waitFor(win, `state.hubs.has(${hub.id}) && state.rooms.has(${room.id})`, 'комната в канале');
    await js(win, `openHub(${hub.id}); joinRoomVoice(${room.id}); true`);
  }
  for (const win of [winNew, winOld])
    await waitFor(win, `state.room?.joined && [...activeSession().peers.values()].some((p) => p.state === 'connected')`, 'голосовой канал', 20000);
  for (const [win, version] of [[winOld, '3.9.5'], [winNew, '4.0']]) {
    await js(win, `window.__oldSocket = socket.ws;
      window.__voice = activeSession();
      socket.ws.close(); true`);
    await waitFor(win, `socket.ws !== window.__oldSocket && socket.ws?.readyState === 1 &&
      state.room?.roomId === ${room.id} && state.room.joined && !state.room.reconnecting`,
      'возврат в комнату ' + version, 15000);
    if (!await js(win, 'activeSession() === window.__voice')) throw Error(version + ' начала другой разговор');
  }
  const samples = `(async () => {
    const peer = [...activeSession().peers.values()][0];
    const stats = await peer.link.pc.getStats();
    const audio = [...stats.values()].find(s => s.type === 'inbound-rtp' && s.kind === 'audio');
    return audio?.totalSamplesReceived || 0;
  })()`;
  for (const win of [winNew, winOld]) {
    const before = await js(win, samples);
    await waitFor(win, `${samples}.then(count => count > ${before} + 4800)`, 'звук в комнате после переподключения', 8000);
  }
  console.log('✔ После переподключения 3.9.5 и 4.0 в той же голосовой комнате обе стороны получают звук');

  await checkMixedThread(winOld, winNew, room.id, fresh.token);

  // Simulate 3.9 losing connectivity after PATCH /me but before PUT /key-backup.
  const key = await js(winOld, 'e2ee.identity.publicKey');
  await js(winOld, `Api.patch('/me', { currentPassword: 'test-pass-1', newPassword: 'test-pass-2' }).then(() => true)`);
  await closeClient(winOld);
  // Model an expired login without removing the old device's local key.
  // Otherwise boot may restore the saved token while the test signs in again.
  await api('DELETE', '/sessions/current', null, old.token);
  const clean = await openSecondDevice(old.user.username, 'test-pass-2', { waitForKey: false });
  try {
    if (await clean.command('e2eeReady()')) throw new Error('Ключ появился до восстановления копии');
    await clean.command(`selectContact(${fresh.user.id}).then(() => true)`);
    const updated = await openClient('co', null, undefined, { waitReady: false, serverUrl: SERVER });
    await waitFor(updated, "document.querySelector('.screen:not(.hidden)')?.id === 'auth' && !Api.token", 'повторный вход после обновления');
    await js(updated, `
      document.getElementById('auth-username').value = ${JSON.stringify(old.user.username)};
      document.getElementById('auth-password').value = 'test-pass-2';
      document.getElementById('auth-form').requestSubmit(); true
    `);
    await waitFor(updated, `state.me?.id === ${old.user.id} && Api.online`, 'подключение после смены пароля');
    const recovered = await js(updated, `(async () => {
      if (!await initialE2eeSetup) return null;
      const backup = await fetchKeyBackup('test-pass-2');
      if (!backup || backup.needsRewrap) return null;
      const preview = await identityProvider().unwrapBackup(identityContext(), backup, 'test-pass-2', state.me.id);
      await identityProvider().discardBackup(preview.candidateToken);
      return preview.publicKey;
    })()`);
    if (recovered !== key) throw new Error('Не удалось восстановить исходный ключ после прерванной смены пароля');
    console.log('✔ после обрыва между сменой пароля в 3.9 и сохранением ключа 4.0 восстановила копию');

    await closeClient(updated);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const messages = await clean.command("Array.from(document.querySelectorAll('#messages .msg-text'), el => el.textContent)");
      if (messages.includes('из 3.9') && messages.includes('из 4.0')) {
        if (await clean.command('e2ee.identity.publicKey') !== key) throw new Error('Восстановлен другой ключ');
        if (!await clean.command("document.getElementById('e2ee-setup').classList.contains('hidden')")) throw new Error('Остался диалог восстановления');
        console.log('✔ на новом устройстве видны оба сообщения после обрыва и восстановления');
        return;
      }
      await sleep(250);
    }
    throw new Error('Не восстановлена переписка на новом устройстве');
  } finally {
    await clean.close();
  }
});
