// Сквозной тест голосовой комнаты: три окна заходят в один канал, включают камеру, показывают экран,
// меняют права ролями, переходят между каналами и банят.
// Запуск (сервер должен работать): npx electron scripts/e2e-room.js [адрес сервера]
const { ACCEPT_DIALOGS, api, befriend, register, js, waitFor, sleep, openClient, received, tilePlaying, screenshot, runTest } = require('./e2e-lib');
const { app, BrowserWindow } = require('electron');

// Видна ли кнопка целиком и не перекрыта ли чем-то
const reachable = (sel) => `(() => {
  const el = ${sel};
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return r.width > 0 && r.top >= 0 && r.bottom <= innerHeight && (hit === el || el.contains(hit));
})()`;

// Щелчок по комнате в списке слева
// Кнопка у комнаты в списке слева — не заходя в комнату
const roomTool = (win, id, kind) =>
  js(
    win,
    `state.view === roomById(${id}).hubId || openHub(roomById(${id}).hubId); [...document.querySelectorAll('#room-list .room-row')].find((r) => r.querySelector('.name').textContent === roomById(${id}).name).querySelector('.room-tool.${kind}').click(); true`
  );
const memberButton = (win, name, label) =>
  js(
    win,
    `${ACCEPT_DIALOGS} [...[...document.querySelectorAll('#rm-members .member-row')].find((r) => r.textContent.includes(${JSON.stringify(name)})).querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)}).click(); true`
  );

const openVoiceChat = (win, id) =>
  js(
    win,
    `(() => { state.view === roomById(${id}).hubId || openHub(roomById(${id}).hubId); const row = [...document.querySelectorAll('#room-list .room-row')].find((r) => r.querySelector('.name').textContent === roomById(${id}).name); row.querySelector('.room-tools button[title="Открыть чат без голоса"]').click(); return true; })()`
  );
const clickRoom = (win, id) =>
  js(
    win,
    `state.view === roomById(${id}).hubId || openHub(roomById(${id}).hubId); [...document.querySelectorAll('#room-list .room-row')].find((r) => r.querySelector('.name').textContent === roomById(${id}).name).click(); true`
  );

