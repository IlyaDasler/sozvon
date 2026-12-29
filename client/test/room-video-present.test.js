'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {readFileSync}=require('node:fs');
const source=readFileSync(require.resolve('../renderer/studio/video-capture'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function pending() {
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
function media(...kinds) {
  const tracks=kinds.map(kind=>Object.assign(new EventTarget(),{
    kind,readyState:'live',stops:0,
    stop(){this.stops++;this.readyState='ended';},
    end(){this.readyState='ended';this.dispatchEvent(new Event('ended'));}
  }));
  return {
    getTracks:()=>tracks,
    getVideoTracks:()=>tracks.filter(t=>t.kind==='video'),
    getAudioTracks:()=>tracks.filter(t=>t.kind==='audio')
  };
}
function fixture() {
  const decision=pending(),grant=pending(),calls=[],stops=[],requests=[],timers=new Map();
  const id='room-view';
  let ended=0,sequence=0;
  const subscriptions=new Map();
  const window={desktop:{
    presentRoomVideo(id,key){requests.push([id,key]);return decision.promise;},
    onRoomVideoEnded(id,key,fn){
      subscriptions.set(key,fn);
      return ()=>subscriptions.delete(key);
    },
    stopRoomVideo(id,key){stops.push([id,key]);}
  }};
  const navigator={mediaDevices:{
    getUserMedia(constraints){
      calls.push(JSON.parse(JSON.stringify(constraints)));
      return grant.promise;
    }
  }};
  vm.runInNewContext(source,{
    window,navigator,crypto:{randomUUID:()=>String(++sequence)},
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},
    clearTimeout(fn){timers.delete(fn);}
  });
  return {
    calls,stops,requests,decision,grant,timers,subscriptions,
    get ended(){return ended;},
    present:()=>window.RoomVideoCapture.present(id,()=>ended++),
    revoke:()=>subscriptions.get('1')?.()
  };
}
test('presentation waits for explicit action and consent and requests both tracks from that tab only',async()=>{
  const f=fixture();
  await tick();
  assert.equal(f.requests.length,0);
  assert.equal(f.calls.length,0);
  const pending=f.present();
  await tick();
  assert.deepEqual(f.requests,[['room-view','1']]);
  assert.equal(f.timers.size,0);
  assert.equal(f.calls.length,0);
  f.decision.resolve('one-use-tab');
  await tick();
  const tab={mandatory:{chromeMediaSource:'tab',chromeMediaSourceId:'one-use-tab'}};
  const picture={mandatory:{...tab.mandatory,maxWidth:1280,maxHeight:720,maxFrameRate:30}};
  assert.deepEqual(f.calls,[{video:picture,audio:tab}]);
  assert.deepEqual([...f.timers.values()],[8000]);
  const stream=media('audio','video');
  f.grant.resolve(stream);
  const result=await pending;
  assert.equal(result.stream,stream);
  assert.equal(f.timers.size,0);
  result.close();
  result.close();
  f.revoke();
  assert.equal(f.ended,0);
  assert.equal(f.subscriptions.size,0);
  assert.deepEqual(f.stops,f.requests);
  assert.ok(stream.getTracks().every(t=>t.stops===1));
});
test('missing or cancelled consent never opens an audio or video device',async()=>{
  for (const token of [null,false,'','  ',{error:'video-cancelled'}]) {
    const f=fixture();
    f.decision.resolve(token);
    await assert.rejects(f.present(),{code:'video-cancelled'});
    assert.equal(f.calls.length,0);
    assert.equal(f.subscriptions.size,0);
    assert.deepEqual(f.stops,f.requests);
  }
});
test('a late tab token after revocation is released without media access',async()=>{
  const f=fixture();
  const pending=f.present();
  f.revoke();
  await assert.rejects(pending,{code:'video-cancelled'});
  f.decision.resolve('late-token');
  await tick();
  assert.deepEqual(f.stops,[...f.requests,...f.requests]);
  assert.equal(f.calls.length,0);
  assert.equal(f.ended,0);
});
test('a rejected native dialog is a cancellation and exposes no native error details',async()=>{
  const f=fixture();
  const pending=f.present();
  f.decision.reject(new Error('private data'));
  await assert.rejects(pending,{code:'video-cancelled',message:'video-cancelled'});
  assert.equal(f.calls.length,0);
  assert.equal(f.subscriptions.size,0);
  assert.deepEqual(f.stops,f.requests);
});
test('timeout and revocation immediately reject startup and stop late media grants',async()=>{
  for (const timeout of [false,true]) {
    const f=fixture();
    f.decision.resolve('token');
    const pending=f.present();
    await tick();
    if (timeout) [...f.timers.keys()][0]();
    else f.revoke();
    await assert.rejects(pending,{code:timeout?'video-timeout':'video-cancelled'});
    const stream=media('video','audio');
    f.grant.resolve(stream);
    await tick();
    assert.ok(stream.getTracks().every(t=>t.stops===1));
    assert.deepEqual(f.stops,f.requests);
    assert.equal(f.subscriptions.size,0);
    assert.equal(f.timers.size,0);
    assert.equal(f.ended,0);
  }
});
test('denial of tab media is cancellation and never retries with another source',async()=>{
  const f=fixture();
  f.decision.resolve('token');
  const pending=f.present();
  await tick();
  f.grant.reject(Object.assign(new Error('private data'),{name:'NotAllowedError'}));
  await assert.rejects(pending,{code:'video-cancelled',message:'video-cancelled'});
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.stops,f.requests);
  assert.equal(f.timers.size,0);
});
test('an incomplete or unexpected presentation stream is never published',async()=>{
  for (const [kinds,code] of [
    [['audio'],'video-missing-picture'],[['video'],'video-missing-audio'],
    [['video','video','audio'],'video-tracks'],[['video','audio'],'video-cancelled']
  ]) {
    const f=fixture();
    f.decision.resolve('token');
    const stream=media(...kinds);
    if (code==='video-cancelled') stream.getTracks()[0].end();
    f.grant.resolve(stream);
    await assert.rejects(f.present(),{code});
    assert.ok(stream.getTracks().every(t=>t.stops===1));
    assert.deepEqual(f.stops,f.requests);
    assert.equal(f.ended,0);
  }
});
test('either track ending or tab revocation closes both tracks and notifies once',async()=>{
  for (const cause of ['audio','video','revoke']) {
    const f=fixture();
    const stream=media('video','audio');
    f.decision.resolve('token');
    f.grant.resolve(stream);
    const result=await f.present();
    if (cause==='revoke') f.revoke();
    else stream.getTracks().find(t=>t.kind===cause).end();
    f.revoke();
    stream.getTracks().forEach(t=>t.end());
    result.close();
    assert.equal(f.ended,1);
    assert.ok(stream.getTracks().every(t=>t.stops===1));
    assert.deepEqual(f.stops,f.requests);
    assert.equal(f.subscriptions.size,0);
  }
});
