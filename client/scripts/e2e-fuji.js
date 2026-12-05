// Фуджи: отдельная японская тема на стеклянном движке, динамический пейзаж
// по времени суток и активный указатель в рейле каналов.
const { api, register, js, waitFor, sleep, openClient, showE2EWindow, runTest } = require('./e2e-lib');

runTest(async () => {
  const a = await register('fj' + Date.now().toString(36).slice(-4), 'Аня');
  const hub = await api('POST', '/hubs', { name: 'Фуджи' }, a.token);
  const hub2 = await api('POST', '/hubs', { name: 'Киото' }, a.token);
  await api('POST', '/rooms', { hubId: hub.id, name: 'Ворота в Киото', kind: 'text' }, a.token);
  const w = await openClient('fj', a);
  await sleep(1000);
  w.setSize(1084, 655);
  showE2EWindow(w);
  w.webContents.setBackgroundThrottling(false);
  await js(w, `setTheme('fuji'); openHub(${hub.id}); true`);
  await sleep(900);

  const theme = await js(w, `JSON.stringify({theme:document.documentElement.dataset.theme, id:document.documentElement.dataset.themeId, accent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()})`);
  const t = JSON.parse(theme);
  if (t.theme !== 'glass' || t.id !== 'fuji') throw new Error(`Фуджи не включилась: ${theme}`);
  if (!t.accent || t.accent.toLowerCase() === '#000000') throw new Error(`У Фуджи нет акцента: ${t.accent}`);

  // Четыре кадра подключаются к фону без перезагрузки.
  const expectedScene = { dawn: 'fuji-dawn.jpg', morning: 'fuji-dawn.jpg', day: 'fuji-day.jpg', sunset: 'fuji-sunset.jpg', night: 'fuji-night.jpg' };
  for (const phase of ['dawn', 'morning', 'day', 'sunset', 'night']) {
    await js(w, `sozvonDaypart.show('${phase}'); true`);
    await sleep(120);
    const state = await js(w, `JSON.stringify({phase:document.documentElement.dataset.daypart, bg:[...document.querySelectorAll('.lg-aurora')].map(e=>e.style.getPropertyValue('--scene')).join(' ')})`);
    const s = JSON.parse(state);
    if (s.phase !== phase || !s.bg.includes(expectedScene[phase])) throw new Error(`Фаза ${phase} не применилась: ${state}`);
  }

  // Один и тот же указатель переезжает с верхнего раздела на канал,
  // а не остаётся отдельной плашкой только в списке каналов.
  await js(w, `selectContact(null); true`);
  await sleep(350);
  await waitFor(w, `Boolean(document.querySelector('#rail-home-item.active')) && !document.querySelector('#rail-list .rail-item.active')`, 'активный раздел «Друзья» в рейле');
  await sleep(80);
  const homeMarker = await js(w, `(() => { const h=document.querySelector('#rail-home-item.active'); const i=document.querySelector('#rail > .glass-tab-indicator'); const a=document.querySelector('#rail .rail-item.active .rail-tile'); const r=document.querySelector('#rail').getBoundingClientRect(); return JSON.stringify({home:Boolean(h), hidden:i?.hidden !== false, y:i?.getBoundingClientRect().y || 0, transform:i?.style.transform, active:a?.className, activeY:a?.getBoundingClientRect().y, activeHub:a?.closest('[data-hub]')?.dataset.hub, view:state.view, rootTop:r.top, rootScroll:document.querySelector('#rail').scrollTop, activeRelative:a?.getBoundingClientRect().top-r.top, debug:document.querySelector('#rail').dataset.glassTabsDebug, hubsLoaded:state.hubsLoaded, hubItems:[...document.querySelectorAll('#rail [data-hub]')].map(e=>e.dataset.hub), theme:document.documentElement.dataset.theme, themeId:document.documentElement.dataset.themeId}); })()`);
  const hm = JSON.parse(homeMarker);
  if (!hm.home || hm.hidden) throw new Error(`верхний раздел не подсвечен: ${homeMarker}`);
  if (Math.abs(hm.y - (hm.activeY - 7)) > 2) throw new Error(`указатель не совпал с «Друзьями»: ${homeMarker}`);
  await js(w, `openHub(${hub.id}); true`);
  await waitFor(w, `Boolean(document.querySelector('#rail [data-hub="${hub.id}"].active')) && !document.querySelector('#rail-home-item.active')`, 'активный канал в рейле');
  await sleep(80);
  const hubMarker = await js(w, `(() => { const i=document.querySelector('#rail > .glass-tab-indicator'); const a=document.querySelector('#rail .rail-item.active .rail-tile'); const root=document.querySelector('#rail'); const r=root.getBoundingClientRect(); const ir=i?.getBoundingClientRect(); return JSON.stringify({hidden:i?.hidden !== false, y:ir?.y || 0, transform:i?.style.transform, cssTop:i&&getComputedStyle(i).top, offsetParent:i?.offsetParent?.id, offsetTop:i?.offsetTop, active:a?.className, activeY:a?.getBoundingClientRect().y, activeHub:a?.closest('[data-hub]')?.dataset.hub, view:state.view, refresh:root.dataset.glassTabsRefresh, rootTop:r.top, rootScroll:root.scrollTop, activeRelative:a?.getBoundingClientRect().top-r.top, debug:root.dataset.glassTabsDebug, theme:document.documentElement.dataset.theme, themeId:document.documentElement.dataset.themeId}); })()`);
  const hm2 = JSON.parse(hubMarker);
  if (hm2.hidden || hm2.y <= hm.y) throw new Error(`указатель не переехал с верхнего раздела: ${homeMarker} -> ${hubMarker}`);
  if (Math.abs(hm2.y - (hm2.activeY - 7)) > 2) throw new Error(`указатель не совпал с каналом: ${hubMarker}`);

  // Указатель рейла виден и в Фуджи, и в «Глубине»; раскрытая папка тоже
  // остаётся выделенным разделом, а не теряет подсветку.
  for (const id of ['fuji', 'sozvon']) {
    await js(w, `setTheme('${id}'); store.set('rail:' + state.me.id, { items: [{ folder: 'f-test', name: 'Тест', hubs: [${hub.id}, ${hub2.id}], collapsed: false }] }); renderRail(); true`);
    await sleep(500);
    const rail = await js(w, `(() => { const head=document.querySelector('.rail-item.folder-head.active'); const ind=document.querySelector('#rail > .glass-tab-indicator'); return JSON.stringify({head:Boolean(head), hidden:ind?.hidden !== false, width:ind?.style.width || ''}); })()`);
    const r = JSON.parse(rail);
    if (!r.head) throw new Error(`В ${id} папка не стала активным разделом`);
    if (r.hidden) throw new Error(`В ${id} указатель рейла не появился`);
  }

  // Фуджи есть в группе «Новые темы».
  await js(w, `openSettings('look'); true`);
  await sleep(400);
  const groups = await js(w, `JSON.stringify([...document.querySelectorAll('#theme-grid .theme-group')].map(g=>({title:g.querySelector('h4')?.textContent, ids:[...g.querySelectorAll('.theme-card')].map(c=>c.dataset.pick)})))`);
  const g = JSON.parse(groups).find((x) => x.title === 'Новые темы');
  if (!g?.ids.includes('fuji')) throw new Error(`Фуджи нет в «Новых темах»: ${groups}`);
});
