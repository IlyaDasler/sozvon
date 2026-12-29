const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const MusicLinks = require('../renderer/music-links');
const online = readFileSync(require.resolve('../renderer/studio/online'), 'utf8');

// Two independent renderers. Only the host owns a synthetic catalogue and
// capture. A missing roomAudio flag would make the listener open the service.
async function room(resource = 'ya:album/1', hostDeck, browserAudio = false) {
  const item = MusicLinks.fromResource(resource);
  const track = { readyState: 'live', stop() {} };
  const changes = [], commands = [], chunks = [], timers = [], picks = [];
  let now = 1000, sample;
  const node = () => ({
    closest() {}, replaceChildren() {}, querySelector: () => ({}),
    classList: { toggle() {}, add() {} },
  });
  function client(id) {
    const local = { tracks: {}, replace(k, v) { this.tracks[k] = v; } };
    const voice = { joined: true, owlInvited: id===1, roomId: 5, session: {
      local, listenMusic(_host,level) { this.level=level; }, peers: new Map(),
    } };
    const c = { voice };
    const window = {
      MusicLinks, addEventListener() {},
      ChannelOwl: { allowed: () => id===1, stop() {} },
      OwlPlaylist: { closePersonal() {}, closeEmbed() {}, endOffer() {} },
      PersonalPlayer: { close() {} },
      desktop: {
        linkedMusicService: assert.fail,
        openMusicPage: id === 1 ? async () => ({ roomAudio: true, browserAudio }) : assert.fail,
        closeMusicPage: id === 1 ? () => { c.closed=true; } : assert.fail,
        roomMusicSource: id === 1 && !browserAudio ? async () => 'synthetic' : assert.fail,
        musicPageClock: id === 1 ? async (_page, command) => {
          if (!command.action) return sample;
          commands.push(command);
          return c.onCommand?.(command) ?? { changed: true };
        } : assert.fail,
      },
      BrowserMusicAudio: { start: id===1 && browserAudio ? (...args)=>c.start(...args) : assert.fail },
      OwlSurface: {
        action() {}, broadcasting() {}, toolbar() {}, serviceBrand: node,
        mount(_node, _id, options) {
          c.controls = options;
          if (id===1 && hostDeck) {
            c.deck=hostDeck(options);
            c.deck.root.isConnected=true;
            return c.deck;
          }
          return { volume: 0.1, update(s) { c.last = s; return c.onUpdate?.(s); },
            selectTrack(track,index) { picks.push([track,index]); },
            remove() { c.last = null; }, cancelStart() { c.cancelled = true; } };
        },
        watchClock(_id, tick) { c.tick = tick; return { wake() {},stop() {} }; },
      },
    };
    vm.runInNewContext(online, {
      window, $: node, smallButton: node, crypto: { randomUUID },
      el(_tag, props, ...children) {
        if (props?.className==='owl-meta') c.hint=children.at(-1);
        return Object.assign(node(), props);
      },
      state: { room: voice, me: { id }, selectedRoomId: 5 }, roomById: () => ({ hubId: 2 }),
      performance: { now: () => now }, socket: { send(msg) { c.send(msg); } },
      setTimeout(fn,ms) { if (ms===16) timers.push(fn); }, clearTimeout() {}, setInterval() {}, clearInterval() {},
      toast(s) { c.toast=s; },
      Audio: class { async play() { c.monitor=this; } pause() {} }, navigator: { mediaDevices: {
        getUserMedia: browserAudio ? assert.fail : async () => ({ getAudioTracks: () => [track] }),
      } },
    });
    c.online = window.OwlOnline;
    c.receive = msg => c.online.receive(voice, msg);
    return c;
  }
  const host = client(1), listener = client(2);
  host.send = msg => {
    if (msg.type==='room:queue') {
      chunks.push(msg);
      queueMicrotask(() => listener.receive(msg));
      return;
    }
    changes.push(msg);
    const event = { type: 'room:online', playback: msg.stop ? null : { ...msg, host: 1 } };
    queueMicrotask(() => {
      host.receive(event);
      listener.receive(event);
    });
  };
  listener.send = msg => host.receive(msg);
  await host.online.together(host.voice, item, node(), node());
  const tick = async (value, delta = 420) => {
    sample = value;
    now += delta;
    await host.tick();
  };
  const drain = async () => {
    while (timers.length) timers.shift()();
    await Promise.resolve();
  };
  return { host, listener, commands, changes, chunks, picks, tick, track, drain, client };
}

const queue = [
  { id: '1', title: 'One', artist: 'A', album: 'X', duration: 60000 },
  { id: '2', title: 'Two', artist: 'B', album: 'Y', duration: 45000 },
];
const first = { queue, playing: true, track: '1', duration: 60000, position: 100, thumbnail: '/9j/AAAA' };

test('browser music waits for an audible source, keeps personal volume and drops a lost relay', async()=>{
  const {host,listener,changes,tick,track}=await room(undefined,undefined,true);
  let connect,lost,closed=false,starts=0;
  const playing=[];
  host.start=(_id,onLost)=>{
    starts++;
    lost=onLost;
    return {ready:new Promise(resolve=>{connect=resolve;}),close(){closed=true;},playing:v=>playing.push(v)};
  };
  await tick({...first,playing:false});
  assert.equal(starts,0);
  const pending=tick(first);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(changes.length,0);
  connect({getAudioTracks:()=>[track]});
  await pending;
  assert.equal(changes[0].roomAudio,true);
  assert.equal(host.voice.session.local.tracks.roomMusic,track);
  host.controls.localLevel(0.27);
  listener.controls.localLevel(0.64);
  assert.equal(host.monitor.volume,0.27);
  assert.equal(listener.voice.session.level,0.64);
  await tick({...first,playing:false});
  assert.equal(track.enabled,false);
  await tick(first);
  assert.equal(track.enabled,true);
  assert.deepEqual(playing,[true,false,true]);
  assert.equal(starts,1);
  lost();
  assert.ok(closed && host.closed);
  assert.equal(host.monitor.srcObject,null);
  assert.equal(host.voice.session.local.tracks.roomMusic,null);
  assert.equal(changes.at(-1).stop,true);
});

test('browser music never announces a silent source or falls back to local capture', async()=>{
  const {host,changes,tick}=await room(undefined,undefined,true);
  let closed=false;
  host.start=()=>({ready:Promise.reject(Error('no signal')),close(){closed=true;}});
  await tick(first);
  assert.ok(closed && host.closed);
  assert.match(host.toast,/звук/);
  assert.equal(changes.length,0);
  assert.equal(host.voice.session.local.tracks.roomMusic,undefined);
});

for (const loading of [{buffering:true},{receivingTrack:'2'}]) {
  test('Yandex listener distinguishes zero-clock loading ('+Object.keys(loading)[0]+') from a real pause',async()=>{
    const {listener,changes,tick,track}=await room();
    listener.voice.session.peers.set(1,{audio:{roomMusic:{srcObject:{getAudioTracks:()=>[{muted:false}]}}}});
    await tick(first);
    assert.equal(listener.hint.textContent,'Идёт эфир');
    const paused={queue,track:'2',position:0,playing:false,duration:45000};
    await tick({...paused,...loading});
    assert.equal(changes.at(-1).type,'room:online');
    assert.equal(changes.at(-1).roomAudio,true);
    assert.equal(changes.at(-1).playing,false);
    assert.equal(changes.at(-1).buffering,true);
    assert.ok(!('receivingTrack' in changes.at(-1)),'the local transfer ID stays on the host');
    assert.equal(listener.hint.textContent,'Загружаю музыку…');
    assert.equal(listener.last.track,'2');
    assert.equal(listener.last.position,0);
    assert.equal(listener.last.playing,false);
    assert.equal(track.enabled,false);

    // Nothing changes but the buffering flag. Neither update should wait
    // for the periodic room heartbeat.
    await tick({...paused,receivingTrack:'1'});
    assert.ok(!changes.at(-1).buffering);
    assert.equal(listener.hint.textContent,'На паузе');
    await tick({...paused,...loading});
    assert.equal(listener.hint.textContent,'Загружаю музыку…');
    await tick({...paused,playing:true,position:225,receivingTrack:'2'});
    assert.ok(!changes.at(-1).buffering);
    assert.equal(listener.hint.textContent,'Идёт эфир');
    assert.equal(track.enabled,true);
    await tick({...paused,position:500});
    assert.equal(listener.hint.textContent,'На паузе');
    assert.equal(track.enabled,false);
  });
}

