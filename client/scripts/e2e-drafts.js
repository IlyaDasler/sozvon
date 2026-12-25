// У каждого чата свой черновик: текст, ответ и файлы не переезжают в другой чат и не уходят не тому человеку;
// текст переживает перезапуск. Запуск (сервер должен работать): npx electron scripts/e2e-drafts.js [адрес сервера]
const { api, befriend, register, js, waitFor, sleep, openClient, runTest } = require('./e2e-lib');

const field = (id) => `document.getElementById('${id}').value`;
const type = (id, text) => `(() => { const i = document.getElementById('${id}'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); return true; })()`;

runTest(async () => {
  const a = await register('dra', 'Аня');
  const b = await register('drb', 'Боря');
  const c = await register('drc', 'Вика');
  await befriend(a, b);
  await befriend(a, c);
  const hub = await api('POST', '/hubs', { name: 'Компания' }, a.token);
  const room = await api('POST', '/rooms', { name: 'общий', kind: 'text', hubId: hub.id }, a.token);
  const win = await openClient('dra', a);
  await waitFor(win, `e2eeReady() && Boolean(roomById(${room.id}))`, 'ключ');

  await js(win, `selectContact(${b.user.id}).then(() => true)`);
  await js(win, type('message-input', 'секрет для Бори'));
  await js(win, `selectContact(${c.user.id}).then(() => true)`);
  if ((await js(win, field('message-input'))) !== '') throw new Error('Текст для Бори попал в чат Вики');
  await js(win, type('message-input', 'для Вики'));
  await js(win, `selectContact(${b.user.id}).then(() => true)`);
  if ((await js(win, field('message-input'))) !== 'секрет для Бори') throw new Error('Черновик Бори пропал');
  console.log('✔ у каждого чата свой текст');

  // Ответ не переезжает: иначе цитата из одного чата ушла бы в другой
  await js(win, `(async () => { const { body, plain } = await encryptOutgoing(dmConvOf(${b.user.id}), { text: 'цитата' }); addMessage({ ...(await Api.post('/messages/${b.user.id}', body)), plain }); return true; })()`);
  await js(win, `startReply(state.history.get(${b.user.id}).at(-1), { kind: 'dm' }); true`);
  await js(win, `selectContact(${c.user.id}).then(() => true)`);
  if (await js(win, 'Boolean(replyDraft)')) throw new Error('Ответ переехал в другой чат');
  await js(win, `selectContact(${b.user.id}).then(() => true)`);
  if (!(await js(win, `replyDraft?.text === 'цитата' && !document.getElementById('chat-reply').classList.contains('hidden')`))) throw new Error('Ответ пропал');
  await js(win, 'clearReply(); true');
  console.log('✔ ответ остаётся в своём чате');

  // Прикреплённый файл тоже
  await js(win, `dmComposer.addFiles([new File(['x'], 'файл.txt', { type: 'text/plain' })]); true`);
  await waitFor(win, `dmComposer.files.length === 1 && Boolean(dmComposer.files[0].attachment)`, 'загрузка');
  await js(win, `selectContact(${c.user.id}).then(() => true)`);
  if ((await js(win, 'dmComposer.files.length')) !== 0) throw new Error('Файл переехал в другой чат');
  await js(win, `selectContact(${b.user.id}).then(() => true)`);
  if ((await js(win, 'dmComposer.files.length')) !== 1) throw new Error('Файл пропал');
  await js(win, 'dmComposer.removeFile(dmComposer.files[0]); true');
  console.log('✔ файл остаётся в своём чате');

  // Комната — свой черновик; правка не портит черновик, отмена его возвращает
  await js(win, `selectRoom(${room.id}); true`);
  await js(win, type('room-message-input', 'в комнату'));
  await js(win, `selectContact(${b.user.id}).then(() => true)`);
  await js(win, `selectRoom(${room.id}); true`);
  if ((await js(win, field('room-message-input'))) !== 'в комнату') throw new Error('Черновик комнаты пропал');
  await js(win, `selectContact(${b.user.id}).then(() => true)`);
  await js(win, `startEdit(state.history.get(${b.user.id}).at(-1), { kind: 'dm' }); true`);
  if ((await js(win, field('message-input'))) !== 'цитата') throw new Error('Правка не открылась');
  await js(win, 'cancelEdit(); true');
  if ((await js(win, field('message-input'))) !== 'секрет для Бори') throw new Error('Правка стёрла черновик');
  console.log('✔ комната и правка не портят черновики');

  // Текст переживает перезапуск
  await sleep(200);
  await js(win, 'location.reload()').catch(() => {});
  await sleep(1500);
  await waitFor(win, `e2eeReady() && document.getElementById('conn-dot').classList.contains('ok')`, 'перезапуск');
  await js(win, `selectContact(${b.user.id}).then(() => true)`);
  if ((await js(win, field('message-input'))) !== 'секрет для Бори') throw new Error('Черновик не пережил перезапуск');
  console.log('✔ черновик пережил перезапуск');

  if (!(await js(win, "Boolean(JSON.parse(localStorage.getItem(draftsStoreKey()))?.vault)"))) throw new Error('Черновики записаны открытым текстом');

  // Отправил — черновика больше нет, и после перезапуска тоже
  await js(win, `document.getElementById('message-form').requestSubmit(); true`);
  await waitFor(win, `document.getElementById('message-input').value === ''`, 'отправка');
  await js(win, `selectContact(${c.user.id}).then(() => selectContact(${b.user.id})).then(() => true)`);
  if ((await js(win, field('message-input'))) !== '') throw new Error('Отправленный текст вернулся черновиком');
  await js(win, 'location.reload()').catch(() => {});
  await sleep(1500);
  await waitFor(win, `e2eeReady() && document.getElementById('conn-dot').classList.contains('ok')`, 'перезапуск');
  await js(win, `selectContact(${b.user.id}).then(() => true)`);
  if ((await js(win, field('message-input'))) !== '') throw new Error('Отправленный текст вернулся после перезапуска');
  console.log('✔ отправленное черновиком не остаётся');

  // The server committed the encrypted message but the HTTP response never reached the sender.
  const inbox = '/messages/' + b.user.id;
  const before = (await api('GET', inbox, null, a.token)).length;
  await waitFor(win, `state.history.get(${b.user.id})?.at(-1)?.plain`, 'исходное сообщение');
  const quoteId = await js(win, `startReply(state.history.get(${b.user.id}).at(-1), { kind: 'dm', peerId: ${b.user.id} }); replyDraft.id`);
  await js(win, type('message-input', 'пропал ответ сервера'));
  await js(win, `(async () => {
    const post = Api.post;
    Api.post = async (...args) => {
      const saved = await post(...args);
      if (args[0] === '${inbox}') throw Object.assign(Error('lost acknowledgement'), { network: true });
      return saved;
    };
    try { await dmComposer.submit(); await draftWrites; } finally { Api.post = post; }
    return true;
  })()`);
  if ((await api('GET', inbox, null, a.token)).length !== before + 1) throw Error('Первая запись не подтверждена сервером');
  await js(win, 'location.reload()').catch(() => {});
  await waitFor(win, 'e2eeReady() && !dmComposer.draftKey', 'перезагрузка после потери ответа');
  await js(win, `selectContact(${b.user.id}).then(() => true)`);
  if ((await js(win, field('message-input'))) !== 'пропал ответ сервера') throw Error('После обрыва исчез черновик');
  if (!(await js(win, `replyDraft?.id === ${quoteId} && replyChat?.peerId === ${b.user.id}`))) throw Error('Потеряна цитата ответа');
  await js(win, 'dmComposer.submit().then(() => true)');
  if (await js(win, 'Boolean(replyDraft)')) throw Error('После подтверждения осталась цитата');
  if ((await js(win, field('message-input'))) !== '') throw Error('Не подтверждён повтор отправки');
  if ((await api('GET', inbox, null, a.token)).length !== before + 1) throw Error('Потерянный ответ привёл к дубликату');
  await js(win, type('message-input', 'пропал ответ сервера'));
  await js(win, 'dmComposer.submit().then(() => true)');
  if ((await api('GET', inbox, null, a.token)).length !== before + 2) throw Error('Не отправилось новое сообщение с тем же текстом');
  console.log('✔ потеря ответа и перезапуск не дублируют сообщение, одинаковый текст можно отправить повторно');

  await js(win, `(() => {
    window.realEdit = saveEdit;
    saveEdit = async () => { throw new Error('test network error'); };
    startEdit(document.querySelector('#messages .msg').message, {kind:'dm', peerId:${b.user.id}});
  })()`);
  await js(win, type('message-input', 'повторить правку'));
  await js(win, 'dmComposer.submit().then(() => true)');
  if (!(await js(win, "Boolean(editDraft) && !dmComposer.sendBtn.disabled && dmComposer.area.value === 'повторить правку'"))) {
    throw new Error('После сбоя потеряна правка или заблокирована повторная отправка');
  }
  await js(win, 'saveEdit = window.realEdit; cancelEdit(); true');
  console.log('✔ при ошибке правку можно повторить');

  // Hold a real send in flight, then switch chats or start the next draft.
  await js(win, `(() => {
    window.realEncrypt = encryptOutgoing;
    window.sentConvs = [];
    encryptOutgoing = async (conv, payload) => {
      window.sentConvs.push(conv);
      await new Promise((resolve) => { window.releaseSend = resolve; });
      return window.realEncrypt(conv, payload);
    };
  })()`);
  await js(win, type('message-input', 'одно отправление'));
  await js(win, 'window.sendDone = dmComposer.submit(); dmComposer.submit(); true');
  await waitFor(win, 'Boolean(window.releaseSend)', 'задержка отправки');
  await js(win, type('message-input', 'следующий текст'));
  await js(win, 'window.releaseSend(); window.sendDone.then(() => true)');
  if ((await js(win, 'window.sentConvs.length')) !== 1) throw new Error('Повторная отправка');
  if ((await js(win, field('message-input'))) !== 'следующий текст') throw new Error('Ответ сервера стёр новый текст');
  console.log('✔ два Enter не дублируют сообщение, следующий черновик остаётся');

  await js(win, `(() => {
    encryptOutgoing = window.realEncrypt;
    window.realUpload = uploadEncrypted;
    uploadEncrypted = () => ({ done: new Promise((resolve) => { window.finishUpload = resolve; }) });
    window.realSend = dmComposer.send;
    dmComposer.send = async (_, key) => { window.fileTarget = key; };
    window.uploadDone = dmComposer.sendFileNow({});
  })()`);
  await js(win, `selectContact(${c.user.id}).then(() => true)`);
  await js(win, 'window.finishUpload({}); window.uploadDone.then(() => true)');
  if ((await js(win, 'window.fileTarget')) !== `dm:${b.user.id}`) throw new Error('GIF ушёл в другой чат');
  await js(win, 'dmComposer.send = window.realSend; uploadEncrypted = window.realUpload; true');
  console.log('✔ получатель GIF не меняется во время загрузки');

  const roomPath = '/rooms/' + room.id + '/messages';
  const roomCount = (await api('GET', roomPath, null, a.token)).length;
  await js(win, `selectRoom(${room.id}); true`);
  await js(win, type('room-message-input', 'одно сообщение в комнату'));
  await js(win, `roomComposer.addFiles([new File(['test'], 'повтор.txt', { type: 'text/plain' })]); true`);
  await waitFor(win, 'Boolean(roomComposer.files[0]?.attachment)', 'файл комнаты');
  const fileId = await js(win, 'roomComposer.files[0].attachment.id');
  await js(win, `(async () => {
    const post = Api.post;
    Api.post = async (...args) => {
      const saved = await post(...args);
      if (args[0] === '${roomPath}') return {};
      return saved;
    };
    try { await roomComposer.submit(); } finally { Api.post = post; }
    return true;
  })()`);
  if ((await api('GET', roomPath, null, a.token)).length !== roomCount + 1) throw Error('Нет первой записи в комнате');
  if (!(await js(win, field('room-message-input')))) throw Error('Пустой ответ стёр текст');
  await js(win, 'location.reload()').catch(() => {});
  await waitFor(win, `e2eeReady() && Boolean(roomById(${room.id})) && !roomComposer.draftKey`, 'перезапуск с вложением');
  await js(win, `selectRoom(${room.id}); true`);
  if ((await js(win, 'roomComposer.files[0]?.attachment.id')) !== fileId) throw Error('После обрыва потеряно вложение');
  await js(win, 'roomComposer.submit().then(() => true)');
  if (await js(win, 'roomComposer.files.length')) throw Error('После подтверждения осталось вложение');
  if ((await js(win, field('room-message-input'))) !== '') throw Error('Не получен повторный ответ в комнате');
  if ((await api('GET', roomPath, null, a.token)).length !== roomCount + 1) throw Error('Повторная запись в комнате');
  console.log('✔ при потере ответа комната получает сообщение один раз');
  // No request reached the server. An attachment-only draft must still be removable after restart.
  await js(win, `roomComposer.addFiles([new File(['test'], 'отмена.txt', { type: 'text/plain' })]); true`);
  await waitFor(win, 'Boolean(roomComposer.files[0]?.attachment)', 'вложение без текста');
  await js(win, `(async () => {
    const send = roomComposer.send;
    roomComposer.send = async () => { throw Error('offline'); };
    try { await roomComposer.submit(); } finally { roomComposer.send = send; }
    return true;
  })()`);
  await js(win, 'location.reload()').catch(() => {});
  await waitFor(win, `e2eeReady() && Boolean(roomById(${room.id})) && !roomComposer.draftKey`, 'перезапуск без текста');
  await js(win, `selectRoom(${room.id}); true`);
  if ((await js(win, 'roomComposer.files[0]?.file.name')) !== 'отмена.txt') throw Error('Исчез файл без текста');
  await js(win, 'roomComposer.removeFile(roomComposer.files[0]); draftWrites.then(() => true)');
  if (await js(win, `store.getSecret(draftsStoreKey(), {}).then(data => Boolean(data['send:room:${room.id}']))`)) {
    throw Error('Удалённое вложение осталось в хранилище');
  }
  console.log('✔ вложение без текста после сбоя можно удалить без отправки');
  await api('POST', roomPath, { enc: { v: 1, epoch: 2147483647, iv: 'test', ct: 'test' } }, a.token).then(
    () => { throw Error('Принято сообщение для ещё не существующей версии ключа'); },
    err => { if (!err.message.includes('версии ключа')) throw err; }
  );
  if ((await api('GET', roomPath, null, a.token)).length !== roomCount + 1) throw Error('Нечитаемая запись попала в историю');

  // Выход: черновики одного аккаунта не видны следующему
  await js(win, `selectContact(${c.user.id}).then(() => true)`);
  if ((await js(win, field('message-input'))) !== 'для Вики') throw new Error('Черновик Вики пропал');
  await js(win, 'logout(); true');
  if ((await js(win, field('message-input'))) !== '') throw new Error('Черновик остался в поле после выхода');
  console.log('✔ после выхода поле пустое');
});
