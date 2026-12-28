// Сквозной тест уведомления об обновлении: новая версия, найденная при запуске, не открывает окно сама —
// только плашка «Вышла версия X — Обновить» и точка на кнопке; «Обновить» показывает «Что нового»,
// крестик на плашке откладывает до следующей версии, проверка по кнопке показывает окно всегда.
// Запуск (сервер должен работать): npx electron scripts/e2e-update.js [адрес сервера]
const { register, js, waitFor, openClient, screenshot, runTest } = require('./e2e-lib');

const visible = (id) => `!document.getElementById('${id}').classList.contains('hidden')`;

runTest(async () => {
  const a = await register('up', 'Илья');
  const win = await openClient('up', a);
  await js(win, `localStorage.removeItem('skippedUpdate'); true`);

  await js(win, `onUpdateStatus({ state: 'idle', current: '2.0.0', recovered: true }); true`);
  await waitFor(win, `${visible('toast')} && $('toast').textContent.includes('Восстановлена версия 2.0.0')`, 'уведомление об откате');
  if (await js(win, `updateRequested || !$('update-modal').classList.contains('hidden') || !!updateStatus.recovered`))
    throw Error('Откат вызвал повторную установку или остался в состоянии обновлений');
  await js(win, `$('toast').classList.add('hidden'); true`);

  // Проверка при запуске нашла версию 9.9.9
  await js(win, `onUpdateStatus({ state: 'available', version: '9.9.9', current: '2.0.0', notes: '<ul><li>Каналы</li></ul>' }); true`);
  await waitFor(win, `${visible('update-bar')} && document.getElementById('update-text').textContent === 'Вышла версия 9.9.9'`, 'плашка «Вышла версия»');
  if (await js(win, visible('update-modal'))) throw new Error('Окно обновления выскочило само');
  if (!(await js(win, `document.getElementById('sidebar-update-check').classList.contains('has-dot')`))) throw new Error('Нет точки на кнопке обновлений');
  if (await js(win, visible('toast'))) throw Error('Уведомление об откате появилось повторно');
  await js(win, "Promise.all(document.querySelector('.sidebar').getAnimations({subtree:true}).filter(a=>a.effect.getTiming().iterations===1).map(a=>a.finished.catch(()=>{}))).then(()=>true)");
  for (const voice of [false,true]) {
    const ok=await js(win, `(() => {
      $('voice-panel').classList.toggle('hidden',!${voice});
      $('voice-details').classList.toggle('hidden',!${voice});
      onUpdateStatus({state:'available',version:'4.0.0-test.123'});
      const bar=$('update-bar'), profile=document.querySelector('.me-panel');
      const r=bar.getBoundingClientRect();
      const bottom=${voice}?$('voice-panel'):profile;
      return r.height>0 && r.bottom<=bottom.getBoundingClientRect().top+0.5 &&
        bar.scrollWidth<=bar.clientWidth+1 && $('update-text').scrollWidth<=$('update-text').clientWidth+1 &&
        profile.getBoundingClientRect().bottom<=innerHeight+1 || JSON.stringify([r.top,r.bottom,bottom.getBoundingClientRect().top,bar.scrollWidth,bar.clientWidth,$('update-text').scrollWidth,$('update-text').clientWidth,profile.getBoundingClientRect().bottom,innerHeight,bar.parentElement.className]);
    })()`);
    if(ok!==true) {await screenshot(win,'update-error-test');throw Error('Плашка перекрыла голосовую или профиль '+ok);}
  }
  await js(win,"$('voice-panel').classList.add('hidden');$('voice-details').classList.add('hidden');true");
  await js(win, "new Promise(resolve=>setTimeout(()=>resolve(true),1000))");
  await screenshot(win,'update-test-bar');
  await js(win,"onUpdateStatus({state:'available',version:'9.9.9',notes:'<ul><li>Каналы</li></ul>'});true");
  await screenshot(win, 'update-bar');
  console.log('✔ при запуске — только плашка и точка, окно не выскакивает');

  // «Обновить» на плашке — окно «Что нового»; «Позже» возвращает плашку
  await js(win, `document.getElementById('update-btn').click(); true`);
  await waitFor(win, `${visible('update-modal')} && document.getElementById('update-notes').textContent.includes('Каналы')`, 'окно «Что нового»');
  const [width, height] = win.getContentSize();
  win.setContentSize(820, 540);
  const notes = require('./prepare-release-notes').releaseNotes('4.0.0');
  await js(win, `onUpdateStatus({ state: 'available', version: '9.9.9', notes: ${JSON.stringify(notes)} }); true`);
  await waitFor(win, `$('update-notes').textContent === ${JSON.stringify(notes)} && innerWidth <= 825`, 'полное описание в минимальном окне', 4000);
  const checkActions = async () => {
    const clipped = await js(win, `(() => {
      const card = document.querySelector('#update-modal .update-card');
      return ['update-skip', 'update-later', 'update-now'].filter(id => {
        const el = $(id);
        const r = el.getBoundingClientRect();
        return r.bottom > innerHeight || r.right > innerWidth || r.top < 0 || r.left < 0 ||
          el.scrollHeight > el.clientHeight + 1 || card.scrollWidth > card.clientWidth + 1 ||
          !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
    })()`);
    if (clipped.length) throw Error('Кнопки обновления обрезаны или перекрыты: ' + clipped.join(', '));
  };
  await screenshot(win, 'update-compact');
  await checkActions();
  await js(win, `$('update-notes').scrollTop = $('update-notes').scrollHeight; true`);
  await js(win, `onUpdateStatus({ state: 'available', version: '9.9.9' }); true`);
  if (!await js(win, "$('update-notes').scrollTop > 0")) throw Error('Повторное событие сбросило чтение описания');
  await js(win, `$('update-later').click(); $('update-btn').click(); true`);
  await waitFor(win, `${visible('update-modal')} && $('update-notes').scrollTop === 0`, 'начало описания при повторном открытии', 2000);
  win.webContents.setZoomFactor(1.25);
  await waitFor(win, 'innerWidth < 700', 'увеличенный масштаб', 3000);
  await screenshot(win, 'update-zoom');
  await checkActions();
  win.webContents.setZoomFactor(1);
  win.setContentSize(width, height);
  console.log('✔ описание открывается с начала, кнопки доступны в 820 × 540 при 100% и 125%');
  await js(win, `document.getElementById('update-later').click(); true`);
  await waitFor(win, `!${visible('update-modal')} && ${visible('update-bar')}`, 'плашка после «Позже»');
  console.log('✔ «Обновить» показывает «Что нового», «Позже» оставляет плашку');

  // Крестик на плашке — не напоминать об этой версии
  await js(win, `document.getElementById('update-later-bar').click(); true`);
  await waitFor(win, `!${visible('update-bar')} && !document.getElementById('sidebar-update-check').classList.contains('has-dot')`, 'плашка и точка спрятаны');
  // Проверка по кнопке всё равно показывает окно
  await js(win, `document.getElementById('sidebar-update-check').click(); onUpdateStatus({ state: 'available', version: '9.9.9' }); true`);
  await waitFor(win, visible('update-modal'), 'окно по кнопке проверки');
  console.log('✔ крестик откладывает до следующей версии, проверка по кнопке показывает окно');

  // Когда проверяли в последний раз — видно в «О приложении»
  await js(win, `document.getElementById('update-later').click(); const t = new Date(); t.setHours(17, 35, 0, 0); onUpdateStatus({ state: 'latest', checkedAt: t.getTime() }); true`);
  await waitFor(win, `document.getElementById('update-status').textContent === 'У вас последняя версия · проверено в 17:35'`, 'время проверки');
  console.log('✔ видно, когда последний раз проверяли обновления');

  // Проверка по кнопке, версия последняя — окно «Что нового» в этой версии, без кнопок обновления
  await js(win, `document.getElementById('sidebar-update-check').click(); onUpdateStatus({ state: 'latest', current: '2.4.0', notes: 'Темы чата и свои звуки' }); true`);
  await waitFor(win, `${visible('update-modal')} && document.getElementById('update-title').textContent === 'У вас последняя версия 2.4.0' && document.getElementById('update-notes').textContent.includes('Темы чата') && getComputedStyle(document.getElementById('update-now')).display === 'none'`, 'окно «последняя версия» с описанием');
  await js(win, `onUpdateStatus({state:'latest',current:'4.0.0',notes:${JSON.stringify(notes)}});true`);
  await waitFor(win, `$('update-notes').textContent === ${JSON.stringify(notes)} && $('update-title').textContent.endsWith('4.0.0')`, 'заметки установленной версии');
  await screenshot(win, 'update-400');
  await js(win, `const box=$('update-notes'); const point=box.textContent.indexOf('Что стало безопаснее'); const range=document.createRange(); range.setStart(box.firstChild,point);range.setEnd(box.firstChild,point+1);box.scrollTop+=range.getBoundingClientRect().top-box.getBoundingClientRect().top-10;true`);
  await screenshot(win, 'update-400-privacy');
  await js(win, `onUpdateStatus({state:'latest',current:'4.0.1',notes:${JSON.stringify(notes)}});true`);
  await waitFor(win, `$('update-title').textContent === 'У вас последняя версия 4.0' &&
    updateStatus.current === '4.0.1' && $('update-notes').textContent === ${JSON.stringify(notes)}`, 'заголовок выпуска и точный номер сборки');
  await js(win, `document.getElementById('update-close').click(); true`);
  await waitFor(win, `!${visible('update-modal')}`, 'окно закрылось');
  console.log('✔ при проверке видно, что нового в последней версии');

  await js(win, `
    onUpdateStatus({ state: 'ready', version: '9.9.9' });
    $('update-btn').click();
    onUpdateStatus({ state: 'installing' });
    onUpdateStatus({ state: 'ready' });
    true`);
  await waitFor(win, `!${visible('updating')} && ${visible('update-bar')} && !updateRequested && !installTimer && !installWatchdog`, 'отмена без повторного запуска');
  if (!(await js(win, `
    $('update-btn').click();
    const retryStarted = !!installTimer && updateRequested;
    cancelUpdateInstall();
    retryStarted`))) throw Error('Не удалось повторить установку без скачивания');
  console.log('✔ после отмены установка повторяется только по кнопке, без новой загрузки');

  const failures = await js(win, `(() => {
    const failures = [];
    const hidden = id => !$(id).getClientRects().length;
    const expect = (ok, message) => { if (!ok) failures.push(message); };
    $('update-btn').click();
    onUpdateStatus({ state: 'installing' });
    const busy = 'Закройте Созвон в другом профиле';
    onUpdateStatus({ state: 'ready', message: busy });
    expect(hidden('updating') && !hidden('update-bar') && !installTimer && !updateRequested, 'повтор без клика');
    expect($('toast').textContent === busy && $('update-bar').title === busy && $('update-status').textContent.includes(busy),
      'не объяснили, как продолжить установку');
    onUpdateStatus({ state: 'installing', current: '4.0.0' });
    onUpdateStatus({ state: 'error', installFailed: true, message: 'Установщик недоступен' });
    expect(!hidden('update-modal') && $('update-title').textContent === 'Не удалось установить обновление' &&
      !$('update-current').textContent.includes('соединение') && $('update-error').textContent === 'Установщик недоступен',
      'сбой установки не отличили от ошибки сети');
    closeUpdateModal();
    onUpdateStatus({ state: 'latest', current: '4.0.0', message: '' });
    $('sidebar-update-check').click();
    onUpdateStatus({ state: 'error', message: 'net::ERR_CONNECTION_RESET' });
    expect(!hidden('update-modal') && $('update-modal').classList.contains('failed') &&
      $('update-title').textContent === 'Не удалось проверить обновления', 'нет окна ошибки проверки');
    onUpdateStatus({ state: 'checking' });
    expect($('update-now').disabled || hidden('update-now'), 'повтор доступен во время проверки');
    onUpdateStatus({ state: 'available', version: '4.0.1', notes: 'Исправлено подключение' });
    expect($('update-title').textContent === 'Доступно обновление 4.0' && updateStatus.version === '4.0.1' && $('update-now').textContent === 'Обновить' &&
      !$('update-now').disabled && !$('update-error').textContent, 'после восстановления сети осталась старая ошибка');
    onUpdateStatus({ state: 'checking' });
    onUpdateStatus({ state: 'latest', current: '4.0.0', notes: 'Установленная версия' });
    expect(hidden('update-now') && !hidden('update-close'), 'устаревшая кнопка установки');
    closeUpdateModal();
    onUpdateStatus({ state: 'checking' });
    onUpdateStatus({ state: 'available', version: '4.0.2' });
    expect(hidden('update-modal'), 'закрытое окно вернулось');
    showVersionGate({ minClient: '4.0.2', updateUrl: 'https://example.invalid/other' });
    expect(!$('version-gate-title').textContent.includes('3.0'), 'старая версия в заголовке');
    expect(!$('version-gate-link').href.includes('example.invalid'), 'сторонний источник обновления');
    $('version-gate-link').focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }));
    expect(document.activeElement === $('version-gate-update'), 'Tab вышел за пределы обязательного окна');
    $('version-gate-update').click();
    expect(hidden('update-later') && hidden('update-skip'), 'пропуск обязательного обновления');
    expect(hidden('version-gate') && !hidden('update-modal'), 'два окна одновременно');
    closeTopLayer();
    expect(!hidden('update-modal'), 'Esc закрыл обязательное окно');
    showVersionGate({ minClient: '4.0.2' });
    expect(hidden('version-gate'), 'повторный 426 перекрыл окно');
    onUpdateStatus({ state: 'downloading', percent: 40 });
    onUpdateStatus({ state: 'unpacking', percent: 100 });
    expect($('update-progress-text').textContent.includes('Распаковываем'), 'неверный этап распаковки');
    onUpdateStatus({ state: 'error', message: 'Нет соединения' });
    expect(!hidden('update-now') && $('update-now').textContent === 'Повторить', 'нельзя повторить загрузку');
    $('update-now').click();
    onUpdateStatus({ state: 'latest', current: '4.0.0' });
    expect(!hidden('version-gate') && hidden('update-modal') && !$('version-gate-update').disabled,
      'нет повторной проверки при несовпадении версии сервера и ленты');
    $('version-gate-update').click();
    onUpdateStatus({ state: 'available', version: '4.0.2' });
    $('update-now').click();
    onUpdateStatus({ state: 'downloading', percent: 5 });
    onUpdateStatus({ state: 'ready' });
    expect(!hidden('updating') && hidden('version-gate') && !!installTimer, 'не началась установка после повтора');
    onUpdateStatus({ state: 'installing' });
    onUpdateStatus({ state: 'ready' });
    expect(hidden('updating') && !hidden('version-gate') && !installTimer && !updateRequested, 'отмена прав не вернула экран обновления');
    $('version-gate-update').click();
    onUpdateStatus({ state: 'installing' });
    onUpdateStatus({ state: 'ready', message: busy });
    expect(!hidden('version-gate') && $('version-gate-hint').textContent === busy && !$('version-gate-update').disabled,
      'не показана причина отложенной установки при обязательном обновлении');
    return failures;
  })()`);
  if (failures.length) throw Error(failures.join(', '));
  console.log('✔ восстановление сети, обязательное обновление, повторный 426 и временно недоступная версия');
});