test('pause during transfer stops a late provider start until a fresh play', async () => {
  const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck());
  await tick(first);
  host.deck.selectTrack('2',1);
  const loading={...first,track:'2',playing:false,position:0,receivingTrack:'2',buffering:true};
  await tick(loading);
  assert.equal(listener.last.roomPlaying,true);
  assert.equal(listener.last.playing,false);
  host.receive({type:'room:transport',playing:true,resource:'sync:ya:album/1',track:'2'});
  assert.equal(commands.length,1);
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).playing,false);
  assert.equal(host.deck.bufferingTrack,undefined);
  await tick(loading);
  assert.equal(listener.last.roomPlaying,false);
  assert.equal(listener.hint.textContent,'На паузе');
  await tick({...first,track:'2'},1000);
  assert.equal(commands.length,3);
  assert.equal(commands.at(-1).playing,false);
  assert.equal(track.enabled,false);
  assert.equal(listener.last.position,0);
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).action,'pick');
  assert.equal(commands.at(-1).track,'2');
  assert.equal(host.deck.bufferingTrack,'2');
  await tick({...first,track:'2'});
  assert.equal(track.enabled,true);
});

for (const fromGuest of [false,true]) {
  test('a Yandex pause survives the old bar and resumes the intended row from the '+(fromGuest?'guest':'host'), async () => {
    const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck());
    await tick(first);
    host.deck.selectTrack('2',1);
    await Promise.resolve();
    const old={...first,playing:false,receivingTrack:'2',position:27000};
    // The host can see the loading row before the service updates its bar.
    await tick(fromGuest ? {...old,track:'2',position:0} : old);
    const toggle=host.deck.root.firstChild.children[1].children[1];
    if (fromGuest) listener.controls.roomToggle();
    else await toggle.onclick();
    assert.equal(commands.at(-1).playing,false);
    await tick(old);
    assert.equal(listener.last.track,'2');
    assert.equal(listener.last.roomPlaying,false);
    assert.equal(listener.last.position,0);
    assert.equal(listener.last.duration,45000);
    assert.equal(track.enabled,false);
    assert.equal(host.deck.root.dataset.current,'2');
    if (fromGuest) listener.controls.roomToggle();
    else await toggle.onclick();
    assert.equal(commands.at(-1).action,'pick');
    assert.equal(commands.at(-1).track,'2');
    await tick({...first,track:'2',duration:45000});
    assert.equal(listener.last.playing,true);
    assert.equal(track.enabled,true);
  });
}

test('a guest can choose a different row after pausing a delayed Yandex start',async()=>{
  const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck());
  await tick(first);
  host.deck.selectTrack('2',1);
  await tick({...first,track:'2',position:0,playing:false,receivingTrack:'2'});
  listener.controls.roomToggle();
  await tick({...first,playing:false});
  await listener.controls.control('pick',{track:'1',index:0});
  assert.equal(commands.at(-1).action,'pick');
  assert.equal(commands.at(-1).track,'1');
  await tick(first);
  assert.equal(track.enabled,true);
  assert.equal(listener.last.track,'1');
});

test('a listener gets the host row duration and fresh card without remote artwork', async () => {
  const { listener, commands, changes, track, tick } = await room();
  await tick({ ...first, duration: 0 });
  assert.equal(listener.last.duration, 60000);
  assert.ok(!('cover' in changes[0]));
  listener.receive({ type:'room:online', playback:{ ...changes[0], host:1, cover:'/9j/AAAA' } });
  assert.ok(!('cover' in listener.last.queue[0]), 'ignore thumbnails sent by older clients');
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).playing, false);
  await tick({ ...first, playing: false, thumbnail: undefined });
  assert.equal(track.enabled, false);
  assert.equal(listener.last.playing, false);
  assert.equal(listener.last.queue[0].title, 'One');
  await tick({ queue, track: '2', position: 0, duration: 0, playing: true });
  assert.equal(track.enabled, true);
  assert.ok(!('cover' in listener.last.queue[0]));
  assert.equal(listener.last.queue[1].title, 'Two');
  assert.equal(listener.last.queue[1].artist, 'B');
  assert.equal(listener.last.queue[1].album, 'Y');
  assert.equal(listener.last.duration, 45000);
  await tick({ queue, track: '2', position: 100, playing: true, thumbnail: '/9j/BBBB' });
  assert.ok(changes.every(m => !('cover' in m)));
});

test('a guest receives ordered chunks, can select and pause, and keeps independent volume', async () => {
  const { host, listener, commands, chunks, picks, tick, drain } = await room();
  const rows = Array.from({length: 501}, (_, i) => ({
    id: String(501-i), title: 'Песня', artist: 'Группа', cover: 'private', url: 'private', token: 'private',
  }));
  await tick({ ...first, queue: rows });
  assert.equal(listener.last.queue.length, 1, 'partial snapshots are not visible');
  await drain();
  assert.equal(listener.last.queue.length, 501);
  assert.equal(chunks.length, 9);
  assert.ok(chunks.every(m=>m.entries.length<=60 && Buffer.byteLength(JSON.stringify(m))<49152));
  assert.deepEqual(Object.keys(chunks[0].entries[0]), ['id','title','artist']);
  assert.deepEqual(Array.from(listener.last.queue, e=>e.id), rows.map(e=>e.id));
  await listener.controls.control('pick', { track:'242', index:259 });
  assert.deepEqual(picks,[['242',259]]);
  await listener.controls.control('pick', { track:'242', index:0 });
  assert.equal(picks.length,1,'an old index cannot select another track');
  await tick({ ...first, queue: rows, track: '242' });
  assert.equal(chunks.length,9,'clock and track changes must not rebroadcast the queue');
  assert.equal(listener.last.queue[259].current,true);
  assert.equal(listener.last.before,'243');
  assert.equal(listener.last.after,'241');
  listener.controls.localLevel(0.35);
  assert.equal(listener.voice.session.level,0.35);
  assert.equal(host.voice.session.level,undefined);
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).track,'242');
  assert.equal(commands.at(-1).playing,false);
  await tick({ ...first, queue: rows, track:'242', playing:false });
  assert.equal(listener.last.playing,false);
  assert.equal(chunks.length,9);
});

test('an SFU join retains a queue received before the voice session is ready, rejects other rooms and resets on change', async () => {
  const { client, changes, chunks, tick }=await room();
  await tick(first);
  const late=client(3);
  const playback={ ...changes[0],host:1 };
  late.voice.joined=false;
  late.receive({type:'room:online',playback});
  late.receive(chunks[0]);
  late.receive({type:'room:online',playback:{ ...playback,playing:false }});
  late.voice.joined=true;
  late.online.resume(late.voice);
  assert.equal(late.last.queue.length,2);
  assert.equal(late.last.playing,false);
  for (const change of [{roomId:7},{host:2},{resource:'sync:ya:album/2'},{total:10001},{offset:2},{entries:[{id:'bad'}]}]) {
    late.receive({...chunks[0],total:1,entries:[{id:'1'}],...change});
    assert.equal(late.last.queue.length,2);
  }
  late.receive({type:'room:online',playback:{...playback,resource:'sync:ya:album/2'}});
  assert.equal(late.last.queue.length,1);
  late.receive(chunks[0]);
  assert.equal(late.last.queue.length,1);
});

