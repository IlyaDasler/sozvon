'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const vm = require('node:vm');
const MusicLinks = require('../renderer/music-links');
const code = ['room-film', 'online'].map(name =>
  readFileSync(require.resolve('../renderer/studio/' + name), 'utf8')).join('\n');
const surfaceCode = readFileSync(require.resolve('../renderer/studio/stream-view'), 'utf8');
const resource = 'film:https://media.example.org/fixture.webm';

class Stream {
  constructor(tracks) { this.tracks = tracks; }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter(t => t.kind === 'video'); }
}
const track = kind => ({kind, enabled:true, readyState:'live', stop() { this.readyState='ended'; }});

// Host and guest have separate renderers. Only the server echo can authorize
// publication. No provider, browser, microphone or real timer is needed.
function fixture(embedded=false, guestAway=false) {
  let now = 1000;
  const picture = track('video'), sound = track('audio');
  const frame = Object.assign(new EventTarget(), {
    tagName:'VIDEO', readyState:4, videoWidth:640, currentTime:3, duration:75, paused:false,
    closest() {}, classList:{contains:()=>false},
    captureStream:()=>new Stream([picture,sound]),
    pause() { this.paused=true; this.dispatchEvent(new Event('pause')); },
    async play() { this.paused=false; this.dispatchEvent(new Event('playing')); },
  });
  const tracks = {cam:track('video'),screen:track('video'),mic:track('audio')};
  function client(id) {
    const nodes = [], sent = [], timers = new Set(), notices = [];
    const el = (tag,props={},...children) => {
      assert.notEqual(tag,'iframe');
      const n = {tag,...props,children,dataset:{},classList:{add(){},remove(){},toggle(){}},
        append(...items) { this.children.push(...items); },
        replaceChildren(...items) { this.children=items; },
        remove() { this.removed=true; }, querySelector:s=>s==='button'?{}:null,
        closest() { return null; }, close() {}, before() {}, removeAttribute() {}, setAttribute() {},
        pause() { this.paused=true; }, async play() { this.paused=false; },
        click() { return this.onclick(); }};
      nodes.push(n);
      return n;
    };
    const session = {
      local:{tracks:id===1?tracks:{},replace(slot,value) { this.tracks[slot]=value; }},
      listenMusic(host,level) { this.musicHost=host; this.level=level; },
      roomVideoTrack(host) { return host===1 && this.musicHost===host ? tracks.roomVideo : null; },
    };
    const voice = {roomId:7,roomVideo:true,joined:true,owlInvited:id===1,session};
    const pickers=[];
    const window = {
      MusicLinks,addEventListener(){},
      OwlDeck:{savedLevel:()=>id===1?11:29,rememberLevel(){}},
      ChannelOwl:{allowed:()=>id===1},
      OwlSurface:{action(node,name,label){node.dataset.action=name;node.ariaLabel=label;return node;}},
      OwlPlaylist:{watch:assert.fail,watchOffer:assert.fail,parse:assert.fail,close:()=>window.detach()},
      desktop:{openMusicPage:assert.fail,musicPageClock:assert.fail},
    };
    const away=guestAway && id===2;
    if (away) window.OwlPlaylist.popout=()=>window.pop={
      open:false,show(value){this.open=value;},dispose(){this.open=false;}
    };
    function schedule(fn) { timers.add(fn); return fn; }
    const cancel = fn => timers.delete(fn);
    vm.runInNewContext((embedded?surfaceCode+'\n':'')+code,{
      window,el,$:()=>el('div'),document:{body:away?{moveBefore(){}}:{},createElementNS:(_,tag)=>el(tag)},MediaStream:Stream,
      Audio:class {play(){} pause(){}},paintRange(){},
      URL,requestAnimationFrame(){},cancelAnimationFrame(){},
      smallButton:(textContent,className,onclick)=>el('button',{className,onclick,textContent}),
      state:{me:{id},room:voice,selectedRoomId:away?8:7},socket:{send:m=>sent.push(m)},
      activeSession:()=>session,noVideoRight:()=>!!session.noVideo,
      openScreenPicker:options=>pickers.push(options),
      settingsOpen:()=>false,roomById:()=>({hubId:8}),performance:{now:()=>now},crypto:{randomUUID},
      setInterval:schedule,clearInterval:cancel,setTimeout:schedule,clearTimeout:cancel,
      toast:text=>notices.push(text),
    });
    const online = window.OwlOnline;
    const receive = message => online.receive(voice,message);
    return {online,voice,session,sent,timers,notices,nodes,receive,el,window,pickers,
      button:name=>nodes.find(n=>n.className===name),input:label=>nodes.find(n=>n.ariaLabel===label),
      snapshot:playback=>receive({type:'room:online',roomId:7,playback}),
      attach:()=>window.detach=online.attach(frame,voice,false,resource),
    };
  }
  const host=client(1), guest=client(2);
  const detach=embedded?()=>host.online.endShared():host.attach();
  function play() {
    frame.dispatchEvent(new Event('playing'));
    return {...host.sent.at(-1),host:1};
  }
  return {host,guest,frame,tracks,picture,sound,play,detach,advance(ms){now+=ms;}};
}

