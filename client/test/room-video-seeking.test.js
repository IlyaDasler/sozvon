'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {EventEmitter}=require('node:events');
const vm=require('node:vm');
const {createMusicPage}=require('../music-window');

async function host(t,confirm=()=>true) {
  const s={id:randomUUID(),key:randomUUID(),events:[],grants:0};
  const blocker={getClientRects:()=>[{}],checkVisibility:()=>true,contains:()=>true};
  const document={
    defaultView:{innerWidth:1000,innerHeight:560},body:{innerText:''},addEventListener(){},
    elementFromPoint:()=>s.blocker?blocker:s.video,
    querySelector(selector){return this.querySelectorAll(selector)[0] || null;},
    querySelectorAll(selector){
      if (s.blocker && selector.includes(s.blocker)) return [blocker];
      return selector==='video' || selector==='audio,video'?[s.video]:[];
    }
  };
  s.video={tagName:'VIDEO',ownerDocument:document,isConnected:true,paused:false,
    currentSrc:'blob:https://mover.uz/one',duration:60,currentTime:18,readyState:4,
    clientWidth:960,clientHeight:540,videoWidth:960,videoHeight:540,classList:{contains:()=>false},
    checkVisibility:()=>!s.hidden,getRootNode:()=>document,
    getBoundingClientRect:()=>({left:0,top:0,right:960,bottom:540,width:960,height:540}),
    captureStream(){throw Error('must not capture a new stream');}};
  s.world=vm.createContext({document,performance,getComputedStyle:()=>({visibility:'visible'})});
  class View {
    constructor(){
      this.webContents=s.wc=Object.assign(new EventEmitter(),{
        getURL:()=>s.world.location.href,
        loadURL:async url=>{
          s.world.location=new URL(url);
          s.wc.mainFrame={origin:s.world.location.origin,frames:[]};
        },
        getMediaSourceId(){s.grants++;return 'tab';},
        isDestroyed:()=>false,isLoadingMainFrame:()=>false,setAudioMuted(){},setWindowOpenHandler(){},close(){},
        async executeJavaScriptInIsolatedWorld(id,[{code}]){
          assert.equal(id,997);
          return vm.runInContext(code,s.world);
        }
      });
    }
    setVisible(v){this.visible=v;}
    getVisible(){return this.visible;}
    setBounds(){}
  }
  const session={fromPartition:()=>Object.assign(new EventEmitter(),{
    webRequest:{onBeforeRequest(){},onHeadersReceived(){},onBeforeSendHeaders(){}},
    setPermissionCheckHandler(){},setPermissionRequestHandler(){},async clearStorageData(){},async clearCache(){}
  })};
  const api=createMusicPage({session,WebContentsView:View,confirmPresentation:()=>confirm(s)});
  t.after(()=>api.shutdown());
  const requester={isDestroyed:()=>false,getZoomFactor:()=>1,send:(...args)=>s.events.push(args)};
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,isVisible:()=>true,getContentSize:()=>[1200,860],
    webContents:requester,contentView:{addChildView(){},removeChildView(){}}});
  const url='https://mover.uz/watch/synthetic01';
  api.account('https://example.org',1);
  assert.deepEqual(await api.open(url,parent,{id:s.id,viewer:false,resource:'web:'+url,roomVideo:true}),{roomVideo:true});
  api.place(s.id,{x:10,y:100,width:960,height:540});
  s.clock=()=>api.clock(s.id,{});
  s.present=()=>api.presentVideo(s.id,requester,s.key);
  s.stop=()=>api.stopVideo(s.id,requester,s.key);
  assert.equal((await s.clock()).videoReady,true);
  return s;
}

test('approved Mover tab survives a backwards seek on the same video without asking again',async t=>{
  const s=await host(t);
  assert.equal(await s.present(),'tab');
  for (const readyState of [4,1,2]) {
    Object.assign(s.video,{seeking:true,readyState,currentTime:3});
    assert.equal((await s.clock()).videoReady,true);
    assert.deepEqual(s.events,[]);
  }
  Object.assign(s.video,{seeking:false,readyState:4,currentTime:4});
  assert.equal((await s.clock()).position,4000);
  assert.deepEqual(s.events,[]);
  assert.equal(s.grants,1);
  s.stop();
  assert.equal(s.world.roomVideoPresentation,null);
  s.video.seeking=true;
  assert.ok(!(await s.clock()).videoReady);
});
test('a seeking or replaced source cannot start or inherit a Mover tab grant',async t=>{
  for (const confirm of [
    s=>{s.video.seeking=true;return true;},
    s=>{s.video.currentSrc='blob:https://mover.uz/two';return true;},
    s=>{s.video={...s.video};s.world.roomVideoElement=s.video;return true;},
    ()=>false
  ]) {
    const s=await host(t,confirm);
    assert.equal(await s.present(),null);
    assert.equal(s.grants,0);
    assert.ok(!s.world.roomVideoPresentation);
  }
});
test('seeking cannot mask a tab change, blocked page or invalid video',async t=>{
  for (const change of [
    s=>{s.video.currentSrc='blob:https://mover.uz/two';},
    s=>{s.video={...s.video};},
    s=>{s.video.mediaKeys={};},
    s=>{s.video.readyState=0;},
    s=>{s.hidden=true;},
    s=>{s.blocker='password';},
    s=>{s.blocker='captcha';},
    s=>{s.world.location=new URL('https://mover.uz/video/embed/different/');}
  ]) {
    const s=await host(t);
    assert.equal(await s.present(),'tab');
    Object.assign(s.video,{seeking:true,readyState:1});
    change(s);
    await s.clock();
    assert.deepEqual(s.events,[['music-page:video-ended',s.id,s.key]]);
    assert.equal(s.world.roomVideoPresentation,null);
  }
});