test('duplicate IDs use row indices and a 10001-track collection moves the window with the host', async () => {
  const { listener, picks, tick, drain, chunks }=await room();
  const repeated=[...queue,{...queue[0],current:true}];
  await tick({...first,queue:repeated});
  assert.equal(listener.last.queue[2].current,true);
  await listener.controls.control('pick',{track:'1',index:0});
  assert.deepEqual(picks,[['1',0]]);
  const rows=Array.from({length:10001},(_,i)=>({id:String(i+1)}));
  await tick({...first,queue:rows},5100);
  await drain();
  assert.equal(listener.last.queue.length,10000);
  assert.equal(chunks.length,168);
  await tick({...first,queue:rows,track:'10001'},5100);
  await drain();
  assert.equal(listener.last.queue.at(-1).id,'10001');
  assert.equal(listener.last.queue[0].id,'2');
  await listener.controls.control('pick',{track:'2',index:0});
  assert.deepEqual(picks.at(-1),['2',1]);
});

test('a stopped broadcast must resend the track card when the same track returns', async () => {
  const { listener, tick } = await room('zv:artist/1');
  await tick(first);
  await tick({ waiting: true, auth: true });
  assert.equal(listener.last, null);
  await tick(first);
  assert.equal(listener.last.queue[0].title, 'One');
  assert.ok(!('cover' in listener.last.queue[0]));
});

test('an old pause cannot override a pick, a pause of the new track is accepted', async () => {
  for (const id of ['2', undefined]) {
    const { host, listener, commands, tick } = await room();
    await tick(first);
    await host.controls.control('pick', { track: '2', index: 1 });
    listener.controls.roomToggle();
    assert.equal(commands.length, 1);
    assert.ok(!host.cancelled);
    host.receive({ type: 'room:transport', playing: false, resource: 'sync:ya:album/1', track: id });
    assert.equal(host.cancelled, true);
    assert.equal(commands.at(-1).track, '2');
    assert.equal(commands.at(-1).playing, false);
    await tick({ ...first, playing: false });
    assert.equal(listener.last.playing, true, 'the outgoing row is still stale after the new pause request');
    await tick({ queue, track: '2', position: 10, duration: 45000, playing: false });
    assert.equal(listener.last.roomPlaying, false);
    assert.equal(listener.last.track, '2');
  }
});

test('a late Yandex pause cannot supersede a confirmed transfer even across a room heartbeat', async () => {
  const { host, listener, commands, changes, tick, track } = await room();
  await tick(first);
  await host.controls.control('pick', { track: '2', index: 1 });
  const stale = { ...first, playing: false, receivingTrack: '2', streamDelayed: true };
  await tick(stale, 2200);
  assert.equal(track.enabled, true);
  listener.controls.roomToggle();
  assert.equal(commands.length, 1, 'a command sent against the previous snapshot cannot cancel the download');
  await tick(stale, 2400);
  assert.equal(changes.length, 2, 'send a heartbeat to keep the room alive');
  assert.equal(changes.at(-1).playing, true);
  await tick({ ...first, track:'2', position:0, playing:false, buffering:true, receivingTrack:'2' });
  await tick(stale);
  assert.equal(listener.last.track, '2', 'do not revert to the old card');
  await tick({ ...first, track:'2', position:165 });
  assert.equal(listener.last.playing,true);
  assert.equal(track.enabled,true);
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).track,'2');
  assert.equal(commands.at(-1).playing,false);
});

test('a Yandex 0:00 label is provisional and stale protection ends on transfer failure', async () => {
  const { host, listener, tick, track }=await room();
  await tick(first);
  await host.controls.control('pick',{track:'2',index:1});
  await tick({...first,track:'2',playing:false,position:0},120);
  await tick({...first,playing:false},100);
  assert.equal(listener.last.track,'2');
  await tick({...first,playing:true,receivingTrack:'2'},3000);
  assert.equal(listener.last.track,'2');
  await tick({...first,playing:false,streamTimeout:true},1000);
  assert.equal(listener.last.track,'1','after failure report the real provider status');
  assert.equal(track.enabled,false);
});

test('a permanently stale transfer cannot lock controls or time out the room', async () => {
  const { host, listener, commands, tick, track }=await room();
  await tick(first);
  await host.controls.control('pick',{track:'2',index:1});
  const stalled={...first,playing:false,receivingTrack:'2'};
  for (let elapsed=4000;elapsed<=44000;elapsed+=4000) {
    await tick(stalled,4000);
    assert.equal(track.enabled,true);
  }
  await tick(stalled,1100);
  assert.equal(track.enabled,false);
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).track,'1');
  assert.equal(commands.at(-1).playing,true);
});

test('a range superseding automatic recovery retains the Yandex selection guard', async () => {
  for (const action of ['resume','reload']) {
    const {host, listener, tick, track}=await room();
    await tick(first);
    await host.controls.control('pick',{track:'2',index:1});
    host.onCommand=()=>({superseded:true,receivingTrack:'2'});
    await host.controls.control(action,{ifIdle:'2'});
    await tick({...first,playing:false,receivingTrack:'2'},3000);
    assert.equal(track.enabled,true);
    assert.equal(listener.last.playing,true);
    await tick({...first,track:'2',position:270});
    assert.equal(listener.last.track,'2');
  }
});

test('a genuine Yandex rejection does not keep a stale range guard alive', async () => {
  const { host, listener, commands, tick, track }=await room();
  await tick(first);
  await host.controls.control('pick',{track:'2',index:1});
  await tick({...first,playing:false,receivingTrack:'2'},3000);
  await tick({...first,playing:false,auth:true,waiting:true,receivingTrack:'2'});
  assert.equal(listener.last,null);
  assert.equal(track.enabled,false);
  assert.equal(commands.length,1);
});

test('auto-loop selection during a clock update never publishes the old final pause', async () => {
  const { host, listener, changes, tick, track } = await room();
  const last = { queue, track: '2', position: 44900, duration: 45000, playing: true };
  await tick(last);
  host.onUpdate = () => { host.controls.control('pick', { track: '1', index: 0 }); };
  await tick({ ...last, playing: false, ended: '2', position: 45000 });
  assert.equal(track.enabled, true);
  host.onUpdate = null;
  await tick(first);
  assert.deepEqual(changes.map(m => [m.track, m.playing]), [['2', true], ['1', true]]);
  assert.equal(listener.last.queue[0].title, 'One');
});

function makeDeck(clock = Date) {
  const source = readFileSync(require.resolve('../renderer/studio/stream-view'), 'utf8');
  const lists = readFileSync(require.resolve('../renderer/studio/music-lists'), 'utf8');
  const el = (_tag, properties, ...children) => ({
    ...properties, children, dataset: {}, classList: { toggle() {} },
    get firstChild() { return this.children[0]; },
    replaceChildren(...items) { this.children = items[0]?.fragment || items; },
    contains: () => false, querySelector: () => null, setAttribute() {}, append() {},
  });
  const window = { OwlDeck: { savedLevel: () => 10 }, desktop: { musicPageClock: async () => {} } };
  vm.runInNewContext(lists, { window });
  const context = {
    window, el, Date:clock, smallButton: (_label,className,onclick) => el('button',{className,onclick}), icon() {}, paintRange() {}, crypto: { randomUUID },
    document: { createDocumentFragment() { return { fragment: [], append(i) { this.fragment.push(i); } }; } },
  };
  vm.runInNewContext(source.slice(source.indexOf('function musicDeck('), source.indexOf('function watchClock(')), context);
  return context.musicDeck;
}

