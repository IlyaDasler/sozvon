'use strict';
// Real browser, isolated test directory. Fulfill every page locally, including redirects.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {EventEmitter}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');
const {chromium}=require('playwright-core');
const {createMediaBrowser}=require('../media-browser');
const {createMusicPage}=require('../music-window');
const {parse}=require('../renderer/music-links');

function testPage(track){
  const key=track.includes('_')?'data-full-id':'data-track-id';
  return '<!doctype html><meta charset="utf-8">'+
    '<div class="audio_row audio_row_current" '+key+'="'+track+'"><span data-testid="track-title">Synthetic</span>'+
    '<button aria-label="Play" onclick="document.querySelector(\'audio\').play()">Play</button></div>'+
    '<audio loop '+key+'="'+track+'"></audio><script>'+
    'if(localStorage.saved)document.body.insertAdjacentHTML("beforeend",\'<button id="top_profile_link">Profile</button>\');'+
    'const v=new DataView(new ArrayBuffer(48044));'+
    'for(const [offset,s] of [[0,"RIFF"],[8,"WAVEfmt "],[36,"data"]])for(let i=0;i<s.length;i++)v.setUint8(offset+i,s.charCodeAt(i));'+
    'for(const [offset,n] of [[4,48036],[16,16],[24,48000],[28,48000],[40,48000]])v.setUint32(offset,n,true);'+
    'for(const [offset,n] of [[20,1],[22,1],[32,1],[34,8]])v.setUint16(offset,n,true);'+
    'for(let i=0;i<48000;i++)v.setUint8(44+i,128+64*Math.sin(2*Math.PI*440*i/48000));'+
    'document.querySelector("audio").src=URL.createObjectURL(new Blob([v.buffer],{type:"audio/wav"}));</script>';
}
async function eventually(fn,ok,name){
  let x;
  for(let n=0;n<40;n++){
    x=await fn();
    if(ok(x))return x;
    await sleep(175);
  }
  throw Error(name+' '+JSON.stringify(x)?.slice(0,800));
}
async function check(engine){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sv-fixture-'));
  let track,ctx,connected=0;
  const driver={async launchPersistentContext(folder,options){
    ctx=await chromium.launchPersistentContext(folder,{...options,headless:true,serviceWorkers:'block'});
    await ctx.route('**/*',r=>r.fulfill({contentType:'text/html',body:testPage(track)}));
    return ctx;
  }};
  const browser=createMediaBrowser({root:()=>dir,driver,available:()=>[engine]});
  const session={fromPartition:()=>Object.assign(new EventEmitter(),{
    cookies:{async flushStore(){}},async clearCache(){},flushStorageData(){},
    setPermissionRequestHandler(){},setPermissionCheckHandler(){},webRequest:{onBeforeRequest(){}}
  })};
  const api=createMusicPage({session,browser,BrowserWindow:class {}});
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,webContents:{
    isDestroyed:()=>false,send:event=>{if(event==='music-page:connected')connected++;}
  }});
  try {
    api.account('https://app.example.org',17);
    assert.ok(api.selectBrowser(engine));
    async function play(url,t,saved=false){
      track=t;
      const id=randomUUID(),resource=parse(url).resource;
      const opened=await api.open(url,parent,{id,resource,viewer:false,roomAudio:true});
      assert.ok(opened?.browserAudio);
      const poll=()=>api.clock(id,{});
      const initial=await eventually(poll,x=>x?.queue?.length,'queue '+resource);
      assert.equal(await ctx.pages()[0].evaluate(()=>!!localStorage.saved),saved);
      assert.equal(api.audioSource(id,parent.webContents),null);
      assert.ok(!initial.auth && !initial.challenge);
      await api.clock(id,{action:'pick',track,index:0});
      await eventually(poll,x=>x?.playing && x.track===track,'play '+resource);
      console.log(engine,resource,saved?'linked':'guest','playing');
      api.close();
    }
    const vk='https://vk.ru/music/playlist/42_7';
    await play(vk,'42_7');
    assert.ok(await api.connect('vk',parent));
    const guest=ctx.pages()[0];
    await guest.waitForSelector('audio',{state:'attached'});
    await sleep(1600);
    assert.equal(connected,0);
    assert.ok(!guest.isClosed(),'guest must not count as a successful login');
    await guest.evaluate(()=>{
      localStorage.saved='ok';
      document.body.insertAdjacentHTML('beforeend','<button id="top_profile_link">Profile</button>');
    });
    await eventually(()=>connected,x=>x===1,'login');
    assert.equal(ctx.pages().length,0);
    await play(vk,'42_7',true);
    await play('https://music.yandex.ru/album/234','123');
    await play('https://zvuk.com/artist/123','123');
    api.account('https://app.example.org',18);
    assert.ok(api.selectBrowser(engine));
    assert.equal(browser.status('vk'),'offline');
    await play(vk,'42_7');
    api.account('https://app.example.org',17);
    assert.equal(browser.status('vk'),'saved');
    assert.equal(await api.forget('vk'),true);
    assert.equal(browser.status('vk'),'offline');
    await play(vk,'42_7');
  } finally{
    await api.shutdown();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}
(async()=>{for(const engine of ['edge','chrome'])await check(engine);})().catch(err=>{console.error(err);process.exitCode=1;});