test('a film publishes only after a matching host echo and releases only its own tracks',()=>{
  const {host,frame,tracks,picture,sound,play,detach}=fixture();
  const original={...tracks};
  const snapshot=play();
  assert.equal(snapshot.roomVideo,true);
  assert.equal(snapshot.roomAudio,true);
  assert.equal(snapshot.duration,75000);
  assert.equal(snapshot.position,3000);
  assert.equal(snapshot.resource,resource);
  assert.deepEqual(tracks,original);
  host.snapshot({...snapshot,resource:resource+'.mp4'});
  host.snapshot({...snapshot,roomVideo:false});
  host.receive({type:'room:transport',playing:true,resource,position:40000});
  assert.equal(frame.currentTime,3);
  assert.deepEqual(tracks,original);
  host.snapshot(snapshot);
  assert.equal(tracks.roomVideo,picture);
  assert.equal(tracks.roomMusic,sound);
  const replacement=tracks.roomMusic=track('audio');
  detach();
  assert.equal(host.sent.at(-1).stop,true);
  assert.equal(host.timers.size,0);
  assert.equal(tracks.roomVideo,null);
  assert.equal(tracks.roomMusic,replacement);
  assert.equal(replacement.readyState,'live');
  assert.equal(picture.readyState,'ended');
  assert.equal(sound.readyState,'ended');
  for (const [slot,t] of Object.entries(original)) {
    assert.equal(tracks[slot],t);
    assert.equal(t.readyState,'live');
  }
  host.snapshot(snapshot);
  assert.equal(tracks.roomVideo,null);
});

test('viewer uses one incoming track, requests global pause and seek, and controls only local volume',()=>{
  const {host,guest,frame,picture,sound,play,detach,advance}=fixture();
  const snapshot=play();
  host.snapshot(snapshot);
  guest.snapshot(snapshot);
  const [video]=guest.nodes.filter(n=>n.tag==='video');
  assert.equal(video.src,undefined);
  assert.equal(video.srcObject.getVideoTracks()[0],picture);
  assert.equal(video.srcObject.getAudioTracks().length,0);
  assert.equal(guest.session.level,.29);
  const volume=guest.input('Громкость');
  volume.value=72;
  volume.oninput();
  assert.equal(guest.session.level,.72);
  assert.equal(frame.volume,.11);
  assert.equal(guest.sent.length,0);

  guest.button('owl-room-toggle').click();
  const pause=guest.sent.pop();
  assert.equal(pause.playing,false);
  assert.equal(pause.host,1);
  host.receive(pause);
  assert.ok(frame.paused && !sound.enabled);
  guest.snapshot({...host.sent.at(-1),host:1});
  assert.equal(guest.session.level,0);
  const position=guest.input('Позиция');
  assert.equal(+position.max,75000);
  position.value=32000;
  position.oninput();
  position.onchange();
  const seek=guest.sent.pop();
  assert.equal(seek.position,32000);
  assert.equal(seek.resource,resource);
  assert.equal(seek.type,'room:transport');
  assert.equal(seek.playing,undefined);
  host.receive({...seek,playing:false,resource:resource+'.mp4'});
  assert.equal(frame.currentTime,3);
  host.receive({...seek,playing:false});
  assert.equal(frame.currentTime,32);
  assert.ok(frame.paused);
  advance(500);
  frame.dispatchEvent(new Event('seeked'));
  guest.snapshot({...host.sent.at(-1),host:1});
  assert.equal(+position.value,32000);
  guest.button('owl-room-toggle').click();
  host.receive(guest.sent.pop());
  guest.snapshot({...host.sent.at(-1),host:1});
  assert.ok(!frame.paused && sound.enabled);
  assert.equal(guest.session.level,.72);
  assert.equal(guest.nodes.filter(n=>n.tag==='video').length,1);
  guest.button('owl-close').click();
  assert.equal(video.srcObject,null);
  assert.equal(guest.session.musicHost,null);
  assert.equal(guest.sent.length,0);
  guest.button('room-film-reopen').click();
  assert.equal(video.srcObject.getVideoTracks()[0],picture);
  detach();
  guest.snapshot(null);
  assert.equal(guest.session.musicHost,null);
  assert.equal(video.srcObject,null);
  assert.equal(guest.timers.size,0);
});