test('Yandex 4 → 3 → guest 1 at 5.5 s: delayed resets of 3 cannot interrupt or replay',async t=>{
  const rows=['1','2','3','4'].map(id=>({id,title:'Row '+id,duration:181000}));
  const sample={queue:rows,track:'4',playing:true,position:13000,duration:181000};
  const page=await require('./yandex-clock-fixture')(t,sample);
  const {host,listener,commands,tick,track,changes}=await room('ya:album/42',makeDeck());
  let time=0,dispatch;
  host.onCommand=command=>(dispatch=page.clock(command));
  async function poll(ms,id,position=0) {
    sample.track=id;
    const observed=await page.tick(ms,position,position>0);
    await tick(observed,ms-time);
    time=ms;
    return observed;
  }
  await poll(0,'4',13000);
  assert.equal(listener.last.track,'4');
  await host.deck.root.children[1].children[2].firstChild.onclick();
  await dispatch;
  page.sent(31,'third');
  page.sent(32,'third-parallel');
  await poll(200,'3');
  const delayed=await poll(5500,'3');
  assert.equal(delayed.receivingTrack,'3');
  assert.equal(delayed.streamDelayed,true);
  assert.equal(listener.last.track,'3');
  assert.equal(listener.last.playing,false);
  assert.equal(listener.last.roomPlaying,true);
  const guest=makeDeck()(listener.controls);
  guest.root.isConnected=true;
  guest.update(listener.last);
  assert.equal(guest.root.children[1].inert,false);
  await guest.root.children[1].firstChild.firstChild.onclick();
  await dispatch;
  assert.equal(commands.at(-1).track,'1');
  const boundary=changes.length;
  page.sent(11,'first');
  page.fail({webContentsId:1,id:31,error:'net::ERR_CONNECTION_RESET'});
  const loading=await poll(5800,'1');
  assert.equal(loading.receivingTrack,'1');
  assert.ok(!loading.streamTimeout);
  page.headers({webContentsId:1,id:11,statusCode:206});
  await poll(6210,'1',120);
  assert.equal(track.enabled,true);
  page.fail({webContentsId:1,id:32,error:'net::ERR_CONNECTION_RESET'});
  // Continue beyond the superseded selection's reload and expiry clocks.
  for(let ms=6630;ms<=43000;ms+=420) {
    const live=await poll(ms,'1',ms-6090);
    assert.ok(!live.streamTimeout && !live.expiredTrack);
    assert.equal(host.deck.root.dataset.current,'1');
    assert.equal(host.deck.startFailed,false);
    assert.equal(listener.last.track,'1');
    assert.equal(listener.last.playing,true);
    assert.equal(track.enabled,true);
  }
  assert.deepEqual(commands.map(c=>[c.action,c.track]),[['pick','3'],['pick','1']]);
  assert.ok(changes.slice(boundary).every(m=>!m.stop && m.track==='1'));
});

test('a guest can replace a pending row throughout a cold reload without losing the broadcast', async () => {
  let time=1000;
  const {host,listener,commands,tick,changes,track}=await room('ya:album/1',makeDeck({now:()=>time}));
  await tick(first);
  host.deck.selectTrack('2',1);
  await Promise.resolve();
  time+=36000;
  await tick({...first,track:'2',position:0,playing:false,streamTimeout:true},1800);
  assert.equal(commands.at(-1).action,'reload');
  for(let i=0;i<4;i++) {
    time+=4000;
    await tick({waiting:true,loading:true,queue:[]},4000);
    assert.equal(listener.last.track,'2');
    assert.equal(listener.last.playing,false);
    assert.equal(listener.last.roomPlaying,true,'Pause is available while restoring the queued choice');
    assert.equal(listener.hint.textContent,'Загружаю музыку…');
    assert.equal(listener.last.queue.length,2);
    assert.equal(track.enabled,false);
  }
  assert.ok(changes.every(m=>!m.stop));
  await listener.controls.control('pick',{track:'1',index:0});
  await tick({waiting:true,restoring:true});
  assert.equal(listener.last.track,'1');
  assert.equal(commands.length,2,'no transport on an unavailable document');
  await tick({...first,track:'2',playing:false,position:0,returned:true,queue:[queue[1],queue[0]]});
  assert.deepEqual(commands.map(c=>[c.action,c.track,c.index]),[
    ['pick','2',1],['reload',undefined,undefined],['pick','1',1],
  ]);
  await tick({...first,queue:[queue[1],queue[0]]});
  assert.equal(track.enabled,true);
  assert.equal(listener.last.playing,true);
  assert.equal(listener.last.track,'1');
});

for(const reload of [false,true])for(const side of ['host','guest'])
test('Yandex 4 → 3: '+side+' can pause a stale zero-clock bar, reload='+reload,async()=>{
  let time=1000;
  const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck({now:()=>time}));
  const rows=['1','2','3','4'].map(id=>({id,title:'Row '+id,duration:45000}));
  const old={queue:rows,track:'4',playing:false,position:0};
  const selected={...old,track:'3'};
  const button=host.deck.root.firstChild.children[1].children[1];
  const advance=async (s,ms)=>{time+=ms;await tick(s,ms);};
  await tick({...old,playing:true,position:2100});
  await host.deck.root.children[1].children[2].firstChild.onclick();
  assert.equal(track.enabled,false,'mute the outgoing song immediately');
  if(reload){
    await advance({...selected,streamTimeout:true},2500);
    assert.equal(commands.at(-1).action,'reload');
    await advance({loading:true,waiting:true,queue:[]},100);
    await advance({...old,returned:true},1000);
    assert.equal(commands.at(-1).retryAfterReload,true);
  }
  await advance(selected,100);
  for(const ms of [100,1600]){
    await advance(old,ms);
    assert.equal(button.disabled,false);
    assert.equal(button.dataset.icon,'pause');
    assert.equal(host.deck.root.dataset.current,'3');
    assert.equal(listener.last.track,'3');
    assert.equal(listener.last.roomPlaying,true);
    assert.equal(track.enabled,false);
  }
  const click=()=>side==='host'?button.onclick():listener.controls.roomToggle();
  await click();
  assert.equal(commands.at(-1).action,'transport');
  assert.equal(commands.at(-1).playing,false);
  await advance({...old,playing:true,position:2200},250);
  assert.equal(track.enabled,false);
  assert.equal(listener.last.track,'3');
  assert.equal(listener.last.roomPlaying,false);
  assert.equal(button.disabled,false);
  assert.equal(button.dataset.icon,'play');
  await click();
  assert.equal(commands.at(-1).action,'pick');
  await advance({...old,playing:true,position:2400},300);
  assert.equal(track.enabled,false,'the previous song must not be heard while reselecting');
  await advance({...selected,playing:true,position:120},500);
  assert.equal(listener.last.track,'3');
  assert.equal(listener.last.playing,true);
  assert.equal(track.enabled,true);
  assert.ok(commands.every(c=>c.action==='reload'||c.track==='3'));
});

test('a rejected Yandex selection releases the provisional room card and restores control',async()=>{
  const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck());
  await tick(first);
  host.onCommand=()=>({changed:false});
  await host.deck.root.children[1].children[1].firstChild.onclick();
  assert.equal(track.enabled,false);
  await tick({...first,position:500});
  assert.equal(track.enabled,true);
  assert.equal(host.deck.bufferingTrack,undefined);
  assert.equal(host.deck.root.dataset.current,'1');
  assert.equal(listener.last.track,'1');
  const button=host.deck.root.firstChild.children[1].children[1];
  assert.equal(button.disabled,false);
  assert.equal(button.dataset.icon,'pause');
  host.onCommand=null;
  await button.onclick();
  assert.deepEqual(commands.map(c=>[c.action,c.track]),[['pick','2'],['toggle','1']]);
});

