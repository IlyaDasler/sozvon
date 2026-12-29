'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {AlbumTransfers}=require('../album-transfers');

const retryNow={action:'reload',ifIdle:'3',manualRetry:true};
const denied={superseded:true,receivingTrack:'3'};
async function delayedStart(t,offset=0){
  const sample={track:'3',queue:[{id:'3'},{id:'4'}]};
  const f=await require('./yandex-clock-fixture')(t,sample);
  const loads=t.mock.method(f.wc,'loadURL');
  await f.clock({action:'pick',track:'3',index:0});
  f.sent(1,'third',offset);
  return {...f,loads};
}
test('only an explicit, confirmed silent initial range can start a new budget',async t=>{
  const {clock,tick,wc,sent,loads}=await delayedStart(t);
  assert.ok(!(await tick(3999,0,false)).manualRetry);
  assert.deepEqual(await clock(retryNow),denied);
  const stalled=await tick(4001,0,false);
  assert.ok(stalled.streamDelayed && stalled.manualRetry && stalled.receiving);
  assert.deepEqual(await clock({action:'reload',ifIdle:'3'}),denied);
  assert.equal(loads.mock.callCount(),0);
  assert.ok((await clock(retryNow)).waiting);
  assert.equal(loads.mock.callCount(),1);
  assert.deepEqual(await clock(retryNow),denied);
  wc.emit('dom-ready');
  await tick(4010,0,false);
  assert.ok((await clock({action:'pick',track:'3',index:0})).changed);
  await tick(23900,0,false);
  sent(2,'third');
  assert.equal((await tick(36010,0,false)).receivingTrack,'3');
  assert.equal((await tick(40010,0,false)).expiredTrack,'3');
});
test('a late continuation range alone never authorizes early manual reload',async t=>{
  const {clock,tick,loads}=await delayedStart(t,4096);
  const next=await tick(6000,0,false);
  assert.ok(next.streamDelayed && !next.manualRetry);
  assert.deepEqual(await clock(retryNow),denied);
  assert.equal(loads.mock.callCount(),0);
});
test('the early retry delay starts at the actual send, not DNS, and waits for every body and decoder',async t=>{
  const {tick,begin,clock,headers,complete,sent}=await require('./yandex-clock-fixture')(t,{track:'3',queue:[{id:'3'}]});
  await clock({action:'pick',track:'3',index:0});
  const send=begin(1,'third');
  await tick(7000,0,false);
  send();
  const slow=await tick(10999,0,false);
  assert.ok(slow.streamDelayed && !slow.manualRetry);
  assert.ok((await tick(11001,0,false)).manualRetry);
  sent(2,'third',4096);
  const response={webContentsId:1,id:2,statusCode:206};
  headers(response);
  assert.ok(!(await tick(15100,0,false)).manualRetry);
  complete(response);
  assert.ok(!(await tick(19099,0,false)).manualRetry);
  assert.ok((await tick(19101,0,false)).manualRetry);
});
test('a late retry cannot cancel a read that is about to confirm playback',async t=>{
  const {clock,tick,wc,loads}=await delayedStart(t);
  assert.ok((await tick(4500,0,false)).manualRetry);
  let release;
  wc.executeJavaScriptInIsolatedWorld=()=>new Promise(done=>{release=done;});
  const pending=clock();
  assert.deepEqual(await clock(retryNow),denied);
  release({track:'3',position:312,playing:true,queue:[{id:'3'}]});
  assert.equal((await pending).position,312);
  assert.equal(loads.mock.callCount(),0);
});
for(const next of ['headers','parallel','completed','decode','movement','native','challenge','auth','row','pending pick','pause','selection','timeout']){
  test('an early manual reload rechecks '+next+' before touching the page',async t=>{
    const {clock,tick,wc,sent,sample,loads,headers,complete}=await delayedStart(t);
    assert.ok((await tick(4200,0,false)).manualRetry);
    const response={webContentsId:1,id:1,statusCode:206};
    let result,resolve,pick;
    switch(next){
      case 'headers':headers(response);break;
      case 'parallel':sent(2,'third',4096);break;
      case 'completed':complete(response);break;
      case 'decode':sent(2,'third',4096);complete({...response,id:2});break;
      case 'movement':result=await tick(4300,100,true);break;
      case 'native':wc.emit('media-started-playing');break;
      case 'challenge':sample.challenge=true;result=await tick(4300,0,false);break;
      case 'auth':sample.auth=true;result=await tick(4300,0,false);break;
      case 'row':sample.track='4';result=await tick(4300,0,false);break;
      case 'selection':sample.selecting=true;result=await tick(4300,0,false);break;
      case 'pause':await clock({action:'transport',track:'3',playing:false});break;
      case 'pending pick':
        wc.executeJavaScriptInIsolatedWorld=()=>new Promise(done=>{resolve=done;});
        pick=clock({action:'pick',track:'4',index:1});
        break;
      case 'timeout':result=await tick(36001,0,false);break;
    }
    assert.ok(!result?.manualRetry);
    assert.deepEqual(await clock(retryNow),denied);
    assert.equal(loads.mock.callCount(),0);
    if(pick){
      resolve({changed:true});
      assert.equal((await pick).changed,true);
    }
  });
}

