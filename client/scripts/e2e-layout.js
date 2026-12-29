// Проверка геометрии интерфейса: ничего не съезжает, не налезает и не вылезает.
// Запуск (сервер должен работать): node_modules/electron/dist/electron.exe scripts/e2e-layout.js
const { ipcMain } = require('electron');
const { api, register, js, waitFor, sleep, openClient, showE2EWindow, runTest } = require('./e2e-lib');

const near = (a, b, tolerance = 1.5) => Math.abs(a - b) <= tolerance;

runTest(async () => {
  const a = await register('lay' + Math.random().toString(36).slice(2, 5), 'Аня');
  const b = await register('lby' + Math.random().toString(36).slice(2, 5), 'Боря');
  await api('POST', '/contacts', { username: b.user.username }, a.token).catch(() => {});
  const hub = await api('POST', '/hubs', { name: 'Эридан' }, a.token);
  const room = await api('POST', '/rooms', { name: 'Основной', kind: 'voice', hubId: hub.id }, a.token);

  // This isolated renderer has no main.js. Exercise settings without opening user profiles.
  let statusRequests = 0, browserRequests = 0;
  ipcMain.handle('music-page:status', () => {
    statusRequests++;
    return { ya: 'guest', vk: 'guest', zv: 'guest', sp: 'guest' };
  });
  ipcMain.handle('music-page:browsers', () => {
    browserRequests++;
    return { engine: 'edge', available: ['edge'] };
  });
  const win = await openClient('laya', a);
  await sleep(1300);
  showE2EWindow(win);

  // ---------- Свитчеры: шарик по центру дорожки во всех состояниях ----------
  await js(win, `openHub(${hub.id}); openHubSettings(${hub.id},'roles'); true`);
  await sleep(900);
  const knob = await js(win, `(() => {
    const sw = document.querySelector('.perm-item .switch');
    const track = sw.getBoundingClientRect();
    const cs = getComputedStyle(sw);
    const after = getComputedStyle(sw, '::after');
    const knobH = parseFloat(after.height);
    const knobW = parseFloat(after.width);
    const top = parseFloat(after.top);
    const left = parseFloat(after.left);
    return JSON.stringify({
      trackH: track.height, trackW: track.width, border: parseFloat(cs.borderTopWidth),
      topGap: top, bottomGap: track.height - parseFloat(cs.borderTopWidth) * 2 - top - knobH,
      leftGap: left, knobH, knobW,
    });
  })()`);
  const g = JSON.parse(knob);
  if (g.border !== 0) throw new Error(`У переключателя осталась рамка ${g.border}px — шарик сместится`);
  if (!near(g.topGap, g.bottomGap)) throw new Error(`Шарик свитчера не по центру: сверху ${g.topGap}, снизу ${g.bottomGap}`);
  if (!near(g.leftGap, 3)) throw new Error(`Шарик свитчера не с левым отступом 3px: ${g.leftGap}`);
  console.log('✔ свитчер: шарик по центру, рамки нет');

  await js(win, "document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden')); true");
  const shell = await js(win, `(() => {
    const rect = sel => document.querySelector(sel).getBoundingClientRect();
    const side = rect('#main .sidebar'), content = rect('#main .content'), top = rect('#studio-tools');
    return { gap: content.left-side.right, top: Math.min(side.top,content.top)-top.bottom,
      delta: Math.abs(side.top-content.top), overflow: document.body.scrollWidth-innerWidth };
  })()`);
  if (shell.gap < 0 || shell.top < 0 || shell.delta > 1 || shell.overflow > 1)
    throw Error('Панели перекрывают друг друга: ' + JSON.stringify(shell));

  // ---------- Кнопки просмотра трансляции не заходят под кнопки окна ----------
  for (const [width, height] of [[1100, 720], [820, 620]]) {
    await js(win, `document.documentElement.style.setProperty('--audit-width','${width}px'); true`);
    win.setContentSize(width, height);
    await sleep(500);
    const fv = JSON.parse(await js(win, `(() => {
      const f = document.getElementById('fullview');
      f.classList.remove('hidden'); f.classList.add('show-bar');
      const [exit,pip,screen] = ['exit','float','screen'].map(id=>document.getElementById('fullview-'+id));
      const hit = el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) && !!el.querySelector('svg') && !el.textContent.trim();
      };
      const [a,b,c]=[exit,pip,screen].map(el=>el.getBoundingClientRect());
      return JSON.stringify({reachable:[exit,pip,screen].every(hit),
        top:a.top>=(document.documentElement.classList.contains('is-win')?40:8) && a.top<70 && innerWidth-a.right<28,
        bottom:b.right<c.left && b.top===c.top && innerHeight-c.bottom<28 && innerWidth-c.right<28});
    })()`));
    if (!fv.top || !fv.bottom || !fv.reachable) throw Error('Кнопки просмотра перекрыты или расположены неверно '+JSON.stringify(fv));
    await js(win, `document.getElementById('fullview').classList.add('hidden'); true`);
  }
  win.setContentSize(1100, 720); await sleep(300);
  console.log('✔ кнопки просмотра трансляции не пересекают кнопки окна');

  // ---------- Композер: «плюс» и поле внутри пилюли ----------
  await js(win, `document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden')); openRoom(${room.id}); true`);
  await sleep(800);
  const composer = await js(win, `(() => {
    const bar = document.querySelector('#room-message-form .composer-bar').getBoundingClientRect();
    const plus = document.querySelector('#room-message-form .composer-btn').getBoundingClientRect();
    const area = document.querySelector('#room-message-input').getBoundingClientRect();
    return JSON.stringify({
      insideLeft: Math.round(plus.left - bar.left),
      insideRight: Math.round(bar.right - document.querySelector('#room-message-form .send').getBoundingClientRect().right),
      areaInside: area.left >= bar.left && area.right <= bar.right,
      plusInside: plus.top >= bar.top - 1 && plus.bottom <= bar.bottom + 1,
    });
  })()`);
  const c = JSON.parse(composer);
  if (!c.plusInside || !c.areaInside) throw new Error('Кнопка или поле композера вылезли из пилюли');
  if (!near(c.insideLeft, c.insideRight, 12)) throw new Error(`Композер смещён: ${c.insideLeft}/${c.insideRight}`);
  console.log('✔ композер собран ровно');

  // ---------- Окна не выходят за пределы окна ----------
  await js(win, `openSettings('profile'); true`);
  await sleep(600);
  for (const [width, height] of [[820, 540], [1100, 720]]) {
    const beforeStatus = statusRequests, beforeBrowsers = browserRequests;
    win.setContentSize(width, height);
    await waitFor(win, `innerWidth === ${width} && innerHeight === ${height}`, 'размер окна настроек');
    const errors = await js(win, `(async () => {
      const failures = [];
      const form = document.getElementById('settings-form');
      const tabs = [...form.querySelectorAll('#set-nav [data-tab]')].filter(tab => tab.getClientRects().length);
      for (const required of ['profile', 'look', 'sound', 'notify', 'account', 'privacy', 'services', 'about']) {
        if (!tabs.some(tab => tab.dataset.tab === required)) failures.push('Нет раздела ' + required);
      }
      for (const tab of tabs) {
        tab.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        tab.click();
        // Hidden Electron windows may only get one animation frame per second.
        // Layout reads below force reflow; allow async tab contents to arrive first.
        await new Promise(resolve => setTimeout(resolve, 160));
        const name = tab.dataset.tab;
        if (name === 'services') {
          const labels = [...document.querySelectorAll('#music-services-list .owl-connection')];
          if (labels.length !== 4 || labels.some(label => label.dataset.status !== 'guest'))
            failures.push('Нет подтверждения гостевого доступа к четырём сервисам');
          const browser = document.getElementById('media-browser');
          if (!browser?.getClientRects().length || browser.value !== 'edge')
            failures.push('Не отобразился выбранный Edge');
        }
        const pane = form.querySelector('.set-pane:not(.hidden)');
        if (pane?.dataset.pane !== name || !pane.clientHeight) failures.push(name + ': раздел не открылся');
        const rect = form.getBoundingClientRect();
        if (rect.left < -1 || rect.top < -1 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1)
          failures.push(name + ': окно за границами');
        const controls = [tab, document.getElementById('settings-close')];
        if (!['privacy', 'admin'].includes(name)) {
          controls.push(form.querySelector('#settings-cancel'), form.querySelector('.set-foot .primary'));
        }
        for (const button of controls) {
          if (!button?.getClientRects().length) {
            failures.push(name + ': кнопка отсутствует или скрыта');
            continue;
          }
          const r = button.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (!button.contains(hit)) failures.push(name + ': перекрыта кнопка ' + (button.id || button.textContent));
        }
      }
      return failures;
    })()`);
    if (errors.length) throw Error(width + '×' + height + ': ' + errors.join(', '));
    if (statusRequests === beforeStatus || browserRequests === beforeBrowsers)
      throw Error(width + '×' + height + ': настройки сервисов не запросили свежие данные');
    console.log('✔ ' + width + '×' + height + ' — гостевой доступ и выбранный браузер отображаются');
  }
  console.log('✔ вкладки настроек, закрытие и нижние кнопки доступны при 820×540 и 1100×720');

  await js(win, "closeSettings(); true");

  // ---------- Адаптив: 480 / 760 / 1280 ----------
  for (const width of [480, 760, 1280]) {
    win.setSize(width, 900);
    // BrowserWindow resize is asynchronous on hosted Windows runners. Wait for
    // the renderer viewport to catch up before asserting responsive breakpoints.
    // setSize uses outer-window DIPs; native borders can reduce the renderer's
    // CSS viewport by a few pixels depending on the Windows runner.
    await waitFor(win, `innerWidth <= ${width} && innerWidth >= ${width - 32}`, `ширина окна ${width}px`, 5000);
    await sleep(100);
    const probe = await js(win, `(() => {
      const out = { width: innerWidth, scroll: document.documentElement.scrollWidth, overflow: [] };
      for (const sel of ['.composer-bar', '.chat-head', '.sidebar', '.content', '.call-panel']) {
        const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.right > innerWidth + 1 || r.left < -1)
          out.overflow.push(sel + ':' + Math.round(r.left) + '..' + Math.round(r.right));
      }
      const visible = (sel) => { const el = document.querySelector(sel); return Boolean(el && el.getClientRects().length); };
      out.sidebarVisible = visible('.sidebar');
      out.railVisible = visible('.rail');
      return JSON.stringify(out);
    })()`);
    const row = JSON.parse(probe);
    if (row.scroll > row.width + 2) throw new Error(`На ${width}px горизонтальный скролл ${row.scroll} > ${row.width}`);
    if (row.overflow.length) throw new Error(`На ${width}px вылезают за экран: ${row.overflow.join(', ')}`);
    if (width <= 760 && row.sidebarVisible) throw new Error(`На ${width}px сайдбар должен быть скрыт`);
    if (width === 1280 && !row.sidebarVisible) throw new Error('На 1280px сайдбар должен быть виден');
  }
  win.setSize(1280, 900);
  await sleep(400);
  console.log('✔ адаптив 480 / 760 / 1280 без переполнений');

  // ---------- Центровка иконок во всех кнопках ----------
  const icons = await js(win, `(() => {
    const bad = [];
    for (const btn of document.querySelectorAll('.icon-btn, .round-btn, .composer-btn')) {
      if (!btn.getClientRects().length) continue;
      const svg = btn.querySelector('svg');
      if (!svg) continue;
      const b = btn.getBoundingClientRect();
      const s = svg.getBoundingClientRect();
      const dx = (s.left - b.left) - (b.right - s.right);
      const dy = (s.top - b.top) - (b.bottom - s.bottom);
      if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5)
        bad.push((btn.id || btn.className) + ' parent=' + (btn.parentElement?.className || '') + ' pad=' + getComputedStyle(btn).padding + ' ' + dx.toFixed(1) + '/' + dy.toFixed(1));
    }
    return JSON.stringify(bad);
  })()`);
  const misaligned = JSON.parse(icons);
  if (misaligned.length) throw new Error(`Иконки не по центру: ${misaligned.join(', ')}`);
  console.log('✔ иконки в кнопках отцентрованы');

  // ---------- Списки не красят себя: фон даёт панель ----------
  const tinted = await js(win, `(() => {
    const bad = [];
    for (const sel of ['.contact-list', '.friends-body', '#room-list', '.sidebar-scroll', '.messages', '.set-body']) {
      for (const el of document.querySelectorAll(sel)) {
        if (!el.getClientRects().length) continue;
        const bg = getComputedStyle(el).backgroundColor;
        const m = bg.match(/rgba?\\(([^)]+)\\)/);
        const alpha = m ? Number(m[1].split(',')[3] ?? 1) : 1;
        if (alpha > 0.02) bad.push(sel + '=' + bg);
      }
    }
    return JSON.stringify(bad);
  })()`);
  const tintedLists = JSON.parse(tinted);
  if (tintedLists.length) throw new Error(`У списков свой фон (полоса другого тона): ${tintedLists.join(', ')}`);
  console.log('✔ списки не красят себя');
});
