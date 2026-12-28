'use strict';
// Regression: a decorative image keeps did-finish-load pending, but the queue
// and playback controls must work from DOM readiness. All HTTPS is local.
const { WebContentsView, BrowserWindow, session, app } = require('electron');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { runTest, sleep } = require('./e2e-lib');
const { fixture } = require('./music-probe');
const { clientRoot } = require('./e2e-client-root');
const { createMusicPage } = require(require('node:path').join(clientRoot, 'music-window.js'));

app.on('web-contents-created', (_e, wc) => wc.setAudioMuted(true));

async function exercise(service, url) {
  const win = new BrowserWindow({
    show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  const start = Date.now();
  const log = (...args) => console.log(service, Date.now() - start, ...args);
  let pending = false;
  let loaded = false;
  const page = createMusicPage({
    session: {
      fromPartition(id, options) {
        const s = session.fromPartition(id, options);
        s.preconnect = () => {};
        s.protocol.handle('https', async req => {
          if (req.url.endsWith('/art.gif')) {
            pending = true;
            log('background asset delayed 12000 ms');
            await sleep(12000);
            pending = false;
            log('background asset complete');
            const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
            return new Response(gif, { headers: { 'content-type': 'image/gif' } });
          }
          const html = fixture(service, false) + '<img src="/art.gif">';
          return new Response(html, { headers: { 'content-type': 'text/html' } });
        });
        return s;
      }
    },
    WebContentsView: class extends WebContentsView {
      constructor(opts) {
        super(opts);
        this.webContents.on('dom-ready', () => log('DOM ready'));
        this.webContents.on('did-finish-load', () => { loaded = true; log('did-finish-load'); });
      }
    }
  });
  const id = randomUUID();
  async function command(action, track, playing, detail = {}) {
    const t = Date.now();
    const response = await page.clock(id, { volume: 0, action, track, ...detail });
    const latency = Date.now() - t;
    log(action, track, 'latency', latency);
    assert.ok(response && !response.failed && !response.superseded && response.changed !== false);
    assert.ok(latency < 1000, 'Command blocked by a non-essential resource');
    for (let i = 0; i < 20; i++) {
      await sleep(50);
      const sample = await page.clock(id, { volume: 0 });
      if (sample?.track === track && sample.playing === playing && (!playing || sample.position > 0)) {
        assert.ok(pending && !loaded, 'Controls must work while the image is still loading');
        return log('confirmed', track, playing, sample.position);
      }
    }
    assert.fail('Transport was not confirmed ' + track + ' ' + playing);
  }
  try {
    assert.ok(await page.open(url, win, { id, personal: true }));
    let tested = false;
    while (Date.now() - start < 14500) {
      const sample = await page.clock(id, { volume: 0 });
      assert.ok(!sample?.failed, 'Slow image caused player failure');
      if (!tested && sample?.queue?.length === 3) {
        log('firstQueue');
        assert.ok(Date.now() - start < 3000, 'Pending image prevented queue display');
        for (const track of ['1', '3', '2']) {
          await command('pick', track, true, { index: Number(track) - 1 });
        }
        await command('toggle', '2', false, { playing: false });
        await command('toggle', '2', true, { playing: true });
        tested = true;
      }
      if (loaded && tested) {
        assert.equal(sample.track, '2');
        assert.equal(sample.playing, true);
        return;
      }
      await sleep(440);
    }
    assert.fail('Timed out waiting for queue and background image');
  } finally {
    page.close();
    win.destroy();
  }
}

runTest(async () => {
  assert.ok(!app.commandLine.hasSwitch('no-sandbox'));
  const results = await Promise.allSettled([
    exercise('ya', 'https://music.yandex.ru/album/56'),
    exercise('zv', 'https://zvuk.com/artist/123/tracks')
  ]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
});