function album(){
  const transfers=new AlbumTransfers();
  const player={streamRequests:new Map()};
  let pick;
  function select(track,at){
    player.streamRequests.clear();
    player.requestedTrack=track;
    player.lastRangeResponse=0;
    pick=track ? {track,at} : null;
    transfers.select(track,at,false);
  }
  function start(id,path,at){
    const request={id,url:'https://example.strm.yandex.net/'+path,resourceType:'xhr',method:'GET'};
    const transfer=pick && {track:pick.track,at};
    if (transfer) player.streamRequests.set(id,transfer);
    transfers.sent(request,'bytes=0-',transfer,pick,at);
  }
  function complete(id,at) {
    const transfer=player.streamRequests.get(id);
    transfers.response({id,statusCode:206},transfer,at);
    if (transfer) player.lastRangeResponse=at;
    player.streamRequests.delete(id);
  }
  return {select,start,complete,waiting:at=>transfers.inFlight(player,at)};
}

test('a preload from paused row 2 cannot interrupt a new start of row 3 after playing row 4',()=>{
  const {select,start,complete,waiting}=album();
  select('2',100);
  select(null,500);
  start(1480,'third',1001);
  select('2',1149);
  select(null,1169);
  select('4',2536);
  start(1501,'fourth',2620);
  complete(1501,2670);
  select(null,2854);
  select('3',4180);
  start(1545,'third',4183);
  start(1558,'neighbour',5174);
  complete(1558,5213);
  assert.equal(waiting(6652),true,'still waiting for the first range after 2469 ms');
  assert.equal(waiting(12000),true,'unrelated decoder grace expired');
  complete(1545,12500);
  assert.equal(waiting(13000),true,'allow decoding of the actual selection');
  assert.equal(waiting(17000),false);
});

test('an immediately preceding preload still detects a blocked duplicate',()=>{
  const {select,start,complete,waiting}=album();
  select('4',500);
  select(null,850);
  start(1,'third',1001);
  select('3',4180);
  start(2,'third',4183);
  start(3,'neighbour',5174);
  complete(3,5213);
  assert.equal(waiting(6652),false);
});