test('a different publisher cannot authorize a pending capture, and revocation releases a live one',()=>{
  const {host,tracks,picture,sound,play}=fixture();
  const snapshot=play();
  host.snapshot({...snapshot,host:3});
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  host.snapshot(null);
  host.snapshot(snapshot);
  assert.equal(tracks.roomVideo,picture);
  host.snapshot(null);
  assert.equal(picture.readyState,'ended');
  assert.equal(sound.readyState,'ended');
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  assert.equal(host.timers.size,0);
});

test('a late viewer receives one pending relay after join and never opens a provider URL',()=>{
  const {host,guest,picture,play,detach}=fixture();
  const snapshot=play();
  host.snapshot(snapshot);
  guest.voice.joined=false;
  guest.snapshot(snapshot);
  assert.equal(guest.nodes.filter(n=>n.tag==='video').length,0);
  guest.voice.joined=true;
  guest.online.resume(guest.voice);
  for (const key of [resource,'sync:vkv:clip1_2','sync:web:https://media.example.org/show']) {
    guest.snapshot({...snapshot,resource:key});
    const video=guest.nodes.filter(n=>n.tag==='video').at(-1);
    assert.equal(video.src,undefined);
    assert.equal(video.srcObject.getVideoTracks()[0],picture);
    assert.equal(guest.nodes.filter(n=>n.tag==='video' && n.srcObject).length,1);
  }
  guest.online.reset();
  assert.equal(guest.timers.size,0);
  assert.equal(picture.readyState,'live');
  detach();
});

test('a late viewer away from the voice room sees the first live frame after an inline poster',()=>{
  const {guest,tracks,picture}=fixture(true,true);
  const poster={host:1,roomVideo:true,roomAudio:false,playing:false,position:0,duration:0,
    resource:'sync:web:https://films.example.org/episode-1/'};
  guest.voice.joined=false;
  guest.snapshot(poster);
  guest.voice.joined=true;
  guest.online.resume(guest.voice);
  const pop=guest.window.pop;
  const video=guest.nodes.find(n=>n.tag==='video');
  assert.equal(pop.open,false);
  assert.equal(video.srcObject,null);
  tracks.roomVideo=picture;
  guest.snapshot({...poster,roomAudio:true,playing:true,duration:90000});
  assert.equal(guest.session.level,.29);
  assert.equal(video.srcObject.getVideoTracks()[0],picture);
  assert.equal(pop.open,true);
  guest.snapshot(null);
  assert.equal(pop.open,false);
  assert.equal(video.srcObject,null);
  assert.equal(guest.timers.size,0);
});

test('replacement poster closes the empty floating shell and a new track restores the same viewer',()=>{
  const {guest,tracks,picture}=fixture(true,true);
  const poster={host:1,roomVideo:true,roomAudio:false,playing:false,position:0,duration:0,
    resource:'sync:web:https://films.example.org/episode-1/'};
  const live={...poster,roomAudio:true,playing:true,duration:90000};
  tracks.roomVideo=picture;
  guest.snapshot(live);
  const pop=guest.window.pop;
  const video=guest.nodes.find(n=>n.tag==='video');
  assert.equal(pop.open,true);
  guest.snapshot({...live,playing:false});
  assert.equal(pop.open,true,'shared pause keeps the picture');
  guest.snapshot(poster);
  assert.equal(guest.session.level,0);
  assert.equal(video.srcObject,null);
  assert.equal(pop.open,false);
  tracks.roomVideo=track('video');
  guest.snapshot(live);
  assert.equal(pop.open,true);
  assert.equal(video.srcObject.getVideoTracks()[0],tracks.roomVideo);
  assert.equal(guest.nodes.filter(n=>n.tag==='video').length,1);
  guest.button('owl-close').click();
  guest.snapshot(poster);
  guest.snapshot(live);
  assert.equal(pop.open,false,'do not reopen a locally dismissed broadcast');
  assert.equal(guest.session.musicHost,null);
  guest.online.reset();
});

test('a rejected or unsupported capture never opens a fallback player or publishes a track',()=>{
  for (const denied of [true,false]) {
    const {host,frame,play,tracks,picture,sound,detach}=fixture();
    if (!denied) frame.captureStream=()=>new Stream([sound]);
    play();
    if (denied) host.receive({type:'room:online:denied',roomId:7});
    else {
      assert.equal(host.sent.length,0);
      detach();
    }
    assert.ok(host.notices.length);
    assert.equal(host.timers.size,0);
    assert.ok(!tracks.roomVideo && !tracks.roomMusic);
    assert.equal(sound.readyState,'ended');
    if (denied) assert.equal(picture.readyState,'ended');
  }
});

