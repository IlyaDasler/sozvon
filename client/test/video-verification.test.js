'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const stage=path.resolve(__dirname,'..');
const {createMusicPage}=require('../music-window');
const link='https://media.example.org/one';
function scenario(t){
  let state,wc,world;
  const cleared=[];
  class View {
    constructor({webPreferences:p}){
      state={challenge:true,video:false,loading:false,positions:[],reads:0};
      const video={tagName:'VIDEO',paused:true,readyState:3,duration:90,currentTime:0,
        classList:{contains:()=>false},clientWidth:960,clientHeight:540,
        getBoundingClientRect:()=>({left:0,top:0,width:960,height:540})};
      const challenge={getClientRects:()=>[{}],contains:node=>node===challenge,closest:()=>null};
      const document={
        body:{innerText:''},addEventListener(){},
        elementFromPoint:()=>state.challenge && !state.unrelated?challenge:video,
        querySelectorAll(s){
          if (s.includes('captcha') && state.challenge)return [challenge];
          if(s==='audio,video' && state.video)return [video];
          return [];
        },
        querySelector(s){
          if(s==='video,audio,iframe[allowfullscreen]' && state.placeholder)return video;
          return null;
        }
      };
      world=vm.createContext({document,performance,getComputedStyle:()=>({visibility:'visible'})});
      this.webContents=wc=Object.assign(new EventEmitter(),{
        partition:p.session.id,getURL:()=>this.url,
        loadURL:async url=>{this.url=url;world.location=new URL(url);},
        isDestroyed:()=>false,isLoadingMainFrame:()=>state.loading,
        async executeJavaScriptInIsolatedWorld(_, [{code}]){state.reads++;return vm.runInContext(code,world);},
        setAudioMuted(){},setWindowOpenHandler(){},close(){}
      });
    }
    setVisible(){}
    setBounds(rect){state.positions.push(rect);}
  }
  const session={fromPartition(id){
    if(id.startsWith('persist:'))return {async clearCache(){}};
    return Object.assign(new EventEmitter(),{id,
      webRequest:{onBeforeRequest(){},onBeforeSendHeaders(){},onResponseStarted(){},onErrorOccurred(){}},
      setPermissionCheckHandler(){},setPermissionRequestHandler(){},async clearStorageData(){cleared.push(id);}
    });
  }};
  const api=createMusicPage({session,WebContentsView:View});
  t.after(()=>api.shutdown());
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,getContentSize:()=>[1200,860],
    webContents:{getZoomFactor:()=>1},contentView:{addChildView(){},removeChildView(){}}});
  const id=randomUUID();
  api.account('https://example.org',1);
  return {api,cleared,id,clock:()=>api.clock(id,{}),async open(url=link,viewer=false){
    assert.ok(await api.open(url,parent,{id,viewer,resource:'web:'+url}));
    return Object.assign(state,{id:wc.partition});
  }};
}
function surface(env) {
  const nodes={};
  class Element {
    classList={toggle(){}};
    append(...items){items.forEach(item=>item.parent=this);}
    prepend(...items){this.append(...items);}
    before(){}
    querySelector(){return null;}
    showModal(){this.open=true;}
    close(){if(this.open){this.open=false;this.onclose?.();}}
  }
  const el=(_,props)=>nodes[props.className]=Object.assign(new Element(),props);
  const smallButton=(textContent,className,click)=>el('button',{className,click,textContent});
  const window={desktop:{positionMusicPage:env.api.place}};
  vm.runInNewContext(fs.readFileSync(path.join(stage,'renderer/studio/stream-view.js'),'utf8'),{
    window,document:{},URL,el,smallButton,requestAnimationFrame(){},cancelAnimationFrame(){}
  });
  const ui=window.OwlSurface.mount(new Element(),env.id,{url:link});
  return {ui,verify:nodes['owl-verify'],modal:nodes['owl-check'],screen:nodes['owl-screen'],slot:nodes['owl-surface']};
}
test('real surface and isolated clock: manual check, reopen modal, video, same origin and sign out',async t=>{
  const env=scenario(t);
  const first=await env.open();
  const {ui,verify,modal,screen,slot}=surface(env);
  ui.update(await env.clock());
  assert.equal(verify.hidden,false);
  await verify.click();
  assert.equal(screen.parent,modal);
  modal.close(); ui.update(await env.clock());
  assert.equal(screen.parent,slot);
  assert.equal(verify.hidden,false);
  await verify.click();
  first.challenge=false;first.video=true;first.loading=true;
  ui.update(await env.clock());
  assert.equal(modal.open,true);
  first.loading=false;
  const ok=await env.clock();
  assert.equal(ok.returned,true);
  ui.update(ok);
  assert.equal(modal.open,false);
  assert.equal(screen.parent,slot);
  assert.equal(verify.hidden,true);
  assert.equal((await env.clock()).returned,false);
  env.api.close();
  assert.equal((await env.open(link+'-two')).id,first.id);
  assert.notEqual((await env.open('https://other.example.org/video')).id,first.id);
  assert.equal((await env.open()).id,first.id);
  env.api.reset();
  assert.ok(env.cleared.includes(first.id));
  env.api.account('https://example.org',1);
  assert.notEqual((await env.open()).id,first.id);
});
test('closing a pending challenge clears the unverified session',async t=>{
  const env=scenario(t);
  const first=await env.open();
  assert.equal((await env.clock()).challenge,true);
  assert.notEqual((await env.open()).id,first.id);
  assert.ok(env.cleared.includes(first.id));
});
test('a placeholder player after manual verification returns from modal',async t=>{
  const env=scenario(t);
  const first=await env.open();
  assert.equal((await env.clock()).challenge,true);
  first.challenge=false;first.placeholder=true;
  const sample=await env.clock();
  assert.ok(sample.returned && sample.waiting);
  assert.equal((await env.open()).id,first.id);
});
test('a visible blocking check above a preloaded video stays open until manual completion',async t=>{
  const env=scenario(t);
  const first=await env.open();
  const {ui,verify,modal}=surface(env);
  ui.update(await env.clock());
  await verify.click();
  first.video=true;
  const blocked=await env.clock();
  ui.update(blocked);
  assert.equal(modal.open,true,'video metadata must not dismiss a visible check');
  assert.equal(blocked.challenge,true);
  first.challenge=false;
  ui.update(await env.clock());
  assert.equal(modal.open,false);
});
test('a visible blocking check also works if video metadata loads first',async t=>{
  const env=scenario(t);
  const first=await env.open();
  first.video=true;
  assert.equal((await env.clock()).challenge,true);
  assert.notEqual((await env.open()).id,first.id);
  assert.ok(env.cleared.includes(first.id));
});
test('an unrelated footer check does not stop accessible video',async t=>{
  const env=scenario(t);
  const first=await env.open();
  first.video=first.unrelated=true;
  const sample=await env.clock();
  assert.equal(sample.playing,false);
  assert.ok(!sample.challenge && !sample.waiting && !sample.returned);
});
