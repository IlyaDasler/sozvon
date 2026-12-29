'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {AlbumTransfers}=require('../album-transfers');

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