test('uIO5jE: the first range budget cannot cut off two new starts around a reset',async t=>{
  const sample={track:'2',queue:[{id:'1'},{id:'2'},{id:'3'},{id:'4'}]};
  const {tick,begin,sent,clock,complete,fail}=await require('./yandex-clock-fixture')(t,sample);
  const reset=id=>fail({id,webContentsId:1,error:'net::ERR_CONNECTION_RESET'});
  // Milliseconds relative to the click. The group numbers identify
  // distinct requests, not which recording the provider is loading.
  await tick(-1520,0,false);
  sent(1453,'group4');
  await tick(0,0,false);
  await clock({action:'pick',track:'4',index:3});
  sample.track='4';
  await tick(98,0,false);
  const send=begin(1473,'group5');
  await tick(99,0,false);
  send();
  await tick(1017,0,false);
  sent(1485,'group2');
  await tick(1036,0,false);
  complete({webContentsId:1,id:1485,statusCode:206,error:'net::OK'});
  await tick(17812,0,false);
  reset(1453);
  await tick(17813,0,false);
  sent(1500,'group6');
  await tick(19363,0,false);
  reset(1473);
  await tick(19364,0,false);
  sent(1504,'group7');
  const guarded=()=>clock({action:'reload',ifIdle:'4'});
  const observed=await tick(25391,0,false);
  assert.equal(observed.receivingTrack,'4');
  assert.equal(observed.streamTimeout,true);
  assert.ok((await guarded()).superseded);
  assert.equal((await tick(35999,0,false)).receivingTrack,'4');
  assert.equal((await tick(36000,0,false)).expiredTrack,'4');
  assert.deepEqual(await guarded(),{superseded:true,expired:true});
});

for (const reload of [true,false]) test('delayed send of a preload across '+
  (reload?'document reload':'a same-document pick'),async t=>{
  const sample={track:'4',queue:[{id:'4'},{id:'3'}]};
  const {tick,begin,sent,clock,wc,complete}=await require('./yandex-clock-fixture')(t,sample);
  await tick(100,0,false);
  const sendPreload=begin(11,'third');
  if (reload) {
    await clock({action:'reload'});
    wc.emit('did-start-navigation',{}, {isMainFrame:true,isSameDocument:false});
    wc.emit('dom-ready');
  }
  await tick(200,0,false);
  sendPreload();
  await tick(2250,0,false);
  assert.ok((await clock({action:'pick',track:'3',index:1})).changed);
  sample.track='3';
  sent(12,'third');
  await tick(3150,0,false);
  sent(13,'neighbour');
  complete({webContentsId:1,id:13,statusCode:206,error:'net::OK'});
  const observed=await tick(4650,0,false);
  const result=await clock({action:'reload',ifIdle:'3'});
  if (reload) {
    assert.equal(result.superseded,true,'old headers must not justify reloading a 2400 ms old selection');
    assert.equal(observed.receivingTrack,'3');
  } else {
    assert.equal(observed.streamTimeout,true);
    assert.equal(result.waiting,true);
  }
});

for(const path of ['third','neighbour'])test('duplicate during a parallel 206 body and decode: '+path,async t=>{
  const sample={track:'4',queue:[{id:'4'},{id:'3'}]};
  const {tick,sent,clock,headers,complete}=await require('./yandex-clock-fixture')(t,sample);
  await tick(200,121,true);
  sent(11,'third?token=a');
  await tick(2250,2170,true);
  await clock({action:'pick',track:'3',index:1});
  sample.track='3';
  sent(12,'third?token=b');
  await tick(3150,0,false);
  sent(13,path+'?token=c',2048);
  const response={webContentsId:1,id:13,statusCode:206};
  headers(response);
  assert.equal((await tick(4650,0,false)).receivingTrack,'3');
  complete({...response,error:'net::OK'});
  const observed=await tick(4651,0,false);
  if(path==='third') {
    assert.equal(observed.receivingTrack,'3','one millisecond after completing the selected body');
    assert.equal((await tick(8649,0,false)).receivingTrack,'3');
    assert.equal((await clock({action:'reload',ifIdle:'3'})).superseded,true);
    sent(14,'background',4096);
    complete({...response,id:14,error:'net::OK'});
    assert.equal((await tick(8650,0,false)).streamTimeout,true);
  } else assert.equal(observed.streamTimeout,true);
  assert.equal((await clock({action:'reload',ifIdle:'3'})).waiting,true);
});
