'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../browser-tab.js'),'utf8');
const secret='b'.repeat(43);
const offer='v=0\r\nm=video 9 RTP/AVP 96\r\na=recvonly\r\nm=audio 9 RTP/AVP 111\r\na=recvonly\r\n';
const answer=offer.replaceAll('recvonly','sendonly');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
class Target {
  constructor(){this.listeners={};}
  addEventListener(type,fn,{signal}={}){
    (this.listeners[type]??=[]).push({fn,signal});
  }
  emit(type,isTrusted=true){
    for (const {fn,signal} of this.listeners[type] || []) if (!signal?.aborted) fn({isTrusted});
  }
}
class Track extends Target {
  constructor(kind){super();this.kind=kind;this.readyState='live';this.surface='browser';}
  stop(){this.readyState='ended';}
  getSettings(){return {displaySurface:this.surface,suppressLocalAudioPlayback:true};}
}
class Stream extends Target {
  constructor(){super();this.tracks=[new Track('audio'),new Track('video')];}
  getTracks(){return this.tracks.slice();}
  getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio');}
  getVideoTracks(){return this.tracks.filter(t=>t.kind==='video');}
}
function fixture(opts={}){
  const f={calls:[],peers:[],picks:[],tracks:new Stream(),timers:new Set(),els:[],window:new Target()};
  f.paths=()=>f.calls.map(c=>c.path);
  f.text=()=>f.els.map(e=>e.textContent).join(' ');
  const app={append(){}};
  const location={hash:'#'+(opts.secret??secret),origin:opts.origin || 'http://127.0.0.1:32123'};
  f.location=location;
  f.window.top=opts.framed?{}:f.window;
  f.window.isSecureContext=true;
  const peer=f.window.RTCPeerConnection=class extends Target {
    constructor(config){
      super();
      f.peers.push(this);
      this.config=config;
      this.iceGatheringState=opts.holdIce?'gathering':'complete';
      this.slots=['audio','video'].map(kind=>{
        const sender={async replaceTrack(t){sender.track=t;}};
        return {receiver:{track:{kind}},sender};
      });
    }
    async setRemoteDescription(d){this.remoteDescription=d;}
    getTransceivers(){return this.slots;}
    async createAnswer(){return {type:'answer',sdp:answer};}
    async setLocalDescription(d){this.localDescription=d;}
    close(){this.closed=true;}
  };
  function timer(callback,delay){
    const timer={callback,delay};f.timers.add(timer);return timer;
  }
  f.tick=delay=>{
    for (const timer of f.timers) if(timer.delay===delay) timer.callback();
  };
  vm.runInNewContext(source,{
    window:f.window,location,AbortController,RTCPeerConnection:peer,
    history:{replaceState(a,b,path){location.hash='';f.path=path;}},
    document:{
      body:{hasAttribute:name=>name==='data-managed' && !!opts.managed},
      getElementById(){return app;},
      createElement(tag){
        f.hashAtRender=location.hash;
        const el=Object.assign(new Target(),{
          tag,append(){},setAttribute(k,v){this[k]=v;},pause(){this.paused=true;},
          readyState:2,videoWidth:800,play(){return opts.play?.();}
        });
        f.els.push(el);
        return el;
      }
    },
    navigator:{mediaDevices:{getDisplayMedia(o){
      f.picks.push(o);
      return opts.pick?opts.pick():f.tracks;
    }}},
    async fetch(path,o){
      f.calls.push({path,...o});
      if (opts.fail===path) throw Error(secret+offer);
      if (opts.pending===path) await opts.wait;
      return {
        status:opts.reject===path?403:200, body:opts.empty!==path,
        async json(){return path==='/offer'?{sdp:opts.offer??offer,confirmed:opts.confirmed}:{};},
        text(){return new Promise((resolve,reject)=>{
          f.finish=resolve;
          f.disconnect=reject;
          o.signal.addEventListener('abort',()=>{f.aborted=true;reject(Error());},{once:true});
        });}
      };
    },
    setTimeout:timer,setInterval:timer,clearInterval:id=>f.timers.delete(id),clearTimeout:id=>f.timers.delete(id)
  });
  [f.choose,f.confirm,f.cancel]=f.els.filter(el=>el.tag==='button');
  f.preview=f.els.find(el=>el.tag==='video');
  f.start=async()=>{await settle();f.choose.emit('click');await settle();f.confirm.emit('click');await settle();};
  return f;
}
function stopped(f){
  assert.equal(f.preview.srcObject,null);
  assert.ok(f.preview.paused && f.preview.hidden);
  assert.equal(f.timers.size,0);
  if(f.picks.length) assert.ok(f.tracks.getTracks().every(t=>t.readyState==='ended'));
  assert.ok(f.peers.every(p=>p.closed));
  assert.ok(!f.text().includes(secret) && !f.text().includes(offer));
}
test('tab source refuses invalid origins, fragments and frame embedding before rendering',()=>{
  for (const opts of [{origin:'http://localhost:3000'},{origin:'https://example.org'},{secret:'oops'},{framed:true}]){
    const f=fixture(opts);
    assert.equal(f.path,'/');
    assert.equal(f.location.hash,'');
    assert.equal(f.els.length,0);
    assert.deepEqual(f.paths(),[]);
  }
});
test('only a managed picker sends a tab UUID after confirmation, without origin or URL',async()=>{
  const captureHandle='574a6387-2132-47a3-b2f4-4afdb5b99976';
  const url='https://private.example/path';
  for (const [managed,read,payload] of [
    [true,()=>({handle:captureHandle,origin:url}),{captureHandle}],
    [true,()=>({handle:url}),{}],
    [true,()=>null,{}],
    [true,()=>{throw Error('unavailable');},{}],
    [true,undefined,{}],
    [false,()=>({handle:captureHandle}),{}]
  ]) {
    const f=fixture({managed});
    const [video]=f.tracks.getVideoTracks();
    video.getCaptureHandle=read;
    await settle();
    f.choose.emit('click');
    await settle();
    assert.deepEqual(f.paths(),['/lifetime']);
    f.confirm.emit('click');
    await settle();
    assert.deepEqual(f.paths(),['/lifetime','/offer','/answer']);
    assert.deepEqual(JSON.parse(f.calls[1].body),payload);
    for (const call of f.calls) {
      assert.ok(!JSON.stringify(call).includes(url));
      if (call.path!=='/offer') assert.ok(!JSON.stringify(call).includes(captureHandle));
    }
    assert.ok(!f.text().includes(captureHandle));
    video.getCaptureHandle=()=>null;
    video.emit('capturehandlechange');
    assert.ok(!f.aborted,'an unmanaged stream survives a handle change');
    f.cancel.emit('click');
  }
});
test('a confirmed tab losing its handle revokes capture even during setup',async()=>{
  for (const holdIce of [true,false]) {
    const f=fixture({managed:true,confirmed:true,holdIce});
    const [video]=f.tracks.getVideoTracks();
    video.getCaptureHandle=()=>({handle:'574a6387-2132-47a3-b2f4-4afdb5b99976'});
    await f.start();
    video.getCaptureHandle=()=>null;
    if (holdIce) video.emit('capturehandlechange');
    else f.tick(500);
    await settle();
    stopped(f);
    assert.equal(f.aborted,true);
    if (holdIce) assert.ok(!f.paths().includes('/answer'));
  }
});
test('trusted choice and first preview frame precede confirmation and offer; sends complete ICE only',async()=>{
  const f=fixture({holdIce:true});
  assert.equal(f.hashAtRender,'');
  await settle();
  f.choose.emit('click',false);
  f.confirm.emit('click');
  assert.equal(f.picks.length,0);
  f.choose.emit('click');
  f.choose.emit('click');
  await settle();
  assert.equal(f.picks.length,1);
  const [constraints]=f.picks;
  assert.equal(constraints.audio.suppressLocalAudioPlayback,true);
  assert.equal(constraints.video.displaySurface,'browser');
  for(const key of ['systemAudio','selfBrowserSurface','surfaceSwitching','monitorTypeSurfaces','windowAudio'])
    assert.equal(constraints[key],'exclude');
  assert.ok(f.preview.muted && !f.preview.hidden);
  assert.equal(f.preview.srcObject,f.tracks);
  f.confirm.emit('click',false);
  assert.deepEqual(f.paths(),['/lifetime']);
  assert.equal(f.peers.length,0);
  f.confirm.emit('click');
  f.confirm.emit('click');
  await settle();
  assert.deepEqual(f.paths(),['/lifetime','/offer']);
  const [pc]=f.peers;
  assert.equal(pc.config.iceServers.length,0);
  assert.equal(pc.remoteDescription.sdp,offer);
  for (const slot of pc.slots){
    assert.equal(slot.direction,'sendonly');
    assert.equal(slot.sender.track.kind,slot.receiver.track.kind);
    assert.ok(f.tracks.getTracks().includes(slot.sender.track));
  }
  pc.iceGatheringState='complete';
  pc.emit('icegatheringstatechange');
  await settle();
  assert.deepEqual(f.paths(),['/lifetime','/offer','/answer']);
  assert.deepEqual(f.calls.map(c=>JSON.parse(c.body)),[{}, {}, {sdp:answer}]);
  for(const c of f.calls){
    assert.equal(c.method,'POST');
    assert.equal(c.mode,'same-origin');
    assert.equal(c.referrerPolicy,'same-origin');
    assert.equal(c.redirect,'error');
    assert.equal(c.credentials,'omit');
    assert.equal(c.headers.Authorization,'Bearer '+secret);
    assert.equal(c.headers['Content-Type'],'application/json');
  }
  pc.connectionState='connected';
  pc.emit('connectionstatechange');
  f.tick(120000);
  assert.match(f.text(),/Вкладка передаётся/);
  f.cancel.emit('click');
  stopped(f);
  assert.equal(f.aborted,true);
  assert.deepEqual(f.paths(),['/lifetime','/offer','/answer'],'never resend token to released port');
});
for (const [label,mutate] of Object.entries({
  window:s=>{s.tracks[1].surface='window';},
  monitor:s=>{s.tracks[1].surface='monitor';},
  unknown:s=>{s.tracks[1].surface=undefined;},
  systemAudio:s=>{s.tracks[0].surface='monitor';},
  secondOutput:s=>{s.tracks[0].getSettings=()=>({suppressLocalAudioPlayback:false});},
  unconfirmedOutput:s=>{s.tracks[0].getSettings=()=>({});},
  noAudio:s=>s.tracks.shift(),
  extraTrack:s=>s.tracks.push(new Track('video')),
  ended:s=>s.tracks[1].stop()
})) test('refuses before preview: '+label,async()=>{
  const f=fixture();
  mutate(f.tracks);
  await f.start();
  assert.deepEqual(f.paths(),['/lifetime']);
  assert.equal(f.aborted,true);
  assert.equal(f.peers.length,0);
  stopped(f);
});
test('cancel before picker resolves stops late capture and releases lifetime',async()=>{
  let release;
  const f=fixture({pick:()=>new Promise(resolve=>{release=resolve;})});
  await settle();
  f.choose.emit('click');
  f.window.emit('pagehide');
  f.cancel.emit('click');
  release(f.tracks);
  await settle();
  stopped(f);
  assert.deepEqual(f.paths(),['/lifetime']);
  assert.equal(f.aborted,true);
  assert.equal(f.calls[0].body,'{}');
  assert.equal(f.calls[0].headers.Authorization,'Bearer '+secret);
});
test('denied picker and delayed preview cannot start signalling',async()=>{
  const denied=fixture({pick:()=>Promise.reject(Error(secret))});
  await denied.start();
  assert.deepEqual(denied.paths(),['/lifetime']);
  assert.equal(denied.aborted,true);
  assert.ok(!denied.text().includes(secret));
  let release;
  const f=fixture({play:()=>new Promise(resolve=>{release=resolve;})});
  await f.start();
  assert.deepEqual(f.paths(),['/lifetime']);
  f.tick(120000);
  release();
  await settle();
  stopped(f);
  assert.deepEqual(f.paths(),['/lifetime'],'expired port cannot be trusted');
});
test('stop while waiting for SDP or gathering ICE never posts an answer',async()=>{
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  for (const opts of [{pending:'/offer',wait},{holdIce:true}]){
    const f=fixture(opts);
    await f.start();
    f.cancel.emit('click');
    release();
    await settle();
    stopped(f);
    assert.deepEqual(f.paths(),['/lifetime','/offer']);
  }
});
test('refused signalling and malformed offers stop capture without disclosing details',async()=>{
  for(const opts of [{reject:'/offer'},{reject:'/lifetime'},{reject:'/answer'},{fail:'/offer'},{fail:'/lifetime'},
    {empty:'/lifetime'},{offer:offer.replace('recvonly','sendrecv')}]){
    const f=fixture(opts);
    await f.start();
    stopped(f);
    assert.equal(f.paths().at(-1),opts.reject || opts.fail || opts.empty || '/offer');
    if(f.paths().at(-1)==='/lifetime') assert.equal(f.picks.length,0);
    if(opts.reject!=='/answer') assert.equal(f.peers.length,0);
  }
});
test('revocation during ICE and after connection closes both tracks without contacting the port again',async()=>{
  for (const holdIce of [true,false]) for (const revoke of ['finish','disconnect']){
    const f=fixture({holdIce});
    await f.start();
    if(!holdIce){
      f.peers[0].connectionState='connected';
      f.peers[0].emit('connectionstatechange');
    }
    f[revoke]();
    await settle();
    stopped(f);
    assert.equal(f.aborted,true);
    assert.deepEqual(f.paths(),holdIce?['/lifetime','/offer']:['/lifetime','/offer','/answer']);
  }
});
test('pagehide while lifetime headers pending never sends an answer or fallback POST',async()=>{
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  const f=fixture({wait,pending:'/lifetime'});
  await f.start();
  assert.equal(f.choose.hidden,true);
  assert.equal(f.picks.length,0);
  f.window.emit('pagehide');
  release();
  await settle();
  stopped(f);
  assert.equal(f.peers.length,0);
  assert.equal(f.calls[0].signal.aborted,true);
  assert.deepEqual(f.paths(),['/lifetime']);
});
for(const step of ['waiting','picker','first frame','preview']) test('room change revokes capture before confirmation: '+step,async()=>{
  const {promise,resolve}=Promise.withResolvers();
  const f=fixture({pick:step==='picker'?()=>promise:undefined,play:step==='first frame'?()=>promise:undefined});
  await settle();
  assert.equal(f.choose.hidden,false);
  if(step!=='waiting')f.choose.emit('click');
  await settle();
  if(step==='preview')assert.equal(f.confirm.hidden,false);
  assert.deepEqual(f.paths(),['/lifetime']);
  f.finish();
  await settle();
  resolve(f.tracks);
  await f.start();
  stopped(f);
  assert.equal(f.picks.length,step==='waiting'?0:1);
  assert.equal(f.peers.length,0);
  assert.deepEqual(f.paths(),['/lifetime']);
});
for (const [label,change] of Object.entries({
  leave:f=>f.window.emit('pagehide'),
  revoke:f=>f.tracks.tracks[1].emit('ended'),
  removed:f=>f.tracks.emit('removetrack'),
  added:f=>{f.tracks.tracks.push(new Track('audio'));f.tracks.emit('addtrack');},
  switched:f=>{f.tracks.tracks[1].surface='monitor';f.tick(500);},
  secondOutput:f=>{f.tracks.tracks[0].getSettings=()=>({suppressLocalAudioPlayback:false});f.tick(500);},
  disconnected:f=>{f.peers[0].connectionState='disconnected';f.peers[0].emit('connectionstatechange');},
  iceFailed:f=>{f.peers[0].iceConnectionState='failed';f.peers[0].emit('iceconnectionstatechange');}
})) test('immediate local cleanup after answer: '+label,async()=>{
  const f=fixture();
  await f.start();
  change(f);
  stopped(f);
  assert.equal(f.aborted,true);
  assert.deepEqual(f.paths(),['/lifetime','/offer','/answer']);
});