for(const side of ['guest','host'])test('pause survives the gap before the first album request from '+side,async()=>{
  let time=1000;
  const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck({now:()=>time}));
  await tick(first);
  host.deck.selectTrack('2',1);
  await Promise.resolve();
  const idle={...first,track:'2',position:0,playing:false,buffering:false};
  time+=2100;
  await tick(idle,2100);
  time+=500;
  await tick(idle,500);
  assert.equal(listener.last.track,'2');
  assert.equal(listener.last.roomPlaying,true,'guest must be offered Pause while waiting for the first bytes');
  assert.equal(track.enabled,false);
  if(side==='guest')listener.controls.roomToggle();
  else await host.deck.root.firstChild.children[1].children[1].onclick();
  assert.equal(commands.at(-1).playing,false);
  time+=1200;
  await tick({...idle,playing:true,position:200},1200);
  assert.equal(listener.last.roomPlaying,false);
  assert.equal(track.enabled,false,'late audio escaped the requested pause');
  assert.equal(commands.at(-1).playing,false);
});

for(const [reason,unavailable] of Object.entries({
  'empty queue':{queue:[],track:undefined},
  'missing row':{queue:[queue[0]],track:'1'},
  authorization:{auth:true},
  challenge:{challenge:true},
  loading:{waiting:true},
}))test('guest cold replay cannot bypass an unavailable album: '+reason,async()=>{
  const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck());
  await tick(first);
  host.deck.selectTrack('2',1);
  const idle={...first,track:'2',position:0,playing:false};
  await tick({...idle,receivingTrack:'2',buffering:true});
  listener.controls.roomToggle();
  await tick(idle);
  assert.equal(listener.last.roomPlaying,false);
  await tick({...idle,...unavailable});
  const count=commands.length;
  listener.controls.roomToggle();
  assert.equal(commands.length,count,'neither transport nor pick may escape');
  assert.equal(track.enabled,false);
  await tick(idle);
  assert.equal(commands.length,count,'recovery does not grant consent to restart');
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).action,'pick');
  assert.equal(commands.at(-1).track,'2');
});

for(const gate of ['auth','challenge'])test('a guest keeps only the already shared paused card through a waiting '+gate,async()=>{
  const {host,listener,commands,tick,track,changes,chunks}=await room('ya:album/1',makeDeck());
  await tick(first);
  host.deck.selectTrack('2',1);
  const idle={...first,track:'2',position:0,playing:false};
  await tick({...idle,receivingTrack:'2',buffering:true});
  listener.controls.roomToggle();
  const commandCount=commands.length,chunkCount=chunks.length;
  const blocked={waiting:true,[gate]:true,track:'1',playing:true,position:999,
    queue:[{id:'1',title:'private page'},{id:'2',artist:'private artist'}]};
  for(let i=0;i<6;i++) {
    await tick(blocked,4000);
    assert.equal(listener.last?.track,'2');
    assert.equal(listener.last.roomPlaying,false);
    assert.equal(listener.last.queue[1].title,'Two');
    assert.equal(listener.last.position,0);
    assert.equal(track.enabled,false);
    assert.ok(!changes.at(-1).stop);
  }
  assert.equal(chunks.length,chunkCount);
  assert.doesNotMatch(JSON.stringify(changes),/private|challenge|auth/);
  listener.controls.roomToggle();
  await listener.controls.control('pick',{track:'1',index:0});
  assert.equal(commands.length,commandCount);
  await tick({waiting:true,loading:true});
  assert.equal(listener.last?.track,'2','returning to the album gets a fresh loading interval');
  await tick(idle);
  assert.equal(commands.length,commandCount);
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).action,'pick');
  assert.equal(commands.at(-1).track,'2');
});

test('a guest resumes a mid-track album pause without restarting the row',async()=>{
  const {listener,commands,tick}=await room('ya:album/1',makeDeck());
  const song={...first,position:14500};
  await tick({...song,playing:false,buffering:true});
  listener.controls.roomToggle();
  await tick({...song,playing:false});
  assert.equal(listener.last.position,14500);
  listener.controls.roomToggle();
  assert.deepEqual(commands.map(c=>[c.action,c.track,c.playing]),[
    ['transport','1',false],['transport','1',true],
  ]);
});

test('guest replay after a paused cold start retains album recovery and publishes the timeout',async()=>{
  let time=1000;
  const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck({now:()=>time}));
  await tick(first);
  host.deck.selectTrack('2',1);
  const idle={...first,track:'2',position:0,playing:false};
  await tick({...idle,receivingTrack:'2',buffering:true});
  listener.controls.roomToggle();
  await tick(idle);
  assert.equal(listener.last.roomPlaying,false);
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).action,'pick');
  assert.equal(commands.at(-1).track,'2');
  time+=2500;
  await tick({...idle,streamTimeout:true},2500);
  assert.equal(commands.at(-1).action,'reload');
  time+=2400;
  await tick({...idle,returned:true},2400);
  assert.equal(commands.at(-1).action,'pick');
  time+=500;
  await tick({...idle,buffering:true,receiving:true,receivingTrack:'2'},500);
  assert.equal(listener.last.roomPlaying,true);
  for(let i=0;i<7;i++){
    time+=4000;
    await tick({...idle,buffering:true,receiving:true,receivingTrack:'2'},4000);
  }
  time+=4000;
  await tick({...idle,buffering:true,streamTimeout:true},4000);
  assert.equal(listener.last.track,'2');
  assert.equal(listener.last.roomPlaying,false);
  assert.equal(track.enabled,false);
  const retry=host.deck.root.children.find(child=>child.className==='owl-retry');
  assert.equal(retry.hidden,false);
});

for(const next of ['retry','pause','playback','selection','same row again'])
test('a guest may retry only the same stalled Yandex request: '+next,async()=>{
  const {host,listener,commands,tick,changes}=await room('ya:album/1',makeDeck());
  await tick(first);
  host.deck.selectTrack('2',1);
  const loading={...first,playing:false,position:0,track:'2',receivingTrack:'2',buffering:true,streamDelayed:true};
  await tick(loading);
  assert.equal(listener.last.retryId,undefined);
  await tick({...loading,manualRetry:true},5000);
  const id=changes.at(-1).retryId;
  assert.ok(Number.isInteger(id) && id>0);
  assert.equal(listener.last.retryId,id);
  const guest=makeDeck()(listener.controls);
  guest.update(listener.last);
  const retry=guest.root.children.find(n=>n.className==='owl-retry');
  assert.equal(retry.hidden,false);
  assert.equal(guest.root.firstChild.children[1].children[1].ariaLabel,'Пауза для всех');
  retry.onpointerdown();
  await tick({...loading,manualRetry:true},4200);
  assert.equal(listener.last.retryId,id);
  const stale={type:'room:pick',resource:'sync:ya:album/1',track:'2',next:'2',index:1,retryId:id};
  if(next==='pause')listener.controls.roomToggle();
  if(next==='selection')host.deck.selectTrack('1',0);
  if(next==='playback')await tick({...first,track:'2'});
  if(next==='same row again'){
    await tick(loading);
    await tick({...loading,manualRetry:true},5100);
    assert.notEqual(listener.last.retryId,id);
    guest.update(listener.last);
  }
  const count=commands.length;
  await retry.onclick({detail:1});
  if(next==='same row again')assert.equal(commands.length,count,'stale pointer release');
  await retry.onclick();
  host.receive(stale);
  if(next==='same row again'){
    // The second keyboard click belongs to the new offer.
    assert.equal(commands.length,count+1);
  } else if(next==='retry'){
    assert.equal(commands.length,count+1);
    assert.equal(commands.at(-1).action,'reload');
    assert.equal(commands.at(-1).ifIdle,'2');
    assert.equal(commands.at(-1).manualRetry,true);
    await tick({...first,playing:false,returned:true});
    assert.equal(commands.at(-1).action,'pick');
    assert.equal(commands.at(-1).track,'2');
    assert.equal(commands.at(-1).retryAfterReload,undefined);
    await tick({...loading,manualRetry:true},5100);
    assert.equal(listener.last.retryId,undefined,'no repeat loop on an already retried selection');
  } else assert.equal(commands.length,count);
});