// Use the real native-view controls and two independent room renderers.
// Only the host has IPC and captures a pair of synthetic media tracks.
const poster={waiting:true,startPoster:true};
const live={waiting:false,playing:true,videoReady:true,position:1200,duration:45000};
async function vkRoom(item,allowTab=false) {
  const f=fixture(true);
  const {host,guest,picture,sound}=f;
  const {window,el}=host;
  const panel=el('div'),button=el('button'),hint=el('span');
  button.closest=s=>s.includes('.owl-playlist')?panel:null;
  const commands=[],attempts=[],failures=[];
  let sample=poster,tick,id;
  window.ChannelOwl.stop=()=>{};
  window.PersonalPlayer={close(){}};
  Object.assign(window.OwlPlaylist,{closePersonal(){},closeEmbed(){}});
  const vk=item || MusicLinks.fromResource('vkv:video-1_2');
  window.desktop={
    screen:true,
    presentRoomVideo:assert.fail,
    async openMusicPage(url,options) {
      assert.equal(url,vk.url);
      assert.equal(options.roomVideo,true);
      assert.equal(options.viewer,false);
      id=options.id;
      return {roomVideo:true};
    },
    async musicPageClock(key,command) {
      assert.equal(key,id);
      if (command.action) commands.push(command);
      if (command.action==='transport') sample={...sample,playing:command.playing};
      return sample;
    },
    positionMusicPage(){},closeMusicPage(){},
  };
  window.RoomVideoCapture={present:assert.fail,async start(key) {
    assert.equal(key,id);
    attempts.push(key);
    if (failures.length) throw Object.assign(new Error(),{code:failures.shift()});
    return {stream:new Stream([picture,sound]),close(){}};
  }};
  if (allowTab) {
    window.desktop.browserTabSource=assert.fail;
    window.RoomVideoCapture.browser=assert.fail;
  }
  window.OwlSurface.watchClock=(_,read)=>{tick=read;return {stop(){},wake(){}};};
  await host.online.together(host.voice,vk,button,hint);
  return {...f,hint,attempts,commands,failures,
    async poll(next=sample,ms=420) {
      sample=next;
      f.advance(ms);
      const before=host.sent.length;
      await tick();
      return host.sent.slice(before);
    },
    echo(msg) {
      const snapshot=msg.stop?null:{...msg,host:1};
      host.snapshot(snapshot);
      guest.snapshot(snapshot);
    },
  };
}

test('VK poster shows a waiting status only, a separate live echo enables media and shared pause',async()=>{
  const {host,guest,attempts,poll,echo,tracks,picture,sound,hint,commands,detach}=await vkRoom();
  const [start]=await poll(poster);
  assert.equal(start.resource,'sync:vkv:video-1_2');
  assert.equal(start.roomVideo,true);
  assert.equal(start.roomAudio,false);
  assert.equal(start.playing,false);
  assert.equal(start.position,0);
  assert.equal(start.duration,0);
  assert.match(hint.textContent,/Нажми ▶/);
  echo(start);
  const video=guest.nodes.find(n=>n.tag==='video');
  const player=guest.button('owl-surface room-film-player');
  const status=guest.button('owl-meta').children[1];
  const toggle=guest.button('owl-room-toggle');
  assert.equal(status.textContent,'Ведущий запускает видео…');
  assert.equal(player.hidden,true);
  assert.equal(guest.button('owl-full').hidden,true);
  assert.equal(toggle.disabled,true);
  assert.equal(guest.input('Позиция').disabled,true);
  toggle.click();
  assert.equal(guest.sent.length,0);
  assert.equal(video.src,undefined);
  assert.equal(video.srcObject,null);
  assert.equal(guest.session.musicHost,undefined);
  assert.equal((await poll(poster)).length,0);
  assert.equal(attempts.length,0);
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);

  const [playing]=await poll(live);
  assert.equal(playing.playing,true);
  assert.equal(playing.roomAudio,true);
  assert.equal(attempts.length,1);
  host.snapshot({...start,host:1}); // delayed poster echo
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  video.readyState=4;
  echo(playing);
  assert.equal(tracks.roomVideo,picture);
  assert.equal(tracks.roomMusic,sound);
  assert.equal(video.srcObject.getVideoTracks()[0],picture);
  assert.equal(guest.nodes.filter(n=>n.tag==='video').length,1);
  assert.equal(guest.session.level,.29);
  assert.equal(status.textContent,'Идёт эфир');
  assert.equal(player.hidden,false);
  assert.equal(toggle.disabled,false);
  for (const playing of [false,true]) {
    toggle.click();
    const request=guest.sent.pop();
    assert.equal(request.type,'room:transport');
    assert.equal(request.playing,playing);
    host.receive(request);
    assert.equal(commands.at(-1).action,'transport');
    const [update]=await poll();
    echo(update);
    assert.equal(status.textContent,playing?'Идёт эфир':'На паузе');
    assert.equal(guest.session.level,playing ? .29 : 0);
    assert.equal(sound.enabled,playing);
    assert.equal(attempts.length,1);
  }
  detach();
  echo(host.sent.at(-1));
  assert.equal(video.srcObject,null);
  assert.equal(guest.timers.size,0);
});

