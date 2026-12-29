'use strict';
// node scripts/e2e-browser-playback.js msedge  (or chrome)
// No network, speakers, personal browser profile or media files required.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { createPlayback } = require('../browser-playback');

async function main() {
  const channel = process.argv[2] || 'msedge';
  assert.ok(['msedge', 'chrome'].includes(channel));
  const browser = await chromium.launch({
    channel, headless: true, chromiumSandbox: true,
    args: ['--mute-audio', '--disable-background-networking', '--disable-notifications']
  });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => {
      const address = route.request().url();
      const body = {
        'https://parent.invalid/': '<iframe width="720" height="490" src="https://child.invalid/"></iframe>',
        'https://child.invalid/': '<iframe width="650" height="400" src="https://player.invalid/"></iframe>',
        'https://player.invalid/': '<div><video muted playsinline loop width="320" height="180"></video></div>'
      }[address];
      return body ? route.fulfill({ contentType: 'text/html', body }) : route.abort();
    });
    await page.goto('https://parent.invalid/');
    const frame = page.frame({ url: 'https://player.invalid/' });
    await frame.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const draw = canvas.getContext('2d');
      const stream = canvas.captureStream(20);
      const record = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
      const chunks = [];
      record.ondataavailable = e => chunks.push(e.data);
      const complete = new Promise(resolve => { record.onstop = resolve; });
      record.start();
      for (let i=0; i<20; i++) {
        draw.fillStyle = i % 2 ? 'red' : 'green';
        draw.fillRect(0,0,320,180);
        await new Promise(resolve => setTimeout(resolve, 55));
      }
      record.stop();
      await complete;
      stream.getTracks().forEach(t => t.stop());
      window.video = document.querySelector('video');
      window.recording = new Blob(chunks, { type: 'video/webm' });
      video.src = URL.createObjectURL(recording);
      await video.play();
    });
    const paused = () => frame.evaluate(() => video.paused);
    let active = true;
    const set = createPlayback(page, () => active);
    await page.evaluate(() => { document.querySelector('iframe').hidden = true; });
    assert.equal(await set(false), false);
    assert.equal(await paused(), false);
    await page.evaluate(() => { document.querySelector('iframe').hidden = false; });
    await frame.evaluate(() => { video.parentNode.className = 'ad-showing'; });
    assert.equal(await set(false), false);
    assert.equal(await paused(), false);
    await frame.evaluate(async () => {
      video.parentNode.className = '';
      window.extra = video.cloneNode();
      extra.muted = true;
      document.body.append(extra);
      await extra.play();
    });
    assert.equal(await set(false), false);
    assert.equal(await paused(), false);
    await frame.evaluate(() => { extra.remove(); });
    await frame.waitForFunction(() => video.readyState >= 2 && !video.paused && !video.seeking, null, { timeout: 2000 });
    assert.equal(await set(false), true);
    assert.equal(await paused(), true);
    active = false;
    assert.equal(await set(true), false);
    assert.equal(await paused(), true);
    active = true;
    assert.equal(await set(true), true);
    assert.equal(await paused(), false);
    assert.equal(await set(false), true);
    await frame.evaluate(async () => {
      video.src = URL.createObjectURL(recording);
      await new Promise(resolve => video.onloadeddata = resolve);
    });
    assert.equal(await set(true), false);
    assert.equal(await paused(), true);
    assert.equal(await createPlayback(page, () => true)(true), false);
    await frame.evaluate(() => video.play());
    const replace = createPlayback(page, () => true);
    assert.equal(await replace(false), true);
    await frame.evaluate(() => {
      video.replaceWith(extra);
      window.video = extra;
      video.pause();
    });
    assert.equal(await replace(true), false);
    assert.equal(await paused(), true);
    console.log(channel + ' OK: nested cross-origin video, visibility, ad, ambiguity, pause, revoke, resume, source and element replacement');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
