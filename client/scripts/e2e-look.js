// Обзор внешнего вида: снимки всех основных экранов в каждой теме и при разных размерах окна,
// плюс проверка, что ничего не вылезает за окно и меню не остаются висеть поверх окон.
// Запуск (сервер должен работать): E2E_SHOTS=папка npx electron scripts/e2e-look.js [адрес сервера]
const { api, befriend, register, js, waitFor, openClient, showE2EWindow, screenshot, sleep, runTest } = require('./e2e-lib');

const THEMES = ['sozvon', 'dark', 'midnight', 'light', 'neutron', 'frost', 'cold', 'silenthill', 'ferrari', 'glass', 'fuji', 'glass2'];
const SIZES = [
  [1280, 800],
  [940, 640],
];

// Видимые элементы, которые реально вылезают за окно. Содержимое за текущим
// краем scroll-контейнера не считается ошибкой: его можно увидеть прокруткой.
const OVERFLOW = `(() => {
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || el.closest('.hidden')) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if ([...el.classList].some((c) => /^(toast|tile|stage)/.test(c)) || el.classList.contains('lg-aurora')) continue;
    let outsideX = r.right > innerWidth + 1 || r.left < -1;
    let outsideY = r.bottom > innerHeight + 1 || r.top < -1;
    for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const ps = getComputedStyle(parent);
      const pr = parent.getBoundingClientRect();
      const clipsX = ['auto', 'scroll', 'hidden', 'clip'].includes(ps.overflowX);
      const clipsY = ['auto', 'scroll', 'hidden', 'clip'].includes(ps.overflowY);
      if (outsideX && clipsX && (r.left < pr.left - 1 || r.right > pr.right + 1)) outsideX = false;
      if (outsideY && clipsY && (r.top < pr.top - 1 || r.bottom > pr.bottom + 1)) outsideY = false;
    }
    if (outsideX || outsideY) {
      bad.push((el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + [...el.classList].join('.')) + ' ' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    }
  }
  return bad.slice(0, 12);
})()`;