for(const next of ['play','current row','other row','late arrival'])
test('listener sees a failed album start after 37 seconds and can recover: '+next,async()=>{
  let time=1000;
  const {host,listener,commands,tick,track,changes}=await room('ya:album/1',makeDeck({now:()=>time}));
  const rows=['1','2','3','4','5'].map(id=>({id,title:'Row '+id,duration:181000}));
  const old={queue:rows,track:'4',position:0,playing:false};
  const selected={...old,track:'3'};
  const loading={...selected,receiving:true,receivingTrack:'3',streamDelayed:true};
  const advance=async (ms,s)=>{const delta=1000+ms-time;time=1000+ms;await tick(s,delta);};
  await tick({...old,position:2100,playing:true});
  await host.deck.root.children[1].children[2].firstChild.onclick();
  for(let i=100;i<25400;i+=420)await advance(i,loading);
  await advance(25411,{...selected,streamTimeout:true});
  await advance(26000,{loading:true,waiting:true,queue:[]});
  await advance(27850,{...old,returned:true});
  for(let i=27900;i<36000;i+=420)await advance(i,loading);
  assert.equal(listener.hint.textContent,'Загружаю музыку…');
  const guest=makeDeck()(listener.controls);
  guest.root.isConnected=true;
  guest.update(listener.last);
  const toggle=guest.root.firstChild.children[1].children[1];
  assert.equal(toggle.ariaLabel,'Пауза для всех');
  assert.equal(toggle.dataset.retry,undefined);
  const pendingCount=commands.length;
  const exhausted={...selected,expiredTrack:'3',streamTimeout:true};
  await advance(36100,exhausted);
  await advance(37069,exhausted);
  assert.equal(host.deck.startFailed,true);
  assert.equal(listener.last.track,'3');
  assert.equal(listener.last.roomPlaying,false);
  assert.equal(track.enabled,false);
  assert.equal(listener.hint.textContent,'Не удалось запустить трек. Попробуй ещё раз или выбери другой');
  assert.equal(changes.at(-1).startFailed,true);
  assert.ok(!changes.at(-1).buffering);
  guest.update(listener.last);
  assert.equal(commands.length,pendingCount,'rendering the failure must not submit Retry');
  assert.equal(toggle.dataset.icon,'play');
  assert.equal(toggle.dataset.retry,'true');
  assert.equal(toggle.ariaLabel,'Повторить для всех');
  assert.equal(toggle.title,toggle.ariaLabel);
  assert.equal(guest.root.children.find(n=>n.className==='owl-retry').hidden,true);
  assert.equal(toggle.disabled,false);
  assert.equal(guest.root.children[1].inert,false);
  const target=next==='other row'?'1':'3';
  const count=commands.length;
  if(next!=='late arrival'){
    if(next==='play'){
      await toggle.onclick();
      await toggle.onclick(); // still looking at the same failure snapshot
      host.receive({type:'room:transport',playing:true,resource:'sync:ya:album/1',track:target});
    }
    else await guest.root.children[1].children[Number(target)-1].firstChild.onclick();
    assert.deepEqual(commands.slice(count).map(c=>[c.action,c.track,c.retryAfterReload]),[['pick',target,undefined]]);
    await advance(37200,{...selected,track:target});
    assert.equal(listener.hint.textContent,'Загружаю музыку…');
    assert.ok(!('startFailed' in changes.at(-1)));
  }
  if(next==='late arrival')toggle.onpointerdown?.();
  await advance(37600,{...selected,track:target,playing:true,position:120});
  assert.equal(listener.last.track,target);
  assert.equal(listener.last.playing,true);
  assert.equal(track.enabled,true);
  assert.ok(!('startFailed' in changes.at(-1)));
  if(next==='late arrival'){
    listener.controls.roomToggle(target);
    assert.equal(commands.length,count,'stale Retry must not turn into Pause');
  }
  guest.update(listener.last);
  assert.equal(toggle.ariaLabel,'Пауза для всех');
  assert.equal(toggle.dataset.retry,undefined);
  if(next==='late arrival'){
    await toggle.onclick({detail:1});
    assert.equal(commands.length,count,'pointer release after repaint still belongs to Retry');
  }
  await advance(38000,{...selected,track:target,position:210});
  assert.equal(listener.hint.textContent,'На паузе');
  guest.update(listener.last);
  assert.equal(toggle.ariaLabel,'Воспроизвести для всех');
});

test('a guest sees only an actual start failure, not a rejected seek or a stale flag during playback',async()=>{
  const {host,listener,changes,tick}=await room('ya:album/1',makeDeck());
  const idle={...first,playing:false,position:0};
  await tick(idle);
  host.onCommand=()=>({changed:false});
  const button=host.deck.root.firstChild.children[1].children[1];
  await button.onclick();
  await tick(idle);
  assert.equal(changes.at(-1).startFailed,true,'publish the error immediately even from an idle state');
  const stale={...changes.at(-1),host:1};
  const slider=host.deck.root.firstChild.children[2].firstChild;
  slider.value=200;
  slider.onchange();
  await new Promise(resolve=>setImmediate(resolve));
  await tick(idle);
  assert.ok(!('startFailed' in changes.at(-1)));
  assert.equal(listener.hint.textContent,'На паузе');
  listener.receive({type:'room:online',playback:{...stale,buffering:true}});
  assert.equal(listener.hint.textContent,'Загружаю музыку…');
  listener.receive({type:'room:online',playback:{...stale,playing:true}});
  assert.equal(listener.last.playing,true);
  assert.doesNotMatch(listener.hint.textContent,/Не удалось/);
});

test('a stale nonzero clock on the outgoing song cannot redirect guest retry after expiry',async()=>{
  let time=1000;
  const {host,listener,commands,tick,track,changes}=await room('ya:album/1',makeDeck({now:()=>time}));
  const old={...first,position:17700};
  await tick(old);
  host.deck.selectTrack('2',1);
  await Promise.resolve();
  const selected={queue,track:'2',position:0,playing:false};
  time+=2500;
  await tick({...selected,streamTimeout:true},2500);
  assert.equal(commands.at(-1).action,'reload');
  time+=2500;
  await tick({...selected,track:undefined,returned:true},2500);
  time+=300;
  await tick({...selected,buffering:true,receivingTrack:'2'},300);
  const stale={...old,playing:false,streamTimeout:true};
  for(let i=0;i<70;i++){
    time+=400;
    await tick({...stale,receivingTrack:'2'},400);
  }
  time+=3800;
  await tick({...stale,expiredTrack:'2'},3800);
  assert.equal(listener.last.track,'2');
  assert.equal(listener.last.position,0);
  assert.equal(changes.at(-1).startFailed,true);
  assert.equal(track.enabled,false);
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).action,'pick');
  assert.equal(commands.at(-1).track,'2');
  await tick({...selected,playing:true,position:200});
  assert.equal(listener.last.playing,true);
  assert.equal(track.enabled,true);
});

