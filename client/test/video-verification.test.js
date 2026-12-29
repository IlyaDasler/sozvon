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
function scenario(t,startBrowserTab){
  let state,wc,world;
  const cleared=[];
  class View {
    constructor({webPreferences:p}){
      state={challenge:true,video:false,loading:false,positions:[],reads:0};
      const video={tagName:'VIDEO',paused:true,readyState:3,duration:90,currentTime:0,
        classList:{contains:()=>false},clientWidth:960,clientHeight:540,
        get ownerDocument(){return state.frame?.contentDocument;},
        checkVisibility:()=>!state.hiddenVideo,
        getBoundingClientRect:()=>({left:0,top:0,width:960,height:540})};
      const challenge={getClientRects:()=>[{}],contains:node=>node===challenge,closest:()=>null,
        get innerText(){return state.challenge && state.textOnly?'Разверните картинку горизонтально':'';},
        get offsetWidth(){return state.collapsed?0:250;},get offsetHeight(){return state.collapsed?0:100;}};
      const puzzle={parentElement:challenge};
      const document={
        body:{get innerText(){return state.prompt ?? challenge.innerText;}},addEventListener(){},
        elementFromPoint:()=>state.challenge && !state.unrelated?(state.textOnly?puzzle:challenge):video,
        querySelectorAll(s){
          if (s.includes('captcha') && state.challenge && !state.textOnly)return [challenge];
          if (s==='iframe' && state.frame){
            state.frame.contentDocument ??={defaultView:{frameElement:state.frame},querySelectorAll:this.querySelectorAll};
            return [state.frame];
          }
          if (s.includes('iframe[allowfullscreen]') || s.includes('iframe[allow*=')) return [
            s.includes('iframe[allowfullscreen]') && (state.placeholder===true ? video : state.placeholder),
            s.includes('iframe[allow*=') && state.fullscreenFrame
          ].filter(Boolean);
          if(s==='audio,video' && state.video)return [video];
          if(s==='audio,video' && state.frame && this===state.frame.contentDocument)return [video];
          return [];
        },
        querySelector(s){
          if(s.includes('password') && state.login)return {};
          return this.querySelectorAll(s)[0] || null;
        }
      };
      const callbacks=new Set();
      class MutationObserver {
        constructor(fn){this.fn=fn;}
        observe(node){assert.equal(node,document.body);callbacks.add(this.fn);}
        disconnect(){callbacks.delete(this.fn);}
      }
      state.redraw=prompt=>{state.prompt=prompt;for(const cb of callbacks)cb();};
      state.observers=()=>callbacks.size;
      world=vm.createContext({document,MutationObserver,performance,getComputedStyle:()=>({visibility:'visible'})});
      this.webContents=wc=Object.assign(new EventEmitter(),{
        partition:p.session.id,session:p.session,getURL:()=>this.url,
        loadURL:async url=>{state.loads=(state.loads||0)+1;this.url=url;world.location=new URL(url);},
        isDestroyed:()=>false,isLoadingMainFrame:()=>state.loading,
        async executeJavaScriptInIsolatedWorld(_, [{code}]){state.reads++;return state.pending || vm.runInContext(code,world);},
        reload(){state.loads++;},
        setAudioMuted(value){state.muted=value;},setWindowOpenHandler(){},close(){}
      });
    }
    setVisible(value){this.visible=state.visible=value;}
    getVisible(){return this.visible;}
    setBounds(rect){state.positions.push(rect);}
  }
  const session={fromPartition(id){
    return Object.assign(new EventEmitter(),{id,
      webRequest:{onBeforeRequest(){},onBeforeSendHeaders(){},onResponseStarted(){},onErrorOccurred(){}},
      setPermissionCheckHandler(){},setPermissionRequestHandler(){},flushStorageData(){},
      cookies:{async flushStore(){}},async clearCache(){},async clearStorageData(){cleared.push(id);}
    });
  }};
  const api=createMusicPage({session,WebContentsView:View,startBrowserTab});
  t.after(()=>api.shutdown());
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,getContentSize:()=>[1200,860],
    webContents:{getZoomFactor:()=>1},contentView:{addChildView(){},removeChildView(){}}});
  const id=randomUUID();
  api.account('https://example.org',1);
  function currentPage(url=link) {
    const contents=wc;
    return Object.assign(state,{id:contents.partition,storage:contents.session,
      allowsNavigation:href=>{
        let allowed=true;
        contents.emit('will-navigate',{url:href,preventDefault(){allowed=false;}},href);
        return allowed;
      },
      navigate:()=>contents.emit('did-start-navigation',{},{isMainFrame:true}),
      fail:()=>contents.emit('did-fail-load',{},-7,'',url,true),
      commit:(status,href=url)=>{
        contents.getURL=()=>href;
        world.location=new URL(href);
        contents.emit('did-navigate',{},href,status);
      }});
  }
  return {api,cleared,id,parent,currentPage,clock:()=>api.clock(id,{}),async open(url=link,viewer=false,waitForViewport=false){
    assert.ok(await api.open(url,parent,{id,viewer,resource:'web:'+url,waitForViewport}));
    return currentPage(url);
  }};
}
function tabHost(t){
  const calls=[],events=[];
  const env=scenario(t,(...args)=>{
    let launch,reply;
    const opening=new Promise(resolve=>{launch=resolve;});
    const server={closed:0,answer:new Promise(resolve=>{reply=resolve;}),close(){this.closed++;reply(null);}};
    calls.push({args,launch:()=>launch(server),reply,server});
    return opening;
  });
  const {id,api,parent}=env;
  const requester=Object.assign(parent.webContents,{isDestroyed:()=>false,send:(...args)=>events.push(args)});
  const place=()=>api.place(id,{x:10,y:46,width:900,height:550});
  const start=(key,sender=requester)=>api.browserSource(id,sender,key,'local offer');
  const cancel=(key,sender=requester)=>api.stopBrowser(id,sender,key);
  async function video(){
    assert.ok(await api.open(link,parent,{id,viewer:false,resource:'web:'+link,roomVideo:true,waitForViewport:true}));
    place();
    const page=env.currentPage();
    page.commit(403);
    assert.equal((await env.clock()).challenge,true);
    return page;
  }
  return {...env,calls,events,requester,start,cancel,place,video};
}
test('browser tab handoff requires a visible, signed-in video host, never a viewer or a music deck',async t=>{
  const {api,parent,id,start,calls,requester,place,video}=tabHost(t);
  const key=randomUUID();
  for (const [url,config] of [
    [link,{personal:true}],
    [link,{viewer:true,resource:'web:'+link}],
    [link,{viewer:false,resource:'web:'+link}],
    ['https://music.yandex.ru/album/1',{viewer:false,roomAudio:true,resource:'ya:album/1'}]
  ]) {
    assert.ok(await api.open(url,parent,{id,...config}));
    place();
    assert.equal(await start(key),null);
  }
  await video();
  assert.equal(await start('invalid'),null);
  assert.equal(await start(key,{...requester}),null);
  assert.equal(await api.browserSource(randomUUID(),requester,key,'local offer'),null);
  api.place(id,null);
  assert.equal(await start(key),null);
  api.reset();
  assert.equal(await api.open(link,parent,{id,viewer:false,resource:'web:'+link,roomVideo:true}),false);
  assert.equal(await start(key),null);
  assert.equal(calls.length,0);
});
test('manual browser handoff during a 403 mutes the embedded page and revokes only the matching tab',async t=>{
  const {api,id,video,place,clock,start,cancel,requester,events,calls}=tabHost(t);
  const page=await video(),key=randomUUID();
  assert.equal(calls.length,0);
  const connecting=start(key);
  const {args,launch,server,reply}=calls[0];
  assert.equal(args.length,2);
  assert.equal(args[0],'local offer');
  assert.equal(page.muted,true);
  place();
  assert.equal(page.visible,false);
  assert.equal((await clock()).superseded,true);
  assert.equal(await start(randomUUID()),null);
  launch();
  reply('local answer');
  assert.equal(await connecting,'local answer');
  api.stopBrowser(randomUUID(),requester,key);
  cancel(randomUUID());
  cancel(key,{...requester});
  assert.equal(server.closed,0);
  args[1]();
  cancel(key);
  assert.equal(server.closed,1);
  assert.deepEqual(events,[['music-page:browser-ended',id,key]]);
  place();
  assert.ok(page.visible && (await clock()).challenge);
  assert.equal(page.loads,1);
});
test('only the expired tab reports a timeout, without leaking any stop details to the next attempt',async t=>{
  const {video,place,id,start,calls,events}=tabHost(t);
  await video();
  for (const reason of ['video-timeout',new Error('private')]) {
    const key=randomUUID();
    const opening=start(key);
    const current=calls.at(-1);
    current.launch();
    await new Promise(resolve=>setImmediate(resolve));
    current.args[1](reason);
    assert.equal(await opening,null);
    assert.deepEqual(events.pop(),['music-page:browser-ended',id,key,...(typeof reason==='string'?[reason]:[])]);
    place();
  }
});
test('tab refusal permits a retry without a page reload or revocation by the old callback',async t=>{
  const {video,place,id,start,cancel,calls,events}=tabHost(t);
  const page=await video(),first=randomUUID(),second=randomUUID();
  const declined=start(first);
  calls[0].launch();
  calls[0].reply(null);
  assert.equal(await declined,null);
  assert.equal(calls[0].server.closed,1);
  place();
  const retry=start(second);
  calls[1].launch();
  calls[0].args[1]();
  calls[1].reply('new answer');
  assert.equal(await retry,'new answer');
  assert.equal(calls[1].server.closed,0);
  assert.equal(page.loads,1);
  cancel(second);
  assert.deepEqual(events,[first,second].map(key=>['music-page:browser-ended',id,key]));
});
for(const step of ['opening','answer','live']) for(const action of ['cancel','close','account']){
  test('browser tab '+action+' releases a '+step+' handoff and ignores late replies',async t=>{
    const {api,id,video,start,cancel,events,calls}=tabHost(t);
    await video();
    const key=randomUUID(),connecting=start(key);
    const {args,launch,reply,server}=calls[0];
    if(step!=='opening'){launch();await Promise.resolve();}
    if(step==='live'){reply('local answer');assert.equal(await connecting,'local answer');}
    if(action==='cancel')cancel(key);
    if(action==='close')api.close(id);
    if(action==='account')api.account('https://example.org',2);
    assert.equal(server.closed,step==='opening'?0:1);
    if(step==='opening')launch();
    reply('stale answer');
    if(step!=='live')assert.equal(await connecting,null);
    args[1]();
    assert.equal(server.closed,1);
    assert.deepEqual(events,[['music-page:browser-ended',id,key]]);
  });
}
function surface(env,options={}) {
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
  const window={desktop:{positionMusicPage:env.api.place,musicPageClock:env.api.clock},MusicLinks:require('../renderer/music-links')};
  vm.runInNewContext(fs.readFileSync(path.join(stage,'renderer/studio/stream-view.js'),'utf8'),{
    window,document:{body:new Element()},URL,Date,el,smallButton,requestAnimationFrame(){},cancelAnimationFrame(){}
  });
  const ui=window.OwlSurface.mount(new Element(),env.id,{url:link,...options});
  return {ui,verify:nodes['owl-verify'],modal:nodes['owl-check'],screen:nodes['owl-screen'],slot:nodes['owl-surface'],nodes};
}
for (const [engine,name,opts] of [
  ['edge','Edge',{website:true}],
  ['chrome','Chrome',{vkBrowser:true,url:'https://vkvideo.ru/video-23_45'}]
]) test(engine+' managed sharing explains the separate window before any tab opens',async t=>{
  const env=scenario(t);
  let starts=0;
  const options={...opts,browserEngine:engine,showBrowser:()=>starts++};
  const {ui,nodes}=surface(env,options);
  const button=nodes['owl-tab-browser'];
  assert.ok(button.title.includes(name));
  assert.match(button.title,/всё, что видно/);
  ui.update({waiting:true,challenge:true,challengeRepeated:true});
  assert.match(nodes['owl-check-note'].textContent,new RegExp('отдельном окне '+name));
  assert.match(nodes['owl-check-note'].textContent,/Показать вкладку/);
  assert.equal(starts,0);
  await button.click();
  assert.equal(starts,1);
  ui.update({videoReady:true});
  assert.equal(button.hidden,true);
  assert.equal(surface(env,{...options,viewer:true}).nodes['owl-tab-browser'],undefined);
});
test('inline play is host-only and cannot launch a video during a challenge',async t=>{
  const env=scenario(t);
  let starts=0;
  const options={website:true,startInline:()=>starts++};
  const {ui,nodes}=surface(env,options);
  const button=nodes['owl-start-inline'];
  assert.equal(button.hidden,true);
  ui.update({waiting:true,canStartInline:true});
  assert.equal(button.hidden,false);
  await button.click();
  ui.update({waiting:true,canStartInline:true,challenge:true});
  await button.click();
  assert.equal(starts,1);
  assert.equal(button.hidden,true);
  assert.equal(surface(env,{...options,viewer:true}).nodes['owl-start-inline'],undefined);
});
test('only a prolonged public site check offers the original URL and never exports a verification redirect',async t=>{
  const env=scenario(t);
  const {ui,nodes}=surface(env,{website:true});
  const linkNode=nodes['btn owl-check-browser'];
  assert.equal(linkNode.href,link);
  assert.equal(linkNode.rel,'noopener noreferrer');
  ui.update({challenge:true});
  assert.equal(linkNode.hidden,true);
  const later=Date.now()+10000;
  t.mock.method(Date,'now',()=>later);
  ui.update({challenge:true});
  assert.equal(linkNode.hidden,false);
  ui.update({returned:true});
  assert.equal(linkNode.hidden,true);
  assert.equal(surface(env,{website:true,viewer:true}).nodes['btn owl-check-browser'],undefined);
  assert.equal(surface(env,{website:true,url:link+'?auth=private'}).nodes['btn owl-check-browser'],undefined);
});
test('only an actionable, prolonged challenge offers a manual window picker to the host',async t=>{
  const env=scenario(t);
  const page=await env.open();
  let now=Date.now(),picks=0;
  t.mock.method(Date,'now',()=>now);
  const options={website:true,voice:{},chooseWindow:()=>picks++};
  const {ui,nodes}=surface(env,options);
  const browser=nodes['btn owl-check-browser'],picker=nodes['owl-choose-window'];
  const check=(hidden,phase)=>{
    for (const control of [browser,picker,nodes['owl-check-note']])
      assert.equal(control.hidden,hidden,phase+' '+control.className);
  };
  ui.update(await env.clock());
  now+=7999;
  ui.update(await env.clock());
  check(true,'short challenge');
  await picker.click();
  assert.equal(picks,0);
  now++;
  ui.update(await env.clock());
  check(false,'ongoing challenge');
  assert.equal(browser.href,link);
  assert.equal(picks,0,'no automatic picker');
  await picker.click();
  assert.equal(picks,1);
  page.loading=true;
  page.navigate();
  ui.update(await env.clock());
  check(true,'verification redirect');
  await picker.click();
  assert.equal(picks,1,'no stale choice while loading');
  page.loading=page.challenge=false;
  page.video=true;
  ui.update(await env.clock());
  check(true,'returned to player');
  for (const next of [{auth:true},{failed:true},{waiting:true}]) {
    ui.update({challenge:true,waiting:true});
    check(true,'new challenge');
    now+=9000;
    ui.update({challenge:true,waiting:true});
    check(false,'long challenge');
    ui.update(next);
    check(true,'challenge ended');
  }
  assert.equal(surface(env,{...options,viewer:true}).nodes['owl-choose-window'],undefined);
  assert.equal(surface(env,{website:true}).nodes['owl-choose-window'],undefined);
});
test('verification starts in a visible player and resizing does not resubmit it',async t=>{
  const env=scenario(t);
  const state=await env.open(link,false,true);
  env.api.place(env.id,null);
  assert.equal((await env.clock()).loading,true);
  assert.equal(state.loads,undefined);
  env.api.place(env.id,{x:10,y:46,width:900,height:550});
  assert.equal((await env.clock()).challenge,true);
  env.api.place(env.id,null);
  env.api.place(env.id,{x:0,y:50,width:850,height:450});
  assert.equal(state.loads,1);
});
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
test('a clean document after a denied page can keep the site session while the player is still loading',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  assert.ok((await env.clock()).challenge);
  page.navigate();
  page.commit(200);
  page.challenge=false;
  const waiting=await env.clock();
  assert.ok(waiting.waiting && !waiting.returned && !waiting.videoReady);
  env.api.close();
  assert.ok(!env.cleared.includes(page.id));
  assert.notEqual((await env.open('https://another.example.org/video')).id,page.id);
  assert.equal((await env.open(link+'-next')).id,page.id);
  env.api.account('https://example.org',2);
  assert.ok(env.cleared.includes(page.id));
  assert.notEqual((await env.open()).id,page.id);
});
test('a check redraw, blocked response, login or different destination does not preserve a pending session',async t=>{
  const env=scenario(t);
  for (const [status,url,challenge,login] of [[403,link,false],[200,link,true],[200,link+'?check=1',false],
      [500,link,false],[null,link,false],[200,link,false,true]]) {
    const page=await env.open();
    page.commit(403);
    assert.ok((await env.clock()).challenge);
    if (status) {page.navigate();page.commit(status,url);}
    page.challenge=challenge;
    page.login=login;
    assert.ok(!(await env.clock()).returned);
    env.api.close();
    assert.ok(env.cleared.includes(page.id));
  }
});
test('closing a verified page still loading its player honours manual cache clearing',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  assert.ok((await env.clock()).challenge);
  page.navigate();
  page.commit(200);
  page.challenge=false;
  assert.ok((await env.clock()).waiting);
  await env.api.clearCache();
  env.api.close();
  assert.ok(env.cleared.includes(page.id));
  assert.notEqual((await env.open()).id,page.id);
});
test('a brief loading label between clock samples latches only the repeated public 403 check',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  const prompt='Подтвердите, что вы человек';
  page.challenge=false;
  page.prompt=prompt;
  assert.ok((await env.clock()).challenge);
  page.redraw('Идёт загрузка…');
  page.redraw(prompt);
  const next=await env.clock();
  assert.equal(next.challengeRepeated,true);
  assert.ok(next.challenge && !next.returned && !next.videoReady && !next.checkSubmitting);
  assert.ok(!JSON.stringify(next).includes(prompt));
  assert.equal(page.observers(),0);
  assert.ok((await env.clock()).challengeRepeated);
  // The fake isolated world survives navigation, unlike an ordinary reload.
  page.navigate();page.commit(403);
  assert.ok(!(await env.clock()).challengeRepeated);
  assert.equal(page.observers(),1);
  page.redraw('Loading...');
  page.navigate();page.commit(403);
  page.redraw(prompt);
  assert.ok(!(await env.clock()).challengeRepeated);
  assert.equal(page.loads,1);
});
test('the transient check observer ignores redirects, non-403 responses and ordinary page loads',async t=>{
  const env=scenario(t);
  const page=await env.open();
  for (const [status,url] of [[200,link],[503,link],[403,link+'?check=1']]) {
    page.commit(status,url);
    assert.ok((await env.clock()).challenge);
    assert.equal(page.observers(),0);
    page.redraw('Loading...');
    page.redraw('');
    assert.ok(!(await env.clock()).challengeRepeated);
  }
  page.commit(403);
  page.challenge=false;
  await env.clock();
  assert.equal(page.observers(),0);
  page.redraw('Loading...');
  page.redraw('Я не робот');
  assert.ok(!(await env.clock()).challengeRepeated);
});
test('a denied document returning from loading to the same human check signals a loop until navigation',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  page.challenge=false;
  const prompt='Подтвердите, что вы человек: Я не робот';
  page.prompt=prompt;
  assert.ok((await env.clock()).challenge);
  assert.ok(!(await env.clock()).challengeRepeated);
  page.prompt='Идёт загрузка...';
  assert.ok(!(await env.clock()).returned);
  page.prompt=prompt;
  const again=await env.clock();
  assert.ok(again.challengeRepeated && again.challenge && !again.returned && !again.videoReady);
  assert.ok((await env.clock()).challengeRepeated);
  assert.equal(page.loads,1);
  page.navigate();page.commit(200);
  assert.ok(!(await env.clock()).challengeRepeated);
  page.prompt='';page.video=true;
  assert.ok((await env.clock()).returned);
});
for(const phase of ['timeout','repeated','error'])test('manual reload cannot interrupt a pending check but recovers on '+phase,async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {ui,nodes}=surface(env,{website:true});
  const retry=nodes['owl-retry'];
  ui.update(await env.clock());
  if(phase==='repeated') {
    page.challenge=false;page.prompt='Loading...';
    ui.update(await env.clock());
    page.challenge=true;page.prompt='';
    ui.update(await env.clock());
  }
  page.challenge=false;page.prompt='Loading...';
  ui.update(await env.clock());
  assert.ok(retry.hidden || retry.disabled);
  await retry.click();
  now+=7999;
  ui.update(await env.clock());
  assert.ok(retry.hidden || retry.disabled);
  await env.api.clock(env.id,{action:'reload'});
  assert.equal(page.loads,1,'an IPC command must not interrupt submission');
  if(phase==='error')page.fail();
  else now++;
  ui.update(await env.clock());
  assert.ok(!retry.hidden && !retry.disabled);
  assert.equal(page.loads,1,'no automatic reload');
  await retry.click();
  assert.equal(page.loads,2);
});
test('a slow submission on the denied page keeps the manual controls until a new document commits',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {ui,verify,nodes}=surface(env,{website:true,voice:{},chooseWindow:()=>assert.fail()});
  ui.update(await env.clock());
  page.challenge=false;
  page.prompt='Идёт загрузка...';
  now+=8500;
  const pending=await env.clock();
  assert.ok(pending.waiting && pending.challenge && pending.checkLoading);
  assert.ok(!pending.challengeRepeated && !pending.returned && !pending.videoReady);
  ui.update(pending);
  assert.ok(!verify.hidden && !nodes['btn owl-check-browser'].hidden && !nodes['owl-choose-window'].hidden);
  page.prompt='Я не робот';
  ui.update(await env.clock());
  assert.ok(ui.repeatedCheck);
  page.prompt='Идёт загрузка...';
  now+=10000;
  ui.update(await env.clock());
  assert.ok(ui.repeatedCheck && !nodes['owl-choose-window'].hidden);
  assert.equal(page.loads,1);
  page.navigate();page.commit(200);
  const normal=await env.clock();
  assert.ok(!normal.challenge && !normal.challengeRepeated && !normal.checkLoading && !normal.returned);
  ui.update(normal);
  assert.ok(nodes['btn owl-check-browser'].hidden);
});
for (const repeated of [false,true]) test('manual alternatives survive a vanished 403 widget without accepting an iframe, repeated='+repeated,async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  let now=Date.now(),picks=0;
  t.mock.method(Date,'now',()=>now);
  const {ui,verify,nodes,modal}=surface(env,{website:true,voice:{},chooseWindow:()=>picks++});
  const browser=nodes['btn owl-check-browser'],picker=nodes['owl-choose-window'];
  ui.update(await env.clock());
  await verify.click();
  if (repeated) {
    page.challenge=false;page.prompt='Loading...';
    ui.update(await env.clock());
    page.challenge=true;page.prompt='';
  } else now+=8000;
  ui.update(await env.clock());
  assert.ok(!browser.hidden && !picker.hidden);
  page.challenge=false;
  page.fullscreenFrame={tagName:'IFRAME',clientWidth:960,clientHeight:540,checkVisibility:()=>true};
  now+=2000;
  const pending=await env.clock();
  ui.update(pending);
  assert.ok(pending.waiting && !pending.challenge && !pending.returned && !pending.videoReady);
  assert.ok(modal.open && !browser.hidden && !picker.hidden,'manual actions after the redraw grace');
  assert.equal(browser.href,link);
  assert.equal(picks,0);
  assert.equal(page.loads,1);
  await picker.click();
  assert.equal(picks,1);
  ui.update(await env.clock());
  assert.ok(!picker.hidden && !browser.hidden,'picker cancellation');
  page.navigate();page.commit(200);
  const returned=await env.clock();
  ui.update(returned);
  assert.ok(returned.returned && picker.hidden && browser.hidden);
});
test('a loading label on a denied page without an earlier check is not a challenge',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  page.challenge=false;page.prompt='Loading...';
  const sample=await env.clock();
  assert.ok(sample.waiting && !sample.challenge && !sample.checkLoading);
});
test('a redraw without a loading step does not signal a repeated check',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  await env.clock();
  page.challenge=false;
  await env.clock();
  page.challenge=true;
  assert.ok(!(await env.clock()).challengeRepeated);
});
test('a visible iframe or loaded video on a denied main document cannot complete the manual check',async t=>{
  const env=scenario(t);
  for (const [status,url,video] of [[403,link,false],[403,link,true],[403,link+'?check=1',true],[503,link,true]]) {
    const page=await env.open();
    page.commit(403);
    const {ui,verify,modal}=surface(env,{website:true});
    ui.update(await env.clock());
    await verify.click();
    page.navigate();
    page.commit(status,url);
    page.challenge=false;
    page.video=video;
    page.fullscreenFrame={tagName:'IFRAME',clientWidth:960,clientHeight:540,checkVisibility:()=>true};
    const blocked=await env.clock();
    ui.update(blocked);
    env.api.close();
    assert.deepEqual({waiting:!!blocked.waiting,returned:blocked.returned,open:modal.open,cleared:env.cleared.includes(page.id)},
      {waiting:true,returned:false,open:true,cleared:true},status+' '+url+' video='+video);
  }
});
test('after a 403 with a visible iframe only a successful player navigation closes the dialog and retains the session',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  const {ui,verify,modal}=surface(env,{website:true});
  ui.update(await env.clock());
  await verify.click();
  page.challenge=false;
  page.fullscreenFrame={tagName:'IFRAME',clientWidth:960,clientHeight:540,checkVisibility:()=>true};
  ui.update(await env.clock());
  assert.equal(modal.open,true);
  page.navigate();
  page.commit(200);
  const ready=await env.clock();
  ui.update(ready);
  assert.ok(ready.returned && !ready.videoReady && !modal.open);
  assert.equal(page.loads,1);
  assert.equal((await env.open(link+'-next')).storage,page.storage);
});
test('a new check invalidates a previous verification without clearing storage mid-redirect',async t=>{
  const env=scenario(t);
  const first=await env.open();
  first.commit(403);
  assert.ok((await env.clock()).challenge);
  first.navigate();
  first.commit(200);
  first.challenge=false;
  first.video=true;
  assert.ok((await env.clock()).returned);
  const next=await env.open(link+'-next');
  assert.equal(first.storage,next.storage);
  assert.ok(next.allowsNavigation(link+'-next?check=1'));
  assert.ok(!next.allowsNavigation('https://other.example.org/video'));
  next.commit(403);
  assert.ok((await env.clock()).challenge);
  next.navigate();
  next.commit(403,link+'-next?check=1');
  assert.ok((await env.clock()).challenge);
  assert.ok(!env.cleared.includes(next.id));
  env.api.close();
  assert.ok(env.cleared.includes(next.id));
  assert.notEqual((await env.open()).storage,next.storage);
});
for(const media of ['video','frame','none']) test('a check redirect is not the final player document: '+media,async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  const {ui,verify,modal}=surface(env,{website:true});
  ui.update(await env.clock());
  await verify.click();
  page.navigate();
  page.commit(200,link+'?check=1');
  page.challenge=false;
  page.video=media==='video';
  page.placeholder=media==='frame';
  const intermediate=await env.clock();
  ui.update(intermediate);
  assert.ok(intermediate.waiting && !intermediate.returned && !intermediate.videoReady && modal.open);
  page.navigate();
  page.commit(200);
  page.video=page.placeholder=false;
  const final=await env.clock();
  assert.ok(final.waiting && !final.returned && !final.videoReady);
  assert.equal((await env.open(link+'-next')).storage,page.storage);
  assert.equal(page.loads,1);
});
test('closing a check on an intermediate page never retains its session',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  assert.ok((await env.clock()).challenge);
  page.navigate();
  page.commit(200,link+'?check=1');
  page.challenge=false;
  page.video=true;
  await env.clock();
  env.api.close();
  assert.ok(env.cleared.includes(page.id));
});
test('a stalled intermediate document keeps the manual verification actions available',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {ui,verify,nodes}=surface(env,{website:true,voice:{},chooseWindow:()=>{}});
  ui.update(await env.clock());
  page.navigate();
  page.commit(200,link+'?check=1');
  page.challenge=false;
  now+=8500;
  const waiting=await env.clock();
  ui.update(waiting);
  assert.ok(waiting.checkPending && !waiting.challenge && !waiting.returned);
  assert.ok(!verify.hidden && !nodes['btn owl-check-browser'].hidden && !nodes['owl-choose-window'].hidden);
  assert.equal(nodes['btn owl-check-browser'].href,link);
  assert.equal(page.loads,1);
});
test('a fresh verification on HTTP 200 retires the previous grant without clearing the open page',async t=>{
  const env=scenario(t);
  const first=await env.open();
  first.commit(403);
  assert.ok((await env.clock()).challenge);
  first.navigate();
  first.commit(200);
  first.challenge=false;
  first.video=true;
  assert.ok((await env.clock()).returned);
  const page=await env.open(link+'-next');
  assert.equal(first.storage,page.storage);
  page.commit(200);
  assert.ok((await env.clock()).challenge);
  assert.ok(!env.cleared.includes(page.id));
  env.api.close();
  assert.ok(env.cleared.includes(page.id));
});
test('a new challenge after a successful navigation cannot inherit the earlier denial',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  assert.ok((await env.clock()).challenge);
  page.navigate();page.commit(200);
  assert.ok((await env.clock()).challenge);
  page.navigate();page.commit(200);
  page.challenge=false;
  assert.ok(!(await env.clock()).returned);
  env.api.close();
  assert.ok(env.cleared.includes(page.id));
});
test('a same-site recheck can reuse the original session after a successful redirect back to the player',async t=>{
  const env=scenario(t);
  const first=await env.open();
  first.commit(403);
  assert.ok((await env.clock()).challenge);
  first.navigate();
  first.commit(200);
  first.challenge=false;
  first.video=true;
  assert.ok((await env.clock()).returned);
  const next=await env.open(link+'-next');
  assert.equal(first.storage,next.storage);
  next.commit(403);
  assert.ok((await env.clock()).challenge);
  next.navigate();
  next.commit(200,link+'-next?check=1');
  assert.ok((await env.clock()).challenge);
  next.navigate();
  next.commit(200);
  next.challenge=false;
  next.video=true;
  assert.ok((await env.clock()).returned);
  assert.equal((await env.open()).storage,first.storage);
  assert.ok(!env.cleared.includes(first.id));
});
test('a verification widget redraw does not reset the prompt, timeout or site session',async t=>{
  const env=scenario(t);
  const page=await env.open();
  const {ui,nodes,verify}=surface(env,{website:true});
  const started=Date.now();
  t.mock.method(Date,'now',()=>started);
  ui.update(await env.clock());
  Date.now.mock.mockImplementation(()=>started+7700);
  ui.update(await env.clock());
  page.challenge=false;
  const blank=await env.clock();
  assert.ok(blank.waiting && blank.challenge && !blank.returned);
  ui.update(blank);
  assert.equal(verify.hidden,false);
  Date.now.mock.mockImplementation(()=>started+8100);
  page.challenge=true;
  ui.update(await env.clock());
  assert.equal(nodes['btn owl-check-browser'].hidden,false);
  assert.equal(page.loads,1);
  page.challenge=false;
  Date.now.mock.mockImplementation(()=>started+10500);
  const idle=await env.clock();
  assert.ok(idle.waiting && !idle.challenge && !idle.returned);
  page.video=true;
  const ready=await env.clock();
  assert.ok(ready.returned && !ready.challenge);
  ui.update(ready);
  assert.equal(nodes['btn owl-check-browser'].hidden,true);
});
test('a hidden legacy iframe during a 403 redraw cannot dismiss the manual check or retain the session',async t=>{
  const env=scenario(t);
  const page=await env.open();
  page.commit(403);
  const {ui,verify,modal}=surface(env,{website:true});
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  ui.update(await env.clock());
  await verify.click();
  assert.equal(modal.open,true);
  now+=400;
  page.challenge=false;
  page.placeholder={tagName:'IFRAME',clientWidth:0,clientHeight:0,checkVisibility:()=>false};
  const redraw=await env.clock();
  ui.update(redraw);
  now+=400;
  page.challenge=true;
  ui.update(await env.clock());
  const stayedOpen=modal.open;
  const next=await env.open();
  assert.deepEqual({stayedOpen,loads:page.loads,returned:redraw.returned,challenge:redraw.challenge,
    reused:next.id===page.id,cleared:env.cleared.includes(page.id)},
    {stayedOpen:true,loads:1,returned:false,challenge:true,reused:false,cleared:true});
});
test('hidden or undersized player placeholders are ignored until the legacy embed is visible',async t=>{
  const env=scenario(t);
  const page=await env.open();
  assert.ok((await env.clock()).challenge);
  page.challenge=false;
  for (const tagName of ['AUDIO','VIDEO','IFRAME']) {
    page.placeholder={tagName,clientWidth:960,clientHeight:540,checkVisibility:()=>false};
    assert.equal((await env.clock()).returned,false,tagName);
    page.placeholder.checkVisibility=()=>true;
    page.placeholder.clientHeight=1;
    assert.equal((await env.clock()).returned,false,tagName);
  }
  page.placeholder.clientHeight=540;
  const ready=await env.clock();
  assert.ok(ready.waiting && ready.returned && !ready.challenge && !ready.videoReady);
});
test('loaded video metadata does not dismiss a manual check while the video is hidden',async t=>{
  const env=scenario(t);
  const page=await env.open();
  assert.ok((await env.clock()).challenge);
  page.challenge=false;
  page.video=page.hiddenVideo=true;
  const redraw=await env.clock();
  assert.ok(redraw.waiting && redraw.challenge && !redraw.returned);
  page.hiddenVideo=false;
  const ready=await env.clock();
  assert.ok(!ready.waiting && !ready.challenge && ready.returned);
});
test('a loaded video inside a hidden same-origin frame does not complete the manual check',async t=>{
  const env=scenario(t);
  const page=await env.open();
  assert.ok((await env.clock()).challenge);
  page.challenge=false;
  page.frame={tagName:'IFRAME',clientWidth:960,clientHeight:540,checkVisibility:()=>false,
    getBoundingClientRect:()=>({left:0,top:0,width:960,height:540})};
  const hidden=await env.clock();
  assert.ok(hidden.waiting && hidden.challenge && !hidden.returned);
  page.frame.checkVisibility=()=>true;
  const ready=await env.clock();
  assert.ok(!ready.waiting && !ready.challenge && ready.returned);
});
test('a fullscreen permission iframe after verification returns from modal without granting capture',async t=>{
  const env=scenario(t);
  const page=await env.open();
  assert.equal((await env.clock()).challenge,true);
  page.challenge=false;
  page.fullscreenFrame={clientWidth:960,clientHeight:540,checkVisibility:()=>false};
  assert.ok(!(await env.clock()).returned);
  page.fullscreenFrame.checkVisibility=()=>true;
  const ready=await env.clock();
  assert.ok(ready.returned && ready.waiting && !ready.challenge && !ready.videoReady);
  assert.equal((await env.open()).id,page.id);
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

test('a collapsed check left in the page cannot keep a verified website in the modal',async t=>{
  const env=scenario(t);
  const first=await env.open();
  assert.equal((await env.clock()).challenge,true);
  first.placeholder=first.collapsed=true;
  const sample=await env.clock();
  assert.ok(sample.returned && sample.waiting && !sample.challenge);
  assert.equal((await env.open()).id,first.id);
});

test('a manual verification redirect does not queue a clock until the new page loads',async t=>{
  const env=scenario(t);
  const first=await env.open();
  assert.equal((await env.clock()).challenge,true);
  first.loading=true;
  first.navigate();
  const sample=await env.clock();
  assert.ok(sample.waiting && sample.challenge);
  assert.equal(first.reads,1);
  first.loading=first.challenge=false;
  first.video=true;
  assert.equal((await env.clock()).returned,true);
  assert.equal((await env.open()).id,first.id);
});

test('a navigation cancels a stale check so it cannot complete against the next page',async t=>{
  const env=scenario(t);
  const first=await env.open();
  assert.equal((await env.clock()).challenge,true);
  let release;
  first.pending=new Promise(resolve=>{release=resolve;});
  const stale=env.clock();
  first.navigate();
  first.pending=null;
  release({playing:true,position:0});
  assert.ok((await stale).waiting);
  assert.equal((await env.clock()).challenge,true);
  assert.notEqual((await env.open()).id,first.id);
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
test('a plain verification prompt covering video survives metadata and only closes after manual completion',async t=>{
  const env=scenario(t);
  const first=await env.open();
  first.textOnly=true;
  const {ui,verify,modal}=surface(env);
  ui.update(await env.clock());
  await verify.click();
  assert.equal(modal.open,true);
  first.video=true;
  const blocked=await env.clock();
  ui.update(blocked);
  assert.equal(modal.open,true,'video metadata must not dismiss a plain text check');
  assert.ok(blocked.waiting && blocked.challenge && !blocked.returned);
  assert.equal(blocked.playing,undefined);
  first.challenge=false;
  const ready=await env.clock();
  ui.update(ready);
  assert.equal(ready.returned,true);
  assert.equal(modal.open,false);
  assert.equal(first.loads,1);
  assert.equal((await env.open()).id,first.id);
});
test('a plain prompt already covering a loaded video cannot mark its session verified',async t=>{
  const env=scenario(t);
  const first=await env.open();
  first.video=first.textOnly=true;
  assert.equal((await env.clock()).challenge,true);
  assert.notEqual((await env.open()).id,first.id);
  assert.ok(env.cleared.includes(first.id));
});
test('verification wording elsewhere on the page does not block the player',async t=>{
  const env=scenario(t);
  const first=await env.open();
  first.video=first.unrelated=first.textOnly=true;
  const sample=await env.clock();
  assert.equal(sample.playing,false);
  assert.ok(!sample.challenge && !sample.waiting && !sample.returned);
});
test('an unrelated footer check does not stop accessible video',async t=>{
  const env=scenario(t);
  const first=await env.open();
  first.video=first.unrelated=true;
  const sample=await env.clock();
  assert.equal(sample.playing,false);
  assert.ok(!sample.challenge && !sample.waiting && !sample.returned);
});
test('a repeated challenge immediately offers a manual browser-window choice without closing the check',async t=>{
  const env=scenario(t);
  let picks=0;
  const {ui,nodes,verify,modal,screen}=surface(env,{website:true,voice:{},chooseWindow:()=>picks++});
  const retry=nodes['owl-retry'],picker=nodes['owl-choose-window'],browser=nodes['btn owl-check-browser'];
  const note=nodes['owl-check-note'];
  const initial={waiting:true,challenge:true};
  const repeated={...initial,challengeRepeated:true};
  ui.update(initial);
  assert.ok(picker.hidden && browser.hidden && !retry.hidden && !verify.hidden);
  await verify.click();
  ui.update(repeated);
  ui.showVideoRetry(true,true);
  assert.ok(ui.repeatedCheck && retry.hidden && !browser.hidden && !picker.hidden && !note.hidden);
  assert.ok(modal.open && screen.parent===modal);
  assert.equal(browser.href,link);
  assert.equal(picker.textContent,'Выбрать окно');
  assert.equal(note.textContent,'Выбери окно браузера. Звук ПК включается отдельно. Паузой управляет ведущий.');
  assert.equal(picks,0);
  for (const phase of ['loading','auth','failed','returned']) {
    ui.update({...repeated,[phase]:true});
    assert.ok(!ui.repeatedCheck && picker.hidden && browser.hidden && note.hidden,phase);
    await picker.click();
    assert.equal(picks,0);
    ui.update(initial);
    assert.ok(!ui.repeatedCheck && !retry.hidden && picker.hidden && browser.hidden);
    assert.equal(verify.textContent,'Окно проверки');
    assert.equal(browser.textContent,'Открыть в браузере');
    assert.equal(picker.textContent,'Выбрать окно для показа');
    ui.update(repeated);
  }
  assert.ok(!verify.hidden);
  await picker.click();
  assert.equal(picks,1);
});
test('repeated personal checks offer only the original public page and preserve URL and viewer restrictions',t=>{
  const env=scenario(t);
  const repeated={waiting:true,challenge:true,challengeRepeated:true};
  const {ui,nodes,verify}=surface(env,{website:true});
  ui.update(repeated);
  assert.ok(!verify.hidden && nodes['owl-retry'].hidden && !nodes['btn owl-check-browser'].hidden);
  assert.equal(nodes['owl-choose-window'],undefined);
  assert.match(nodes['owl-check-note'].textContent,/отдельно/);
  ui.update({waiting:true,challengeRepeated:true});
  assert.ok(!ui.repeatedCheck && nodes['btn owl-check-browser'].hidden);
  for (const options of [{viewer:true},{url:link+'?auth=private'}]) {
    const other=surface(env,{website:true,...options});
    other.ui.update(repeated);
    assert.ok(!other.ui.repeatedCheck && !other.nodes['owl-retry'].hidden);
    assert.equal(other.nodes['btn owl-check-browser'],undefined);
  }
});

// Use the real main IPC handlers, preload, pageClock, scheduler and renderer
// branches. Only Electron, the provider document and layout are simulated.
for (const room of [true,false]) test((room?'room':'personal')+' player: repeated check reaches the controls and a successful navigation clears it', async t=>{
  const env=scenario(t), handlers=new Map(), picks=[], timers=new Set(), nodes=[];
  const read=file=>fs.readFileSync(path.join(stage,file),'utf8');
  const mainIpc={handle:(k,v)=>handlers.set(k,v),on:(k,v)=>handlers.set(k,v)};
  const bindings=read('main.js').split('\n').filter(line=>/^mainIpc\.(?:handle|on)\('music-page:/.test(line));
  vm.runInNewContext(bindings.join('\n'),{mainIpc,musicPage:env.api,win:env.parent});
  const send=(name,...args)=>handlers.get(name)({},...structuredClone(args));
  const ipcRenderer=Object.assign(new EventEmitter(),{send,invoke:async(...a)=>structuredClone(await send(...a))});
  const session={local:{tracks:{}}},voice={roomId:7,roomVideo:true,joined:true,owlInvited:true,session};
  const window={MusicLinks:require('../renderer/music-links'),addEventListener(){},PersonalPlayer:{close(){}},
    OwlDeck:{savedLevel:()=>10,rememberLevel(){}},ChannelOwl:{stop(){},allowed:()=>true},
    RoomVideoCapture:{start:assert.fail,present:assert.fail}};
  const contextBridge={exposeInMainWorld:(k,v)=>window[k]=v};
  vm.runInNewContext(read('preload.js'),{require:()=>({contextBridge,ipcRenderer}),process:{argv:[],platform:'win32'}});
  const el=(tag,props,...children)=>{
    const node={tag,...props,children:children.filter(Boolean),dataset:{},parentElement:{},
      classList:{add(){},remove(){},toggle(){},contains(){return false;}},
      before(){},append(...a){this.children.push(...a);},prepend(){},replaceChildren(){},
      setAttribute(){},removeAttribute(){},remove(){},closest:()=>box,
      querySelectorAll:s=>node.children.filter(c=>s===c.tag || s==='.'+c.className),
      querySelector(s){
        const [first,rest]=s.split(' ');
        const child=this.querySelectorAll(first)[0];
        return rest ? child?.querySelector(rest) : child;
      },
      showModal(){this.open=true;},close(){this.open=false;this.onclose?.();}};
    nodes.push(node);
    return node;
  };
  const smallButton=(textContent,className,click)=>el('button',{textContent,className,click});
  const schedule=fn=>{timers.add(fn);return fn;};
  const document={body:el('body'),createComment:()=>({}),createElementNS:(_,tag)=>el(tag)};
  vm.runInNewContext(['stream-view','playlist','online'].map(name=>read('renderer/studio/'+name+'.js')).join('\n'),{
    window,document,URL,Date,el,smallButton,$:()=>el('div',{},el('button')),state:{me:{id:1},room:voice,selectedRoomId:7},
    performance,crypto:{randomUUID:()=>env.id},setTimeout:schedule,clearTimeout:f=>timers.delete(f),
    activeSession:()=>session,noVideoRight:()=>false,openScreenPicker:options=>picks.push(options),
    toast:assert.fail,requestAnimationFrame(){},cancelAnimationFrame(){}
  });
  const item=window.MusicLinks.publicPage(link);
  const box=window.OwlPlaylist.card(item,room,false,!room);
  const find=name=>nodes.find(n=>n.className===name);
  const hint=box.querySelector('.owl-meta span');
  if(room) await window.OwlOnline.together(voice,item,find('owl-sync'),hint);
  else await find('owl-open').click();
  window.desktop.positionMusicPage(env.id,{x:20,y:60,width:800,height:450});
  const page=env.currentPage();
  const poll=async()=>{
    assert.equal(timers.size,1);
    const [run]=timers;
    timers.delete(run);
    await run();
  };
  page.commit(403);
  page.challenge=false;
  page.prompt='Подтвердите, что вы человек';
  await poll();
  const browser=find('btn owl-check-browser'),picker=find('owl-choose-window'),modal=find('owl-check');
  assert.ok(browser.hidden);
  await find('owl-verify').click();
  page.prompt='Идёт загрузка...';
  await poll();
  assert.match(hint.textContent,/Жду результат проверки/);
  page.prompt='Подтвердите, что вы человек';
  await poll();
  assert.match(hint.textContent,/Сайт снова просит проверку/);
  assert.ok(modal.open && !browser.hidden && find('owl-retry').hidden);
  assert.equal(picks.length,0);
  if(room) {
    assert.equal(picker.hidden,false);
    await picker.click();
    assert.equal(picks[0].initialTab,'window');
    await poll();
    await find('owl-verify').click();
  } else assert.equal(picker,undefined);
  const afterRedraw=Date.now()+2000;
  t.mock.method(Date,'now',()=>afterRedraw);
  page.prompt='';
  page.fullscreenFrame={clientWidth:960,clientHeight:540,checkVisibility:()=>true};
  await poll();
  assert.equal(hint.textContent,'Сайт ещё не подтвердил доступ.');
  assert.ok(modal.open && !browser.hidden && !find('owl-retry').hidden);
  if(room) assert.equal(picker.hidden,false);
  page.loading=true;
  page.navigate();
  await poll();
  assert.ok(browser.hidden && modal.open);
  page.commit(200);
  page.loading=false;
  page.prompt='';
  page.fullscreenFrame={clientWidth:960,clientHeight:540,checkVisibility:()=>true};
  await poll();
  assert.ok(!modal.open && browser.hidden && find('owl-check-note').hidden);
  assert.doesNotMatch(hint.textContent,/проверк|не подтвердил доступ/);
  assert.equal(page.loads,1);
  if(room) await picker.click();
  assert.equal(picks.length,room?1:0);
  page.navigate();
  page.commit(403);
  page.fullscreenFrame=null;
  page.prompt='Подтвердите, что вы человек';
  await poll();
  assert.ok(browser.hidden && !find('owl-verify').hidden && !find('owl-retry').hidden);
  assert.match(hint.textContent,/Пройди проверку/);
  if(room) assert.equal(picker.hidden,true);
});