test('a different room source revokes a pending VK capture and a delayed echo cannot restore it',async()=>{
  const {host,poll,echo,tracks,picture,sound}=await vkRoom();
  const [start]=await poll(poster);
  echo(start);
  const [playing]=await poll(live);
  host.snapshot({...playing,resource:'sync:vkv:video-1_3',host:1});
  assert.equal(picture.readyState,'ended');
  assert.equal(sound.readyState,'ended');
  host.snapshot({...playing,host:1});
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  assert.equal(host.online.sharing(),false);
});

// VK can expose its native control before the event listener has mounted.
// Run the actual isolated page clock against a synthetic player in that state.
async function vkPauseFixture(ignore=1) {
  const f=await vkRoom();
  const {host,guest,poll,echo}=f;
  const file=readFileSync(require.resolve('../music-window'),'utf8');
  const media={
    tagName:'VIDEO',paused:false,readyState:4,currentTime:1.2,duration:45,
    clientWidth:640,clientHeight:360,classList:{contains:name=>name==='player-media'},
    getRootNode:()=>doc,pause(){this.paused=true;},async play(){this.paused=false;},
  };
  let clicks=0;
  const button={
    getBoundingClientRect:()=>({x:1,y:1,width:30,height:30}),
    contains:()=>true,click(){if (++clicks>ignore) media.pause();},
  };
  const doc={
    body:{innerText:''},elementFromPoint:()=>button,querySelector:()=>null,
    querySelectorAll(selector){
      if (selector==='audio,video') return [media];
      if (selector.includes('Приостановить')) return [button];
      return [];
    },
  };
  const pageClock=vm.runInNewContext(file.slice(file.indexOf('function pageClock('),file.indexOf('function catalogue('))+'\npageClock',{
    document:doc,performance,location:{hostname:'vkvideo.ru'},getComputedStyle:()=>({visibility:'visible'}),
  });
  const calls=[];
  host.window.desktop.musicPageClock=async(_,command)=>{
    if (command.action) calls.push(command);
    const target=command.action==='transport'?{desired:command.playing}:null;
    return {...pageClock(target,null,null,null,null,false,()=>true,'https://vkvideo.ru/video_ext.php',[]),waiting:false};
  };
  const [start]=await poll();
  echo(start);
  guest.button('owl-room-toggle').click();
  const request=guest.sent.pop();
  assert.equal(request.playing,false);
  host.receive(request);
  await new Promise(resolve=>setImmediate(resolve));
  return {...f,media,calls,clicks:()=>clicks};
}

test('first VK pause is confirmed by the media clock even if the native button ignored the first click',async()=>{
  const {guest,media,clicks,poll,echo,sound,calls,detach}=await vkPauseFixture();
  assert.equal(clicks(),1);
  assert.equal(media.paused,false);
  const early=await poll(undefined,16);
  assert.equal(early.length,0);
  assert.equal(clicks(),1);
  media.currentTime+=.42;
  const messages=[...await poll(),...await poll(undefined,16)];
  assert.equal(clicks(),2);
  assert.equal(calls.length,2);
  assert.equal(messages.length,1);
  assert.equal(messages[0].playing,false);
  assert.equal(messages[0].position,1620);
  echo(messages[0]);
  assert.equal(guest.button('owl-meta').children[1].textContent,'На паузе');
  assert.equal(guest.session.level,0);
  assert.equal(sound.enabled,false);
  detach();
});

test('VK ignores obsolete pause retries after a real pause or a new seek, and retries at most once',async()=>{
  for (const reason of ['paused','seek','ignored','timeout']) {
    const {host,media,calls,clicks,poll,detach}=await vkPauseFixture(Infinity);
    if (reason==='paused') media.pause();
    if (reason==='seek') host.receive({type:'room:transport',playing:true,resource:'sync:vkv:video-1_2',position:5000});
    if (reason==='timeout') await poll(undefined,3000);
    for (let i=0;i<8;i++) await poll();
    assert.equal(clicks(),reason==='ignored'?2:1,reason);
    assert.equal(calls.filter(c=>c.action==='transport').length,clicks());
    detach();
  }
});

for (const flag of ['auth','challenge','failed']) {
  test('VK '+flag+' cannot announce or relay the page before or during a live stream',async()=>{
    for (const waiting of [true,false]) {
      const {host,guest,poll,echo,tracks,attempts,sound,picture}=await vkRoom();
      const blocked={...live,[flag]:true,waiting};
      assert.equal((await poll(blocked)).length,0);
      assert.equal(attempts.length,0);
      const [posterMsg]=await poll(poster);
      echo(posterMsg);
      const stopped=await poll(blocked);
      assert.equal(stopped.length,1);
      assert.equal(stopped[0].stop,true);
      echo(stopped[0]);
      assert.equal(guest.timers.size,0);
      const [start]=await poll(live);
      echo(start);
      assert.equal(tracks.roomVideo,picture);
      assert.equal(tracks.roomMusic,sound);
      const ended=await poll(blocked);
      assert.equal(ended.length,1);
      assert.equal(ended[0].stop,true);
      echo(ended[0]);
      assert.equal(guest.timers.size,0);
      assert.equal(guest.session.musicHost,null);
      assert.ok(!tracks.roomVideo && !tracks.roomMusic);
      assert.equal(sound.readyState,'ended');
      assert.equal(picture.readyState,'ended');
      assert.equal((await poll(blocked)).length,0);
      assert.equal(attempts.length,1);
      host.online.endShared();
    }
  });
}

