// Optional headless Playwright check. The renderer and fonts come from disk,
// with no backend, profile, audio, or connection to a music service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const renderer = path.resolve(__dirname, '../renderer');
const read = file => fs.readFileSync(path.join(renderer, file), 'utf8');
const html = read('index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const helpers = read('room-settings.js');
const paint = read('appearance.js');

async function check(browser, width, height, view, textSize = 14) {
  const page = await browser.newPage({ viewport: { width, height }, offline: true });
  const origin = 'http://127.0.0.1';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const file = path.resolve(renderer, '.' + url.pathname);
    if (url.origin !== origin || !file.startsWith(renderer + path.sep)) return route.abort();
    if (url.pathname === '/index.html') return route.fulfill({ contentType: 'text/html', body: html });
    if (!fs.existsSync(file)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto(origin + '/index.html');
  await page.evaluate(size => {
    window.$ = id => document.getElementById(id);
    document.documentElement.dataset.theme = 'studio';
    document.documentElement.classList.add('is-win', 'calm');
    document.documentElement.style.setProperty('--fs-body', size + 'px');
    $('titlebar').append($('rail'));
    $('empty-state').classList.add('hidden');
    for (const id of ['main', 'members-panel', 'room-view', 'owl-player']) $(id).classList.remove('hidden');
    window.store = { get: () => ({}) };
    window.desktop = { musicLibrary() {}, positionMusicPage() {} };
    window.OwlDeck = { savedLevel: () => 28 };
  }, textSize);
  await page.evaluate('void 0;\n' + helpers.slice(helpers.indexOf('function el('), helpers.indexOf('function openRoomManage(')) +
    paint.slice(paint.indexOf('function paintRange('), paint.indexOf('function paintAllRanges(')) +
    'Object.assign(window, { el, smallButton, paintRange });');
  for (const file of ['panel-sizes.js', 'composer.js', 'studio/stream-view.js', 'studio/music-lists.js', 'studio/playlist.js']) {
    await page.addScriptTag({ url: origin + '/' + file });
  }
  await page.evaluate(async view => {
    new Composer($('room-message-form'), $('room-message-input'), () => {});
    $('owl-intro').textContent = 'Музыка и видео — для всех в этой голосовой';
    OwlSurface.action($('owl-invite'), 'headphones', 'Позвать Совона');
    OwlSurface.sourceTools($('owl-player'));
    const viewer = view === 'guest';
    const panel = $(viewer ? 'owl-offer' : 'owl-listen');
    panel.classList.remove('hidden');
    const item = { site: 'Звук · Исполнитель', service: 'Звук', resource: 'zv:test', url: location.href };
    const box = viewer ? panel : OwlPlaylist.card(item, true);
    if (viewer) {
      box.append(OwlSurface.serviceBrand(item), el('div', { className: 'owl-meta' },
        el('b', { textContent: item.site }), el('span', { textContent: 'Идёт эфир' })));
    } else {
      panel.append(box);
      box.querySelector('.owl-meta span').textContent = 'Идёт эфир';
      box.querySelector('.owl-sync').hidden = true;
      box.append(smallButton('Заменить ссылку', 'owl-replace'));
      if (view === 'mix') {
        item.sequence = { list: { name: 'Моя', entries: [{}, {}, {}] }, index: 0 };
        MusicLists.controls(box, item, true);
      }
    }
    box.append(smallButton('Закрыть', 'owl-close'));
    OwlSurface.toolbar(box);
    const surface = OwlSurface.mount(box, 'test', {
      url: item.url, catalogue: true, voice: {}, viewer, relay: viewer, roomToggle() {},
      control: async (action, data) => { window.pick = [action, data.index]; return { changed: true }; },
    });
    const queue = Array.from({ length: 50 }, (_, i) => ({
      id: String(i), title: 'Композиция ' + i, artist: 'Исполнитель', album: 'Альбом',
    }));
    surface.update({ queue, track: '0', playing: true, roomPlaying: true, position: 1000, duration: 183000 });
    await document.fonts.ready;
  }, view);
  await page.locator('.owl-list-toggle').click();
  const queue = page.locator('.owl-tracks');
  await queue.hover();
  await page.mouse.wheel(0, 4000);
  await page.waitForFunction(() => {
    const list = document.querySelector('.owl-tracks');
    return list.scrollHeight - list.clientHeight - list.scrollTop <= 1;
  }, null, { timeout: 2500 });
  if (height < 600) {
    // At very small heights, a wheel over the queue must also reach its parent.
    await page.mouse.wheel(0, 1000);
    await page.waitForFunction(() => {
      const list = document.querySelector('.owl-tracks');
      const panel = list.closest('#owl-listen,#owl-offer');
      return list.lastElementChild.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom + 1;
    }, null, { timeout: 2500 });
  }
  const metrics = await queue.evaluate(list => {
    const panel = list.closest('#owl-listen,#owl-offer');
    const outer = panel.getBoundingClientRect();
    const row = list.lastElementChild.getBoundingClientRect();
    const controls = panel.querySelector('.owl-playing').getBoundingClientRect();
    const button = list.lastElementChild.firstElementChild;
    const hit = document.elementFromPoint(row.left + row.width / 2, row.top + row.height / 2);
    return {
      panel: panel.id, width: panel.clientWidth, height: panel.clientHeight,
      overflow: panel.scrollHeight - panel.clientHeight, queue: list.clientHeight,
      row: row.height, clipped: Math.max(0, row.bottom - outer.bottom, outer.top - row.top),
      controlsVisible: controls.top >= outer.top && controls.bottom <= outer.bottom,
      selectable: button.contains(hit),
      listWidth: list.clientWidth,
      chatClipped: Math.max(0, $('room-message-form').getBoundingClientRect().bottom - $('room-view').getBoundingClientRect().bottom),
      sidebars: ['.sidebar', '#members-panel'].every(s => document.querySelector(s).clientWidth > 0),
      horizontal: panel.scrollWidth - panel.clientWidth,
    };
  });
  console.log(width, height, view, textSize, JSON.stringify(metrics));
  if (width > 900) assert.ok(metrics.sidebars);
  assert.ok(metrics.horizontal <= 1);
  assert.ok(metrics.selectable);
  assert.ok(metrics.listWidth > metrics.width - 115);
  assert.ok(metrics.queue >= metrics.row);
  assert.ok(metrics.clipped <= 1);
  assert.ok(metrics.chatClipped <= 1);
  if (height >= 620) {
    assert.ok(metrics.controlsVisible);
    assert.ok(metrics.overflow <= 1);
  }
  if (width === 1102 && height === 721) assert.ok(metrics.queue >= 2 * metrics.row);
  await queue.locator('button').last().click({ timeout: 2500 });
  assert.deepEqual(await page.evaluate(() => window.pick), ['pick', 49]);
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    for (const size of [[1102, 721], [1440, 900], [960, 620], [1102, 621], [820, 540]]) {
      for (const view of ['mix', 'guest', 'host']) await check(browser, ...size, view);
    }
    await check(browser, 1102, 721, 'mix', 19);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
