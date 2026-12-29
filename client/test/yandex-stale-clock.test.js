'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const yandexClock=require('./yandex-clock-fixture');
async function fixture(t){
  const queue=[{id:'2',duration:236000},{id:'12',duration:181000}];
  const sample={track:'2',position:27000,playing:true,duration:236000,queue};
  const page=await yandexClock(t,sample);
  const {clock,range}=page;
  assert.equal((await clock()).position,27000);
  assert.ok((await clock({action:'pick',track:'12',index:1})).changed);
  sample.track='12';
  range(10);
  return page;
}
test('a late album page cannot start an expired automatic selection',async t=>{
  const {wc,tick,clock}=await fixture(t);
  await tick(25100,0,false);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).waiting);
  wc.emit('dom-ready');
  await tick(37000,0,false);
  const pick={action:'pick',track:'12',index:1};
  assert.deepEqual(await clock({...pick,retryAfterReload:true}),{superseded:true,expired:true});
  assert.ok((await clock(pick)).changed);
});
for (const mode of ['automatic','manual','other']) {
  test('album deadline across a cold reload: '+mode,async t=>{
    const {wc,tick,clock,sent,sample}=await fixture(t);
    await tick(25100,0,false);
    assert.ok((await clock({action:'reload',ifIdle:'12'})).waiting);
    wc.emit('did-start-navigation',{}, {isMainFrame:true,isSameDocument:false});
    wc.emit('dom-ready');
    await tick(27500,0,false);
    const track=mode==='other'?'2':'12';
    const pick={action:'pick',track,index:track==='2'?0:1};
    if (mode!=='manual') pick.retryAfterReload=true;
    assert.ok((await clock(pick)).changed);
    sample.track=track;
    sent(25,'fresh');
    assert.equal((await tick(35500,0,false)).receivingTrack,track);
    const after=await tick(36100,0,false);
    if(mode==='automatic'){
      assert.equal(after.receivingTrack,undefined);
      assert.equal(after.streamTimeout,true);
      assert.ok((await clock({action:'pick',track,index:1})).changed);
      sent(26,'second');
      assert.equal((await tick(37000,0,false)).receivingTrack,track);
    }else assert.equal(after.receivingTrack,track);
  });
}
test('a frozen whole-second player label cannot confirm playback or retire the transfer deadline',async t=>{
  const {tick}=await fixture(t);
  for(const time of [292,598,1468,5290,20273,30265,36100]) {
    const sample=await tick(time,1000,true);
    assert.equal(sample.playing,false);
    assert.equal(sample.position,0);
    if(time===5290) assert.equal(sample.receivingTrack,'12');
    if(time===36100) assert.equal(sample.expiredTrack,'12');
  }
  const late=await tick(36400,2000,true);
  assert.ok(late.playing && late.position===2000 && !late.expiredTrack);
});
test('the first advancing fractional clock after a frozen label confirms the selected row',async t=>{
  const {tick}=await fixture(t);
  assert.equal((await tick(300,1000,true)).playing,false);
  assert.equal((await tick(570,0,false)).position,0);
  const started=await tick(800,120,true);
  assert.ok(started.playing && started.position===120);
});
test('a delayed correction never toggles a row that already started',async t=>{
  const {clock,tick}=await fixture(t);
  await tick(850,320,true);
  assert.deepEqual(await clock({action:'pick',track:'12',index:1,ifCurrent:'2'}),{superseded:true});
  assert.ok((await tick(1080,565,true)).playing);
});
test('a zero playing clock before the first range cannot acknowledge a pick',async t=>{
  const {tick,sent,clock}=await fixture(t);
  await clock({action:'pick',track:'12',index:1});
  const ghost=await tick(24,0,true);
  assert.equal(ghost.playing,false);
  await tick(108,0,false);
  sent(11,'current');
  assert.equal((await tick(250,0,false)).receivingTrack,'12');
  assert.equal((await tick(560,125,true)).playing,true);
});
test('retry of the same initial range wins the reload race and keeps decoder time',async t=>{
  const {tick,sent,clock,headers,complete}=await fixture(t);
  await tick(200,121,true);
  sent(11,'stuck?temporary=one');
  await tick(2250,2170,true);
  await clock({action:'pick',track:'12',index:1});
  sent(12,'stuck?temporary=two');
  await tick(3150,0,false);
  sent(13,'next');
  complete({webContentsId:1,id:13,statusCode:206,error:'net::OK'});
  assert.ok((await tick(4650,0,false)).streamTimeout);
  sent(14,'stuck?temporary=three');
  assert.equal((await clock({action:'reload',ifIdle:'12'})).receivingTrack,'12');
  const response={webContentsId:1,id:14,statusCode:206};
  headers(response);
  complete({...response,error:'net::OK'});
  assert.equal((await tick(4900,0,false)).receivingTrack,'12');
  assert.ok((await tick(5300,145,true)).playing);
});
test('a duplicate of an unanswered preload can recover early when a different song is buffering',async t=>{
  const {tick,sent,clock,complete}=await fixture(t);
  await tick(200,121,true);
  sent(11,'stuck?temporary=one');
  await tick(2250,2170,true);
  await clock({action:'pick',track:'12',index:1});
  sent(12,'stuck?temporary=two');
  await tick(3150,0,false);
  sent(13,'next');
  complete({webContentsId:1,id:13,statusCode:206,error:'net::OK'});
  assert.ok((await tick(3350,0,false)).receiving);
  const duplicate=await tick(4650,0,false);
  assert.ok(duplicate.streamTimeout && !duplicate.receiving);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).waiting);
});
test('a late response to the duplicate protects playback, even when the preload is still open',async t=>{
  const {tick,sent,clock,headers,complete}=await fixture(t);
  await tick(200,121,true);
  sent(11,'stuck');
  await tick(2250,2170,true);
  await clock({action:'pick',track:'12',index:1});
  sent(12,'stuck');
  sent(13,'next');
  complete({webContentsId:1,id:13,statusCode:206,error:'net::OK'});
  await tick(4350,0,false);
  headers({webContentsId:1,id:12,statusCode:206});
  assert.ok((await tick(4650,0,false)).receiving);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
});
for(const mode of ['preload','continuation','same resource','other resource'])
test('header protection after a pre-header reset: '+mode,async t=>{
  const {tick,sent,complete,fail,clock}=await fixture(t);
  fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
  sent(11,'current');
  await tick(3800,0,false);
  sent(12,'prefetch');
  complete({webContentsId:1,id:12,statusCode:206,error:'net::OK'});
  assert.ok((await tick(4100,0,false)).streamDelayed);
  if(mode==='preload') sent(13,'prefetch-2');
  await tick(19300,0,false);
  fail({webContentsId:1,id:11,error:'net::ERR_CONNECTION_RESET'});
  if(mode!=='preload') sent(13,mode==='same resource'?'current':'provider-retry',mode==='continuation'?2048:0);
  const retry=await tick(19350,0,false);
  assert.ok(retry.receiving && retry.streamDelayed);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
  const blocked=await tick(25300,0,false);
  if(mode==='same resource' || mode==='other resource') {
    assert.ok(blocked.streamTimeout && blocked.streamDelayed && blocked.receiving);
    assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
    assert.equal((await tick(36000,0,false)).expiredTrack,'12');
    return;
  }
  assert.ok(blocked.streamTimeout && !blocked.receiving);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).waiting);
});
test('a fresh start after reset expires at its own header budget if earlier than the deadline',async t=>{
  const {tick,sent,fail,clock}=await fixture(t);
  fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
  sent(11,'current');
  await tick(4000,0,false);
  fail({webContentsId:1,id:11,error:'net::ERR_CONNECTION_RESET'});
  sent(12,'current');
  assert.equal((await tick(28999,0,false)).receivingTrack,'12');
  const expired=await tick(29000,0,false);
  assert.ok(expired.streamTimeout && !expired.receiving);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).waiting);
});
for(const order of ['RHC','HRC','HCR']){
  test('a parallel 206 keeps the sent range reset until playback: '+order,async t=>{
    const {tick,sent,headers,complete,fail,clock}=await fixture(t);
    fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
    sent(11,'one');
    sent(12,'two');
    await tick(19000,0,false);
    const response={webContentsId:1,id:12,statusCode:206};
    let reset=false;
    for (const event of order) {
      if(event==='R') fail({webContentsId:1,id:11,error:'net::ERR_CONNECTION_RESET'});
      if(event==='H') headers(response);
      if(event==='C') complete({...response,error:'net::OK'});
      if(event==='R') reset=true;
      const partial=await clock();
      assert.equal(partial.receivingTrack,'12');
      assert.equal(!!partial.streamTimeout,reset);
      assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
    }
    const decoding=await tick(19100,0,true);
    assert.equal(decoding.playing,false);
    assert.equal(decoding.streamTimeout,true);
    assert.equal(decoding.receivingTrack,'12');
    assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
    const started=await tick(19900,80,true);
    assert.ok(started.playing && !started.streamTimeout && !started.receivingTrack);
  });
}
test('only an automatic retry of the same selection retains its pre-header reset',async t=>{
  const {tick,sent,headers,fail,clock,wc,sample}=await fixture(t);
  fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
  sent(11,'one');
  await tick(19000,0,false);
  fail({webContentsId:1,id:11,error:'net::ERR_CONNECTION_RESET'});
  assert.ok((await clock({action:'reload',ifIdle:'12'})).waiting);
  wc.emit('dom-ready');
  await tick(21000,0,false);
  await clock({action:'pick',track:'12',index:1,retryAfterReload:true});
  sent(12,'two');
  headers({webContentsId:1,id:12,statusCode:206});
  const next=await tick(26000,0,false);
  assert.ok(next.streamTimeout && next.receivingTrack==='12');
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
  await clock({action:'pick',track:'2',index:0});
  sample.track='2';
  sent(13,'three');
  const changed=await tick(26500,0,false);
  assert.ok(!changed.streamTimeout && changed.receivingTrack==='2');
});
test('a post-header error does not latch and a manual repeat starts clean',async t=>{
  const {tick,sent,headers,complete,fail,clock}=await fixture(t);
  fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
  sent(11,'one');
  headers({webContentsId:1,id:11,statusCode:206});
  fail({webContentsId:1,id:11,error:'net::ERR_CONNECTION_RESET'});
  sent(12,'two');
  complete({webContentsId:1,id:12,statusCode:206,error:'net::OK'});
  assert.ok(!(await tick(500,0,false)).streamTimeout);
  sent(13,'one');
  fail({webContentsId:1,id:13,error:'net::ERR_CONNECTION_RESET'});
  assert.ok((await tick(1000,0,false)).streamTimeout);
  await clock({action:'pick',track:'12',index:1});
  sent(14,'one');
  const repeated=await tick(1100,0,false);
  assert.ok(!repeated.streamTimeout && repeated.receivingTrack==='12');
});
test('a provider retry keeps the original delay clock until the response body starts',async t=>{
  const {tick,sent,headers,fail}=await fixture(t);
  fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
  sent(11,'current');
  await tick(2990,0,false);
  fail({webContentsId:1,id:11,error:'net::ERR_CONNECTION_RESET'});
  sent(12,'retry');
  assert.ok(!(await tick(3999,0,false)).streamDelayed);
  assert.ok((await tick(4000,0,false)).streamDelayed);
  headers({webContentsId:1,id:12,statusCode:206});
  const body=await tick(7999,0,false);
  assert.ok(body.receiving && !body.streamDelayed);
  const slow=await tick(8000,0,false);
  assert.ok(slow.receiving && slow.streamDelayed);
});
test('a retry with headers is protected during the body even after the initial header budget',async t=>{
  const {tick,sent,headers,fail,clock}=await fixture(t);
  fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
  sent(11,'current');
  await tick(19300,0,false);
  fail({webContentsId:1,id:11,error:'net::ERR_CONNECTION_RESET'});
  sent(12,'retry');
  await tick(21000,0,false);
  headers({webContentsId:1,id:12,statusCode:206});
  assert.ok((await tick(26000,0,false)).receiving);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
});
test('delayed headers, 206 body, then completion protect the same row until real playback',async t=>{
  const {tick,clock,headers,complete}=await fixture(t);
  const response={webContentsId:1,id:10,statusCode:206};
  const first=await tick(3850,0,false);
  assert.ok(first.receiving && !first.streamDelayed);
  for(const ms of [4100,5800,19000]){
    const stalled=await tick(ms,0,true);
    assert.ok(stalled.streamDelayed && !stalled.streamTimeout && stalled.receiving);
    assert.equal(stalled.playing,false);
  }
  headers(response);
  assert.ok(!(await tick(20500,0,false)).streamDelayed);
  const partial=await tick(25700,0,false);
  assert.ok(partial.streamDelayed && partial.receiving && !partial.streamTimeout);
  complete(response);
  assert.ok((await tick(27000,0,false)).receiving);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
  const ok=await tick(28300,90,true);
  assert.ok(ok.playing && !ok.streamDelayed && !ok.receiving && !ok.streamTimeout);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
});
test('Electron net::OK on completion preserves decoder time after a parallel reset',async t=>{
  const {tick,clock,range,headers,complete,fail}=await fixture(t);
  const response={webContentsId:1,id:10,statusCode:206};
  headers(response);
  range(11);
  await tick(4400,0,false);
  fail({webContentsId:1,id:11,error:'net::ERR_CONNECTION_RESET'});
  complete({...response,error:'net::OK'});
  const waiting=await tick(4450,0,false);
  assert.ok(waiting.receiving && !waiting.streamTimeout);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
  assert.equal((await tick(8500,0,false)).streamTimeout,true);
});
test('a range opened before the automatic reload wins the race, but cannot prolong a dead selection forever',async t=>{
  const {tick,clock,fail,range,headers}=await fixture(t);
  await tick(4400,0,false);
  fail({webContentsId:1,id:10,error:'net::ERR_CONNECTION_RESET'});
  const terminal=await tick(4750,0,false);
  assert.ok(terminal.streamTimeout && !terminal.receiving);
  range(11);
  for(const action of ['resume','reload']){
    const result=await clock({action,track:'12',ifIdle:'12'});
    assert.ok(result.superseded && result.receivingTrack==='12');
  }
  const open=await tick(19000,0,false);
  assert.ok(open.receiving && open.streamDelayed);
  headers({webContentsId:1,id:11,statusCode:206});
  await tick(35000,0,false);
  range(12);
  const exhausted=await tick(36100,0,false);
  assert.ok(exhausted.streamTimeout && !exhausted.receiving && !exhausted.receivingTrack);
  assert.equal(exhausted.expiredTrack,'12');
  assert.deepEqual(await clock({action:'reload',ifIdle:'12'}),{superseded:true,expired:true});
  assert.equal((await tick(36700,220,true)).playing,true);
});

