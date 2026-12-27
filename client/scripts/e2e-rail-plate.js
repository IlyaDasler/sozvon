const fs = require('node:fs');
const path = require('node:path');
const { api, register, js, waitFor, sleep, openClient, runTest } = require('./e2e-lib');
runTest(async () => {
  const a = await register('rail' + Date.now().toString(36).slice(-5), 'Илья');
  const h1 = await api('POST', '/hubs', { name: 'Первый' }, a.token);
  const h2 = await api('POST', '/hubs', { name: 'Второй' }, a.token);
  const w = await openClient('railtest', a);
  await waitFor(w, 'e2eeReady()', 'вход');
  w.setSize(1084, 655);
  await sleep(500);
  await js(w, `openHub(${h1.id}); true`);
  await sleep(700);
  const info = await js(w, `(async () => {
    const rail = document.querySelector('#rail');
    const ind = rail?.querySelector(':scope > .glass-tab-indicator');
    const active = rail?.querySelector('.rail-item.active .rail-tile');
    const rect = (el) => el ? [el.id || el.dataset.hub || el.dataset.folder || '', ...['x', 'y', 'width', 'height'].map((key) => Math.round(el.getBoundingClientRect()[key]))] : null;
    const cs = ind && getComputedStyle(ind);
    const samples = [];
    for (let i = 0; i < 8; i++) {
      samples.push([Math.round(ind.getBoundingClientRect().y), getComputedStyle(ind).transform]);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return JSON.stringify({ has: !!ind, hidden: ind?.hidden, display: cs?.display, transition: cs?.transition, transform: ind?.style.transform, computedTransform: cs?.transform, samples, top: cs?.top, position: cs?.position, offsetTop: ind?.offsetTop, offsetParent: ind?.offsetParent?.id, rect: rect(ind), rail: rect(rail), active: rect(active), activeItems: [...rail.querySelectorAll('.rail-item.active')].map(rect), homeActive: document.querySelector('#rail-home-item').classList.contains('active'), scrollTop: document.querySelector('#rail-list').scrollTop, theme: document.documentElement.dataset.theme, themeId: document.documentElement.dataset.themeId });
  })()`);
  const artifactDir = process.env.E2E_ARTIFACT_DIR || path.join(__dirname, '..', 'e2e-logs', 'railplate');
  fs.mkdirSync(artifactDir, { recursive: true });
  fs.writeFileSync(path.join(artifactDir, 'info.json'), info);
  const p = path.join(artifactDir, 'active.png');
  fs.writeFileSync(p, (await w.webContents.capturePage()).toPNG());
  console.log('PLATE', info);
  const plate = JSON.parse(info);
  if (plate.active && plate.rect) {
    const dx = Math.abs(plate.active[1] - plate.rect[1]);
    const dy = Math.abs(plate.active[2] - plate.rect[2]);
    if (dx > 8 || dy > 8) throw new Error(`rail indicator does not track active tile: dx=${dx}, dy=${dy}`);
  }
});
