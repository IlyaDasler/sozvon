// Optional headless Playwright check of the actual WebContentsView slot.
// No provider page is opened. All renderer assets load from disk.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const renderer = path.resolve(__dirname, '../renderer');
const read = file => fs.readFileSync(path.join(renderer, file), 'utf8');
const html = read('index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const helpers = read('room-settings.js');
const origin = 'http://127.0.0.1';

async function check(browser, width, height, voice) {
  const page = await browser.newPage({ viewport: { width, height }, offline: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const file = path.resolve(renderer, '.' + url.pathname);
    if (url.origin !== origin || !file.startsWith(renderer + path.sep)) return route.abort();
    if (url.pathname === '/index.html') return route.fulfill({ contentType: 'text/html', body: html });
    if (!fs.existsSync(file)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto(origin + '/index.html');
  await page.evaluate(voice => {
    window.$ = id => document.getElementById(id);
    document.documentElement.dataset.theme = 'studio';
    document.documentElement.classList.add('is-win', 'calm');
    $('titlebar').append($('rail'));
    $('empty-state').classList.toggle('hidden', voice);
    for (const id of voice ? ['main','members-panel','room-view','owl-player','owl-listen'] :
      ['main','sovon-dialog','personal-online']) $(id).classList.remove('hidden');
    window.store = { get: () => ({}) };
    window.settingsOpen = () => false;
    window.state = { selectedRoomId:1, sovonOpen:!voice };
    window.desktop = { screen(){}, openMusicPage(){}, positionMusicPage(_id,rect){window.bounds=rect;} };
    window.OwlDeck = { savedLevel: () => 28 };
  }, voice);
  await page.evaluate('void 0;\n' + helpers.slice(helpers.indexOf('function el('), helpers.indexOf('function openRoomManage(')) +
    'Object.assign(window, { el, smallButton });');
  for (const file of ['panel-sizes.js','music-links.js','studio/stream-view.js','studio/playlist.js','mascot.js','studio/sovon-companion.js']) {
    await page.addScriptTag({ url: origin + '/' + file });
  }
  await page.evaluate(async voice => {
    const item = { site:'Страница с видео', website:true, url:'https://media.example.org/one' };
    const box = OwlPlaylist.card(item,voice,false,!voice);
    $(voice?'owl-listen':'personal-online').append(box);
    for (const b of box.querySelectorAll('.owl-sync,.owl-window')) b.hidden=true;
    box.querySelector('.owl-meta span').textContent='Пройди проверку здесь или выбери «Окно проверки».';
    box.append(smallButton('Заменить ссылку','owl-replace'),smallButton('Закрыть','owl-close'));
    OwlSurface.toolbar(box);
    if (voice) SovonCompanion.room(box.querySelector('.owl-meta'),'cinema');
    const surface=OwlSurface.mount(box,'test',{url:item.url,website:true,
      ...(voice?{voice:{roomId:1},chooseWindow(){}}:{})});
    let time=100;
    Date.now=()=>time;
    window.advance=ms=>{time+=ms;surface.update({challenge:true,waiting:true});};
    surface.update({waiting:true});
    await document.fonts.ready;
  }, voice);
  const measure=async()=>{
    await page.evaluate(()=>new Promise(resolve=>{
      const start=performance.now();
      function frame(){if(performance.now()-start>100) resolve();else requestAnimationFrame(frame);}
      frame();
    }));
    return page.evaluate(()=>{
      const screen=document.querySelector('.owl-screen');
      const r=screen.getBoundingClientRect();
      return { w:r.width, h:r.height, y:r.top, visible:!!window.bounds &&
        window.bounds.height===r.height && window.bounds.y===r.top,
        browser:document.querySelector('.owl-check-browser')?.offsetWidth>0 };
    });
  };
  const initial=await measure();
  await page.evaluate(()=>advance(0));
  const before=await measure();
  await page.evaluate(()=>advance(8100));
  const after=await measure();
  await page.locator('.owl-verify').click({timeout:2000});
  const modal=await measure();
  await page.locator('.owl-check-back').click({timeout:2000});
  await page.evaluate(()=>advance(420));
  const returned=await measure();
  await page.close();
  const context=width+'×'+height+(voice?' room':' private');
  assert.deepEqual(errors,[]);
  assert.ok(!before.browser && after.browser);
  for (const [phase,rect] of Object.entries({initial,before,after,modal,returned}))
    assert.ok(rect.visible && rect.w>120 && rect.h>72,context+' '+phase+': '+JSON.stringify(rect));
  assert.equal(after.h,before.h);
  assert.equal(after.y,before.y);
  assert.equal(returned.h,before.h);
  assert.equal(returned.y,before.y);
  console.log(context,'OK',Math.round(after.h),'px inline,',Math.round(modal.h),'px expanded');
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  try {
    for (const [w,h] of [[960,620],[820,540],[960,540],[1102,721],[960,821],[1440,900]])
      for (const voice of [false,true]) await check(browser,w,h,voice);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