for (const action of ['pick','resume','transport','second pause']) test('headers during pause retain the same album transfer for manual '+action,async t=>{
  const {tick,sent,clock,fail,headers}=await fixture(t);
  fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
  sent(11,'current');
  await tick(1650,0,false);
  await clock({action:'transport',track:'12',playing:false});
  await tick(20200,0,false);
  headers({webContentsId:1,id:11,statusCode:206});
  if(action==='second pause')await clock({action:'transport',track:'12',playing:false});
  const paused=await tick(36100,0,false);
  assert.ok(!paused.receiving && !paused.expiredTrack);
  const command=action==='second pause'?'pick':action;
  const result=await clock({action:command,track:'12',index:1,...(command==='transport'?{playing:true}:{})});
  assert.ok(result && !result.superseded && !result.failed);
  assert.equal((await tick(37000,0,false)).receivingTrack,'12');
  assert.equal((await clock({action:'reload',ifIdle:'12'})).receivingTrack,'12');
  assert.ok((await tick(37200,200,true)).playing);
});
test('nonmatching bar does not misattribute a delayed range, new selection discards stale signals',async t=>{
  const {sample,tick,clock,headers,fail}=await fixture(t);
  sample.track='2';
  const previous=await tick(8100,0,false);
  assert.equal(previous.receivingTrack,'12');
  assert.ok(!previous.receiving);
  await clock({action:'pick',track:'2',index:0});
  headers({webContentsId:1,id:10,statusCode:206});
  fail({webContentsId:1,id:10,error:'net::ERR_CONNECTION_RESET'});
  const changed=await tick(8600,0,false);
  assert.ok(!changed.streamTimeout && !changed.receivingTrack && !changed.streamDelayed);
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
});
test('2 to 12: 0 → stale 28 playing → paused 28 must not acknowledge the pick or lose timeout',async t=>{
  const {tick}=await fixture(t);
  assert.equal((await tick(63,0,false)).position,0);
  const ghost=await tick(271,28000,true,236000);
  assert.deepEqual([ghost.track,ghost.position,ghost.duration,ghost.playing],['12',0,181000,false]);
  assert.equal((await tick(752,28000,false)).position,0);
  const pending=await tick(5200,28000,false);
  assert.equal(pending.receiving,true);
  assert.equal(pending.position,0);
  const late=await tick(25400,28000,false);
  assert.equal(late.streamTimeout,true);
  assert.equal(late.receiving,false);
  assert.equal((await tick(31000,28000,false)).position,0);
  const started=await tick(31300,270,true);
  assert.ok(started.playing && !started.streamTimeout && started.position===270);
});
test('first sample 3:13 from previous mini player must not start a new row near the end',async t=>{
  const {tick}=await fixture(t);
  const ghost=await tick(170,193000,true,197000);
  assert.equal(ghost.playing,false);
  assert.equal(ghost.position,0);
  assert.equal((await tick(600,150,true)).position,150);
});
test('manual seek can land on the stale position',async t=>{
  const {clock,tick}=await fixture(t);
  await tick(270,28000,true);
  await clock({action:'seek',position:28000});
  assert.equal((await tick(450,28000,false)).position,28000);
});
test('new pick supersedes a stale position',async t=>{
  const {clock,tick,sample}=await fixture(t);
  await tick(270,28000,true);
  await clock({action:'pick',track:'2',index:0});
  sample.track='2';
  const first=await tick(550,210,true,236000);
  assert.ok(first.playing && first.position===210);
});
test('real paused and playing clocks remain available after start',async t=>{
  const {tick}=await fixture(t);
  assert.equal((await tick(1080,1000,true)).position,1000);
  assert.equal((await tick(28200,28000,false)).position,28000);
  assert.equal((await tick(29200,28600,true)).position,28600);
});

