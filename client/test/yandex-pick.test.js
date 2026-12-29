'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const vm=require('node:vm');
const {createMusicPage}=require('../music-window');

// Run the actual isolated-world code on two synthetic rows. No network,
// user profile or media is involved.
async function fixture(t) {
  const clicks=[],attempts=[];
  const rows=['7','9'].map(id=>{
    const button={
      disabled:id==='7',isConnected:true,getAttribute:()=>null,closest:()=>null,
      getClientRects:()=>[{}],getBoundingClientRect:()=>({left:0,top:0,width:20,height:20}),
      scrollIntoView(){},dispatchEvent(e){if(e.type==='click') clicks.push(id);}
    };
    return {
      button,isConnected:true,getAttribute:key=>key==='data-track-id'?id:null,
      closest(selector){return selector.includes('[data-track-id]')?this:null;},
      matches:()=>false,querySelector(selector){return this.querySelectorAll(selector)[0];},
      querySelectorAll:selector=>selector.includes('audio_row_play_button')?[button]:[]
    };
  });
  const location=new URL('https://music.yandex.ru/album/42');
  const world=vm.createContext({
    location,URL,navigator:{},performance,Date,Event,MouseEvent:Event,PointerEvent:Event,
    getComputedStyle:()=>({visibility:'visible'}),
    document:{
      addEventListener(){},dispatchEvent(){},querySelector:()=>null,
      querySelectorAll:selector=>selector.startsWith('[data-audio],')?rows:[]
    }
  });
  let wc;
  class WebContentsView {
    constructor(){
      wc=this.webContents=Object.assign(new EventEmitter(),{
        id:1,getURL:()=>location.href,setAudioMuted(){},async loadURL(){},
        setWindowOpenHandler(){},isDestroyed:()=>!!this.gone,close:()=>{this.gone=true;},
        isLoadingMainFrame:()=>false,
        async executeJavaScriptInIsolatedWorld(_, [{code}],gesture){
          const result=vm.runInContext(code,world);
          if (gesture) attempts.push(result);
          return result;
        }
      });
    }
    setVisible(){} getVisible(){return false;} setBounds(){}
  }
  const storage=Object.assign(new EventEmitter(),{
    setPermissionCheckHandler(){},setPermissionRequestHandler(){},async clearStorageData(){},
    webRequest:{onBeforeRequest(){},onBeforeSendHeaders(){},onResponseStarted(){},onErrorOccurred(){}}
  });
  const page=createMusicPage({WebContentsView,session:{fromPartition:()=>storage}});
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,getContentSize:()=>[1200,860],
    webContents:{getZoomFactor:()=>1},contentView:{addChildView(){},removeChildView(){}}});
  const id=randomUUID();
  t.after(()=>page.shutdown());
  assert.ok(await page.open(location.href,parent,{id,personal:true}));
  wc.emit('dom-ready');
  const clock=command=>page.clock(id,command);
  const pick=index=>clock({action:'pick',track:['7','9'][index],index});
  return {clicks,attempts,rows,wc,clock,pick,close:()=>page.close(id)};
}

test('Yandex playlist track links without data attributes retain their queue index',async t=>{
  const {rows,clock,pick,clicks}=await fixture(t);
  const hrefs=['/playlists/lk.123/track/7','/playlist/playlist-42/track/9/?from=card'];
  rows.forEach((row,i)=>{row.getAttribute=key=>key==='href'?hrefs[i]:null;});
  const ids=async()=>Array.from((await clock({})).queue || [],r=>r.id);
  assert.deepEqual(await ids(),['7','9']);
  await pick(1);
  assert.deepEqual(clicks,['9']);
  hrefs[0]='https://other.invalid/playlists/lk.123/track/7';
  hrefs[1]='/playlists/abc/track/9/more';
  assert.deepEqual(await ids(),[]);
});

test('Yandex queue can arrive before Play is enabled, then activate exactly once',async t=>{
  const {clicks,attempts,rows,clock,pick}=await fixture(t);
  assert.deepEqual(Array.from((await clock({})).queue,r=>r.id),['7','9']);
  const pending=pick(0);
  assert.equal(attempts[0].awaitingControl,true);
  assert.deepEqual(await clock({}),{superseded:true});
  await clock({action:'level',volume:0.25});
  rows[0].button.disabled=false;
  assert.deepEqual(await pending,{changed:true,auth:false,challenge:false});
  assert.deepEqual(clicks,['7']);
  assert.equal(attempts.length,2);
});

