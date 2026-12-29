'use strict';
// Run via node scripts/run-e2e.js e2e-catalogue-player-volume.
// No network, provider, device, speaker, or existing desktop profile.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
for (const name of ['userData','sessionData']) {
  const dir = process.env[name === 'userData' ? 'SOZVON_E2E_USER_DATA' : 'SOZVON_E2E_SESSION_DATA'];
  assert.ok(dir && path.isAbsolute(dir) && path.basename(dir).includes('e2e-catalogue-player-volume-'));
  app.setPath(name, dir);
}
const read = file => readFileSync(path.join(__dirname, '../renderer', file + '.js'), 'utf8');
function part(file, begin, end) {
  const text = read(file);
  const i = text.indexOf(begin), j = text.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return text.slice(i,j);
}
const source = [
  part('app','const isSecret =','function migratedAudioSettings'),
  part('room-settings','function el(','function openRoomManage('),
  part('appearance','function paintRange(','function paintAllRanges('),
  read('studio/deck'), read('studio/stream-view'), read('call'),
].join('\n');

async function open(id, base='https://room.invalid') {
  const win = new BrowserWindow({ show:false, webPreferences:{ sandbox:true, contextIsolation:true } });
  win.webContents.setAudioMuted(true);
  await win.loadURL('https://fixture.invalid/');
  const run = script => win.webContents.executeJavaScript(script);
  await run(`
    const state={me:{id:${id}}}, Api={base:${JSON.stringify(base)}}, isWeb=false;
    const $=id=>document.getElementById(id);
    window.desktop={positionMusicPage(){}};
    ${source}
    const host=state.me.id===1;
    const monitor=new Audio(), music=new Audio(), mic=new Audio();
    const session=new MediaSession({settings:{}});
    session.peers.set(1,{id:1,audio:{roomMusic:music,mic}});
    session.setVolume(1,.73);
    const localLevel=value=>{if(host) monitor.volume=value;else session.listenMusic(1,value);};
    const player=OwlSurface.mount($('root'),'test',{
      url:'https://synthetic.invalid/album', catalogue:true, voice:{}, viewer:!host, relay:!host, localLevel
    });
    localLevel(player.volume);
    const level=document.querySelector('.owl-level input');
    function adjust(value) {
      level.value=value;
      level.dispatchEvent(new Event('input',{bubbles:true}));
    }
    function actual() {
      return [+level.value, level.nextElementSibling.textContent, player.volume,
        host?monitor.volume:music.volume, mic.volume];
    }
    async function render() {
      const ctx=new OfflineAudioContext(1,4800,48000);
      const signal=ctx.createConstantSource(),gain=ctx.createGain();
      signal.offset.value=.5;
      signal.connect(gain).connect(ctx.destination);
      OwlDeck.bind({ctx,gain,audio:new Audio()});
      signal.start();
      return (await ctx.startRendering()).getChannelData(0)[1200];
    }
    void 0;
  `);
  return {win,run};
}

app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  session.defaultSession.protocol.handle('https',req=>new Response(
    '<!doctype html><main id="root"></main><input id="owl-volume" type="range"><input id="owl-seek" type="range">',
    {status:req.url==='https://fixture.invalid/'?200:404,headers:{'content-type':'text/html;charset=utf-8',
      'content-security-policy':"default-src 'none'"}}));
  const check=async (page,value)=>{
    assert.deepEqual(await page.run('actual()'),[value,value+'%',value/100,value/100,.73]);
    assert.ok(Math.abs((await page.run('render()'))-value/200)<1e-6);
  };
  const a=await open(1), b=await open(2);
  await check(a,28); await check(b,28);
  await a.run('adjust(1)');await check(a,1);await check(b,28);
  await b.run('adjust(100)');await check(b,100);await check(a,1);
  await b.run('adjust(0)');await check(b,0);
  a.win.destroy();b.win.destroy();
  session.defaultSession.flushStorageData();
  const back=await open(2), again=await open(1), other=await open(1,'https://different.invalid');
  await check(back,0);await check(again,1);await check(other,28);
  await back.run('adjust(42)');await check(back,42);
  await again.run("state.me={id:2};adjust(93);$('owl-volume').value=83;$('owl-volume').dispatchEvent(new Event('input'))");
  assert.equal(await back.run('OwlDeck.savedLevel()'),42,'old controls must not change another profile');
  for(const page of [back,again,other]) page.win.destroy();
  console.log('Room player volume: two profiles, renderer restart, independent servers, offline gain OK');
  app.exit(0);
});