runTest(async () => {
  const a = await register('ra', 'Аня');
  const b = await register('rb', 'Боря');
  const c = await register('rc', 'Вика');
  await befriend(a, b);
  await befriend(a, c);

  const winA = await openClient('ra', a);
  const winB = await openClient('rb', b);
  const winC = await openClient('rc', c);
  const all = [[winA, a], [winB, b], [winC, c]];
  console.log('✔ три клиента вошли');
  if (process.env.E2E_ROOM_STARTUP_ONLY === '1') {
    console.log('✔ startup-only: stop before room navigation, camera, screen capture, and screenshots');
    app.exit(0);
    return;
  }

  // Комнаты живут в каналах: Аня собирает канал, друзья вступают (подробно — в e2e-hubs.js)
  const hub = await api('POST', '/hubs', { name: 'Клуб' }, a.token);
  for (const u of [b, c]) {
    await api('POST', `/hubs/${hub.id}/invites`, { userIds: [u.user.id] }, a.token);
    await api('POST', `/hub-invites/${hub.id}/accept`, null, u.token);
  }
  for (const [win] of all) await waitFor(win, `state.hubs.get(${hub.id})?.members.length === 3`, 'канал у всех');

  // Аня создаёт комнату через окно создания — в комнате сразу все участники канала
  await js(winA, `openHub(${hub.id}); openRoomCreate('voice')`);
  await js(winA, `
    document.getElementById('room-name').value = 'Вечерние катки';
    document.getElementById('room-create-submit').click(); true`);
  await waitFor(winA, `state.selectedRoomId && document.getElementById('room-title').textContent === 'Вечерние катки'`, 'комната открылась у Ани');
  const roomId = await js(winA, 'state.selectedRoomId');
  for (const [win, u] of [[winB, b], [winC, c]])
    await waitFor(win, `state.rooms.has(${roomId})`, `комната появилась у ${u.user.displayName}`);
  console.log('✔ комната создана, друзья её видят');

  // Чат комнаты
  await js(winB, `selectRoom(${roomId}); document.getElementById('room-message-input').value = 'Всем привет'; document.getElementById('room-message-form').requestSubmit(); true`);
  await waitFor(winA, `[...document.querySelectorAll('#room-messages .msg-text')].some((el) => el.textContent === 'Всем привет')`, 'сообщение у Ани');
  await waitFor(winC, `state.roomUnread.get(${roomId}) === 1`, 'непрочитанное у Вики');
  console.log('✔ сообщения в комнате доходят, непрочитанные считаются');

  // Щелчок по голосовой комнате открывает переписку, но не подключает к голосу
  for (const [win] of all) await openVoiceChat(win, roomId);
  for (const [win, u] of all) {
    await waitFor(
      win,
      `state.selectedRoomId === ${roomId} && !state.room && document.querySelector('#room-messages')?.textContent.includes('Всем привет')`,
      `${u.user.displayName}: переписка открыта без голоса`,
      10000
    );
  }
  console.log('✔ голосовая комната открывает переписку, не подключая к голосу');

  // Одно окно: полоса ввода во всю ширину, без плавающей пилюли и стеклянной карточки
  const material = JSON.parse(await js(winA, `(() => {
    const content = document.querySelector('.content');
    const form = document.querySelector('#room-view .composer');
    const bar = document.querySelector('#room-view .composer-bar');
    const cs = getComputedStyle(content);
    const bs = getComputedStyle(bar);
    const cr = content.getBoundingClientRect();
    const br = bar.getBoundingClientRect();
    return JSON.stringify({
      contentFilter: cs.backdropFilter,
      contentRadius: cs.borderTopLeftRadius,
      barRadius: bs.borderTopLeftRadius,
      barWidth: Math.round(br.width),
      contentWidth: Math.round(cr.width),
      barBottom: Math.round(br.bottom),
      contentBottom: Math.round(cr.bottom),
      formWidth: Math.round(form.getBoundingClientRect().width),
    });
  })()`));
  if (material.contentFilter !== 'none') throw new Error(`У чата остался backdrop-filter: ${material.contentFilter}`);
  if (material.contentRadius !== '0px') throw new Error(`Чат снова карточка внутри окна: radius ${material.contentRadius}`);
  if (!['0px', '12px'].includes(material.barRadius)) throw new Error(`Поле ввода снова плавающая пилюля: radius ${material.barRadius}`);
  const barInset = material.contentWidth - material.barWidth;
  if (barInset < 20 || barInset > 28) throw new Error(`Поле ввода не по центру контента: ${material.barWidth} из ${material.contentWidth}`);
  if (Math.abs(material.barBottom - material.contentBottom) > 12) throw new Error('Поле ввода не прижато к низу окна');
  if (Math.abs(material.formWidth - material.contentWidth) > 2) throw new Error('Форма ввода не совпадает с шириной чата');
  console.log('✔ чат — одно окно: полоса ввода во всю ширину, без карточки');

  // Явное подключение — кнопкой в комнате
  for (const [win] of all) await js(win, `document.getElementById('room-voice-join').click(); true`);
  for (const [win, u] of all) {
    await waitFor(
      win,
      `state.room?.joined && activeSession().peers.size === 2 && [...activeSession().peers.values()].every((p) => p.state === 'connected')`,
      `${u.user.displayName}: соединение с двумя участниками`,
      20000
    );
  }
  console.log('✔ кнопка «Подключиться к голосу» соединяет всех с каждым');

  // Время разговора в панели и в списке комнат — одно и то же (плюс-минус секунда на тик)
  await sleep(2200);
  const secondsOf = (text) => {
    const m = /(\d+):(\d\d)/.exec(text || '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const panel = secondsOf(await js(winA, `document.getElementById('call-status').textContent`));
  const list = secondsOf(await js(winA, `document.querySelector('#room-list .voice-timer')?.textContent`));
  if (panel === null || list === null || Math.abs(panel - list) > 1)
    throw new Error(`Таймеры расходятся: панель ${panel}, список ${list}`);
  console.log('✔ время разговора в панели и в списке комнат совпадает');

  const before = await Promise.all(all.map(([w]) => received(w)));
  await sleep(2000);
  const after = await Promise.all(all.map(([w]) => received(w)));
  for (let i = 0; i < 3; i++) {
    for (const id of Object.keys(after[i])) {
      if (!(after[i][id].audio > before[i][id].audio)) throw new Error(`${all[i][1].user.displayName} не слышит ${id}`);
    }
  }
  console.log('✔ звук идёт между всеми участниками');

  await waitFor(winC, `document.querySelectorAll('#room-list .voice-users li').length === 3`, 'участники голоса в списке комнат');
  console.log('✔ в списке комнат видно, кто в голосе');

  // Боря выключил звук (а с ним и микрофон) — у Вики видно оба значка: и в списке голоса, и на его плитке
  await js(winB, 'toggleDeafen(); true');
  const icons = (where) => `[...document.querySelectorAll('${where}')].map((el) => el.dataset.icon).sort().join()`;
  await waitFor(winC, `${icons(`#room-list [data-voice-user="${b.user.id}"] [data-icon]`)} === 'mic-off,sound-off' && ${icons(`#stage .tile[data-key="u${b.user.id}"] .tile-icons [data-icon]`)} === 'mic-off,sound-off'`, 'оба значка Бори у Вики');
  await js(winB, 'toggleDeafen(); true');
  await waitFor(winC, `!document.querySelector('#room-list [data-voice-user="${b.user.id}"] [data-icon]')`, 'значки Бори пропали');
  // Вика заглушила Аню для себя — у неё на Ане знак «заглушён для вас», у остальных его нет
  await js(winC, `toggleMuteFor(${a.user.id}); true`);
  await waitFor(winC, `Boolean(document.querySelector('#room-list [data-voice-user="${a.user.id}"] [data-icon="muted-for-me"]')) && Boolean(document.querySelector('#stage .tile[data-key="u${a.user.id}"] [data-icon="muted-for-me"]'))`, 'знак «заглушён для вас» у Вики');
  if (await js(winB, `Boolean(document.querySelector('[data-icon="muted-for-me"]'))`)) throw new Error('Знак заглушения виден не тому, кто глушил');
  await js(winC, `toggleMuteFor(${a.user.id}); true`);
  await waitFor(winC, `!document.querySelector('[data-icon="muted-for-me"]')`, 'знак пропал после включения звука');
  console.log('✔ выключены и микрофон, и звук — видны оба значка; «заглушён для вас» — свой значок');

  // Аня включает камеру — её видят оба
  await js(winA, 'toggleCamera()');
  for (const [win, u] of [[winB, b], [winC, c]])
    await waitFor(win, tilePlaying(win, `u${a.user.id}`), `видео Ани у ${u.user.displayName}`);
  console.log('✔ камеру Ани видят Боря и Вика');
  await sleep(1000);
  await screenshot(winB, 'room-camera');

  // Боря показывает экран через окно выбора: вкладки «Весь экран» и «Окно приложения»
  await js(winB, `store.set('screenTab', 'screen'); toggleScreen()`);
  await waitFor(winB, `document.querySelectorAll('#screen-sources .source.selected').length === 1`, 'выбор экрана');
  await js(winB, `document.querySelector('#screen-tabs [data-tab="window"]').click(); true`);
  await waitFor(winB, `document.querySelector('#screen-tabs [data-tab="window"]').classList.contains('active') && document.querySelectorAll('#screen-sources .source').length > 0`, 'вкладка с окнами приложений');
  await js(winB, `document.querySelector('#screen-tabs [data-tab="screen"]').click(); true`);
  await waitFor(winB, `document.querySelectorAll('#screen-sources .source.selected').length === 1 && !document.getElementById('screen-start').disabled`, 'экран снова выбран');
  console.log('✔ в окне выбора есть вкладки «Весь экран» и «Окно приложения»');
  // Режим 720p, 90 кадров/с — карточкой в окне выбора
  await js(winB, `document.querySelector('input[name="screen-mode"][value="720p90"]').click(); document.getElementById('screen-start').click(); true`);
  await waitFor(winB, `Boolean(activeSession().local.tracks.screen)`, 'демонстрация у Бори');
  await waitFor(
    winB,
    // Проверяем то, что уходит: кадр не выше 720 и кодировщику заданы 90 к/с — и для своего захвата монитора, и для Chromium
    `(async () => {
      const p = [...activeSession().peers.values()][0].link.transceiver('screen').sender.getParameters().encodings[0];
      const t = activeSession().local.tracks.screen.clone();
      const reader = new MediaStreamTrackProcessor({ track: t }).readable.getReader();
      const { value } = await reader.read();
      const height = value?.displayHeight;
      value?.close();
      reader.cancel();
      t.stop();
      return height <= 720 && p.maxFramerate === 90 && p.maxBitrate === 7000000;
    })()`,
    'настройки качества 720p90'
  );
  if ((await js(winB, `store.get('screenMode')`)) !== '720p90') throw new Error('Режим трансляции не запомнился');
  console.log('✔ демонстрация в режиме 720p, 90 кадров/с; режим запомнился');
  // Чужую трансляцию смотрят по желанию: сначала — карточка «Смотреть», без видео и без разворота
  const bScreen = `document.querySelector('.tile[data-key="u${b.user.id}:screen"]')`;
  for (const [win, u] of [[winA, a], [winC, c]]) {
    await waitFor(win, `Boolean(${bScreen}?.querySelector('.tile-watch'))`, `приглашение смотреть экран Бори у ${u.user.displayName}`, 20000);
    if (await js(win, `${bScreen}.classList.contains('focused') || ${bScreen}.classList.contains('has-video')`)) throw new Error('Чужая трансляция открылась сама');
  }
  await waitFor(winC, `[...document.querySelectorAll('#room-list .live')].length === 1`, 'значок «в эфире» в списке');
  // Кнопка «Смотреть» — аккуратная пилюля в одну строку, не закрывает подпись плитки
  const watchBox = await js(winA, `(() => { const r = ${bScreen}.querySelector('.tile-watch').getBoundingClientRect(), t = ${bScreen}.getBoundingClientRect(); return { h: r.height, part: r.width / t.width }; })()`);
  if (watchBox.h > 32 || watchBox.part > 0.5) throw new Error(`Кнопка «Смотреть» крупная: ${JSON.stringify(watchBox)}`);
  // Аня нажимает «Смотреть» — видит экран обычной плиткой, как «Ваш экран»;
  // разворот остаётся осознанным (клик по плитке / двойной щелчок). Вика не смотрит — Боря ей экран не шлёт
  await js(winA, `${bScreen}.querySelector('.tile-watch').click(); true`);
  await waitFor(winA, tilePlaying(winA, `u${b.user.id}:screen`), 'экран Бори у Ани', 20000);
  if (await js(winA, `${bScreen}.classList.contains('focused')`)) throw new Error('Экран Бори не должен разворачиваться автоматически');
  const sentTo = (id) => `[...activeSession().peers.values()].find((p) => p.id === ${id}).link.transceiver('screen').sender.track`;
  await waitFor(winB, `Boolean(${sentTo(a.user.id)}) && !${sentTo(c.user.id)}`, 'Боря шлёт экран только Ане');
  // На плитке — сколько кадров доходит, разрешение и кодек
  await waitFor(winA, `/\\d+ к\\/с/.test(${bScreen}.querySelector('.tile-stats')?.textContent || '')`, 'статистика трансляции у Ани', 15000);
  await waitFor(winB, `/\\d+ к\\/с/.test(document.querySelector('.tile[data-key="me:screen"] .tile-stats')?.textContent || '')`, 'статистика своей трансляции у Бори', 15000);
  console.log('✔ трансляцию смотрят по кнопке «Смотреть»: видна и развёрнута только у смотрящих, со статистикой');

  // Боря меняет окно и качество, не прерывая показ: кнопка экрана открывает выбор в режиме «сменить»
  await js(winB, `document.getElementById('call-screen').click(); true`);
  await waitFor(winB, `!document.getElementById('screen-picker').classList.contains('hidden') && document.getElementById('screen-start').textContent === 'Сменить' && !document.getElementById('screen-stop').classList.contains('hidden')`, 'выбор в режиме «сменить»');
  await waitFor(winB, `!document.getElementById('screen-start').disabled`, 'источник выбран');
  const oldTrack = await js(winB, 'activeSession().local.tracks.screen.id');
  await js(winB, `document.querySelector('input[name="screen-mode"][value="1080p60"]').click(); document.getElementById('screen-start').click(); true`);
  await waitFor(winB, `activeSession().local.tracks.screen && activeSession().local.tracks.screen.id !== ${JSON.stringify(oldTrack)} && ${sentTo(a.user.id)}?.id === activeSession().local.tracks.screen.id && [...activeSession().peers.values()][0].link.transceiver('screen').sender.getParameters().encodings[0].maxFramerate === 60`, 'трансляция сменилась на 1080p60');
  await waitFor(winA, tilePlaying(winA, `u${b.user.id}:screen`), 'Аня видит новую трансляцию', 20000);
  console.log('✔ окно и качество меняются на ходу — показ не прерывается, зрители видят новое');

  // Кнопка «во весь экран» видна и не перекрыта, нажатие разворачивает трансляцию
  const fullBtn = `document.querySelector('.tile[data-key="u${b.user.id}:screen"] .tile-full')`;
  if (!(await js(winA, reachable(fullBtn)))) throw new Error('Кнопка «во весь экран» перекрыта или вне экрана');
  // E2E_SKIP_FULLSCREEN=1 — пропустить (раньше «не работало» из-за списка разрешений приложения, а не Windows)
  if (process.env.E2E_SKIP_FULLSCREEN === '1') console.log('  (пропущено: трансляция во весь экран — E2E_SKIP_FULLSCREEN)');
  else {
    await winA.webContents.executeJavaScript(`${fullBtn}.click()`, true);
    // Развернули внутри приложения: кадр занимает всё окно, режим «во весь монитор» не включается
    const inApp = `(() => {
      const v = document.getElementById('fullview-video');
      const r = v.getBoundingClientRect();
      return fullView === 'u${b.user.id}:screen' && !document.getElementById('fullview').classList.contains('hidden') &&
        v.videoWidth > 0 && !v.paused && r.width === innerWidth && r.height === innerHeight && !document.fullscreenElement;
    })()`;
    await waitFor(winA, inApp, 'трансляция развёрнута в приложении');
    await sleep(600);
    if (!(await js(winA, inApp))) throw new Error('Развёрнутый просмотр сам закрылся');

    // Кнопка «Во весь экран» уводит на весь монитор, повторное нажатие возвращает в окно
    await js(winA, `document.getElementById('fullview-screen').click(); true`);
    await waitFor(winA, `document.fullscreenElement?.id === 'fullview'`, 'полноэкранный режим');
    if (!winA.isFullScreen()) throw new Error('Окно приложения не ушло в полноэкранный режим');
    await screenshot(winA, 'room-fullview');
    await js(winA, `document.getElementById('fullview-screen').click(); true`);
    await waitFor(winA, `!document.fullscreenElement && fullView !== null`, 'возврат в окно приложения');

    // Выход — кнопкой на панели
    await js(winA, `document.getElementById('fullview-exit').click(); true`);
    await waitFor(winA, `fullView === null && document.getElementById('fullview').classList.contains('hidden')`, 'выход из развёрнутого просмотра');
    console.log('✔ трансляция разворачивается в приложении и на весь монитор, закрывается кнопкой');
  }

  // Плавающее окно: в приложении это отдельное окно Windows, в браузере — карточка поверх страницы
  const pipBtn = `document.querySelector('.tile[data-key="u${b.user.id}:screen"] .tile-pip')`;
  const pipWindows = () =>
    BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.webContents.getURL().includes('pip.html'));
  if (await js(winA, `Boolean(${pipBtn})`)) {
    await js(winA, `${pipBtn}.click(); true`);
    await sleep(2000);
    // Отдельное окно Windows открывается не всегда (в стенде нет главного процесса приложения) —
    // тогда приложение обязано показать кадр внутри себя, и это тоже нужно проверить
    let win = null;
    for (let i = 0; i < 30 && !win; i++) {
      win = pipWindows()[0] || null;
      if (!win) await sleep(100);
    }
    if (win) {
      let framed = false;
      for (let i = 0; i < 50 && !framed; i++) {
        framed = await win.webContents.executeJavaScript(`document.getElementById('pip-image').src.startsWith('data:image')`);
        if (!framed) await sleep(200);
      }
      if (!framed) throw new Error('В отдельное окно не пришли кадры');
      await win.webContents.executeJavaScript(`document.getElementById('pip-close').click(); true`);
      for (let i = 0; i < 40 && pipWindows().length; i++) await sleep(100);
      if (pipWindows().length) throw new Error('Отдельное окно трансляции не закрылось');
      console.log('✔ плавающее окно трансляции — отдельное окно Windows, с кадром и закрытием');
    } else {
      await waitFor(winA, `!document.getElementById('stream-float').classList.contains('hidden') && document.getElementById('stream-float-video').videoWidth > 0`, 'плавающее окно с кадром');
      const sizes = `document.getElementById('stream-float').className`;
      const small = await js(winA, `document.getElementById('stream-float').classList.contains('size-small')`);
      await js(winA, `document.getElementById('stream-float-size').click(); true`);
      const bigger = await js(winA, `!document.getElementById('stream-float').classList.contains('size-small')`);
      if (!small || !bigger) throw new Error(`Плавающее окно не меняет размер: ${sizes}`);
      await js(winA, `document.getElementById('stream-float-close').click(); true`);
      await waitFor(winA, `document.getElementById('stream-float').classList.contains('hidden')`, 'плавающее окно закрыто');
      console.log('✔ плавающее окно показывает трансляцию и закрывается');
    }
  }

  // «Перестать смотреть» — видео пропадает, Боря перестаёт слать Ане экран
  await js(winA, `${bScreen}.querySelector('.tile-unwatch').click(); true`);
  await waitFor(winA, `!${bScreen}.classList.contains('has-video') && Boolean(${bScreen}.querySelector('.tile-watch'))`, 'Аня перестала смотреть');
  await waitFor(winB, `!${sentTo(a.user.id)}`, 'Боря больше не шлёт экран Ане');
  console.log('✔ «Перестать смотреть» выключает трансляцию у себя и экономит канал показывающему');

  // Границу между разговором и чатом тянут мышью — разговор становится ниже, и это запоминается
  const panelH = () => js(winA, `Math.round(document.getElementById('call-panel').getBoundingClientRect().height)`);
  const grip = await js(winA, `(() => { const r = document.querySelector('#call-panel > .panel-resizer.bottom').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  const tall = await panelH();
  await js(winA, `(() => {
    const h = document.querySelector('#call-panel > .panel-resizer.bottom');
    const r = h.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, pointerId: 71, clientX: x, clientY: y }));
    for (let i = 1; i <= 5; i++) window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 1, pointerId: 71, clientX: x, clientY: y - i * 30 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 71, clientX: x, clientY: y - 150 }));
    return true;
  })()`);
  await sleep(300);
  const short = await panelH();
  const share = await js(winA, `store.get('panelWidths', {}).call`);
  if (short > tall) throw new Error(`Панель разговора стала выше после перетаскивания вверх: ${tall} → ${short}`);
  if (!(share > 0.2 && share < 0.75)) throw new Error(`Доля разговора не запомнилась: ${share}`);
  // Ниже минимума панель не уходит: иначе срезаются кнопки управления
  if (short < 300) throw new Error(`Панель разговора сжалась ниже минимума: ${short}`);

  // И она действительно тянется, а не застряла на минимуме: тянем обратно вниз
  await js(winA, `(() => {
    const h = document.querySelector('#call-panel > .panel-resizer.bottom');
    const r = h.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, pointerId: 72, clientX: x, clientY: y }));
    for (let i = 1; i <= 4; i++) window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 1, pointerId: 72, clientX: x, clientY: y + i * 30 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 72, clientX: x, clientY: y + 120 }));
    return true;
  })()`);
  await sleep(300);
  const grown = await panelH();
  if (grown < short + 40) throw new Error(`Панель разговора не тянется вниз: ${short} → ${grown}`);
  await js(winA, `document.querySelector('#call-panel > .panel-resizer.bottom').dispatchEvent(new MouseEvent('dblclick')); true`);
  console.log('✔ границу между разговором и чатом тянут мышью, доля запоминается');

  // Маленькое окно: кнопки разговора видны и не перекрыты плитками (Аня снова смотрит трансляцию Бори)
  await js(winA, `${bScreen}.querySelector('.tile-watch').click(); true`);
  await waitFor(winA, tilePlaying(winA, `u${b.user.id}:screen`), 'Аня снова смотрит', 20000);
  winA.setSize(820, 540);
  await sleep(600);
  for (const id of ['call-mute', 'call-deafen', 'call-ns', 'call-cam', 'call-screen', 'hangup-btn'])
    if (!(await js(winA, reachable(`document.getElementById('${id}')`)))) throw new Error(`В маленьком окне кнопка ${id} перекрыта`);
  if (!(await js(winA, reachable(fullBtn)))) throw new Error('В маленьком окне кнопка «во весь экран» перекрыта');
  await screenshot(winA, 'room-small');
  winA.setSize(1100, 720);
  console.log('✔ в маленьком окне кнопки разговора доступны');

  await waitFor(winA, `activeSession().worstQuality()?.rtt != null`, 'качество связи');
  await sleep(1500);
  for (const [win, u] of all) await screenshot(win, `room-${u.user.displayName}`);

  // Шумоподавление переключается сразу, прямо в разговоре
  await js(winC, `setNoiseLevel(0); true`);
  await waitFor(winC, `noiseLevelOf() === 0 && !activeSession().local.micChain`, 'шумоподавление выключено');
  await js(winC, `setNoiseLevel(3); true`);
  await waitFor(winC, `noiseLevelOf() === 3 && activeSession().local.micChain != null`, 'шумоподавление включено (нейросеть)');
  console.log('✔ шумоподавление включается и выключается на ходу');

  // Права: всем без роли запрещаем говорить — Вику не слышно, у неё самой микрофон выключен
  const micOf = (id) => `activeSession().peers.get(${id}).audio.mic`;
  await js(winA, `Api.patch('/rooms/${roomId}', { defaultPerms: 1 | 4 | 8 | 16 }).then(() => true)`);
  await waitFor(winA, `${micOf(c.user.id)}.muted === true`, 'Вику не слышно у Ани');
  await waitFor(winC, `document.getElementById('call-mute').classList.contains('off') && activeSession().local.tracks.mic.enabled === false`, 'микрофон Вики выключен правами');
  // Роль «Голос» возвращает Вике право говорить
  await js(winA, `Api.post('/rooms/${roomId}/roles', { name: 'Голос', color: '#30a46c', perms: 1 | 2 | 4 | 8 }).then((r) => { state.rooms.set(r.id, r); return true; })`);
  await js(winA, `Api.put('/rooms/${roomId}/members/${c.user.id}/role', { roleId: roomById(${roomId}).roles.find((r) => r.name === 'Голос').id }).then(() => true)`);
  await waitFor(winA, `${micOf(c.user.id)}.muted === false`, 'Вику снова слышно');
  await waitFor(winC, `!document.getElementById('call-mute').classList.contains('off') && activeSession().local.tracks.mic.enabled`, 'микрофон Вики включён');
  await js(winA, `Api.patch('/rooms/${roomId}', { defaultPerms: 31 }).then(() => true)`);
  console.log('✔ права ролей: без права говорить человека не слышно, роль возвращает голос');

  // Настройки комнаты открываются шестерёнкой в списке, не заходя в комнату (открыта другая комната канала)
  await js(winA, `openHub(${hub.id}); selectRoom([...state.rooms.values()].find((r) => r.hubId === ${hub.id} && r.kind === 'text').id)`);
  await roomTool(winA, roomId, 'settings');
  await waitFor(winA, `!document.getElementById('room-manage').classList.contains('hidden') && document.getElementById('rs-room-name').textContent === roomById(${roomId}).name`, 'настройки комнаты');
  if (await js(winA, `state.selectedRoomId === ${roomId}`)) throw new Error('Шестерёнка открыла саму комнату');
  await js(winA, `document.getElementById('rm-close').click(); openHubSettings(${hub.id}, 'roles'); true`);
  await waitFor(winA, `document.querySelectorAll('#hs-body .rs-role-item').length === 3 && Boolean(document.querySelector('#rm-role-editor .switch'))`, 'роли и переключатели прав');
  // Роль «Голос»: переключатели показывают её права, назначить можно прямо отсюда
  await js(winA, `[...document.querySelectorAll('#hs-body .rs-role-item')].find((b) => b.textContent.includes('Голос')).click(); true`);
  await waitFor(winA, `document.querySelector('#rm-role-editor [data-perm="speak"]')?.checked === true && document.querySelector('#rm-role-editor [data-perm="kick"]')?.checked === false`, 'права роли «Голос»');
  await screenshot(winA, 'room-roles');
  await js(winA, `document.getElementById('hs-close').click(); openRoomManage(${roomId}, 'members'); true`);
  await waitFor(winA, `document.querySelectorAll('#rm-members .member-row').length === 3`, 'участники');
  await screenshot(winA, 'room-members');
  await js(winA, `document.getElementById('rm-close').click(); true`);

  // Приглашение — тоже из списка: друзья, кто уже в комнате, отмечены
  await roomTool(winA, roomId, 'invite');
  await waitFor(winA, `!document.getElementById('room-invite').classList.contains('hidden') && document.getElementById('ri-list').textContent.includes('Уже в комнате')`, 'окно приглашения');
  await screenshot(winA, 'room-invite');
  await js(winA, `document.getElementById('ri-close').click(); true`);
  await js(winA, `selectRoom(${roomId}); true`);
  console.log('✔ настройки и приглашение открываются кнопками у комнаты, роли с переключателями прав');

  // Второй голосовой канал: Боря открывает его переписку и подключается кнопкой
  const second = await js(
    winA,
    `Api.post('/rooms', { hubId: ${hub.id}, name: 'Второй', kind: 'voice' }).then((r) => { state.rooms.set(r.id, r); renderRooms(); return r.id; })`
  );
  await waitFor(winB, `state.rooms.has(${second})`, 'второй канал у Бори');
  await openVoiceChat(winB, second);
  await waitFor(winB, `state.selectedRoomId === ${second} && document.getElementById('room-voice-join')`, 'переписка второго канала');
  await js(winB, `document.getElementById('room-voice-join').click(); true`);
  await waitFor(winB, `state.room?.roomId === ${second} && state.room.joined`, 'Боря во втором канале');
  await waitFor(winA, `activeSession().peers.size === 1`, 'Боря ушёл из первого канала');
  await openVoiceChat(winB, roomId);
  await waitFor(winB, `state.selectedRoomId === ${roomId} && document.getElementById('room-voice-join')`, 'переписка первого канала');
  await js(winB, `document.getElementById('room-voice-join').click(); true`);
  await waitFor(winB, `state.room?.roomId === ${roomId} && activeSession().peers.size === 2`, 'Боря вернулся', 20000);
  console.log('✔ переход между голосовыми каналами: переписка отдельно, подключение кнопкой');

  // Проверка звука: «Слушать себя» выводит микрофон в наушники
  await js(winB, 'openSettings()');
  await js(winB, `document.getElementById('mic-monitor-btn').click(); true`);
  await waitFor(winB, `micMonitor !== null && document.getElementById('mic-monitor-btn').textContent === 'Перестать слушать'`, 'прослушка микрофона');
  await js(winB, 'closeSettings()');
  await waitFor(winB, 'micMonitor === null', 'прослушка выключилась вместе с настройками');
  console.log('✔ «Слушать себя» работает');

  // Кик на время: Вика остаётся в комнате, но только читает; кик снимают — права роли возвращаются
  await js(winA, `openRoomManage(${roomId}, 'members'); true`);
  await memberButton(winA, 'Вика', 'Кик');
  await waitFor(winA, `!document.getElementById('room-kick').classList.contains('hidden') && document.querySelectorAll('#kick-options input').length === 6`, 'выбор времени кика');
  await js(winA, `document.querySelector('#kick-options input[value="60"]').click(); document.getElementById('kick-form').requestSubmit(); true`);
  await waitFor(winC, `state.room === null && timeoutOf(roomById(${roomId})) > Date.now()`, 'Вику кикнули и отключили от голоса');
  await js(winC, `selectRoom(${roomId}); true`);
  await waitFor(winC, `document.getElementById('room-message-input').disabled && document.getElementById('room-message-input').placeholder.startsWith('Вас кикнули до')`, 'Вика только читает');
  await waitFor(winA, `[...document.querySelectorAll('#rm-members .member-row')].find((r) => r.textContent.includes('Вика'))?.querySelector('.tag.kicked')`, 'отметка кика в списке');
  await screenshot(winA, 'room-kick');
  await screenshot(winC, 'room-kicked');
  await memberButton(winA, 'Вика', 'Снять кик');
  await waitFor(winC, `!document.getElementById('room-message-input').disabled && can(roomById(${roomId}), PERMS.write)`, 'Вика снова пишет');
  await js(winA, `document.getElementById('rm-close').click(); true`);
  await js(winC, `openRoom(${roomId}); true`);
  await waitFor(winC, `state.room?.roomId === ${roomId} && state.room.joined`, 'Вика вернулась в голос');
  console.log('✔ кик на время: только чтение и без голоса, после снятия права роли вернулись');

  // Вика выходит — у остальных её плитка пропадает
  await js(winC, 'leaveRoomVoice()');
  for (const [win] of [[winA], [winB]])
    await waitFor(win, `activeSession().peers.size === 1 && !document.querySelector('.tile[data-key="u${c.user.id}"]')`, 'Вика вышла');
  console.log('✔ выход участника виден остальным');

  // Человеку в комнате можно позвонить: он получает входящий, звонок не срывается
  await js(winA, 'leaveRoomVoice()');
  await js(winA, `selectContact(${b.user.id}).then(() => startCall())`);
  await waitFor(winB, `!document.getElementById('incoming').classList.contains('hidden')`, 'входящий человеку в комнате');
  console.log('✔ человеку в голосовом канале можно позвонить');
  // Отклоняем, чтобы не мешать дальнейшим проверкам
  await js(winB, `document.getElementById('decline-btn').click(); true`);
  await waitFor(winA, 'state.call === null', 'звонок завершён после отказа');

  // Бан из окна управления: Боря пропадает из комнаты и из голоса
  await js(winA, `selectRoom(${roomId}); openRoomManage(${roomId}, 'members'); true`);
  await memberButton(winA, 'Боря', 'Бан');
  await waitFor(winB, `!state.rooms.has(${roomId}) && state.room === null`, 'Боря забанен и отключён');
  await waitFor(winA, `roomById(${roomId}).bans.length === 1 && document.getElementById('rm-ban-count').textContent === '1'`, 'бан в списке');
  console.log('✔ бан убирает человека из комнаты и из голоса');
});