test('a late window handoff cannot stop a replacement room player',async()=>{
  const page=MusicLinks.publicPage('https://example.org/watch/synthetic01');
  const {host}=await vkRoom(page);
  const old=host.online.windowHandoff(host.voice);
  assert.equal(host.online.windowHandoff({}),undefined);
  host.online.endShared();
  const panel=host.el('div'),button=host.el('button');
  button.closest=s=>s.includes('.owl-playlist')?panel:null;
  await host.online.together(host.voice,page,button,host.el('span'));
  old();
  assert.equal(host.online.sharing(),true);
  host.online.windowHandoff(host.voice)();
  assert.equal(host.online.sharing(),false);
});

test('a foreign embed offers a manual action only after stable detection, never captures or opens a guest site',async()=>{
  const {host,poll,hint,attempts,echo,guest}=await vkRoom(MusicLinks.publicPage('https://example.org/watch/synthetic01'));
  const foreign={waiting:true,externalPlayer:true};
  const choose=host.button('owl-choose-window');
  assert.deepEqual(await poll(foreign),[]);
  assert.ok(choose.hidden);
  await poll({waiting:true,loading:true});
  await poll(foreign,3000);
  assert.ok(choose.hidden);
  assert.deepEqual(await poll(foreign,2600),[]);
  assert.equal(choose.hidden,false);
  assert.match(hint.textContent,/вложенном/);
  assert.equal(host.pickers.length,0);
  assert.equal(attempts.length,0);
  const [start]=await poll({waiting:true,inlinePoster:true});
  assert.ok(choose.hidden && start.roomVideo && !start.roomAudio && !start.playing);
  echo(start);
  assert.equal(guest.button('owl-meta').children[1].textContent,'Ведущий запускает видео…');
  const [stop]=await poll(foreign);
  assert.ok(stop.stop);
  assert.equal(attempts.length,0);
  host.online.endShared();
});