test('reset of another request confirms a blocked pair only while both starts are unanswered',async t=>{
  const {tick,sent,clock,fail,headers}=await fixture(t);
  await tick(200,121,true);
  sent(11,'blocked');
  await tick(2250,2170,true);
  await clock({action:'pick',track:'12',index:1});
  sent(12,'blocked');
  await tick(3150,0,false);
  sent(13,'next');
  assert.ok((await tick(4650,0,false)).receiving);
  fail({webContentsId:1,id:13,error:'net::ERR_CONNECTION_RESET'});
  assert.ok(!(await tick(4800,0,false)).receiving);
  headers({webContentsId:1,id:11,statusCode:206});
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
});

for (const [path,offset] of [['other',0],['current',2048]]) {
  test('unrelated preload cannot shorten a live transfer '+path+' '+offset,async t=>{
    const {tick,sent,clock,complete}=await fixture(t);
    await tick(200,121,true);
    sent(11,'current');
    await tick(2250,2170,true);
    await clock({action:'pick',track:'12',index:1});
    sent(12,path,offset);
    await tick(3150,0,false);
    sent(13,'next');
    complete({webContentsId:1,id:13,statusCode:206,error:'net::OK'});
    assert.ok((await tick(4650,0,false)).receiving);
    assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
  });
}
test('a guest pause at zero keeps the live request but does not publish buffering while held',async t=>{
  const {tick,sent,clock,fail,headers,complete}=await fixture(t);
  fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
  sent(11,'current');
  await tick(1650,0,false);
  await clock({action:'transport',track:'12',playing:false});
  assert.equal((await tick(2800,0,false)).receivingTrack,undefined);
  await clock({action:'pick',track:'12',index:1});
  assert.equal((await tick(7400,0,false)).receivingTrack,'12');
  assert.ok((await clock({action:'reload',ifIdle:'12'})).superseded);
  headers({webContentsId:1,id:11,statusCode:206});
  complete({webContentsId:1,id:11,statusCode:206,error:'net::OK'});
  assert.equal((await tick(7700,0,false)).receivingTrack,'12');
  assert.ok((await tick(8000,200,true)).playing);
});
for (const mode of ['cancelled','different','expired']) {
  test('no stale protection after pausing a cold selection: '+mode,async t=>{
    const {tick,sent,clock,fail,sample}=await fixture(t);
    fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
    sent(11,'current');
    await tick(1650,0,false);
    await clock({action:'transport',track:'12',playing:false});
    if (mode==='cancelled') fail({webContentsId:1,id:11,error:'net::ERR_ABORTED'});
    const ms=mode==='expired'?27000:2800;
    await tick(ms,0,false);
    sample.track=mode==='different'?'2':'12';
    await clock({action:'pick',track:sample.track,index:mode==='different'?0:1});
    assert.equal((await tick(ms+200,0,false)).receivingTrack,undefined);
    assert.ok((await clock({action:'reload',ifIdle:sample.track})).waiting);
  });
}
for (const timing of ['before pause','while paused','other row','expired']) {
  test('decoder grace after a completed album range: '+timing,async t=>{
    const {tick,sent,clock,fail,headers,complete,sample}=await fixture(t);
    fail({webContentsId:1,id:10,error:'net::ERR_ABORTED'});
    sent(11,'current');
    await tick(1300,0,false);
    headers({webContentsId:1,id:11,statusCode:206});
    const finish=()=>complete({webContentsId:1,id:11,statusCode:206,error:'net::OK'});
    const pause=()=>clock({action:'transport',track:'12',playing:false});
    if (timing==='before pause') finish();
    await pause();
    await tick(1700,0,false);
    if (timing!=='before pause') finish();
    await pause();
    const ms=timing==='expired'?6000:1790;
    assert.equal((await tick(ms,0,false)).receivingTrack,undefined);
    sample.track=timing==='other row'?'2':'12';
    await clock({action:'pick',track:sample.track,index:sample.track==='12'?1:0});
    const protectedNow=timing==='before pause'||timing==='while paused';
    assert.equal((await tick(ms+1100,0,false)).receivingTrack,protectedNow?'12':undefined);
    if (protectedNow) {
      assert.ok((await clock({action:'resume',ifIdle:'12',track:'12'})).superseded);
      assert.equal((await tick(5701,0,false)).receivingTrack,undefined);
    }
  });
}