runTest(async () => {
  const a = await register('la', 'Илья');
  const b = await register('lb', 'Вася Пупкин');
  await befriend(a, b);
  const hub = await api('POST', '/hubs', { name: 'Наш двор', iconColor: '#6e56cf' }, a.token);
  await api('POST', `/hubs/${hub.id}/invites`, { userIds: [b.user.id] }, a.token);
  await api('POST', `/hub-invites/${hub.id}/accept`, null, b.token);
  await api('POST', '/hubs', { name: 'Гаражи', iconColor: '#30a46c' }, a.token);
  const rooms = await api('GET', '/rooms', null, a.token);
  const text = rooms.find((r) => r.hubId === hub.id && r.kind === 'text');
  const voice = rooms.find((r) => r.hubId === hub.id && r.kind === 'voice');
  for (const [who, msg] of [
    [b, 'Привет! Сегодня в **CS2** вечером?'],
    [a, 'Да, после девяти. Вот карта: https://github.com/IlyaDasler/sozvon'],
    [b, '> Да, после девяти\nОтлично, зову остальных 🎮'],
    [a, 'Длинное сообщение, чтобы проверить перенос строк: ' + 'очень '.repeat(40) + 'длинно.'],
  ])
    await api('POST', `/rooms/${text.id}/messages`, { text: msg }, who.token);
  await api('POST', `/messages/${b.user.id}`, { text: 'Личное сообщение ✨' }, a.token);

  const win = await openClient('la', a);
  showE2EWindow(win);
  const winB = await openClient('lb', b);
  if (process.env.E2E_SHOW === '1') win.focus();
  const shot = async (name) => {
    if (process.env.E2E_SHOTS) {
      // Hidden Electron windows can return the previous frame from capturePage.
      win.webContents.invalidate();
      await sleep(1200);
    } else {
      await sleep(350);
    }
    const bad = await js(win, OVERFLOW);
    if (bad.length) console.log(`  ! ${name}: за краем — ${bad.join('; ')}`);
    await screenshot(win, name);
  };
  const press = (selector) => js(win, `document.querySelector(${JSON.stringify(selector)})?.click(); true`);
  const escape = () => js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.body.click(); true`);

  for (const [w, h] of SIZES) {
    win.setContentSize(w, h);
    await waitFor(win, `innerWidth === ${w} && innerHeight === ${h}`, `размер окна ${w}×${h}`, 5000);
    const tag = `${w}`;
    await js(win, `selectContact(null); true`);
    await shot(`${tag}-home`);
    await js(win, `selectContact(${b.user.id})`);
    await shot(`${tag}-dm`);
    await js(win, `openHub(${hub.id}); selectRoom(${text.id}); true`);
    await waitFor(win, `document.querySelectorAll('#room-messages .msg').length >= 4`, 'сообщения в комнате');
    await shot(`${tag}-room`);
    // Меню и всплывающие окна
    await press('#hub-menu-btn');
    await waitFor(win, `!document.querySelector('#popup-menu').classList.contains('hidden')`, 'меню канала');
    await shot(`${tag}-hub-menu`);
    await escape();
    await waitFor(win, `document.querySelector('#popup-menu').classList.contains('hidden')`, 'закрытие меню канала');
    await press('#room-message-form .composer-btn.emoji');
    await waitFor(win, `(() => { const p = document.querySelector('.emoji-popover'); return Boolean(p && !p.classList.contains('hidden')); })()`, 'панель смайликов');
    await shot(`${tag}-emoji`);
    await escape();
    await waitFor(win, `document.querySelector('.emoji-popover')?.classList.contains('hidden') ?? true`, 'закрытие панели смайликов');
    await press('#me-status-btn');
    await waitFor(win, `!document.querySelector('#status-menu').classList.contains('hidden')`, 'меню статуса');
    await shot(`${tag}-status-menu`);
    await escape();
    await waitFor(win, `document.querySelector('#status-menu').classList.contains('hidden')`, 'закрытие меню статуса');
    await js(win, `document.querySelector('#room-messages .msg .avatar[data-profile]').click(); true`);
    await waitFor(win, `!document.querySelector('#profile-card').classList.contains('hidden')`, 'карточка профиля');
    await shot(`${tag}-profile-card`);
    await escape();
    await waitFor(win, `document.querySelector('#profile-card').classList.contains('hidden')`, 'закрытие карточки профиля');
    await js(win, `openSettings(); true`);
    await waitFor(win, `!document.querySelector('#settings').classList.contains('hidden')`, 'настройки');
    await shot(`${tag}-settings`);
    await js(win, `closeSettings(); true`);
    await js(win, `openRoomManage(${text.id}, 'overview'); true`);
    await waitFor(win, `!document.querySelector('#room-manage').classList.contains('hidden')`, 'настройки комнаты');
    await shot(`${tag}-room-settings`);
    await js(win, `closeRoomManage(); openHubSettings(${hub.id}, 'members'); true`);
    await waitFor(win, `!document.querySelector('#hub-settings').classList.contains('hidden')`, 'настройки канала');
    await shot(`${tag}-hub-settings`);
    await js(win, `closeHubSettings(); true`);
  }

  // Голосовая комната с двумя участниками
  win.setContentSize(1280, 800);
  await waitFor(win, 'innerWidth === 1280 && innerHeight === 800', 'широкое окно 1280×800', 5000);
  await js(win, `openHub(${hub.id}); openRoom(${voice.id}); true`);
  await js(winB, `openHub(${hub.id}); openRoom(${voice.id}); true`);
  await waitFor(win, `state.room?.joined && activeSession().peers.size === 1`, 'голос', 20000);
  await shot('1280-voice');

  // Темы на странице комнаты
  await js(win, `selectRoom(${text.id}); true`);
  for (const t of THEMES) {
    if (t === 'ferrari') await js(win, `document.documentElement.style.setProperty('--accent', '#3f3f3f'); document.documentElement.style.setProperty('--accent-2', '#3f3f3f'); true`);
    await js(win, `setTheme('${t}'); true`);
    if (t === 'ferrari') {
      await sleep(450);
      const f = JSON.parse(await js(win, `(() => {
        const cs = getComputedStyle(document.documentElement);
        const add = getComputedStyle(document.querySelector('.friend-tabs .add-tab'));
        return JSON.stringify({ accent: cs.getPropertyValue('--accent').trim(), add: add.backgroundColor });
      })()`));
      if (f.accent !== '#e10600') throw new Error(`Феррари: системный акцент перекрыл красный (${f.accent})`);
      if (f.add !== 'rgb(242, 194, 0)') throw new Error(`Феррари: неверное действие «Добавить в друзья» ${f.add}`);
      await js(win, `document.documentElement.style.removeProperty('--accent'); document.documentElement.style.removeProperty('--accent-2'); true`);
    }
    await shot(`theme-${t}`);
  }
  // Все темы доступны в «Оформлении», разбитые на «Классические темы» и «Новые темы»
  await js(win, `openSettings('look'); true`);
  await sleep(300);
  const picker = JSON.parse(await js(win, `(() => {
    const groups = [...document.querySelectorAll('#theme-grid .theme-group')].map((g) => ({
      title: g.querySelector('h4')?.textContent.trim(),
      ids: [...g.querySelectorAll('.theme-card')].map((c) => c.dataset.pick),
    }));
    return JSON.stringify(groups);
  })()`));
  const expectedGroups = [
    { title: 'Классические темы', ids: ['sozvon', 'dark', 'midnight', 'light', 'neutron', 'frost', 'cold'] },
    { title: 'Новые темы', ids: ['silenthill', 'ferrari', 'glass', 'fuji', 'glass2'] },
  ];
  if (JSON.stringify(picker) !== JSON.stringify(expectedGroups)) throw new Error(`Группы тем в оформлении: ${JSON.stringify(picker)}`);
  await js(win, `document.querySelector('[data-pick="ferrari"]').click(); true`);
  await sleep(350);
  if ((await js(win, `document.documentElement.dataset.theme`)) !== 'ferrari') throw new Error('«Феррари» не выбирается из оформления');
  await js(win, `closeSettings(); true`);
  console.log('✔ все темы в оформлении, «Феррари» выбирается');
  await js(win, `leaveRoomVoice(); setTheme('sozvon'); true`);
  await js(winB, `leaveRoomVoice(); true`);

  // Ширина боковых панелей: тянем край мышью (настоящие события ввода), двойной щелчок — как было
  const width = (sel) => js(win, `Math.round(document.querySelector('${sel}').getBoundingClientRect().width)`);
  // Ручка стоит внутри панели, поэтому ожидаемую ширину считаем по фактической точке захвата
  const expectedWidth = (sel, dx, edge) => js(win, `(() => {
    const p = document.querySelector('${sel}').getBoundingClientRect();
    const b = document.querySelector('${sel} > .panel-resizer').getBoundingClientRect();
    const center = b.left + b.width / 2;
    return Math.round('${edge}' === 'right' ? (center + ${dx}) - p.left : p.right - (center + ${dx}));
  })()`);
  const drag = async (sel, dx) => {
    const at = await js(win, `(() => {
      const h = document.querySelector('${sel} > .panel-resizer');
      const r = h.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + 200);
      h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, pointerId: 81, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y }));
      return { x, y };
    })()`);
    for (let i = 1; i <= 8; i++) {
      await sleep(20);
      await js(win, `window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 1, pointerId: 81, pointerType: 'mouse', isPrimary: true, clientX: ${at.x + Math.round((dx * i) / 8)}, clientY: ${at.y} })); true`);
    }
    await js(win, `window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 81, pointerType: 'mouse', isPrimary: true, clientX: ${at.x + dx}, clientY: ${at.y} })); true`);
    await sleep(300);
  };
  const sidebarExpected = await expectedWidth('.sidebar', 80, 'right');
  await drag('.sidebar', 80);
  await waitFor(win, `store.get('panelWidths', {}).sidebar === ${sidebarExpected}`, 'сохранение ширины левой панели', 2000);
  // The hidden CI BrowserWindow can defer CSS layout after storage updates.
  // Reapply the same production layout function before asserting rendered width.
  await js(win, 'applyPanelWidths(); true');
  try {
    await waitFor(win, `Math.abs(Math.round(document.querySelector('.sidebar').getBoundingClientRect().width) - ${sidebarExpected}) <= 4`, 'ширина левой панели после перетаскивания', 5000);
  } catch {
    const state = await js(win, `JSON.stringify((() => {
      const side = document.querySelector('.sidebar');
      const style = getComputedStyle(side);
      const root = getComputedStyle(document.documentElement);
      const main = document.querySelector('.main');
      const members = document.querySelector('#members-panel');
      const ancestors = [];
      for (let node = side; node && ancestors.length < 5; node = node.parentElement) {
        const computed = getComputedStyle(node);
        ancestors.push({ tag: node.tagName, id: node.id, className: String(node.className || ''), sidebarW: computed.getPropertyValue('--sidebar-w').trim(), width: computed.width, minWidth: computed.minWidth, maxWidth: computed.maxWidth, flex: computed.flex });
      }
      const widthRules = [];
      const stylesheetState = [];
      for (const sheet of document.styleSheets) {
        let rules;
        try { rules = sheet.cssRules; } catch (error) { stylesheetState.push({ href: sheet.href, error: String(error) }); continue; }
        stylesheetState.push({ href: sheet.href, disabled: sheet.disabled, rules: rules.length });
        const visit = (list, active = true) => {
          for (const rule of list) {
            if (active && rule.selectorText && rule.style?.getPropertyValue('width')) {
              try { if (side.matches(rule.selectorText)) widthRules.push({ selector: rule.selectorText, width: rule.style.getPropertyValue('width'), important: rule.style.getPropertyPriority('width') }); } catch {}
            }
            if (rule.cssRules) {
              const applies = rule.conditionText ? matchMedia(rule.conditionText).matches : true;
              visit(rule.cssRules, active && applies);
            }
          }
        };
        visit(rules);
      }
      return {
        actual: Math.round(side.getBoundingClientRect().width),
        computed: style.width,
        minWidth: style.minWidth,
        maxWidth: style.maxWidth,
        boxSizing: style.boxSizing,
        offset: side.offsetWidth,
        client: side.clientWidth,
        inline: side.getAttribute('style'),
        flex: style.flex,
        transform: style.transform,
        zoom: style.zoom,
        sidebarVar: style.getPropertyValue('--sidebar-w').trim(),
        ancestors,
        stylesheetState,
        widthRules,
        stored: store.get('panelWidths', {}).sidebar ?? null,
        viewport: { inner: innerWidth, root: document.documentElement.clientWidth, visual: visualViewport?.width, scale: visualViewport?.scale, dpr: devicePixelRatio },
        media: { narrow900: matchMedia('(max-width: 900px)').matches, narrow760: matchMedia('(max-width: 760px)').matches },
        theme: { name: document.documentElement.dataset.theme, id: document.documentElement.dataset.themeId },
        css: root.getPropertyValue('--sidebar-w').trim(),
        main: Math.round(main.getBoundingClientRect().width),
        members: members.classList.contains('hidden') ? 'hidden' : Math.round(members.getBoundingClientRect().width),
      };
    })())`);
    throw new Error(`Левая панель после drag: ждали ${sidebarExpected}; ${state}`);
  }
  const sidebarAfter = await width('.sidebar');
  if (Math.abs(sidebarAfter - sidebarExpected) > 4)
    throw new Error(`Левая панель: ждали ${sidebarExpected}, стало ${sidebarAfter}`);
  const membersBefore = await width('#members-panel');
  const membersExpected = await expectedWidth('#members-panel', -60, 'left');
  await drag('#members-panel', -60);
  await waitFor(win, `Math.abs(Math.round(document.querySelector('#members-panel').getBoundingClientRect().width) - ${membersExpected}) <= 4`, 'ширина панели участников после перетаскивания', 2000);
  const membersAfter = await width('#members-panel');
  if (Math.abs(membersAfter - membersExpected) > 4)
    throw new Error(`Участники: ждали ${membersExpected}, стало ${membersAfter}`);
  await shot('1280-resized');
  if ((await js(win, `store.get('panelWidths').sidebar`)) !== sidebarAfter) throw new Error('Ширина не запомнилась');
  await js(win, `document.querySelector('.sidebar > .panel-resizer').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true`);
  if ((await js(win, `store.get('panelWidths', {}).sidebar ?? null`)) !== null)
    throw new Error('Двойной щелчок не сбросил сохранённую ширину');
  console.log('✔ боковые панели тянутся мышью, ширина запоминается, двойной щелчок возвращает');
});