test('a failed direct capture still offers a browser tab, cancellation only resumes the host view',async()=>{
  const page=MusicLinks.publicPage('https://example.org/watch/synthetic01');
  const {host,guest,poll,failures,attempts,tracks,detach}=await vkRoom(page,true);
  const button=host.button('owl-tab-browser');
  failures.push('video-restricted');
  await poll(live);
  assert.ok(!button.hidden);
  let decline;
  host.window.RoomVideoCapture.browser=()=>new Promise((_,reject)=>{decline=reject;});
  const pending=button.click();
  assert.ok(button.disabled);
  assert.deepEqual(await poll(live),[]);
  decline({code:'video-cancelled'});
  await pending;
  assert.ok(!button.disabled);
  assert.deepEqual(await poll({waiting:true,challenge:true}),[]);
  assert.equal(guest.nodes.filter(n=>n.tag==='video').length,0);
  assert.equal(attempts.length,1);
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  assert.equal(host.notices.length,0);
  const retry=button.click();
  decline({code:'video-timeout'});
  await retry;
  assert.match(host.notices.at(-1),/Время.*Показать вкладку/);
  assert.ok(!button.disabled && !tracks.roomVideo && !tracks.roomMusic);
  detach();
});
test('a stale same-URL page echo must not publish the host browser tab before its own acknowledgement',async()=>{
  const page=MusicLinks.publicPage('https://example.org/watch/synthetic01');
  const {host,guest,picture,sound,tracks,poll,echo,detach}=await vkRoom(page,true);
  host.window.RoomVideoCapture.browser=async()=>({stream:new Stream([picture,sound]),close(){}});
  assert.deepEqual(await poll({waiting:true,challenge:true}),[]);
  await host.button('owl-tab-browser').click();
  const [offer]=await poll();
  assert.ok(offer.browserTab);
  assert.equal(offer.resource,'sync:web:'+page.url);
  const previous={...offer,host:1,duration:45000};
  delete previous.browserTab;
  host.snapshot(previous);
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  echo(offer);
  assert.equal(tracks.roomVideo,picture);
  assert.equal(tracks.roomMusic,sound);
  assert.equal(guest.nodes.find(n=>n.tag==='video').srcObject.getVideoTracks()[0],picture);
  detach();
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
});
test('a guest can pause the matching browser video and resume after source acknowledgment',async()=>{
  const page=MusicLinks.publicPage('https://example.org/watch/synthetic01');
  const {host,guest,picture,sound,poll,echo,detach}=await vkRoom(page,true);
  const commands=[];
  let confirm;
  host.window.RoomVideoCapture.browser=async()=>({stream:new Stream([picture,sound]),close(){},
    setPlaying(playing){commands.push(playing);return new Promise(resolve=>{confirm=resolve;});}});
  await poll({waiting:true,challenge:true});
  await host.button('owl-tab-browser').click();
  echo((await poll())[0]);
  function toggle(){
    guest.button('owl-room-toggle').click();
    host.receive(guest.sent.pop());
  }
  toggle();
  assert.deepEqual(commands,[false]);
  assert.ok(!picture.enabled && !sound.enabled);
  confirm(true);
  await Promise.resolve();
  echo((await poll())[0]);
  toggle();
  assert.deepEqual(commands,[false,true]);
  assert.ok(!picture.enabled && !sound.enabled);
  confirm(true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(picture.enabled && sound.enabled);
  detach();
});
test('a late live echo cannot leak browser-tab audio or video after a guest pause',async()=>{
  const page=MusicLinks.publicPage('https://example.org/watch/synthetic01');
  const {host,guest,picture,sound,poll,echo,detach}=await vkRoom(page,true);
  host.window.RoomVideoCapture.browser=async()=>({stream:new Stream([picture,sound]),close(){}});
  await poll({waiting:true,challenge:true});
  await host.button('owl-tab-browser').click();
  const [offer]=await poll();
  const legacy={...offer};
  delete legacy.browserTab;
  delete legacy.duration;
  echo(legacy);
  guest.button('owl-room-toggle').click();
  host.receive(guest.sent.pop());
  assert.ok(!picture.enabled && !sound.enabled);
  host.snapshot({...offer,host:1});
  assert.ok(!picture.enabled && !sound.enabled);
  const [paused]=await poll();
  assert.equal(paused.playing,false);
  echo(paused);
  assert.equal(guest.session.level,0);
  guest.button('owl-room-toggle').click();
  host.receive(guest.sent.pop());
  assert.ok(picture.enabled && sound.enabled);
  const [resumed]=await poll();
  assert.equal(resumed.playing,true);
  echo(resumed);
  assert.equal(guest.session.level,.29);
  detach();
});
test('switching links during tab selection releases the late grant without touching the new check',async()=>{
  const page=MusicLinks.publicPage('https://example.org/watch/synthetic01');
  const next=MusicLinks.publicPage('https://example.org/watch/synthetic02');
  const {host,guest,picture,sound,tracks,poll,detach}=await vkRoom(page,true);
  let grant,ended,closed=0;
  host.window.RoomVideoCapture.browser=(_,onEnded)=>new Promise(resolve=>{grant=resolve;ended=onEnded;});
  await poll({waiting:true,challenge:true});
  const pending=host.button('owl-tab-browser').click();
  const panel=host.el('div'),button=host.el('button');
  button.closest=s=>s.includes('.owl-playlist')?panel:null;
  host.window.desktop.openMusicPage=async url=>{
    assert.equal(url,next.url);
    return {roomVideo:true};
  };
  host.window.desktop.musicPageClock=async()=>({waiting:true,challenge:true});
  await host.online.together(host.voice,next,button,host.el('span'));
  grant({stream:new Stream([picture,sound]),close(){closed++;picture.stop();sound.stop();}});
  await pending;
  ended();
  assert.equal(closed,1);
  assert.ok(host.online.sharing());
  assert.deepEqual(await poll(),[]);
  assert.equal(host.sent.length,0);
  assert.equal(guest.nodes.filter(n=>n.tag==='video').length,0);
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  detach();
});
test('a refused public embed offers an explicit window picker without starting capture',async()=>{
  const page=MusicLinks.publicPage('https://mover.uz/watch/SMmJDVGa');
  const {host,guest,poll,failures,attempts,tracks}=await vkRoom(page);
  const link=host.button('btn owl-check-browser');
  const choose=host.button('owl-choose-window');
  assert.ok(link.hidden && choose.hidden);
  failures.push('video-restricted');
  await poll(live);
  assert.equal(link.href,page.url);
  assert.equal(link.hidden,false);
  assert.equal(choose.hidden,false);
  assert.ok(!guest.button('owl-choose-window'));
  assert.equal(host.pickers.length,0);
  host.session.noVideo=true;
  await choose.click();
  assert.equal(host.pickers.length,0);
  host.session.noVideo=false;
  await choose.click();
  assert.equal(host.pickers.length,1);
  assert.equal(host.pickers[0].initialTab,'window');
  // Cancelling the picker must leave the current player usable.
  await choose.click();
  assert.equal(host.pickers.length,2);
  host.pickers[1].onStarted();
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  assert.equal(attempts.length,1);
  await choose.click();
  assert.equal(host.pickers.length,2);
});

test('only a ready Mover tab offers sharing and its host can explicitly stop both tracks',async()=>{
  const {host,guest,poll,echo,failures,tracks,picture,sound}=await vkRoom(MusicLinks.publicPage('https://mover.uz/watch/SMmJDVGa'));
  const tab=host.button('owl-present-tab'),stop=host.button('owl-stop-tab');
  failures.push('video-restricted');
  await poll(live);
  assert.ok(tab.hidden && stop.hidden);
  await tab.click();
  await poll({...live,canPresent:true});
  assert.ok(!tab.hidden && stop.hidden);
  assert.ok(!guest.button('owl-present-tab'));
  host.window.RoomVideoCapture.present=async()=>({stream:new Stream([picture,sound]),close(){}});
  await tab.click();
  assert.ok(tab.hidden && !stop.hidden);
  const [start]=await poll(live);
  echo(start);
  assert.equal(tracks.roomVideo,picture);
  assert.equal(tracks.roomMusic,sound);
  await stop.click();
  assert.equal(host.sent.at(-1).stop,true);
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  assert.equal(picture.readyState,'ended');
  assert.equal(sound.readyState,'ended');
});

test('VK restricted video stops retries until the host clicks the actual retry button',async()=>{
  const {host,guest,poll,echo,failures,attempts,hint,commands,tracks,picture,detach}=await vkRoom();
  failures.push('video-restricted');
  const [start]=await poll(poster);
  echo(start);
  const [stop]=await poll(live);
  assert.equal(stop.stop,true);
  echo(stop);
  assert.equal(guest.timers.size,0);
  const retry=host.button('owl-retry');
  assert.equal(retry.textContent,'Повторить');
  for (let i=0;i<8;i++) {
    assert.equal((await poll(i%2 ? live : poster,3000)).length,0);
    assert.equal(retry.hidden,false);
    assert.match(hint.textContent,/запретил передачу/);
    assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  }
  assert.equal(attempts.length,1);
  await retry.click();
  assert.equal(commands.at(-1).action,'reload');
  const [fresh]=await poll(live);
  assert.equal(attempts.length,2);
  assert.equal(retry.hidden,true);
  assert.ok(!tracks.roomVideo && !tracks.roomMusic);
  echo(fresh);
  assert.equal(tracks.roomVideo,picture);
  detach();
});

test('a hidden Mover tab stays silent through reconnect, pause and resume until reopened locally',()=>{
  const {host,guest,picture,play,detach}=fixture();
  const snapshot={...play(),resource:'sync:web:https://mover.uz/watch/Example1'};
  host.snapshot({...snapshot,resource});
  guest.snapshot(snapshot);
  guest.button('owl-close').click();
  assert.equal(guest.session.musicHost,null);
  const levels=[];
  const listen=guest.session.listenMusic.bind(guest.session);
  guest.session.listenMusic=(id,level)=>{levels.push(level);listen(id,level);};
  guest.voice.reconnecting=true;
  guest.online.reset();
  guest.voice.reconnecting=false;
  guest.voice.joined=false;
  guest.snapshot(snapshot);
  guest.voice.joined=true;
  guest.online.resume(guest.voice);
  guest.snapshot({...snapshot,playing:false});
  guest.snapshot(snapshot);
  assert.deepEqual(levels,[],'no transient audio before the first tick');
  const video=guest.nodes.filter(n=>n.tag==='video').at(-1);
  assert.ok(!video.srcObject);
  const reopen=guest.nodes.filter(n=>n.className==='room-film-reopen').at(-1);
  assert.equal(reopen.hidden,false);
  reopen.click();
  assert.equal(video.srcObject.getVideoTracks()[0],picture);
  assert.equal(guest.session.level,.29);
  assert.equal(guest.sent.length,0);
  guest.online.reset();
  detach();
});

test('a reconnect does not hide a new broadcast, another host, or a previously open tab',()=>{
  for (const change of ['source','host','stop','open']) {
    const {host,guest,play,detach}=fixture();
    const snapshot=play();
    host.snapshot(snapshot);
    guest.snapshot(snapshot);
    if (change!=='open') guest.button('owl-close').click();
    guest.voice.reconnecting=true;
    guest.online.reset();
    guest.voice.reconnecting=false;
    if (change==='stop') guest.snapshot(null);
    const next={...snapshot};
    if (change==='host') next.host=3;
    if (change==='source') next.resource='sync:web:https://mover.uz/watch/Example2';
    guest.snapshot(next);
    assert.equal(guest.session.musicHost,next.host,change);
    assert.equal(guest.session.level,.29,change);
    guest.online.reset();
    detach();
  }
});
