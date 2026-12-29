// Треды в канале: счётчик ответов, панель, ответ из панели
const { api, register, js, sleep, openClient, showE2EWindow, runTest, befriend, waitFor, screenshot } = require('./e2e-lib');

async function checkThreadSpacing(win) {
  for (const text of ['Да', 'Сейчас', 'Готово', 'Проверяй']) {
    await js(win, `$('thread-input').value = '${text}'; $('thread-input').dispatchEvent(new Event('input', { bubbles:true })); $('thread-form').requestSubmit(); true`);
    await waitFor(win, `document.querySelector('#thread-list > .msg:last-child .msg-text')?.textContent.trim() === '${text}'`, 'короткий ответ');
  }
  await sleep(350);
  const [width, height] = win.getContentSize();
  const zoom = win.webContents.getZoomFactor();
  try {
    // At <=1040px the panel fills the available chat even before expansion.
    // Exercise that layout explicitly and restore the original client size.
    win.setContentSize(1000, height);
    await waitFor(win, 'innerWidth <= 1040', 'компактная ширина чата');
    await checkThreadLayout(win);
    win.setContentSize(Math.max(1140, width), height);
    await sleep(280);
    const actual = await js(win, 'innerWidth');
    if (actual <= 1040) win.webContents.setZoomFactor(zoom * actual / 1140);
    await waitFor(win, 'innerWidth > 1040', 'широкий чат');
    await checkThreadLayout(win);
  } finally {
    win.webContents.setZoomFactor(zoom);
    win.setContentSize(width, height);
  }
}

async function settleThread(win) {
  // Hidden Electron windows may not advance transitions until a frame is requested.
  for (let i=0; i<30; i++) {
    await win.webContents.capturePage(undefined, { stayHidden: true });
    if (await js(win, `!$('thread-panel').getAnimations({subtree:true}).some(a =>
      a.playState === 'running' && Number.isFinite(a.effect?.getTiming().iterations))`)) return;
    await sleep(80);
  }
  throw Error('Анимация обсуждения не завершилась');
}

async function checkThreadLayout(win) {
  let narrow;
  for (const mode of ['narrow', 'full']) {
    const measure = `(() => {
      // The last eight replies contain four from Boris and four from Anna.
      // Select by order: filtering by .cont would hide a broken author boundary.
      const list = document.getElementById('thread-list');
      const rows = [...list.querySelectorAll(':scope > .msg')].slice(-8);
      const panel = document.getElementById('thread-panel');
      const bounds = panel.getBoundingClientRect();
      return { width: list.clientWidth, top: bounds.top, bottom: bounds.bottom,
        compact: matchMedia('(max-width:1040px)').matches, full: panel.classList.contains('thread-full'),
        rows: rows.map(row => {
        const bounds = row.getBoundingClientRect();
        const text = row.querySelector('.msg-text').getBoundingClientRect();
        const tools = row.querySelector('.msg-tools');
        return { top: bounds.top, height: bounds.height, text: text.height, left: text.left,
          cont: row.classList.contains('cont'), time: !!row.querySelector('.msg-head time')?.offsetWidth,
          actions: tools?.children.length, opacity: getComputedStyle(tools).opacity };
      }) };
    })()`;
    await settleThread(win);
    const before = await js(win, measure);
    const at = await js(win, `(() => {
      const box = document.querySelector('#thread-list > .msg.cont:last-child').getBoundingClientRect();
      return {x:box.left + 50, y:box.top + box.height / 2};
    })()`);
    const scale = win.webContents.getZoomFactor();
    win.webContents.sendInputEvent({type:'mouseMove', x:Math.round(at.x * scale), y:Math.round(at.y * scale)});
    await settleThread(win);
    await screenshot(win, 'thread-' + mode);
    const after = await js(win, measure);
    if (mode === 'narrow') narrow = after;
    if (!narrow.width || after.full !== (mode === 'full') || after.compact !== narrow.compact ||
        (after.full && (after.compact
          ? Math.abs(after.width - narrow.width) > 1 || after.top >= narrow.top - 1 || Math.abs(after.bottom - narrow.bottom) > 1
          : after.width <= narrow.width)) ||
        before.rows.length !== 8 || after.rows.length !== 8 || after.rows.some((r, i, rows) => {
          const gap = i ? r.top - rows[i-1].top - rows[i-1].height : 0;
          if (!r.text || Math.abs(r.height - before.rows[i].height) > 1 ||
              Math.abs(r.left - rows[4].left) > 1 || gap < -1) return true;
          if (i === 4) return r.cont || !r.time || gap < 4 || gap > 12;
          return !r.cont || r.height > r.text + 6 || gap > 1;
        }) || !after.rows[7].actions || Number(after.rows[7].opacity) < 0.9) {
      throw new Error(mode + ' отступы обсуждения ' + JSON.stringify({before,after}));
    }
    const last = after.rows[7];
    console.log(mode, 'ширина списка', after.width, 'верх панели', after.top, 'высота реплики', last.height, 'действий', last.actions, 'видимость', last.opacity);
    await js(win, "$('thread-expand').click();true");
    await sleep(280);
  }
}

