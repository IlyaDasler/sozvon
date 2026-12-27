// Сквозной тест чата: разметка, ссылки, смайлики, файлы и картинки, предпросмотр ссылок.
// Запуск: локальный E2E API должен работать; карточка превью использует детерминированный IPC fixture.
const { api, befriend, register, js, waitFor, sleep, openClient, screenshot, runTest } = require('./e2e-lib');

const check = (condition, message) => { if (!condition) throw new Error(message); };

// Последнее сообщение в открытом чате
const lastMsg = `[...document.querySelectorAll('#messages .msg-text')].at(-1)`;

runTest(async () => {
  const a = await register('ca', 'Аня');
  const b = await register('cb', 'Боря');
  await befriend(a, b);
  const winA = await openClient('ca', a);
  const winB = await openClient('cb', b);
  await js(winA, `selectContact(${b.user.id})`);
  await js(winB, `selectContact(${a.user.id})`);
  console.log('✔ оба вошли и открыли чат');
  // Пустой чат — Совон с подсказкой, а не голый текст
  await waitFor(winA, `document.querySelector('#messages .mascot .studio-owl')?.naturalWidth > 0 && document.querySelector('#messages .mascot-title').textContent === 'Здесь пока тихо'`, 'Совон в пустом чате');
  check(await js(winA, `(() => {
    const owl = document.querySelector('#messages .sovon');
    if (!owl?.querySelector('.sovon-wing') || owl.querySelectorAll('.sovon-upper').length !== 2) return false;
    renderMessages();
    return owl.isConnected && document.querySelector('#messages .sovon') === owl;
  })()`), 'Повторный показ пустого чата прервал приветствие Совона');
  await screenshot(winA, 'chat-empty-sovon');
  console.log('✔ в пустом чате — Совон');

  // Разметка: жирный, курсив, код, ссылка, спойлер, цитата и список
  const send = (win, text) =>
    js(win, `document.getElementById('message-input').value = ${JSON.stringify(text)}; document.getElementById('message-form').requestSubmit(); true`);
  await send(winA, '**жирный** *курсив* `код` ||секрет|| и https://ya.ru/search?q=1.\n> цитата\n- раз\n- два');
  await waitFor(
    winB,
    `(() => {
      const m = ${lastMsg};
      const a = m?.querySelector('a');
      return m && m.querySelector('strong')?.textContent === 'жирный' && m.querySelector('em')?.textContent === 'курсив' &&
        m.querySelector('code')?.textContent === 'код' && m.querySelector('.spoiler')?.textContent === 'секрет' &&
        a?.href === 'https://ya.ru/search?q=1' && a.target === '_blank' &&
        m.querySelector('blockquote')?.textContent === 'цитата' && m.querySelectorAll('li').length === 2;
    })()`,
    'разметка у Бори'
  );
  console.log('✔ разметка и ссылки показываются у собеседника');

  // Попытка вставить разметку страницы остаётся текстом
  await send(winA, '<img src=x onerror="window.hacked=1"> [клик](javascript:alert(1))');
  await waitFor(winB, `${lastMsg}?.textContent.includes('<img src=x')`, 'текст с тегами');
  if (await js(winB, `Boolean(window.hacked) || Boolean(${lastMsg}.querySelector('img, a'))`)) throw new Error('Разметка страницы из сообщения сработала');
  console.log('✔ теги и опасные ссылки из сообщения остаются текстом');

  await screenshot(winB, 'chat-markdown');

  // Смайлик из панели: попадает в поле, сообщение из одного смайлика — крупно
  await js(winA, `document.querySelector('#message-form .composer-btn.emoji').click(); true`);
  await waitFor(winA, `!document.querySelector('.emoji-popover').classList.contains('hidden')`, 'панель смайликов');
  await js(winA, `document.querySelector('.emoji-tab[data-group="Смайлы"]').click(); [...document.querySelectorAll('.emoji-popover .emoji')].find((b) => b.textContent === '😂').click(); true`);
  if ((await js(winA, `document.getElementById('message-input').value`)) !== '😂') throw new Error('Смайлик не вставился');
  await js(winA, `document.getElementById('message-form').requestSubmit(); true`);
  await waitFor(winB, `${lastMsg}?.classList.contains('emoji-only') && ${lastMsg}.textContent === '😂'`, 'крупный смайлик у Бори');
  console.log('✔ смайлики из панели, сообщение из смайлика — крупно');

  // Картинка и файл: загрузка с ходом, отправка вместе с текстом, у собеседника — картинка и карточка файла
  await js(
    winA,
    `(async () => {
      const c = document.createElement('canvas'); c.width = 320; c.height = 200;
      const g = c.getContext('2d'); g.fillStyle = '#5865f2'; g.fillRect(0, 0, 320, 200);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      dmComposer.addFiles([new File([blob], 'картинка.png', { type: 'image/png' }), new File(['привет из файла'], 'заметки.txt', { type: 'text/plain' })]);
      return true;
    })()`
  );
  await waitFor(winA, `dmComposer.files.length === 2 && dmComposer.files.every((f) => f.attachment)`, 'загрузка файлов');
  await screenshot(winA, 'chat-files-pending');
  await send(winA, 'Смотри, что нашёл');
  await waitFor(
    winB,
    `(() => {
      const m = [...document.querySelectorAll('#messages .msg-content')].at(-1);
      const img = m?.querySelector('.msg-images img');
      return img?.complete && img.naturalWidth === 320 && m.querySelector('.file-card')?.textContent.includes('заметки.txt') &&
        m.querySelector('.msg-text')?.textContent === 'Смотри, что нашёл';
    })()`,
    'картинка и файл у Бори'
  );
  if (await js(winA, `dmComposer.files.length !== 0`)) throw new Error('Вложения не убрались из поля после отправки');
  const fileText = await js(winB, `fetch([...document.querySelectorAll('#messages .file-card a')].at(-1).href).then((r) => r.text())`);
  if (fileText !== 'привет из файла') throw new Error('Файл скачивается не тот');
  await js(winB, `[...document.querySelectorAll('#messages .msg-images img')].at(-1).click(); true`);
  await waitFor(winB, `!document.getElementById('image-viewer').classList.contains('hidden')`, 'картинка крупно');
  await screenshot(winB, 'chat-files');
  await js(winB, `document.getElementById('image-viewer').click(); true`);
  console.log('✔ картинки и файлы отправляются, картинка открывается крупно, файл скачивается');

  // Превью ссылки: появляется в поле ввода, уходит с сообщением; крестик убирает его — уходит только ссылка
  const page = 'https://preview.e2e.invalid/page';
  const typeText = (text) =>
    js(winA, `(() => { const a = document.getElementById('message-input'); a.value = ${JSON.stringify(text)}; a.dispatchEvent(new Event('input')); return true; })()`);
  await typeText(`глянь ${page}`);
  await waitFor(winA, `document.querySelector('#message-form .composer-preview .link-card-title')?.textContent === 'Тестовая страница'`, 'превью в поле ввода');
  await screenshot(winA, 'chat-preview-composer');
  await js(winA, `document.getElementById('message-form').requestSubmit(); true`);
  await waitFor(winB, `[...document.querySelectorAll('#messages .msg-content')].at(-1)?.querySelector('.link-card-desc')?.textContent === 'Описание для превью'`, 'превью у Бори');
  await typeText(`ещё раз ${page}`);
  await waitFor(winA, `Boolean(document.querySelector('#message-form .composer-preview .link-card'))`, 'превью снова');
  await js(winA, `document.querySelector('#message-form .composer-preview .file-remove').click(); true`);
  await waitFor(winA, `document.querySelector('#message-form .composer-preview').classList.contains('hidden')`, 'превью убрано');
  await js(winA, `document.getElementById('message-form').requestSubmit(); true`);
  await waitFor(winB, `[...document.querySelectorAll('#messages .msg-content')].at(-1)?.textContent.startsWith('ещё раз')`, 'сообщение без превью');
  // Убранное превью не отправляется: полной карточки быть не должно. Короткая карточка
  // со ссылкой при этом остаётся — так показываются сайты без полного превью
  if (await js(winB, `Boolean([...document.querySelectorAll('#messages .msg-content')].at(-1).querySelector('.link-card:not(.bare-card)'))`))
    throw new Error('Превью ушло, хотя его убрали');
  console.log('✔ превью ссылки показывается и отправляется, крестик убирает его');

  // Профиль: Аня пишет «О себе» и выбирает баннер в настройках, Боря видит это в карточке по щелчку на аватарку
  await js(winA, `openSettings()`);
  await js(
    winA,
    `(() => {
      document.getElementById('set-bio').value = 'Играю в **CS2** по вечерам';
      document.querySelectorAll('#banner-picker .color')[3].click();
      document.getElementById('settings-form').requestSubmit();
      return true;
    })()`
  );
  await waitFor(winA, `state.me.bio === 'Играю в **CS2** по вечерам' && Boolean(state.me.bannerColor)`, 'профиль сохранён');
  await waitFor(winB, `state.contacts.get(${a.user.id})?.bio === 'Играю в **CS2** по вечерам'`, 'профиль Ани дошёл до Бори без перезахода');
  await waitFor(winB, `document.documentElement.dataset.theme === 'studio'`, 'оформление Созвона');
  await sleep(350);
  const mainBefore = await js(winB, `document.querySelector('.main').getBoundingClientRect().height`);
  await js(winB, `[...document.querySelectorAll('#messages .msg:not(.cont) .avatar[data-profile]')].at(-1).click(); true`);
  await waitFor(
    winB,
    `(() => {
      const card = document.getElementById('profile-card');
      return !card.classList.contains('hidden') && card.querySelector('.pc-name')?.textContent === 'Аня' &&
        card.querySelector('.pc-bio strong')?.textContent === 'CS2' && Boolean(card.querySelector('.pc-banner').style.getPropertyValue('--banner')) &&
        [...card.querySelectorAll('.pc-actions .btn')].map((b) => b.textContent).join() === 'Написать,Позвонить,Пожаловаться';
    })()`,
    'карточка Ани у Бори'
  );
  await js(winB, `(() => { const n = document.querySelector('.pc-note'); n.value = 'знакомы с универа'; n.dispatchEvent(new Event('input')); return true; })()`);
  // Карточка — fixed-слой: не сжимает каркас окна и не вылезает за края
  await waitFor(winB, `!document.getElementById('profile-card').getAnimations().length`, 'завершение появления карточки');
  const cardLayout = await js(winB, `(() => {
    const card = document.getElementById('profile-card');
    const r = card.getBoundingClientRect();
    return {
      bounds: [r.left, r.top, r.right, r.bottom, innerWidth, innerHeight],
      position: getComputedStyle(card).position,
      main: document.querySelector('.main').getBoundingClientRect().height,
      inside: r.left >= 8 && r.top >= 8 && r.right <= innerWidth - 8 && r.bottom <= innerHeight - 8,
      opacity: getComputedStyle(card).opacity
    };
  })()`);
  check(cardLayout.position === 'fixed', 'карточка выпала из fixed-слоя: ' + cardLayout.position);
  check(Math.abs(cardLayout.main - mainBefore) < 1, `карточка сжала каркас: ${mainBefore} → ${cardLayout.main}`);
  check(cardLayout.inside, 'карточка вышла за края окна ' + cardLayout.bounds);
  check(cardLayout.opacity === '1', 'карточка осталась прозрачной');
  await screenshot(winB, 'profile-card');
  await js(winB, `document.body.click(); true`);
  await waitFor(winB, `document.getElementById('profile-card').classList.contains('hidden')`, 'карточка закрылась');
  await js(winB, `document.getElementById('me-info').click(); true`);
  await waitFor(winB, `document.querySelector('#profile-card .pc-edit') && document.querySelector('#profile-card .pc-name').textContent === 'Боря'`, 'своя карточка');
  await js(winB, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); document.getElementById('peer-avatar').click(); true`);
  await waitFor(winB, `document.querySelector('#profile-card .pc-note')?.value === 'знакомы с универа'`, 'заметка сохранилась');
  console.log('✔ карточка профиля: «О себе» с разметкой, баннер, заметка, своя карточка');

  // Удаление: корзина есть только у своих сообщений; с Shift — без вопроса, у собеседника пропадает сразу
  await js(winB, `closeProfileCard(); selectContact(${a.user.id})`);
  await send(winA, 'это сообщение я удалю');
  await waitFor(winB, `${lastMsg}?.textContent === 'это сообщение я удалю'`, 'сообщение дошло');
  if (await js(winB, `Boolean([...document.querySelectorAll('#messages .msg')].at(-1).querySelector('.msg-tool.danger'))`))
    throw new Error('У чужого сообщения есть корзина');
  // Без Shift — вопрос окном приложения (не системным): Esc отменяет, «Удалить» удаляет
  const trash = `[...document.querySelectorAll('#messages .msg')].at(-1).querySelector('.msg-tool.danger')`;
  await js(winA, `${trash}.click(); true`);
  await waitFor(winA, `!document.getElementById('dialog').classList.contains('hidden') && document.getElementById('dialog-title').textContent === 'Удалить сообщение?'`, 'вопрос об удалении');
  await js(winA, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`);
  await waitFor(winA, `document.getElementById('dialog').classList.contains('hidden')`, 'Esc закрыл вопрос');
  await sleep(300);
  if ((await js(winA, `${lastMsg}?.textContent`)) !== 'это сообщение я удалю') throw new Error('Отмена удалила сообщение');
  await js(winA, `${trash}.click(); true`);
  await waitFor(winA, `!document.getElementById('dialog').classList.contains('hidden')`, 'вопрос снова');
  await js(winA, `document.getElementById('dialog-ok').click(); true`);
  await waitFor(winB, `${lastMsg}?.textContent !== 'это сообщение я удалю' && !state.history.get(${a.user.id}).some((m) => messageView(m).text === 'это сообщение я удалю')`, 'сообщение пропало у Бори');
  await waitFor(winA, `!state.history.get(${b.user.id}).some((m) => messageView(m).text === 'это сообщение я удалю')`, 'сообщение пропало у Ани');
  console.log('✔ своё сообщение удаляется, у собеседника пропадает сразу');

  // Открытый чат внизу: новое сообщение сразу видно, даже если выше догружаются картинки, — лента сама не уезжает
  // и плашка «старые сообщения» не появляется ни у получателя, ни у отправителя
  const atBottom = `(() => { const m = document.getElementById('messages'); return m.scrollHeight - m.scrollTop - m.clientHeight < 5; })()`;
  const jumpHidden = `document.querySelector('#messages + .jump-bar').classList.contains('hidden')`;
  for (let i = 0; i < 15; i++) { await send(winA, `разгон ${i}`); await sleep(550); }
  await waitFor(winB, `${lastMsg}?.textContent === 'разгон 14'`, 'длинная переписка у Бори');
  await js(
    winA,
    `(async () => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 900;
      c.getContext('2d').fillRect(0, 0, 400, 900);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      dmComposer.addFiles([new File([blob], 'высокая.png', { type: 'image/png' })]);
      return true;
    })()`
  );
  await waitFor(winA, `dmComposer.files.length === 1 && dmComposer.files.every((f) => f.attachment)`, 'загрузка высокой картинки');
  await send(winA, 'высокая картинка');
  await waitFor(winB, `[...document.querySelectorAll('#messages .msg-images img')].at(-1)?.complete && [...document.querySelectorAll('#messages .msg-images img')].at(-1).naturalHeight === 900`, 'картинка догрузилась');
  await sleep(400);
  for (const [win, who] of [[winB, 'получателя'], [winA, 'отправителя']])
    if (!(await js(win, `${atBottom} && ${jumpHidden}`))) throw new Error(`Картинка догрузилась — лента у ${who} уехала вверх`);
  await send(winA, 'после картинки');
  await waitFor(winB, `${lastMsg}?.textContent === 'после картинки'`, 'новое сообщение');
  await sleep(400);
  for (const [win, who] of [[winB, 'получателя'], [winA, 'отправителя']])
    if (!(await js(win, `${atBottom} && ${jumpHidden}`))) throw new Error(`Новое сообщение не видно внизу у ${who} (лента уехала или появилась плашка)`);
  // Гонка с записи пользователя: лента выросла (картинка узнала размер раньше «load»), а браузер следом
  // присылает запоздалое событие прокрутки от перерисовки — человек ничего не листал, он по-прежнему внизу
  await js(
    winB,
    `(async () => {
      const m = document.getElementById('messages');
      m.lastElementChild.append(Object.assign(document.createElement('div'), { style: 'height: 600px' }));
      m.dispatchEvent(new Event('scroll'));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return true;
    })()`
  );
  if (!(await js(winB, `${atBottom} && ${jumpHidden}`))) throw new Error('Лента выросла и пришло запоздалое событие прокрутки — чат уехал вверх');
  console.log('✔ открытый чат: новые сообщения сразу внизу, догрузка картинок ленту не сдвигает');

  // Щелчок по закреплённому — лента листается к нему и подсвечивает
  await js(winA, `(async () => { const m = state.history.get(${b.user.id}).find((x) => messageView(x).text === 'разгон 0'); await togglePin(m, { kind: 'dm', peerId: ${b.user.id} }); return true; })()`);
  await waitFor(winA, `!document.getElementById('chat-pinned').classList.contains('hidden') && document.getElementById('chat-pinned').textContent.includes('разгон 0')`, 'полоса «Закреплено»');
  await sleep(1500); // событие закрепа с сервера перерисовывает ленту — щёлкаем после
  await js(winA, `document.getElementById('chat-pinned').click(); true`);
  await waitFor(
    winA,
    `(() => { const m = state.history.get(${b.user.id}).find((x) => messageView(x).text === 'разгон 0'); const row = document.querySelector('#messages [data-msg-id="' + m.id + '"]');
      const box = document.getElementById('messages').getBoundingClientRect(); const r = row.getBoundingClientRect();
      return r.top >= box.top && r.bottom <= box.bottom && row.classList.contains('msg-flash'); })()`,
    'лента у закреплённого'
  );
  await js(winA, `(async () => { const m = state.history.get(${b.user.id}).find((x) => messageView(x).text === 'разгон 0'); await togglePin(m, { kind: 'dm', peerId: ${b.user.id} }); document.querySelector('#messages + .jump-bar').click(); return true; })()`);
  console.log('✔ щелчок по закреплённому листает к нему');

  // Листаем вверх: лента не прыгает вниз от новых сообщений, внизу — «Перейти к последним»
  for (let i = 0; i < 25; i++) { await send(winA, `строка ${i}`); await sleep(550); }
  await waitFor(winB, `${lastMsg}?.textContent === 'строка 24'`, 'длинная переписка');
  const jump = `document.querySelector('#messages + .jump-bar')`;
  await js(winB, `document.getElementById('messages').scrollTop = 0; document.getElementById('messages').dispatchEvent(new Event('scroll')); true`);
  await waitFor(winB, `!${jump}.classList.contains('hidden')`, 'полоса «Перейти к последним»');
  await send(winA, 'пока ты читал');
  await waitFor(winB, `${lastMsg}?.textContent === 'пока ты читал'`, 'новое сообщение');
  if ((await js(winB, `document.getElementById('messages').scrollTop`)) > 50) throw new Error('Лента прыгнула вниз, хотя её листали');
  if (!(await js(winB, `${jump}.classList.contains('fresh')`))) throw new Error('Полоса не говорит о новых сообщениях');
  await js(winB, `${jump}.click(); true`);
  await waitFor(winB, `(() => { const m = document.getElementById('messages'); return m.scrollHeight - m.scrollTop - m.clientHeight < 5 && ${jump}.classList.contains('hidden'); })()`, 'перешли к последним');
  // Своё отправленное — всегда вниз, даже если листали вверх
  await js(winB, `document.getElementById('messages').scrollTop = 0; true`);
  await send(winB, 'мой ответ');
  await waitFor(winB, `(() => { const m = document.getElementById('messages'); return ${lastMsg}?.textContent === 'мой ответ' && m.scrollHeight - m.scrollTop - m.clientHeight < 5; })()`, 'своё сообщение видно внизу');
  console.log('✔ при чтении старого лента не прыгает, «Перейти к последним» возвращает вниз');

  // Узкая левая панель: в шапке ничего не налезает друг на друга
  // (самый тесный случай — когда рядом ещё и кнопка проверки обновлений)
  await js(winB, `document.documentElement.style.setProperty('--sidebar-w', '200px'); document.getElementById('sidebar-update-check').classList.remove('hidden'); true`);
  await sleep(300);
  const overlaps = await js(
    winB,
    `(() => {
      const items = [...document.querySelectorAll('.sidebar-head > *')].filter((el) => el.offsetParent && el.getBoundingClientRect().width);
      const head = document.querySelector('.sidebar-head').getBoundingClientRect();
      const out = [];
      items.forEach((a, i) => {
        const ra = a.getBoundingClientRect();
        if (ra.right > head.right + 0.5) out.push(a.id || a.className + ' вылезает');
        // Содержимое шире своей коробки и не обрезано — текст рисуется поверх соседей
        // (значки, нарочно вынесенные за угол, вроде счётчика уведомлений, — не в счёт)
        for (const el of [a, ...a.querySelectorAll('*')]) {
          const cs = getComputedStyle(el);
          const pinned = [...el.children].some((c) => getComputedStyle(c).position === 'absolute');
          if (el.scrollWidth > el.clientWidth + 1 && cs.overflow === 'visible' && el.clientWidth && !pinned) out.push((el.id || el.className || el.tagName) + ' переполнен');
        }
        // Видимая часть (у слов с многоточием — своя ширина)
        items.slice(i + 1).forEach((b) => { const rb = b.getBoundingClientRect(); if (ra.right > rb.left + 0.5) out.push((a.id || a.className) + ' / ' + (b.id || b.className)); });
      });
      return out;
    })()`
  );
  if (overlaps.length) throw new Error(`В узкой шапке налезает: ${overlaps.join(', ')}`);
  await js(winB, `document.documentElement.style.removeProperty('--sidebar-w'); true`);
  console.log('✔ узкая левая панель: в шапке ничего не налезает');

  // Упоминание: «@» и начало имени — подсказка; Enter вставляет @логин; у упомянутого — метка и подсветка
  await js(
    winA,
    `(() => { const a = document.getElementById('message-input'); a.focus(); a.value = 'привет @' + ${JSON.stringify(b.user.username.slice(0, 5))}; a.selectionStart = a.selectionEnd = a.value.length; a.dispatchEvent(new Event('input')); return true; })()`
  );
  await waitFor(winA, `[...document.querySelectorAll('.mention-popup:not(.hidden) .mention-item')].some((i) => i.textContent.includes('Боря'))`, 'подсказка с Борей');
  await js(winA, `document.getElementById('message-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); true`);
  const typed = await js(winA, `document.getElementById('message-input').value`);
  if (typed !== `привет @${b.user.username} `) throw new Error(`Упоминание вставилось не так: «${typed}»`);
  if (await js(winA, `[...document.querySelectorAll('#messages .msg-text')].some((t) => t.textContent.startsWith('привет @'))`)) throw new Error('Enter в подсказке отправил сообщение');
  await js(winA, `document.getElementById('message-input').value += 'глянь'; document.getElementById('message-form').requestSubmit(); true`);
  await waitFor(winB, `${lastMsg}?.querySelector('.mention.me')?.textContent === '@Боря' && ${lastMsg}.closest('.msg').classList.contains('mentions-me')`, 'метка упоминания и подсветка у Бори');
  await waitFor(winA, `${lastMsg}?.querySelector('.mention')?.textContent === '@Боря' && !${lastMsg}.closest('.msg').classList.contains('mentions-me')`, 'метка у Ани без подсветки');
  console.log('✔ упоминания: подсказка по «@», метка с именем, подсветка у упомянутого');

  // Тема чата: «у обоих» — меняется и у собеседника; «только у меня» — только у себя
  const themeOf = `(document.getElementById('chat').dataset.chatTheme || 'default')`;
  const pickTheme = (win, theme, scope) => js(win, `document.getElementById('chat-theme-btn').click(); document.querySelector('#chat-theme-pop [name="chat-theme-scope"][value="${scope}"]').click(); document.querySelector('#chat-theme-pop [data-theme-id="${theme}"]').click(); true`);
  await pickTheme(winA, 'sunset', 'both');
  for (const win of [winA, winB]) await waitFor(win, `${themeOf} === 'sunset'`, 'тема «Закат» у обоих');
  await pickTheme(winB, 'ocean', 'me');
  await waitFor(winB, `${themeOf} === 'ocean'`, 'своя тема у Бори');
  await sleep(500);
  if ((await js(winA, themeOf)) !== 'sunset') throw new Error('Тема «только у меня» поменялась и у собеседника');
  console.log('✔ тема чата: «у обоих» — у обоих, «только у меня» — только у себя');

  // Мои гифки: добавил один раз — дальше отправляется одним щелчком; полученную можно сохранить себе
  // (маленькая настоящая GIF: два кадра 2×2)
  const gif = `new File([Uint8Array.from(atob('R0lGODlhAgACAPEAAP8AAAAA/wAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAACAoRRACH5BAAKAAAALAAAAAACAAIAAAICjFMAOw=='), (c) => c.charCodeAt(0))], 'кот.gif', { type: 'image/gif' })`;
  await js(winA, `addGif(${gif}).then(() => true)`);
  await js(winA, `document.querySelector('#message-form .composer-btn.gif').click(); true`);
  await waitFor(winA, `document.querySelectorAll('.gif-popover:not(.hidden) .gif-item').length === 1`, 'гифка в «Моих гифках»');
  await js(winA, `document.querySelector('.gif-popover .gif-item').click(); true`);
  await waitFor(winB, `(() => { const img = [...document.querySelectorAll('#messages .msg-images img')].at(-1); return img?.complete && img.naturalWidth === 2 && img.alt === 'кот.gif'; })()`, 'гифка у Бори', 20000);
  if (!(await js(winA, `document.querySelector('.gif-popover').classList.contains('hidden')`))) throw new Error('Панель гифок не закрылась после отправки');
  await js(winB, `[...document.querySelectorAll('#messages .gif-save')].at(-1).click(); true`);
  await waitFor(winB, `listGifs().then((l) => l.length === 1 && l[0].name === 'кот.gif')`, 'гифка сохранена у Бори');
  console.log('✔ мои гифки: отправка одним щелчком, полученную можно сохранить себе');

  // Правка — прямо в поле ввода, без отдельного окна: полоса «Изменение сообщения», Enter сохраняет, Esc отменяет
  await send(winA, 'черновик с опечаткой');
  await waitFor(winB, `${lastMsg}?.textContent === 'черновик с опечаткой'`, 'сообщение для правки у Бори');
  await js(winA, `editMessage(state.history.get(${b.user.id}).findLast((m) => messageView(m).text === 'черновик с опечаткой'), { kind: 'dm', peerId: ${b.user.id} }); true`);
  await waitFor(winA, `document.getElementById('message-input').value === 'черновик с опечаткой' && !document.getElementById('chat-reply').classList.contains('hidden') && document.getElementById('chat-reply').textContent.includes('Изменение сообщения')`, 'текст в поле ввода и полоса правки');
  if (await js(winA, `!document.getElementById('dialog').classList.contains('hidden')`)) throw new Error('Правка открыла отдельное окно');
  await js(winA, `document.getElementById('message-input').value = 'черновик без опечатки'; document.getElementById('message-form').requestSubmit(); true`);
  await waitFor(winB, `${lastMsg}?.textContent === 'черновик без опечатки'`, 'исправленный текст у Бори');
  await waitFor(winA, `document.getElementById('message-input').value === '' && document.getElementById('chat-reply').classList.contains('hidden')`, 'поле очистилось после правки');
  if ((await js(winA, `state.history.get(${b.user.id}).filter((m) => messageView(m).text.startsWith('черновик')).length`)) !== 1) throw new Error('Правка отправила новое сообщение вместо изменения');
  await js(winA, `editMessage(state.history.get(${b.user.id}).findLast((m) => messageView(m).text === 'черновик без опечатки'), { kind: 'dm', peerId: ${b.user.id} }); document.getElementById('message-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await waitFor(winA, `document.getElementById('message-input').value === '' && document.getElementById('chat-reply').classList.contains('hidden')`, 'Esc отменил правку');
  console.log('✔ правка сообщения — в поле ввода: Enter сохраняет, Esc отменяет');

  // Вернулся в уже прочитанный чат (с высокой картинкой в истории) — он открывается на последнем сообщении
  for (let i = 0; i < 3; i++) {
    // Перед уходом листал вверх — читал старое
    await js(winB, `(() => { const m = document.getElementById('messages'); m.scrollTop = 0; m.dispatchEvent(new Event('scroll')); return true; })()`);
    await js(winB, 'selectContact(null); true');
    await sleep(300);
    await js(winB, `selectContact(${a.user.id}); true`);
    await sleep(1500);
    if (!(await js(winB, `${atBottom} && ${jumpHidden}`)))
      throw new Error(`Чат открылся не на последнем сообщении (попытка ${i + 1}): ${await js(winB, `(() => { const m = document.getElementById('messages'); return m.scrollHeight - m.scrollTop - m.clientHeight; })()`)} px до низа`);
  }
  console.log('✔ уже прочитанный чат открывается на последнем сообщении');
});
