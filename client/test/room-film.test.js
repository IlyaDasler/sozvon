'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const vm = require('node:vm');
const MusicLinks = require('../renderer/music-links');
const code = ['room-film', 'online'].map(name =>
  readFileSync(require.resolve('../renderer/studio/' + name), 'utf8')).join('\n');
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
function fixture() {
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
      const n = {tag,...props,children,dataset:{},classList:{add(){},toggle(){}},
        append(...items) { this.children.push(...items); },
        replaceChildren(...items) { this.children=items; },
        remove() { this.removed=true; }, querySelector:()=>({}),
        pause() { this.paused=true; }, async play() { this.paused=false; },
        click() { this.onclick(); }};
      nodes.push(n);
      return n;
    };
    const session = {
      local:{tracks:id===1?tracks:{},replace(slot,value) { this.tracks[slot]=value; }},
      listenMusic(host,level) { this.musicHost=host; this.level=level; },
      roomVideoTrack(host) { return host===1 && this.musicHost===host ? tracks.roomVideo : null; },
    };
    const voice = {roomId:7,roomVideo:true,joined:true,owlInvited:id===1,session};
    const window = {
      MusicLinks,addEventListener(){},
      OwlDeck:{savedLevel:()=>id===1?11:29,rememberLevel(){}},
      ChannelOwl:{allowed:()=>id===1},
      OwlSurface:{action(node,name,label){node.dataset.action=name;node.ariaLabel=label;return node;}},
      OwlPlaylist:{watch:assert.fail,watchOffer:assert.fail,parse:assert.fail,close:()=>window.detach()},
      desktop:{openMusicPage:assert.fail,musicPageClock:assert.fail},
    };
    function schedule(fn) { timers.add(fn); return fn; }
    const cancel = fn => timers.delete(fn);
    vm.runInNewContext(code,{
      window,el,$:()=>el('div'),document:{body:{}},MediaStream:Stream,
      smallButton:(text,className,onclick)=>el('button',{className,onclick}),
      state:{me:{id},room:voice,selectedRoomId:7},socket:{send:m=>sent.push(m)},
      settingsOpen:()=>false,roomById:()=>({hubId:8}),performance:{now:()=>now},crypto:{randomUUID},
      setInterval:schedule,clearInterval:cancel,setTimeout:schedule,clearTimeout:cancel,
      toast:text=>notices.push(text),
    });
    const online = window.OwlOnline;
    const receive = message => online.receive(voice,message);
    return {online,voice,session,sent,timers,notices,nodes,receive,
      button:name=>nodes.find(n=>n.className===name),input:label=>nodes.find(n=>n.ariaLabel===label),
      snapshot:playback=>receive({type:'room:online',roomId:7,playback}),
      attach:()=>window.detach=online.attach(frame,voice,false,resource),
    };
  }
  const host=client(1), guest=client(2);
  const detach=host.attach();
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