for (const cancel of ['pick','close','reload']) test('Yandex pending pick is superseded by '+cancel,async t=>{
  const {clicks,attempts,rows,pick,clock,close}=await fixture(t);
  const pending=pick(0);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(attempts[0].awaitingControl,true);
  rows[0].button.disabled=false;
  if (cancel==='pick') assert.equal((await pick(1)).changed,true);
  else if (cancel==='reload') await clock({action:'reload'});
  else close();
  assert.deepEqual(await pending,{superseded:true});
  assert.deepEqual(clicks,cancel==='pick'?['9']:[]);
});

test('a late silent recovery cannot cancel a different pick waiting for its control',async t=>{
  const {clicks,attempts,rows,pick,clock}=await fixture(t);
  assert.ok((await pick(1)).changed);
  const next=pick(0);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(attempts.at(-1).awaitingControl,true);
  assert.deepEqual(await clock({action:'resume',silentStart:true,track:'9'}),{superseded:true});
  rows[0].button.disabled=false;
  assert.ok((await next).changed);
  assert.deepEqual(clicks,['9','7']);
});

for (const index of [0,1]) test('a late automatic restore cannot override a manual pick after reload, row '+index,async t=>{
  const {clicks,rows,pick,clock,wc}=await fixture(t);
  assert.ok((await pick(1)).changed);
  assert.ok((await clock({action:'reload',ifIdle:'9'})).waiting);
  wc.emit('dom-ready');
  await new Promise(resolve=>setImmediate(resolve));
  rows[0].button.disabled=false;
  assert.ok((await pick(index)).changed);
  assert.deepEqual(await clock({action:'pick',track:'9',index:1,retryAfterReload:true}),{superseded:true});
  assert.deepEqual(clicks,['9',index?'9':'7']);
});

test('Yandex lost acknowledgement after a click must not cause another activation',async t=>{
  const {clicks,attempts,rows,pick,wc}=await fixture(t);
  const run=wc.executeJavaScriptInIsolatedWorld;
  wc.executeJavaScriptInIsolatedWorld=async(...args)=>{
    const value=await run(...args);
    return value.changed?null:value;
  };
  const pending=pick(0);
  rows[0].button.disabled=false;
  assert.equal((await pending).failed,true);
  assert.deepEqual(clicks,['7']);
  assert.equal(attempts.length,2);
});

test('Yandex ignores delayed delivery of a superseded command and duplicate IPC delivery',async t=>{
  const {clicks,rows,pick,wc}=await fixture(t);
  const run=wc.executeJavaScriptInIsolatedWorld;
  let delayed,last;
  wc.executeJavaScriptInIsolatedWorld=async(...args)=>{
    if (!delayed) {
      delayed=()=>run(...args);
      return new Promise(()=>{});
    }
    last=()=>run(...args);
    return last();
  };
  rows[0].button.disabled=false;
  const first=pick(0);
  assert.equal((await pick(1)).changed,true);
  assert.deepEqual(await first,{superseded:true});
  await delayed();
  await last();
  assert.deepEqual(clicks,['9']);
});

test('Yandex ignores IPC delivery after the original timeout',async t=>{
  const {clicks,rows,pick,wc}=await fixture(t);
  t.mock.timers.enable({apis:['setTimeout']});
  const run=wc.executeJavaScriptInIsolatedWorld;
  let delayed;
  wc.executeJavaScriptInIsolatedWorld=async(...args)=>{
    delayed=()=>run(...args);
    return new Promise(()=>{});
  };
  rows[0].button.disabled=false;
  const now=Date.now;
  const pending=pick(0);
  t.mock.method(Date,'now',()=>now()+4100);
  t.mock.timers.tick(4001);
  assert.equal((await pending).failed,true);
  await delayed();
  assert.deepEqual(clicks,[]);
});

test('Yandex disabled Play has a bounded wait and cannot click a different row',async t=>{
  const {clicks,attempts,pick}=await fixture(t);
  assert.deepEqual(await pick(0),{changed:false,auth:false,challenge:false});
  assert.deepEqual(clicks,[]);
  assert.ok(attempts.length>1 && attempts.length<=6);
});
