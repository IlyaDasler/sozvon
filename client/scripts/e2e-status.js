// Сквозной тест статусов и уведомлений: два окна, одно меняет статус, другое видит; центр уведомлений.
// Запуск (сервер должен работать): npx electron scripts/e2e-status.js [адрес сервера]
const { api, befriend, register, js, waitFor, sleep, openClient, screenshot, runTest } = require('./e2e-lib');

runTest(async () => {
  const a = await register('sa', 'Аня');
  const b = await register('sb', 'Боря');
  await befriend(a, b);
  const winA = await openClient('sa', a);
  const winB = await openClient('sb', b);
  console.log('✔ оба вошли');

  // Как Боря видит Аню: точка на аватарке, подпись в списке друзей
  const seenByB = (status, sub) =>
    `(() => {
      const li = [...document.querySelectorAll('#contact-list .contact')].find((l) => l.textContent.includes('Аня'));
      return Boolean(li?.querySelector('.status.s-${status}')) && li.textContent.includes('${sub}');
    })()`;
  await waitFor(winB, seenByB('online', 'В сети'), 'Аня в сети');

  // Аня выбирает статус в меню по щелчку на своей аватарке
  const pick = async (status) => {
    await js(winA, `document.getElementById('me-status-btn').click(); true`);
    await waitFor(winA, `!document.getElementById('status-menu').classList.contains('hidden')`, 'меню статуса');
    await js(winA, `document.querySelector('#status-menu [data-status="${status}"]').click(); true`);
    await waitFor(winA, `state.me.status === '${status}' && Boolean(document.querySelector('#me-avatar .status.s-${status}'))`, `свой статус ${status}`);
  };

  await pick('dnd');
  await waitFor(winB, seenByB('dnd', 'Не беспокоить'), 'Аня «не беспокоить»');
  console.log('✔ «Не беспокоить» видно другу');

  await pick('idle');
  await waitFor(winB, seenByB('idle', 'Неактивен'), 'Аня «неактивен»');
  console.log('✔ «Неактивен» видно другу');

  await pick('invisible');
  await waitFor(winB, seenByB('offline', 'Не в сети'), 'Аня невидимая');
  await js(winB, `selectContact(${a.user.id})`);
  await waitFor(winB, `document.getElementById('call-btn').disabled`, 'звонок невидимой недоступен');
  console.log('✔ невидимый для друга «не в сети»');

  // Автоматически «неактивен»: приложение сообщает, что за компьютером давно никого нет
  await pick('online');
  await waitFor(winB, seenByB('online', 'В сети'), 'Аня снова в сети');
  await js(winA, `socket.send({ type: 'status:auto', idle: true }); true`);
  await waitFor(winB, seenByB('idle', 'Неактивен'), 'Аня сама стала неактивной');
  await js(winA, `socket.send({ type: 'status:auto', idle: false }); true`);
  await waitFor(winB, seenByB('online', 'В сети'), 'Аня вернулась');
  console.log('✔ «Неактивен» включается сам и выключается, когда человек вернулся');
  await screenshot(winB, 'status-friends');

  // Личное сообщение показывает непрочитанное на строке контакта, не дублируя его в колокольчике.
  await js(winA, `selectContact(null); saveNotifs([]); renderNotifBadge(); true`);
  await js(winB, `Api.post('/messages/${a.user.id}', { text: 'Привет, ты тут?' }).then(() => true)`);
  const dmUnread = `document.querySelector('#contact-list .contact[data-contact="${b.user.id}"] .badge')?.textContent === '1'`;
  await waitFor(winA, dmUnread, 'счётчик непрочитанных у контакта');
  await waitFor(winA, `document.getElementById('notif-badge').classList.contains('hidden')`, 'личное сообщение не дублируется в колокольчике');
  await js(winA, `document.getElementById('notif-btn').click(); true`);
  await waitFor(winA, `!([...document.querySelectorAll('.notif-item')].some((n) => n.textContent.includes('Привет, ты тут?')))`, 'личное сообщение отсутствует в центре уведомлений');
  await screenshot(winA, 'notif-panel');
  await js(winA, `document.getElementById('notif-btn').click(); selectContact(${b.user.id}); true`);
  await waitFor(winA, `state.selectedId === ${b.user.id} && !document.querySelector('#contact-list .contact[data-contact="${b.user.id}"] .badge')`, 'открытие чата сбрасывает его счётчик');
  console.log('✔ личное сообщение учитывается у контакта и не дублируется в колокольчике');

  // Прочитал в самом чате — колокольчик тоже не считает его непрочитанным
  await js(winA, 'selectContact(null)');
  await js(winB, `Api.post('/messages/${a.user.id}', { text: 'Ещё одно' }).then(() => true)`);
  await waitFor(winA, dmUnread, 'новое непрочитанное у контакта');
  await js(winA, `selectContact(${b.user.id}).then(() => true)`);
  await waitFor(winA, `!document.querySelector('#contact-list .contact[data-contact="${b.user.id}"] .badge')`, 'открыл чат — непрочитанное прочитано');
  console.log('✔ открытие чата очищает непрочитанный счётчик контакта');

  // Кнопки «Назад» и «Вперёд» в полосе окна: из чата можно уйти назад и вернуться
  await js(winA, 'selectContact(null)');
  await js(winA, `document.getElementById('nav-back').click(); true`);
  await waitFor(winA, `state.selectedId === ${b.user.id}`, '«Назад» вернул в чат');
  await waitFor(winA, `!document.getElementById('nav-forward').disabled`, '«Вперёд» доступна');
  await js(winA, `document.getElementById('nav-forward').click(); true`);
  await waitFor(winA, `state.selectedId === null && document.getElementById('nav-forward').disabled`, '«Вперёд» — снова «Друзья»');
  console.log('✔ кнопки «Назад» и «Вперёд» переходят между чатами');

  // Программный .click() проходит даже сквозь невидимую подложку. Проверяем цель под курсором.
  await js(winA, `document.getElementById('settings-btn').click(); document.querySelector('#set-nav [data-tab="look"]').click(); true`);
  const arrow = async (direction, expected) => {
    const result = await js(winA, `(() => {
      const button = document.getElementById('nav-${direction}');
      const { x, y, width, height } = button.getBoundingClientRect();
      if (button.disabled || !button.contains(document.elementFromPoint(x + width / 2, y + height / 2))) return 'blocked';
      button.click();
      return settingsOpen() ? document.querySelector('#set-nav [data-tab].active').dataset.tab : 'main';
    })()`);
    if (result !== expected) throw new Error(`nav-${direction}: ${result}, ожидалось ${expected}`);
  };
  await arrow('back', 'profile');
  await arrow('back', 'main');
  await arrow('forward', 'profile');
  await arrow('forward', 'look');
  await js(winA, `document.getElementById('settings-close').click(); true`);
  await waitFor(winA, `!settingsOpen() && document.getElementById('nav-forward').disabled`, 'выход из настроек');
  console.log('✔ стрелки доступны поверх настроек и восстанавливают вкладки');

  // Один запрос оборвался в дороге, а связь с сервером живая: чтение повторяется само, а ошибка не пугает
  // «сервер недоступен» при зелёной точке
  const net = await js(
    winA,
    `(async () => {
      const real = window.fetch;
      let fails = 1;
      window.fetch = (...args) => (fails-- > 0 ? Promise.reject(new TypeError('Failed to fetch')) : real(...args));
      const me = await Api.get('/me').then((u) => u.id, (e) => 'ошибка: ' + e.message);
      fails = 1;
      const post = await Api.post('/me/status', { status: 'online' }).then(() => 'прошёл', (e) => e.message);
      window.fetch = real;
      return { me, post, dot: document.getElementById('conn-dot').classList.contains('ok') };
    })()`
  );
  if (net.me !== a.user.id) throw new Error(`Чтение не повторилось после обрыва: ${net.me}`);
  if (!net.dot || /недоступен/.test(net.post) || !/не дош/.test(net.post)) throw new Error(`Ошибка при живой связи: «${net.post}»`);
  console.log('✔ оборвавшийся запрос: чтение повторяется само, при живой связи нет «сервер недоступен»');

  // Пропущенный звонок: Боря звонит и сбрасывает. В «не беспокоить» звонок не звенит и не всплывает
  await pick('dnd');
  await js(winA, 'selectContact(null)');
  await js(winB, `selectContact(${a.user.id}).then(() => startCall())`);
  await waitFor(winA, 'state.incoming !== null', 'входящий у Ани');
  if (await js(winA, `tone.timer !== null`)) throw new Error('В «не беспокоить» звонок звенит');
  await js(winB, 'hangup()');
  await waitFor(winA, `state.incoming === null && loadNotifs()[0]?.kind === 'missed' && loadNotifs()[0].body === 'Боря'`, 'пропущенный звонок в уведомлениях');
  console.log('✔ в «не беспокоить» звонок не звенит, пропущенный звонок — в колокольчике');

  // Настройки уведомлений сохраняются
  await js(winA, 'openSettings()');
  await js(winA, `document.getElementById('set-notify-sound').click(); true`);
  if ((await js(winA, `notifySettings().sound`)) !== false) throw new Error('Настройка звука не сохранилась');
  await js(winA, `document.getElementById('set-notify-sound').click(); closeSettings(); true`);
  console.log('✔ настройки уведомлений сохраняются');
  await pick('online');

  // Подсказка показывает свежую подпись: у кнопки она могла поменяться (например, у звонка)
  const hover = `(() => { const b = document.getElementById('settings-btn'); b.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); return true; })()`;
  await js(winA, `document.getElementById('settings-btn').title = 'Первая'; true`);
  await js(winA, hover);
  await waitFor(winA, `document.querySelector('.app-tip:not(.hidden)')?.textContent === 'Первая'`, 'подсказка');
  await js(winA, `document.getElementById('settings-btn').title = 'Вторая'; true`);
  await js(winA, hover);
  await waitFor(winA, `document.querySelector('.app-tip:not(.hidden)')?.textContent === 'Вторая'`, 'обновлённая подсказка');
  console.log('✔ подсказка показывает свежую подпись');
});
