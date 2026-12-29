'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const code=fs.readFileSync(require.resolve('../renderer/studio/video-capture'),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
class Stream {
  tracks=[];
  getTracks(){return this.tracks.slice();}
  getVideoTracks(){return this.tracks.filter(t=>t.kind==='video');}
  getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio');}
  addTrack(track){this.tracks.push(track);}
}
function fixture({gather=false,immediate=false}={}){
  const request=deferred(),calls=[],stops=[],peers=[],timers=new Map(),subscriptions=new Map();
  const window=new EventTarget();
  let key=0,ended=0;
  window.desktop={
    onBrowserTabEnded(id,key,fn){
      assert.equal(id,'tab');subscriptions.set(key,fn);
      if (immediate) fn();
      return ()=>subscriptions.delete(key);
    },
    browserTabSource(id,key,sdp){calls.push([id,key,sdp]);return request.promise;},
    stopBrowserTab(id,key){stops.push([id,key]);},
    roomVideoSource:assert.fail,presentRoomVideo:assert.fail,stopRoomVideo:assert.fail
  };
  class Peer {
    directions=[];
    answers=[];
    tracks=[];
    closed=0;
    constructor(cfg){
      assert.equal(cfg.iceServers.length,0);
      assert.equal(cfg.bundlePolicy,'max-bundle');
      this.iceGatheringState=gather?'gathering':'complete';
      peers.push(this);
    }
    addTransceiver(kind,opts){this.directions.push([kind,opts.direction]);}
    async createOffer(){return {sdp:'test-local-offer',type:'offer'};}
    async setLocalDescription(o){this.localDescription=o;}
    async setRemoteDescription(o){this.answers.push([o.type,o.sdp]);}
    emit(kind,readyState='live'){
      const track=Object.assign(new EventTarget(),{kind,readyState,stops:0,
        stop(){this.stops++;this.readyState='ended';}});
      this.tracks.push(track);this.ontrack({track});return track;
    }
    state(connectionState){this.connectionState=connectionState;this.onconnectionstatechange?.();}
    close(){this.closed++;}
  }
  vm.runInNewContext(code,{window,crypto:{randomUUID:()=>String(++key)},
    MediaStream:Stream,RTCPeerConnection:Peer,
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},
    clearTimeout(fn){timers.delete(fn);}
  });
  const open=()=>window.RoomVideoCapture.browser('tab',()=>ended++);
  const connect=async()=>{
    const pending=open();
    request.resolve('test-answer');await flush();
    const pc=peers.at(-1);
    pc.emit('audio');pc.emit('video');pc.state('connected');
    return pending;
  };
  function clean(){
    assert.equal(subscriptions.size,0);
    assert.equal(timers.size,0);
    for (const pc of peers) {
      assert.equal(pc.closed,1);
      assert.ok(pc.tracks.every(t=>t.stops===1));
    }
  }
  return {window,request,calls,stops,peers,timers,subscriptions,open,connect,clean,
    get ended(){return ended;},get pc(){return peers[0];},
    cancel(){subscriptions.get('1')?.();},
    timeout(){const fn=[...timers.keys()].find(fn=>timers.get(fn)===130000);assert.ok(fn);fn();}};
}
test('browser tab uses only an explicit receive-only exchange and waits for both live tracks',async()=>{
  const f=fixture();
  await flush();assert.equal(f.peers.length,0);
  let ready=false;
  const pending=f.open().then(value=>{ready=true;return value;});
  await flush();
  assert.deepEqual(f.calls,[['tab','1','test-local-offer']]);
  assert.deepEqual(f.pc.directions,[['video','recvonly'],['audio','recvonly']]);
  assert.deepEqual([...f.timers.values()],[130000]);
  f.request.resolve('test-answer');await flush();
  assert.deepEqual(f.pc.answers,[['answer','test-answer']]);
  f.pc.state('connected');f.pc.emit('video');await flush();
  assert.equal(ready,false);
  f.pc.emit('audio');
  const capture=await pending;
  assert.deepEqual(capture.stream.getTracks().map(t=>t.kind),['video','audio']);
  assert.equal(f.timers.size,0);
  capture.close();capture.close();f.cancel();f.pc.emit('audio');
  assert.equal(f.ended,0);
  assert.deepEqual(f.stops,[['tab','1']]);
  f.clean();
});
test('cancellation and malformed answers never reach SDP handling',async()=>{
  for(const answer of [null,'','   ',{error:'private text'}]){
    const f=fixture(),pending=f.open();
    f.request.resolve(answer);
    await assert.rejects(pending,{code:'video-cancelled',message:'video-cancelled'});
    assert.equal(f.pc.answers.length,0);assert.equal(f.ended,0);f.clean();
  }
  const f=fixture(),pending=f.open();
  f.request.reject(Object.assign(new Error('sensitive backend details'),{code:'video-private'}));
  await assert.rejects(pending,{code:'video-negotiation',message:'video-negotiation'});
  f.clean();
});
test('missing browser bridge fails before creating a peer or requesting a source',async()=>{
  for(const name of ['browserTabSource','stopBrowserTab','onBrowserTabEnded']){
    const f=fixture();
    delete f.window.desktop[name];
    await assert.rejects(f.open(),{code:'video-source'});
    assert.equal(f.peers.length,0);assert.equal(f.calls.length,0);f.clean();
  }
});
test('close or cancellation during local ICE gathering cannot start IPC later',async()=>{
  for (const mode of ['ice','immediate','pagehide']){
    const f=fixture({gather:true,immediate:mode==='immediate'});
    const pending=f.open();
    const check=assert.rejects(pending,{code:'video-cancelled'});
    await flush();
    if(mode==='pagehide')f.window.dispatchEvent(new Event('pagehide'));
    else f.cancel();
    await check;
    assert.equal(f.calls.length,0);assert.equal(f.ended,0);f.clean();
  }
});
test('an expired pairing is distinct from cancelling before the receiver deadline',async()=>{
  const f=fixture(),pending=f.open();
  await flush();
  f.subscriptions.get('1')('video-timeout');
  f.request.resolve(null);
  await assert.rejects(pending,{code:'video-timeout'});
  f.clean();
});
test('timeout or revoke during IPC closes peer immediately and rejects a late answer',async()=>{
  for(const timeout of [false,true]){
    const f=fixture(),pending=f.open();
    await flush();
    if(timeout)f.timeout();else f.cancel();
    assert.equal(f.pc.closed,1);
    await assert.rejects(pending,{code:timeout?'video-timeout':'video-cancelled'});
    f.request.resolve('late-source');await flush();
    assert.equal(f.pc.answers.length,0);
    assert.deepEqual(f.stops,[['tab','1'],['tab','1']]);
    f.clean();
  }
});
test('reject duplicate, unexpected, ended or incomplete tracks, including after connecting',async()=>{
  for(const kind of ['video','audio','unknown','dead','missing','disconnected']){
    const f=fixture(),pending=f.open();
    f.request.resolve('answer');await flush();
    f.pc.emit('video');
    if (kind==='missing')f.timeout();
    else if (kind==='disconnected')f.pc.state('disconnected');
    else if (kind==='dead')f.pc.emit('audio','ended');
    else {f.pc.emit('audio');f.pc.state('connected');f.pc.emit(kind);}
    await assert.rejects(pending,{code:kind==='missing'?'video-timeout':kind==='disconnected'?'video-source':'video-tracks'});
    assert.equal(f.ended,0);f.clean();
  }
});
test('an active tab closes and calls onEnded once for either track, extra tracks, failure, exit or revocation',async()=>{
  for (const cause of ['video','audio','extra','failed','pagehide','cancel']){
    const f=fixture(),capture=await f.connect();
    if (cause==='extra')f.pc.emit('audio');
    else if (cause==='failed')f.pc.state('failed');
    else if (cause==='cancel')f.cancel();
    else if (cause==='pagehide')f.window.dispatchEvent(new Event('pagehide'));
    else f.pc.tracks.find(t=>t.kind===cause).dispatchEvent(new Event('ended'));
    f.cancel();capture.close();
    assert.equal(f.ended,1);
    assert.deepEqual(f.stops,[['tab','1']]);f.clean();
  }
});
test('separate browser requests have separate keys and cannot revoke each other',async()=>{
  const f=fixture();
  const a=await f.connect(),b=await f.connect();
  assert.deepEqual(f.calls.map(c=>c[1]),['1','2']);
  f.cancel();
  assert.ok(a.stream.getTracks().every(t=>t.readyState==='ended'));
  assert.ok(b.stream.getTracks().every(t=>t.readyState==='live'));
  b.close();f.clean();
});