runTest(async () => {
  const a = await register('th' + Math.random().toString(36).slice(2, 5), 'Аня');
  const b = await register('tb' + Math.random().toString(36).slice(2, 5), 'Боря');
  const c = await register('tc' + Math.random().toString(36).slice(2, 5), 'Вика');
  await befriend(a, b);
  await befriend(a, c);
  const hub = await api('POST', '/hubs', { name: 'Эридан' }, a.token);
  await api('POST', `/hubs/${hub.id}/members`, { userId: b.user.id }, a.token).catch(() => {});
  await api('POST', `/hubs/${hub.id}/members`, { userId: c.user.id }, a.token).catch(() => {});

  const win = await openClient('tha', a);
  await sleep(1400);
  showE2EWindow(win);
  // Комната создана через API до старта клиента — обновляем состояние и открываем её
  await js(win, `(async () => { openHub(${hub.id}); await refreshRooms(); await new Promise((r) => setTimeout(r, 300)); return true; })()`);
  await sleep(500);
  const room = await api('POST', '/rooms', { hubId: hub.id, name: 'Флудильня', kind: 'text', memberIds: [b.user.id] }, a.token);
  await js(win, `(() => {
    state.rooms.set(${room.id}, ${JSON.stringify(room)});
    openHub(${hub.id});
    openRoom(${room.id});
    return true;
  })()`);
  await sleep(900);
  const opened = await js(win, `String(state.selectedRoomId)`);
  if (String(opened) !== String(room.id)) throw new Error(`Комната не открылась: selectedRoomId=${opened}, ждали ${room.id}`);

  // Корневое сообщение
  await js(win, `(() => {
    const area = document.getElementById('room-message-input');
    area.value = 'Корневое сообщение для треда';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('room-message-form').requestSubmit();
    return true;
  })()`);
  await sleep(1200);

  const rootId = await js(win, `JSON.stringify([...state.roomHistory.get(${room.id})].map((m) => m.id))`);
  const ids = JSON.parse(rootId);
  if (!ids.length) throw new Error('Корневое сообщение не отправилось');
  const root = ids[ids.length - 1];

  const winC = await openClient('thc' + Math.random().toString(36).slice(2, 5), c);
  await sleep(900);
  showE2EWindow(winC);
  const notificationsOf = async (w) => JSON.parse(await js(w, `JSON.stringify((typeof loadNotifs === 'function' ? loadNotifs() : []).map((n) => n.title))`));

  // Ответ в тред от второго участника (через API — как будто с другого устройства)
  const reply = await api('POST', `/rooms/${room.id}/messages`, {
    text: 'Ответ в треде',
    threadRootId: root,
    attachmentIds: [],
    replyToId: null,
  }, b.token).catch(async () => {
    // E2EE: пробуем без шифрования — сервер примет обычный текст в тестах
    return api('POST', `/rooms/${room.id}/messages`, { text: 'Ответ в треде', threadRootId: root }, b.token);
  });
  if (!reply || reply.threadRoot !== root) throw new Error('Ответ не привязался к треду');

  await waitFor(win, `bellNotifs().some(item => item.open?.thread === ${root})`, 'ответ в колокольчике участника обсуждения');
  const aTitles = await notificationsOf(win);
  const cTitles = await notificationsOf(winC);
  if (!aTitles.some((t) => t.includes('ответил в обсуждении'))) throw new Error(`Участник треда не получил уведомление: ${JSON.stringify(aTitles)}`);
  if (cTitles.some((t) => t.includes('обсуждении'))) throw new Error(`Посторонний участник канала получил уведомление треда: ${JSON.stringify(cTitles)}`);

  // Клик по уведомлению открывает не только комнату, но и сам тред
  await js(win, `(() => {
    const index = bellNotifs().findIndex((x) => x.open?.thread === ${root});
    $('notif-btn').click();
    $('notif-list').children[index].click();
    return true;
  })()`);
  await waitFor(win, `!document.getElementById('thread-panel').classList.contains('hidden') && Boolean(document.querySelector('#thread-list .thread-root'))`, 'тред открылся из уведомления');
  console.log('✔ уведомление треда открывает комнату и сам тред');
  await js(win, "$('thread-gif').click();$('thread-emoji').click();document.querySelector('.media-tab[data-type=sticker]').click();true");
  await waitFor(win,"!!document.querySelector('.media-picker[data-type=sticker]:not(.hidden) .media-pack[data-quick=star]')",'стикеры в обсуждении',3000);
  await js(win,"document.body.click();true");

  const pathReaction = '/rooms/'+room.id+'/messages/'+reply.id+'/reactions';
  await api('POST',pathReaction,{emoji:'👍'},b.token);
  await waitFor(win,"!!document.querySelector('#thread-list .reaction-chip:not(.mine)')",'реакция на ответ в открытом треде',5000);
  await js(win,"document.querySelector('#thread-list .reaction-chip').click();true");
  await waitFor(win,"document.querySelector('#thread-list .reaction-chip.mine')?.textContent.includes('2')",'своя реакция в треде',5000);

  // Упоминание в треде доставляется тому, кого тегнули, даже если он не писал в треде
  await api('POST', `/rooms/${room.id}/messages`, {
    text: 'Ответ с упоминанием',
    threadRootId: root,
    mentionIds: [c.user.id],
    attachmentIds: [],
    replyToId: null,
  }, b.token).catch(() => api('POST', `/rooms/${room.id}/messages`, { text: 'Ответ с упоминанием', threadRootId: root, mentionIds: [c.user.id] }, b.token));
  await sleep(500);
  const cMentions = await notificationsOf(winC);
  if (!cMentions.some((t) => t.includes('упоминает вас'))) throw new Error(`Упомянутый участник не получил уведомление: ${JSON.stringify(cMentions)}`);

  // Счётчик в основной ленте обновляется в реальном времени: 5 ответов — «5», не «4»
  for (let i = 2; i <= 5; i++) {
    await api('POST', `/rooms/${room.id}/messages`, {
      text: `Ответ в треде ${i}`,
      threadRootId: root,
      attachmentIds: [],
      replyToId: null,
    }, b.token).catch(() => api('POST', `/rooms/${room.id}/messages`, { text: `Ответ в треде ${i}`, threadRootId: root }, b.token));
  }
  await sleep(1200);
  const liveCounter = await js(win, `(() => {
    const link = [...document.querySelectorAll('#room-messages .msg-thread-link')].find((el) => el.textContent.includes('Обсуждение'));
    return link ? link.textContent.replace(/\\s+/g, ' ').trim() : '';
  })()`);
  if (!liveCounter.includes('6')) throw new Error(`Счётчик треда в реальном времени: «${liveCounter}» вместо «Обсуждение · 6»`);

  // Панель треда
  await js(win, `openThread({ id: ${root}, threadRoot: ${root} }, { kind: 'room', roomId: ${room.id} }); true`);
  await sleep(900);
  const statePanel = await js(win, `JSON.stringify({
    visible: !document.getElementById('thread-panel').classList.contains('hidden'),
    rows: document.querySelectorAll('#thread-list .msg').length,
    rootMarked: Boolean(document.querySelector('#thread-list .thread-root')),
  })`);
  const panel = JSON.parse(statePanel);
  // Панель треда не должна вылезать за пределы чата и налезать на панель участников
  const bounds = await js(win, `(() => {
    const tp = document.getElementById('thread-panel').getBoundingClientRect();
    const chat = document.getElementById('room-view').getBoundingClientRect();
    const members = document.getElementById('members-panel');
    const mr = members && members.getClientRects().length ? members.getBoundingClientRect() : null;
    return JSON.stringify({
      inChat: tp.left >= chat.left - 1 && tp.right <= chat.right + 1 && tp.top >= chat.top - 1,
      overMembers: mr ? (tp.right > mr.left + 1) : false,
    });
  })()`);
  const geo = JSON.parse(bounds);
  if (!geo.inChat) throw new Error('Панель треда вылезает за пределы чата');
  if (geo.overMembers) throw new Error('Панель треда налезает на панель участников');
  if (!panel.visible) throw new Error('Панель треда не открылась');
  if (panel.rows < 2) throw new Error(`В треде ожидали корень и ответ, а строк ${panel.rows}`);
  if (!panel.rootMarked) throw new Error('Корневое сообщение не отмечено в треде');
  await checkThreadSpacing(win);

  // Lose the first reply's acknowledgement after the server has committed it.
  const threadPath = `/rooms/${room.id}/messages/${root}/thread`;
  const countBefore = (await api('GET', threadPath, null, a.token)).length;
  await js(win, `(() => {
    const post = Api.post;
    Api.post = async (...args) => {
      const saved = await post(...args);
      if (args[0] === '/rooms/${room.id}/messages' && args[1].threadRootId === ${root}) {
        Api.post = post;
        window.lostReply = saved.id;
        throw Object.assign(Error('lost reply'), { network: true });
      }
      return saved;
    };
    const area = document.getElementById('thread-input');
    replyInThread(state.roomHistory.get(${room.id}).find(m => m.id === ${root}));
    area.value = 'Третий ответ из панели';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('thread-form').requestSubmit();
    return true;
  })()`);
  await waitFor(win, 'Boolean(window.lostReply)', 'сохранение ответа треда');
  await js(win, 'location.reload()').catch(() => {});
  await waitFor(win, `e2eeReady() && state.rooms.has(${room.id}) && !isThreadOpen()`, 'перезапуск после обрыва в треде');
  await js(win, `openHub(${hub.id}); openRoom(${room.id}); true`);
  await waitFor(win, `state.roomHistory.get(${room.id})?.some(m => m.id === ${root} && m.plain)`, 'расшифровка корня');
  const reopen = `openThread({ id: ${root} }, { roomId: ${room.id} }).then(() => true)`;
  await js(win, reopen);
  if (!await js(win, "document.getElementById('thread-input').value === 'Третий ответ из панели'")) {
    throw Error('Потерян черновик ответа после перезапуска');
  }
  await js(win, `document.getElementById('thread-form').requestSubmit(); true`);
  await waitFor(win, "document.getElementById('thread-input').value === ''", 'повтор ответа треда');
  const replies = await api('GET', threadPath, null, a.token);
  if (replies.length !== countBefore + 1) throw Error('Тред содержит повторный ответ');
  await js(win, 'closeThread(); true');
  await js(win, reopen);
  if (await js(win, "document.getElementById('thread-input').value")) throw Error('Отправленный черновик вернулся');
  const after = await js(win, `JSON.stringify({ rows: document.querySelectorAll('#thread-list .msg').length })`);
  const rowsAfter = JSON.parse(after).rows;
  if (rowsAfter < 3) throw new Error(`Ответ из панели не добавился: строк ${rowsAfter}`);

  console.log('✔ тред: корень, ответ, панель и ответ из панели работают');

  // Проверка большой ветки в настоящей комнате с тестовыми ответами.
  await js(win, 'closeThread(); true');
  for (let i = 1; i <= 300; i++) {
    await api('POST', `/rooms/${room.id}/messages`, { text: 'Обсуждение ' + i, threadRootId: root }, i % 2 ? a.token : b.token);
  }
  await js(win, reopen);
  await waitFor(win, `document.querySelectorAll('#thread-list .msg').length === ${replies.length + 300}
    && document.querySelector('#thread-list .msg:last-child')?.textContent.includes('Обсуждение 300')`, 'все ответы длинного треда');
  await js(win, "$('thread-origin').click(); true");
  await waitFor(win, `document.querySelector('#room-messages [data-msg-id="${root}"]')?.classList.contains('msg-flash')`, 'переход к началу длинного треда');
  console.log('✔ 300 дополнительных ответов и возврат к исходному сообщению');

  // A locked source message must not be readable indirectly through its discussion.
  await js(win, `(() => {
    const root = state.roomHistory.get(${room.id})?.find((message) => Number(message.id) === Number(${root}));
    if (!root) throw new Error('Не найден корень обсуждения для проверки ключа');
    delete root.plain;
    root.enc = { v: 4 };
    const get = Api.get.bind(Api);
    Api.get = async (url, ...args) => {
      if (url === '/rooms/${room.id}/messages/${root}/thread') {
        return [
          { ...root, plain: undefined, locked: 'no-key' },
          { id: 987654321, roomId: ${room.id}, fromId: ${b.user.id}, enc: { v: 4 } },
        ];
      }
      return get(url, ...args);
    };
    window.threadDecryptCalls = [];
    decryptMessages = async (messages) => {
      window.threadDecryptCalls.push(...messages.map((message) => message.id));
      for (const message of messages) {
        if (Number(message.id) !== Number(${root})) message.plain = { text: 'Текст ответа не должен раскрываться' };
        else message.locked = 'no-key';
      }
    };
    openThread({ id: ${root}, threadRoot: ${root} }, { roomId: ${room.id} });
    return true;
  })()`);
  await waitFor(win, `document.querySelector('#thread-list .thread-empty')?.textContent.includes('нет ключа исходного сообщения')`, 'заблокированный исходный пост обсуждения');
  const lockedThreadState = JSON.parse(await js(win, `JSON.stringify({
    rows: document.querySelectorAll('#thread-list .msg').length,
    decryptCalls: window.threadDecryptCalls,
    inputDisabled: document.getElementById('thread-input').disabled,
    sendDisabled: document.getElementById('thread-send').disabled,
  })`));
  if (lockedThreadState.rows !== 0 || lockedThreadState.decryptCalls.length !== 1 ||
      Number(lockedThreadState.decryptCalls[0]) !== Number(root) ||
      !lockedThreadState.inputDisabled || !lockedThreadState.sendDisabled) {
    throw new Error(`Обсуждение раскрыло недоступный корень или ответы: ${JSON.stringify(lockedThreadState)}`);
  }
  console.log('✔ обсуждение не раскрывает ответы без ключа исходного сообщения');
});