test('a failed post-reload transfer never publishes a different paused album row',async()=>{
  let time=1000;
  const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck({now:()=>time}));
  await tick(first);
  host.deck.selectTrack('2',1);
  await Promise.resolve();
  const selected={...first,track:'2',position:0,playing:false};
  time+=2500;
  await tick({...selected,streamTimeout:true},2500);
  assert.equal(commands.at(-1).action,'reload');
  time+=2500;
  await tick({...selected,track:undefined,returned:true},2500);
  time+=300;
  await tick({...selected,buffering:true,receivingTrack:'2'},300);
  const stale={...first,playing:false,position:0,streamTimeout:true};
  time+=11000;
  await tick({...stale,streamDelayed:true,receivingTrack:'2'},11000);
  for(const ms of [14000,7000]) {
    time+=ms;
    await tick(stale,ms);
    assert.equal(host.deck.root.dataset.current,'2');
    assert.equal(listener.last.track,'2');
    assert.equal(listener.last.roomPlaying,false);
    assert.equal(track.enabled,false);
  }
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).action,'pick');
  assert.equal(commands.at(-1).track,'2');
  await tick({...selected,playing:true,position:300});
  assert.equal(listener.last.playing,true);
  assert.equal(track.enabled,true);
});

for (const from of ['host','guest','selectTrack','retry']) for (const choice of from==='retry'?['3']:['3','1']) {
  test('expired Yandex selection at zero: '+from+' can pick row '+choice,async()=>{
    let time=1000;
    const {host,listener,commands,tick,track}=await room('ya:album/1',makeDeck({now:()=>time}));
    const rows=['1','2','3','4'].map(id=>({id,title:'Row '+id,duration:45000}));
    await tick({...first,queue:rows,track:'4'});
    host.deck.selectTrack('3',2);
    const selected={queue:rows,track:'3',position:0,playing:false,buffering:true};
    time+=2500;
    await tick({...selected,streamTimeout:true},2500);
    time+=2500;
    await tick({...selected,returned:true,track:undefined},2500);
    time+=500;
    await tick({...selected,receivingTrack:'3',receiving:true},500);
    time+=11000;
    await tick({...selected,receivingTrack:'3',receiving:true,streamTimeout:true},11000);
    assert.equal(listener.last.roomPlaying,true,'retry still in flight');
    time+=14000;
    await tick({...selected,streamTimeout:true,receiving:false},14000);
    assert.equal(host.deck.root.dataset.current,'3');
    assert.equal(listener.last.track,'3');
    assert.equal(listener.last.roomPlaying,false,'expired transport still looks like a live retry');
    assert.equal(track.enabled,false);
    let count=commands.length;
    const index=Number(choice)-1;
    if(from==='host')host.deck.root.children[1].children[index].firstChild.onclick();
    else if(from==='selectTrack')host.deck.selectTrack(choice,index);
    else if(from==='retry'){
      const retry=host.deck.root.children.find(child=>child.className==='owl-retry');
      assert.equal(retry.hidden,false);
      assert.ok(!retry.disabled);
      await retry.onclick();
      assert.deepEqual(commands.slice(count).map(c=>c.action),['reload']);
      count=commands.length;
      await tick({waiting:true,loading:true,queue:[]});
      assert.equal(listener.last.track,'3');
      assert.equal(commands.length,count,'do not click a stale row during navigation');
      await tick({...selected,returned:true,track:'4',buffering:false});
    }
    else {
      const guestDeck=makeDeck()(listener.controls);
      guestDeck.root.isConnected=true;
      guestDeck.update(listener.last);
      assert.equal(guestDeck.root.children[1].inert,false);
      const sent=[],forward=listener.send;
      listener.send=msg=>{sent.push(msg);forward(msg);};
      await guestDeck.root.children[1].children[index].firstChild.onclick();
      assert.equal(sent.length,1);
      assert.equal(sent[0].track,'3');
      if(choice==='3'){
        assert.equal(sent[0].type,'room:transport');
        assert.equal(sent[0].playing,true);
      } else {
        assert.equal(sent[0].type,'room:pick');
        assert.equal(sent[0].next,choice);
      }
    }
    assert.deepEqual(commands.slice(count).map(c=>[c.action,c.track,c.index]),[['pick',choice,index]]);
    await tick({...selected,track:choice,position:250,playing:true,buffering:false});
    assert.equal(listener.last.track,choice);
    assert.equal(listener.last.playing,true);
    assert.equal(track.enabled,true);
  });
}

