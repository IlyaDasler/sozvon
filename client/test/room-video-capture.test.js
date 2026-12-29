'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const vm=require('node:vm');
const {createMusicPage}=require('../music-window');
const {permittedFrames}=require('../room-video-bridge');

const link='https://media.example.org/one';
const offer='v=0\r\nm=video 9 RTP/SAVPF 96\r\na=recvonly\r\nm=audio 9 RTP/SAVPF 111\r\na=recvonly\r\n';
class Track extends EventTarget {
  constructor(kind) {super(); this.kind=kind;this.readyState='live';}
  stop() {this.readyState='ended';}
}
class Stream extends EventTarget {
  constructor(tracks=[]) {super(); this.tracks=tracks;}
  addTrack(t) {this.tracks.push(t);this.dispatchEvent(new Event('addtrack'));}
  getTracks() {return this.tracks;}
  getAudioTracks() {return this.tracks.filter(t=>t.kind==='audio');}
  getVideoTracks() {return this.tracks.filter(t=>t.kind==='video');}
}
function setup(t,confirmPresentation) {
  const state={id:randomUUID(),video:true,probes:0,mutes:[],events:{}};
  const video=Object.assign(new EventTarget(),{tagName:'VIDEO',paused:false,readyState:4,muted:false,volume:1,
    currentSrc:'blob:https://media.example.org/synthetic',duration:90,currentTime:1,
    classList:{contains:()=>false},clientWidth:960,clientHeight:540,videoWidth:960,videoHeight:540,
    isConnected:true,checkVisibility:()=>!state.hidden,
    getBoundingClientRect:()=>({left:0,top:0,right:960,bottom:540,width:960,height:540}),
    captureStream(){
      state.probes++;
      if (state.cors) throw new DOMException('private URL with credentials','SecurityError');
      const tracks=[...state.noPicture?[]:[new Track('video')],...state.silent?[]:[new Track('audio')]];
      if (state.extra) tracks.push(new Track('audio'));
      return state.stream=new Stream(tracks);
    }});
  const blocker={getClientRects:()=>[{}],checkVisibility:()=>true,contains:()=>true};
  const doc={defaultView:{innerWidth:1000,innerHeight:560},body:{innerText:''},
    addEventListener(type,listener){state.events[type]=listener;},
    elementFromPoint:()=>blocker,querySelector(s){return this.querySelectorAll(s)[0] || null;},
    querySelectorAll(s) {
      if(s.includes('password') && state.login)return [blocker];
      if(s.includes('captcha') && state.challenge)return [blocker];
      const tags=s.split(',').map(tag=>tag.trim());
      if(state.otp && s.includes('one-time-code'))return [blocker];
      if(state.editing && s.includes('contenteditable'))return [blocker];
      if(state.extraAudio && tags.includes('audio'))return [blocker];
      if(state.embed && tags.includes('iframe'))return [blocker];
      if(tags.includes('video') && state.video)return state.extraVideo?[video,state.extraVideo]:[video];
      return [];
    }};
  video.ownerDocument=doc;
  video.getRootNode=()=>doc;
  class Peer {
    constructor(cfg) {assert.equal(cfg.iceServers.length,0);this.iceGatheringState='complete';}
    async setRemoteDescription(offer) {if (state.failOffer) throw Error();this.offer=offer;}
    addTrack(...args) {(state.tracks??=[]).push(args);}
    async createAnswer() {return {type:'answer',sdp:'v=0\r\nsynthetic'};}
    async setLocalDescription(answer) {this.localDescription=answer;}
    close() {state.closed=true;}
  }
  class Clock {
    constructor(cfg) {state.sink=cfg.sinkId.type;}
    async resume() {if(state.clockBlocked) throw Error('audio clock unavailable');}
    createMediaStreamSource(stream) {
      state.input=stream;
      return {connect:node=>{state.output=node.stream;},disconnect:()=>{state.disconnected=true;}};
    }
    createMediaStreamDestination() {return {stream:new Stream([new Track('audio')])};}
    async close(){state.clockClosed=true;}
  }
  const world=vm.createContext({document:doc,performance,window:new EventTarget(),AbortController,AudioContext:Clock,
    getComputedStyle:()=>({visibility:'visible'}),RTCPeerConnection:Peer,setInterval,clearInterval,
    setTimeout,clearTimeout});
  class View {
    constructor() {
      this.webContents=state.wc=Object.assign(new EventEmitter(),{
        getURL:()=>world.location.href,
        loadURL:async url=>{
          world.location=new URL(url);
          state.wc.mainFrame={origin:world.location.origin,frames:[]};
        },
        isDestroyed:()=>false,isLoadingMainFrame:()=>false,
        getMediaSourceId(requester){
          (state.mediaRequests??=[]).push(requester);
          return 'synthetic-tab-source';
        },
        async executeJavaScriptInIsolatedWorld(id,[{code}]){
          assert.equal(id,997);
          return vm.runInContext(code,world);
        },setAudioMuted(muted){state.mutes.push({muted,level:video.volume});},
        setWindowOpenHandler(handler){state.popup=handler;},close(){}
      });
    }
    setVisible(v){this.visible=v;}
    getVisible(){return this.visible;}
    setBounds(){}
  }
  const session={fromPartition(name,options){
    state.partition=name;
    state.options=options;
    return Object.assign(new EventEmitter(),{webRequest:{
      onBeforeRequest(fn){state.allow=fn;},
      onHeadersReceived(fn){state.received=fn;},
      onBeforeSendHeaders(fn){state.headers=fn;}
    },clearCache(){},
      setPermissionCheckHandler(){},setPermissionRequestHandler(fn){state.permission=fn;},async clearStorageData(){}});
  }};
  const api=createMusicPage({session,WebContentsView:View,confirmPresentation});
  const requester={isDestroyed:()=>false,getZoomFactor:()=>1};
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,isVisible:()=>true,getContentSize:()=>[1200,860],
    webContents:requester,contentView:{addChildView(){},removeChildView(){}}});
  api.account('https://example.org',1);
  t.after(()=>api.shutdown());
  const id=state.id;
  return Object.assign(state,{api,requester,parent,world,element:video,
    present:(key=randomUUID())=>api.presentVideo(id,requester,key),
    clock:(command={})=>api.clock(id,command),source:(key=randomUUID())=>api.videoSource(id,requester,key,offer),
    async open(options={},url=link) {
      const result=await api.open(url,parent,{id,viewer:false,resource:'web:'+url,roomVideo:true,...options});
      api.place(id,{x:10,y:100,width:960,height:540});
      return result;
    }});
}
test('host web video restores local volume before opening output, even on navigation',async t=>{
  const s=setup(t);
  s.video=false;
  await s.open({videoLevel:.07});
  assert.ok(s.mutes.at(-1).muted);
  assert.ok((await s.clock()).waiting);
  assert.ok(s.mutes.every(entry=>entry.muted));
  s.video=true;
  assert.ok((await s.clock()).videoReady);
  assert.deepEqual(s.mutes.at(-1),{muted:false,level:.07});
  assert.equal((await s.clock({muted:true})).videoLevel,undefined);
  assert.ok(s.mutes.at(-1).muted);
  assert.ok(await s.source());
  const audio=s.output.getAudioTracks()[0];
  assert.equal(audio.readyState,'live');
  await s.clock();
  assert.deepEqual(s.mutes.at(-1),{muted:false,level:.07});
  s.wc.emit('did-start-navigation',{},{isMainFrame:true,isSameDocument:false});
  assert.ok(s.mutes.at(-1).muted);
  s.element.volume=1;
  await s.clock();
  assert.ok(s.mutes.every(entry=>entry.muted || entry.level===.07));
});
test('trusted video unmute after saved zero restores sound without changing the outgoing track',async t=>{
  const s=setup(t);
  await s.open({videoLevel:0});
  assert.ok((await s.clock()).videoReady);
  assert.ok(s.element.muted && s.mutes.at(-1).muted);
  assert.ok(await s.source());
  const track=s.output.getAudioTracks()[0];
  const sound={type:'click',isTrusted:true,composedPath:()=>[{tagName:'BUTTON',ariaLabel:'Звук'}]};
  s.events.click({...sound,isTrusted:false});
  Object.assign(s.element,{muted:false,volume:1});
  assert.equal((await s.clock()).videoLevel,undefined);
  assert.ok(s.element.muted && s.mutes.at(-1).muted);
  s.events.keydown({type:'keydown',isTrusted:true,code:'KeyM'});
  s.element.muted=false;
  assert.equal((await s.clock()).videoLevel,.28);
  assert.deepEqual(s.mutes.at(-1),{muted:false,level:.28});
  s.events.pointerup({...sound,type:'pointerup'});
  s.element.volume=.12;
  assert.equal((await s.clock()).videoLevel,.12);
  s.events.click(sound);
  s.element.muted=true;
  assert.equal((await s.clock()).videoLevel,0);
  assert.ok(s.mutes.at(-1).muted);
  assert.equal(track.readyState,'live');
  assert.equal(s.output.getAudioTracks()[0],track);
  assert.equal(s.probes,1);
  s.events.click({type:'click',isTrusted:true,composedPath:()=>[{tagName:'BUTTON',ariaLabel:'Play'}]});
  Object.assign(s.element,{volume:1,muted:false});
  assert.equal((await s.clock()).videoLevel,undefined);
  assert.ok(s.element.muted && s.mutes.at(-1).muted);
  s.events.pointerup({...sound,type:'pointerup'});
  s.element.volume=.34;
  assert.equal((await s.clock()).videoLevel,.34);
  assert.ok(!s.element.muted && !s.mutes.at(-1).muted);
});
test('personal player keeps native controls usable in an activated cross-origin embed only',async t=>{
  const s=setup(t);
  s.video=false;
  const doc=s.world.document;
  const frame={tagName:'IFRAME',clientWidth:960,clientHeight:540,matches:()=>true,checkVisibility:()=>true};
  doc.activeElement=frame;
  doc.defaultView.navigator={userActivation:{isActive:false}};
  await s.open({personal:true,roomVideo:false,videoLevel:.09});
  await s.clock();
  assert.ok(s.mutes.at(-1).muted);
  doc.defaultView.navigator.userActivation.isActive=true;
  const sample=await s.clock();
  assert.equal(sample.videoLevel,undefined);
  assert.equal(s.mutes.at(-1).muted,false);
  assert.equal(await s.source(),null);
  doc.defaultView.navigator.userActivation.isActive=false;
  await s.clock();
  assert.equal(s.mutes.at(-1).muted,false);
  await s.open({personal:true,roomVideo:false,videoLevel:0});
  await s.clock();
  assert.ok(s.mutes.at(-1).muted);
});
test('YouTube only accepts one canonical anonymous host embed, without browser navigation',async t=>{
  const s=setup(t),id='synthetic01';
  const raw='https://www.youtube.com/watch?v='+id;
  const embed='https://www.youtube-nocookie.com/embed/'+id+'?controls=1&playsinline=1&autoplay=0';
  const cfg={resource:'yt:'+id};
  for (const bad of [raw+'&list=RD'+id,raw+'#1',raw+'xx',raw+'\n',embed,raw.replace('www.','music.'),raw.replace('www.','a@www.')])
    assert.equal(await s.open(cfg,bad),false,bad);
  for (const bad of [{viewer:true},{roomVideo:false},{personal:true},{roomAudio:true},{resource:'yt:synthetic02'}])
    assert.equal(await s.open({...cfg,...bad},raw),false);
  assert.equal(await s.open({},embed.split('?')[0]),false);
  assert.equal(s.wc,undefined);
  assert.deepEqual(await s.open(cfg,raw),{roomVideo:true});
  assert.equal(s.wc.getURL(),embed);
  assert.equal(s.options.cache,false);
  assert.doesNotMatch(s.partition,/^persist:/);
  const partition=s.partition;
  assert.equal(s.popup({url:raw}).action,'deny');
  for (const type of ['will-redirect','will-navigate','will-frame-navigate','login']) {
    let blocked=false;
    s.wc.emit(type,{preventDefault(){blocked=true;}},raw,{},()=>{});
    assert.ok(blocked,type);
  }
  const request=(url,resourceType='mainFrame')=>new Promise(resolve=>s.allow({url,resourceType,method:'GET'},resolve));
  assert.equal((await request(embed)).cancel,false);
  assert.equal((await request(raw)).cancel,true);
  assert.equal((await request(embed,'subFrame')).cancel,true);
  assert.equal((await request(embed+'#x')).cancel,true);
  assert.equal((await request('https://accounts.google.com/','xhr')).cancel,true);
  assert.equal((await request('https://youtube.com.example.org/test','media')).cancel,true);
  const {requestHeaders}=await new Promise(resolve=>s.headers({url:embed,resourceType:'mainFrame',
    requestHeaders:{Cookie:'secret',AUTHORIZATION:'secret'}},resolve));
  assert.deepEqual(requestHeaders,{Referer:'https://sozvon.sslip.io/'});
  const {responseHeaders}=await new Promise(resolve=>s.received({resourceType:'mainFrame',
    responseHeaders:{'Set-Cookie':['id=a'],'permissions-policy':['camera=()']}},resolve));
  assert.deepEqual(responseHeaders,{'permissions-policy':['camera=()','encrypted-media=()']});
  assert.deepEqual(await s.open(cfg,raw),{roomVideo:true});
  assert.notEqual(s.partition,partition);
  assert.equal((await s.clock()).videoReady,true);
  assert.ok(await s.source());
  s.element.dispatchEvent(new Event('encrypted'));
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
  assert.ok(!(await s.clock()).videoReady);
  assert.equal(await s.source(),null);
  s.wc.emit('did-navigate-in-page',{},embed+'#another',true);
  assert.equal(await s.clock(),null);
});
test('only the room host with a fresh visible player clock can capture',async t=>{
  const s=setup(t);
  assert.equal(await s.open({viewer:true}),false);
  assert.equal(await s.open({personal:true}),false);
  assert.equal(await s.open({roomAudio:true}),false);
  assert.equal(await s.open({resource:'ya:album/1'},'https://music.yandex.ru/album/1'),false);
  assert.deepEqual(await s.open(),{roomVideo:true});
  assert.equal(await s.source(),null);
  assert.equal((await s.clock()).videoReady,true);
  assert.equal(await s.api.videoSource(s.id,{},randomUUID(),offer),null);
  assert.equal(await s.api.videoSource(randomUUID(),s.requester,randomUUID(),offer),null);
  assert.equal(await s.api.videoSource(s.id,s.requester,randomUUID(),offer.replace('recvonly','sendrecv')),null);
  assert.equal(s.api.audioSource(s.id,s.requester),null);
  assert.equal(s.probes,0);
  assert.ok(await s.source());
  assert.equal(s.stream.getTracks().length,2);
  assert.equal(s.sink,'none');
  assert.equal(s.input,s.stream);
  assert.deepEqual(s.tracks,[[s.stream.getVideoTracks()[0]],[s.output.getAudioTracks()[0]]]);
  assert.notEqual(s.output.getAudioTracks()[0],s.stream.getAudioTracks()[0]);
  s.api.place(s.id,null);
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
  assert.equal(s.output.getAudioTracks()[0].readyState,'ended');
  assert.ok(s.clockClosed&&s.disconnected);
  assert.equal(await s.source(),null);
});
test('a failed audio clock closes the peer and releases the two original tracks',async t=>{
  const s=setup(t);
  await s.open();
  await s.clock();
  s.clockBlocked=true;
  assert.deepEqual(await s.source(),{error:'video-clock'});
  assert.ok(s.closed && s.clockClosed);
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
  assert.equal(s.tracks,undefined);
});
test('no sharing authentication, challenge, invisible, protected, foreign page or device video',async t=>{
  const s=setup(t);
  await s.open();
  for (const [object,key,value] of [[s,'login',true],[s,'challenge',true],[s,'hidden',true],
      [s.element,'mediaKeys',{}],[s.element,'srcObject',{}],[s.element,'isConnected',false],
      [s.world,'location',new URL(link+'/login')]]) {
    const saved=object[key];
    object[key]=value;
    assert.ok(!(await s.clock()).videoReady,key);
    assert.equal(await s.source(),null);
    object[key]=saved;
  }
  assert.equal(s.probes,0);
});
test('browser refusal and partial capture fail closed, no fallback',async t=>{
  const s=setup(t);
  await s.open();
  await s.clock();
  for (const [flag,error] of [['cors','video-restricted'],['silent','video-missing-audio'],
      ['noPicture','video-missing-picture'],['extra','video-tracks'],['failOffer','video-negotiation']]) {
    await s.clock();
    s[flag]=true;
    assert.deepEqual(await s.source(),{error});
    s[flag]=false;
    if (s.stream) assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
  }
  assert.equal(s.probes,5);
  assert.equal(s.tracks,undefined);
});
test('source revocation covers popup, navigation, retry with stale stop',async t=>{
  const s=setup(t);
  await s.open({resource:'vkv:video-1_2'},'https://vkvideo.ru/video-1_2');
  await s.clock();
  const old=randomUUID(),key=randomUUID();
  assert.ok(await s.source(old));
  assert.ok(await s.source(key));
  s.api.stopVideo(s.id,s.requester,old);
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='live'));
  s.element.dispatchEvent(new Event('emptied'));
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
  await s.clock();assert.ok(await s.source());
  s.wc.emit('did-start-navigation',{},{isMainFrame:true});
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
  await s.clock();assert.ok(await s.source());
  s.wc.emit('did-create-window',Object.assign(new EventEmitter(),{
    isDestroyed:()=>true,webContents:Object.assign(new EventEmitter(),{setWindowOpenHandler(){}})}));
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
  assert.equal(await s.source(),null);
});
test('a seek with only metadata keeps an existing stream but cannot open one or switch source',async t=>{
  const s=setup(t);
  await s.open();
  Object.assign(s.element,{readyState:1,seeking:true});
  assert.ok(!(await s.clock()).videoReady);
  Object.assign(s.element,{readyState:4,seeking:false});
  assert.ok((await s.clock()).videoReady);
  assert.ok(await s.source());
  Object.assign(s.element,{readyState:1,seeking:true});
  assert.ok((await s.clock()).videoReady);
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='live'));
  s.element.currentSrc+='-other';
  assert.ok(!(await s.clock()).videoReady);
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
});
test('a playlist uses the host embed and a separate opaque room identifier',async t=>{
  const s=setup(t);
  const resource='ytlist:'+randomUUID();
  for (const [list,seed] of [['RDsynthetic01','synthetic01'],['PLtest123','videoseries']]) {
    const raw='https://www.youtube.com/playlist?list='+list;
    for (const bad of [raw+'&si=extra',raw+'#1',raw+'%0a',raw.replace('www.','music.')])
      assert.equal(await s.open({resource},bad),false);
    for (const invalid of [{resource:'ytlist:'+list},{resource,viewer:true},{resource,personal:true},{resource,roomAudio:true}])
      assert.equal(await s.open(invalid,raw),false);
    assert.deepEqual(await s.open({resource},raw),{roomVideo:true});
    assert.equal(s.wc.getURL(),'https://www.youtube-nocookie.com/embed/'+seed+'?controls=1&playsinline=1&autoplay=0&listType=playlist&list='+list);
    assert.ok((await s.clock()).videoReady);
    assert.ok(await s.source());
  }
});
test('encrypted event permanently disqualifies the same video element',async t=>{
  const s=setup(t);
  await s.open();
  await s.clock();
  assert.ok(await s.source());
  s.element.dispatchEvent(new Event('encrypted'));
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
  assert.equal((await s.clock()).videoReady,false);
  assert.equal(await s.source(),null);
});
test('iframe allowlist is scoped to the current origin and canonical embed URL',()=>{
  const origin='https://rutube.ru',url=origin+'/play/embed/'+'a'.repeat(32);
  const frames=[{origin,url},{origin,url:url+'?token=x'},{origin,url:origin+'/login'},
    {origin,url,detached:true},{origin:'https://mover.uz',url:'https://mover.uz/video/embed/1234/'}];
  assert.deepEqual(permittedFrames({getURL:()=>url,mainFrame:{origin,frames}}),[url]);
});
test('Mover accepts only the same public embed ID after trailing slash canonicalization',async t=>{
  const s=setup(t),raw='https://mover.uz/watch/synthetic01';
  await s.open({},raw);
  const canonical='https://mover.uz/video/embed/synthetic01/';
  const navigate=async url=>{
    s.wc.emit('did-start-navigation',{},{isMainFrame:true,isSameDocument:false});
    await s.wc.loadURL(url);
    s.wc.emit('did-navigate',{},url);
    return s.clock();
  };
  assert.equal(s.wc.getURL(),canonical);
  assert.equal((await navigate(canonical.slice(0,-1))).videoReady,true);
  assert.equal(await s.source(),'v=0\r\nsynthetic');
  for (const bad of [canonical+'?auth=private',canonical+'#changed',canonical.replace('01','02'),raw]) {
    assert.ok(!(await navigate(bad)).videoReady);
    assert.ok(s.stream.getTracks().every(track=>track.readyState==='ended'));
    assert.equal(await s.source(),null);
  }
  assert.equal((await navigate(canonical)).videoReady,true);
  s.cors=true;
  assert.deepEqual(await s.source(),{error:'video-restricted'});
});
const mover='https://mover.uz/watch/synthetic01';
async function moverHost(t,confirm) {
  const s=setup(t,confirm);
  s.element.currentSrc='blob:https://mover.uz/synthetic';
  assert.deepEqual(await s.open({},mover),{roomVideo:true});
  const sample=await s.clock();
  assert.ok(sample.playing && sample.videoReady);
  return s;
}
function delayClock(s) {
  const execute=s.wc.executeJavaScriptInIsolatedWorld;
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  s.wc.executeJavaScriptInIsolatedWorld=async function(...args) {
    s.wc.executeJavaScriptInIsolatedWorld=execute;
    const snapshot=await execute.apply(this,args);
    await gate;
    return snapshot;
  };
  const result=s.clock();
  return ()=>{release();return result;};
}
test('a late Mover clock cannot overwrite a monitor adjustment or interrupt presentation',async t=>{
  for (const volume of [0,.13]) {
    const s=setup(t,async()=>true),key=randomUUID();
    s.element.currentSrc='blob:https://mover.uz/synthetic';
    await s.open({videoLevel:.72},mover);
    await s.clock();
    assert.ok(await s.present(key));
    const finish=delayClock(s);
    assert.ok((await s.clock({action:'monitorLevel',volume})).changed);
    const sample=await finish();
    assert.ok(sample.videoReady);
    assert.equal(sample.videoLevel,undefined);
    assert.equal(s.element.volume,1);
    assert.ok(s.mutes.at(-1).muted);
    s.api.stopVideo(s.id,s.requester,key);
    assert.equal(await s.clock({action:'monitorLevel',volume:.9}),null);
    await s.clock();
    assert.equal(s.mutes.at(-1).muted,volume===0);
    if (volume) assert.equal(s.element.volume,volume);
    else assert.ok(s.element.muted);
  }
});
test('a Mover tab grant and revocation invalidate a pending local clock, including repeated grants',async t=>{
  const s=setup(t,async()=>true);
  s.element.currentSrc='blob:https://mover.uz/synthetic';
  await s.open({videoLevel:.72},mover);
  await s.clock();
  for (let attempt=0;attempt<2;attempt++) {
    const key=randomUUID();
    const finish=delayClock(s);
    assert.ok(await s.present(key));
    s.api.stopVideo(s.id,s.requester,key);
    await finish();
    assert.ok(s.mutes.at(-1).muted,'must wait for a fresh local clock after revocation');
    assert.ok((await s.clock()).videoReady);
    assert.deepEqual(s.mutes.at(-1),{muted:false,level:.72});
  }
});
test('revoking before the first presentation clock restores the latest local volume',async t=>{
  for (const videoLevel of [.72,0]) {
    const s=setup(t,async()=>true),key=randomUUID();
    await s.open({videoLevel},mover);
    await s.clock();
    assert.ok(await s.present(key));
    assert.ok((await s.clock({action:'monitorLevel',volume:.13})).changed);
    s.api.stopVideo(s.id,s.requester,key);
    await s.clock();
    assert.deepEqual(s.mutes.at(-1),{muted:false,level:.13});
    assert.equal(s.element.muted,false);
  }
});
test('a rejected automatic capture never prompts or starts a Mover tab presentation',async t=>{
  const prompts=[];
  const s=await moverHost(t,async parent=>{prompts.push(parent);return true;});
  s.cors=true;
  assert.deepEqual(await s.source(),{error:'video-restricted'});
  assert.equal(prompts.length,0);
  assert.equal(s.mediaRequests,undefined);
  assert.equal(s.probes,1);
});
test('explicit presentation grants only the current Mover tab to the requesting host after consent',async t=>{
  for (const suffix of ['/','']) {
    const prompts=[];
    const s=await moverHost(t,async parent=>{prompts.push(parent);return true;});
    if (!suffix) {
      const url=s.wc.getURL().slice(0,-1);
      s.wc.emit('did-start-navigation',{},{isMainFrame:true,isSameDocument:false});
      await s.wc.loadURL(url);
      s.wc.emit('did-navigate',{},url);
      assert.ok((await s.clock()).videoReady);
    }
    const key=randomUUID();
    assert.equal(await s.present(key),'synthetic-tab-source');
    assert.equal(prompts.length,1);
    assert.equal(prompts[0],s.parent);
    assert.equal(s.mediaRequests.length,1);
    assert.equal(s.mediaRequests[0],s.requester);
    assert.equal(s.probes,0);
    s.api.stopVideo(s.id,s.requester,key);
  }
});
test('presentation requires affirmative native consent, including when the dialog fails',async t=>{
  for(const confirm of [undefined,async()=>false,async()=>{throw Error('closed');}]) {
    const s=await moverHost(t,confirm);
    assert.notEqual(typeof await s.present(),'string');
    assert.equal(s.mediaRequests,undefined);
  }
});
test('cancelling while the Mover dialog is open invalidates a late approval',async t=>{
  let release,shown;
  const prompt=new Promise(resolve=>{shown=resolve;});
  const approval=new Promise(resolve=>{release=resolve;});
  const s=await moverHost(t,async()=>{shown(true);return approval;});
  const key=randomUUID();
  const pending=s.present(key);
  assert.equal(await Promise.race([prompt,pending]),true);
  assert.notEqual(typeof await s.present(),'string');
  s.api.stopVideo(s.id,s.requester,key);
  release(true);
  assert.notEqual(typeof await pending,'string');
  assert.equal(s.mediaRequests,undefined);
  assert.ok((await s.clock()).videoReady);
  const retry=randomUUID();
  assert.equal(await s.present(retry),'synthetic-tab-source');
  s.api.stopVideo(s.id,s.requester,retry);
});
test('a Mover tab grant is single-use and restricted to the host app, the selected tab and both tracks',async t=>{
  let now=10000;
  t.mock.method(Date,'now',()=>now);
  const s=await moverHost(t,async()=>true);
  const request=(overrides={},wc=s.wc,permission='display-capture')=>new Promise(resolve=>s.permission(wc,permission,resolve,{
    isMainFrame:true,securityOrigin:'file:///',requestingUrl:s.wc.getURL(),mediaTypes:['video','audio'],...overrides}));
  assert.equal(await request(),false);
  const key=randomUUID();
  assert.ok(await s.present(key));
  s.api.stopVideo(s.id,{},key);
  s.api.stopVideo(s.id,s.requester,randomUUID());
  assert.equal(await request({},s.wc,'media'),false);
  assert.equal(await request({},{}),false);
  for(const detail of [{securityOrigin:'https://mover.uz/'},{isMainFrame:false},{requestingUrl:mover},
    {mediaTypes:['video']},{mediaTypes:['audio']},{mediaTypes:['audio','audio']}])
    assert.equal(await request(detail),false);
  assert.equal(await request(),true);
  assert.equal(await request(),false);
  assert.notEqual(typeof await s.present(),'string');
  s.api.stopVideo(s.id,s.requester,key);
  assert.ok((await s.clock()).videoReady);
  const expired=randomUUID();
  assert.ok(await s.present(expired));
  now+=10000;
  assert.equal(await request(),false);
  s.api.stopVideo(s.id,s.requester,expired);
  assert.ok((await s.clock()).videoReady);
  assert.ok(await s.present());
  s.api.place(s.id,null);
  assert.equal(await request(),false);
});
test('an unredeemed Mover grant expires if the clock goes stale or an unexpected frame appears',async t=>{
  let now=10000;
  t.mock.method(Date,'now',()=>now);
  for (const change of [()=>{now+=3000;},s=>{s.wc.mainFrame.frames=[{url:'https://mover.uz/banner'}];}]) {
    const s=await moverHost(t,async()=>true);
    const request=()=>new Promise(resolve=>s.permission(s.wc,'display-capture',resolve,{
      isMainFrame:true,securityOrigin:'file:///',requestingUrl:s.wc.getURL(),mediaTypes:['audio','video']}));
    assert.ok(await s.present());
    change(s);
    assert.equal(await request(),false);
    s.wc.mainFrame.frames=[];
    await s.clock();
    assert.equal(await request(),false,'a revoked grant cannot be reused');
  }
});
test('a later Mover login or embedded frame ends a presentation, but pausing does not',async t=>{
  for (const change of [s=>{s.login=true;},s=>{s.wc.mainFrame.frames=[{origin:'https://mover.uz'}];}]) {
    const s=await moverHost(t,async()=>true);
    const key=randomUUID(),events=[];
    s.requester.send=(...args)=>events.push(args);
    assert.equal(await s.present(key),'synthetic-tab-source');
    s.element.paused=true;
    await s.clock();
    assert.deepEqual(events,[]);
    change(s);
    await s.clock();
    assert.deepEqual(events,[['music-page:video-ended',s.id,key]]);
  }
});
test('only the current visible Mover host can request presentation with a fresh clock',async t=>{
  let now=10000,prompts=0;
  t.mock.method(Date,'now',()=>now);
  const s=setup(t,async()=>{prompts++;return true;});
  await s.open();
  assert.ok((await s.clock()).videoReady);
  assert.notEqual(typeof await s.present(),'string');
  await s.open({},mover);
  s.element.currentSrc='blob:https://mover.uz/synthetic';
  assert.notEqual(typeof await s.present(),'string');
  assert.ok((await s.clock()).videoReady);
  assert.notEqual(typeof await s.api.presentVideo(randomUUID(),s.requester,randomUUID()),'string');
  assert.notEqual(typeof await s.api.presentVideo(s.id,{...s.requester},randomUUID()),'string');
  assert.notEqual(typeof await s.present('invalid'),'string');
  s.parent.isVisible=()=>false;
  assert.notEqual(typeof await s.present(),'string');
  s.parent.isVisible=()=>true;
  now+=10000;
  assert.notEqual(typeof await s.present(),'string');
  assert.ok((await s.clock()).videoReady);
  s.api.place(s.id,null);
  assert.notEqual(typeof await s.present(),'string');
  assert.equal(prompts,0);
  assert.equal(s.mediaRequests,undefined);
});
test('a fresh clock cannot authorize sharing a blocked, paused or ambiguous Mover tab',async t=>{
  const s=await moverHost(t,async()=>true);
  for (const [object,key,value] of [
    [s,'hidden',true],[s,'login',true],[s,'challenge',true],[s,'embed',true],[s,'otp',true],
    [s,'editing',true],[s,'extraAudio',true],[s.wc.mainFrame,'frames',[{origin:'https://mover.uz',url:s.wc.getURL()}]],
    [s,'extraVideo',{...s.element}],[s.element,'mediaKeys',{}],[s.element,'paused',true],
    [s.element,'isConnected',false],[s.world,'location',new URL(mover+'/login')]
  ]) {
    assert.ok((await s.clock()).videoReady,key);
    const before=object[key];
    object[key]=value;
    assert.notEqual(typeof await s.present(),'string',key);
    assert.equal(s.mediaRequests,undefined,key);
    object[key]=before;
  }
});
test('presentation revalidates the visible Mover tab after the native dialog closes',async t=>{
  for (const change of [s=>s.api.place(s.id,null),s=>{s.login=true;},s=>s.wc.loadURL(mover+'/login')]) {
    let prompted=false;
    const s=await moverHost(t,async()=>{prompted=true;await change(s);return true;});
    assert.notEqual(typeof await s.present(),'string');
    assert.equal(prompted,true);
    assert.equal(s.mediaRequests,undefined);
  }
});
test('Mover starts once when the browser attaches audio after the first video frame',async t=>{
  const s=setup(t);
  await s.open({},'https://mover.uz/watch/synthetic01');
  s.element.currentSrc='blob:https://mover.uz/synthetic';
  s.silent=true;
  assert.ok((await s.clock()).videoReady);
  const pending=s.source();
  assert.equal(s.probes,1);
  assert.equal(s.tracks,undefined);
  await new Promise(resolve=>setImmediate(resolve));
  const audio=new Track('audio');
  s.stream.addTrack(audio);
  assert.equal(await pending,'v=0\r\nsynthetic');
  assert.equal(s.probes,1);
  assert.equal(s.input.getAudioTracks()[0],audio);
  assert.equal(s.tracks.length,2);
  // An event for the already attached pair can still be queued. Only a
  // change to the actual tracks should tear down the session.
  s.stream.dispatchEvent(new Event('addtrack'));
  assert.equal(audio.readyState,'live');
  s.stream.addTrack(new Track('audio'));
  assert.ok(s.stream.getTracks().every(track=>track.readyState==='ended'));
});
test('Mover aborts capture during track startup if access is revoked or the source changes',async t=>{
  const s=setup(t);
  await s.open({},'https://mover.uz/watch/synthetic01');
  s.noPicture=true;
  for (const reason of ['source','challenge','pause','revoke','encrypted']) {
    s.element.currentSrc='blob:https://mover.uz/'+reason;
    s.element.paused=false;
    s.challenge=false;
    assert.ok((await s.clock()).videoReady);
    const key=randomUUID();
    const pending=s.source(key);
    if (reason==='source') s.element.currentSrc+='-other';
    if (reason==='challenge') s.challenge=true;
    if (reason==='pause') s.element.paused=true;
    if (reason==='revoke') s.api.stopVideo(s.id,s.requester,key);
    if (reason==='encrypted') s.element.dispatchEvent(new Event('encrypted'));
    if (['source','challenge','pause'].includes(reason)) s.stream.addTrack(new Track('video'));
    assert.deepEqual(await pending,{error:'video-source'});
    assert.ok(s.stream.getTracks().every(track=>track.readyState==='ended'));
    assert.equal(s.tracks,undefined);
  }
  assert.equal((await s.clock()).videoReady,false);
});
test('Mover iframe requires a visible, attached and allowlisted same-origin document',async t=>{
  const s=setup(t);
  await s.open({},'https://mover.uz/watch/synthetic01');
  const top=s.world.document;
  const origin='https://mover.uz',url=origin+'/video/embed/synthetic01/';
  const child={...top,URL:url,location:{origin},defaultView:{...top.defaultView}};
  const frame={contentDocument:child,ownerDocument:top,clientWidth:960,clientHeight:540,
    checkVisibility:()=>!s.hiddenFrame,getBoundingClientRect:s.element.getBoundingClientRect};
  child.defaultView.frameElement=frame;
  const metadata={origin,url};
  s.wc.mainFrame.frames=[metadata];
  top.querySelectorAll=selector=>selector==='iframe'?[frame]:[];
  Object.assign(s.element,{ownerDocument:child,getRootNode:()=>child,currentSrc:'blob:'+origin+'/synthetic'});
  for (const [object,key,value] of [
    [frame,'contentDocument',null],[metadata,'detached',true],[s,'hiddenFrame',true],
    [child.location,'origin','https://other.example.org'],[metadata,'url',url+'?auth=1'],
    [s.element,'seeking',true],
  ]) {
    const before=object[key];
    object[key]=value;
    assert.ok(!(await s.clock()).videoReady,key);
    assert.equal(await s.source(),null);
    object[key]=before;
  }
  assert.equal(s.probes,0);
  assert.ok((await s.clock()).videoReady);
  assert.equal(await s.source(),'v=0\r\nsynthetic');
  metadata.detached=true;
  assert.ok(!(await s.clock()).videoReady);
  assert.ok(s.stream.getTracks().every(track=>track.readyState==='ended'));
});
test('renderer negotiates only receives and does not send SDP over the room socket',async t=>{
  const s=setup(t);
  await s.open({},'https://mover.uz/watch/synthetic01');await s.clock();
  assert.equal(s.wc.getURL(),'https://mover.uz/video/embed/synthetic01/');
  let pc,ended=0;
  class Peer {
    constructor() {pc=this;this.iceGatheringState='complete';}
    addTransceiver(kind,opts) {assert.equal(opts.direction,'recvonly');}
    async createOffer() {return {sdp:offer};}
    async setLocalDescription(o) {this.localDescription=o;}
    async setRemoteDescription(answer) {
      assert.equal(answer.type,'answer');
      for (const track of s.stream.getTracks()) this.ontrack({track:new Track(track.kind)});
      this.connectionState='connected';
      this.onconnectionstatechange();
    }
    close(){}
  }
  const window={desktop:{roomVideoSource:(id,key,sdp)=>s.api.videoSource(id,s.requester,key,sdp),
    onRoomVideoEnded:(id,key,callback)=>{
      s.requester.send=(name,source,k)=>{if(name==='music-page:video-ended' && source===id && key===k)callback();};
      return ()=>{delete s.requester.send;};
    },
    stopRoomVideo:(id,key)=>s.api.stopVideo(id,s.requester,key)}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../renderer/studio/video-capture'),'utf8'),
    {window,MediaStream:Stream,RTCPeerConnection:Peer,crypto:{randomUUID},setTimeout,clearTimeout});
  for (const [flag,code] of [['cors','video-restricted'],['silent','video-missing-audio'],['failOffer','video-negotiation']]) {
    s[flag]=true;
    await assert.rejects(window.RoomVideoCapture.start(s.id,()=>ended++),{code,message:code});
    assert.equal(ended,0);
    assert.equal(s.requester.send,undefined);
    s[flag]=false;
    await s.clock();
  }
  const result=await window.RoomVideoCapture.start(s.id,()=>ended++);
  assert.equal(result.stream.getTracks().length,2);
  pc.connectionState='disconnected';
  pc.onconnectionstatechange();
  assert.equal(ended,1);
  result.close();
  assert.equal(ended,1);
  assert.ok(s.stream.getTracks().every(t=>t.readyState==='ended'));
});