test('a rejected seek for a previous Yandex row must not interrupt a new queue pick', async () => {
  const old=Promise.withResolvers();
  const calls=[];
  const deck=makeDeck()({
    url:'https://music.yandex.ru/album/1',
    control:async (action,{track})=>{
      calls.push([action,track]);
      return action==='seek'?old.promise:{changed:true};
    }
  });
  deck.root.isConnected=true;
  deck.update(first);
  const slider=deck.root.firstChild.children[2].firstChild;
  slider.value=500;
  slider.onchange();
  await deck.root.children[1].children[1].firstChild.onclick();
  old.reject(new Error('late IPC error'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(deck.root.children[2].textContent,'');
  assert.equal(deck.root.children[3].hidden,true);
  deck.update({...first,track:'2',playing:false,position:0,receivingTrack:'2'});
  await deck.root.children[1].children[1].firstChild.onclick();
  assert.deepEqual(calls,[['seek',undefined],['pick','2']]);
});

test('a late Yandex pause failure cannot become a Retry on another track', async () => {
  const result=Promise.withResolvers();
  const deck=makeDeck()({
    url:'https://music.yandex.ru/album/1',
    control:async()=>result.promise,
  });
  deck.root.isConnected=true;
  deck.update(first);
  const pause=deck.root.firstChild.children[1].children[1];
  const command=pause.onclick();
  deck.update({...first,track:'2',position:600});
  result.resolve({changed:false});
  await command;
  assert.equal(deck.root.children[2].textContent,'');
  assert.equal(deck.root.children[3].hidden,true);
  assert.equal(pause.disabled,false);
});

test('the private queue keeps the requested row and its duration while the previous bar is visible', async () => {
  const deck=makeDeck()({url:'https://music.yandex.ru/album/1',control:async()=>({changed:true})});
  deck.root.isConnected=true;
  deck.update(first);
  await deck.root.children[1].children[1].firstChild.onclick();
  deck.update({...first,receivingTrack:'2',playing:false,position:29000});
  assert.equal(deck.root.dataset.current,'2');
  assert.equal(deck.root.firstChild.children[2].children[1].textContent,'0:00 / 0:45');
  deck.update({...first,track:'2',position:1350,duration:45000});
  assert.equal(deck.root.firstChild.children[2].children[1].textContent,'0:01 / 0:45');
});

test('a guest skip superseded by another participant cannot lock the next buttons', async () => {
  const requests=[];
  let toggles=0;
  const deck=makeDeck()({
    voice:{}, viewer:true, relay:true, url:'https://zvuk.com/artist/1',
    control:async (action,{track,index}) => { requests.push([action,track,index]); return {changed:true}; },
    roomToggle:()=>{toggles++;},
  });
  const rows=[...queue,{id:'3',title:'Three'}];
  const update=(track,before,after)=>deck.update({ ...first, roomPlaying:true, queue:rows, track,before,after });
  update('1','','2');
  const controls=deck.root.firstChild.children[1];
  const [prev,pause,next]=controls.children;
  assert.equal(prev.disabled,true);
  assert.equal(next.disabled,false);
  await next.onclick();
  update('3','2','');
  assert.equal(prev.disabled,false);
  assert.equal(next.disabled,true);
  await prev.onclick();
  await deck.root.children[1].firstChild.firstChild.onclick();
  pause.onclick();
  assert.deepEqual(requests,[['pick','2',1],['pick','2',1],['pick','1',0]]);
  assert.equal(toggles,1);
});

test('local vinyl in private chat and the room mascot stay mounted through pause, resume and track changes', () => {
  const musicDeck = makeDeck();
  for (const url of ['https://music.yandex.ru/album/1', 'https://zvuk.com/artist/1', 'https://vk.ru/music/playlist/1_1']) {
    for (const role of [{}, { voice: {}, viewer: false }, { voice: {}, viewer: true }, { voice: {}, viewer: true, relay: true }]) {
      const { root, update } = musicDeck({ ...role, url });
      const mascot = () => root.firstChild.firstChild.firstChild;
      const original = mascot();
      assert.equal(original.className, role.voice ? 'owl-disc owl-sovon' : 'owl-disc owl-vinyl');
      for (const [track, playing] of [['1', true], ['1', false], ['1', true], ['2', true]]) {
        update({ ...first, track, playing, roomPlaying: playing,
          queue: queue.map(row => ({ ...row, cover: `https://example.invalid/${row.id}` })) });
        assert.equal(mascot(), original);
        assert.equal('src' in mascot(), false);
        assert.equal('art' in mascot().dataset, false);
      }
    }
  }
});

// ytac2R: only the initial selection was requested. At the end of row 2 the
// provider itself displayed row 3, with no pending pick or loading indicator.
async function naturalRoom(){
  let time=1000;
  const context=await room('ya:album/1',makeDeck({now:()=>time}));
  const rows=['1','2','3','4','5'].map(id=>({id,title:'Row '+id,duration:205000}));
  async function poll(delta,track='3',position=0,playing=false,extra={}){
    time+=delta;
    await context.tick({queue:rows,position,playing,track,duration:205000,...extra},delta);
  }
  await poll(100,'2',203170,true);
  return {...context,poll,rows,button:context.host.deck.root.firstChild.children[1].children[1],
    retry:context.host.deck.root.children.find(n=>n.className==='owl-retry')};
}

for(const next of ['guest retry','host retry','host play','other row','late start'])
test('ytac2R: an idle next song offers explicit retry without automatic controls, '+next,async()=>{
  const {poll,host,listener,button,retry,track,commands}=await naturalRoom();
  await poll(1757);
  assert.equal(listener.last.track,'3');
  assert.equal(listener.last.roomPlaying,true);
  assert.equal(listener.hint.textContent,'Загружаю музыку…');
  assert.equal(button.ariaLabel,'Пауза для всех');
  assert.equal(track.enabled,false);
  for(let i=0;i<8;i++)await poll(4000);
  await poll(3999);
  assert.equal(listener.last.roomPlaying,true);
  await poll(1);
  assert.equal(host.deck.startFailed,true);
  assert.equal(listener.last.startFailed,true);
  assert.equal(retry.hidden,false);
  assert.equal(listener.last.roomPlaying,false);
  assert.equal(track.enabled,false);
  assert.equal(commands.length,0);
  if(next==='guest retry') {
    const guest=makeDeck()(listener.controls);
    guest.root.isConnected=true;
    guest.update(listener.last);
    const toggle=guest.root.firstChild.children[1].children[1];
    assert.equal(toggle.ariaLabel,'Повторить для всех');
    await toggle.onclick();
    await toggle.onclick();
  }
  if(next==='host retry')await retry.onclick();
  if(next==='host play')await button.onclick();
  if(next==='other row')await listener.controls.control('pick',{track:'4',index:3});
  const target=next==='other row'?'4':'3';
  assert.deepEqual(commands.map(c=>[c.action,c.track,c.index]),next==='late start'?[]:[['pick',target,Number(target)-1]]);
  await poll(400,target,210,true);
  assert.equal(listener.last.playing,true);
  assert.equal(listener.last.track,target);
  assert.equal(listener.last.startFailed,false);
  assert.equal(retry.hidden,true);
  assert.equal(track.enabled,true);
  if(next==='late start'){
    await retry.onclick();
    assert.equal(commands.length,0);
  }
});

test('a provider end and a brief selecting state can precede the idle next row',async()=>{
  const {poll,listener,commands}=await naturalRoom();
  await poll(1757,'2',205000,false,{ended:'2'});
  await poll(100,'3',0,false,{selecting:true});
  await poll(1600);
  assert.equal(listener.last.roomPlaying,true);
  await poll(600,'3',250,true);
  assert.equal(listener.last.playing,true);
  assert.equal(listener.last.startFailed,false);
  assert.equal(commands.length,0);
});

for(const cause of ['pause','same row','skip','late switch','different queue','clock','auth','challenge','reload'])
test('an album boundary does not infer a failed start after '+cause,async()=>{
  const {poll,listener,host,commands,retry,rows}=await naturalRoom();
  if(cause==='pause')listener.controls.roomToggle();
  if(cause==='same row')await poll(500,'2',204000);
  if(cause==='skip')await poll(500,'4');
  if(cause==='different queue')await poll(500,'3',0,false,{queue:[rows[1],rows[0],...rows.slice(2)]});
  if(cause==='clock')await poll(500,'3',400);
  if(cause==='auth' || cause==='challenge' || cause==='reload') {
    await poll(500);
    await poll(100,'3',0,false,{[cause==='reload'?'returned':cause]:true});
  }
  await poll(cause==='late switch'?5000:500);
  assert.equal(listener.last.roomPlaying,false);
  for(let i=0;i<10;i++)await poll(4000);
  assert.equal(host.deck.startFailed,false);
  assert.equal(listener.last.startFailed,false);
  assert.equal(retry.hidden,true);
  assert.equal(commands.length,cause==='pause'?1:0);
});

for(const side of ['guest','host'])test('a real pause during a natural album start survives late playback: '+side,async()=>{
  const {poll,host,listener,button,retry,track,commands}=await naturalRoom();
  await poll(1757);
  if(side==='guest')listener.controls.roomToggle();
  else await button.onclick();
  assert.deepEqual(commands.map(c=>[c.action,c.track,c.playing]),[['transport','3',false]]);
  for(let i=0;i<10;i++)await poll(4000);
  await poll(900,'3',100,true);
  assert.equal(host.deck.startFailed,false);
  assert.equal(listener.last.roomPlaying,false);
  assert.equal(listener.hint.textContent,'На паузе');
  assert.equal(retry.hidden,true);
  assert.equal(track.enabled,false);
  assert.ok(commands.every(c=>c.action==='transport' && c.playing===false));
  listener.controls.roomToggle();
  assert.equal(commands.at(-1).action,'pick');
  assert.equal(commands.at(-1).track,'3');
});

test('a listener pause in the last 50 ms does not advance the playlist, a real end still does', () => {
  const musicDeck = makeDeck();
  const entries = [{ url: 'https://music.yandex.ru/album/1' }, { url: 'https://vk.ru/music/playlist/1_1' }];
  for (const [index, { url }] of entries.entries()) {
    const visited = [];
    const sequence = { index, list: { entries }, go: i => visited.push(i) };
    const deck = musicDeck({ url, sequence });
    const last = { queue, track: '2', position: 44900, duration: 45000, playing: true };
    deck.update(first);
    deck.update(last);
    deck.cancelStart();
    deck.update({ ...last, playing: false, position: 44980 });
    assert.deepEqual(visited, []);
    deck.update({ ...last, position: 44990 });
    deck.update({ ...last, playing: false, ended: '2', position: 45000 });
    assert.deepEqual(visited, [1 - index]);
  }
});
