'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {EventEmitter}=require('node:events');
const vm=require('node:vm');
const {createMusicPage}=require('../music-window');
const url='https://music.yandex.ru/album/42';
function makeDeck(t,onCommand,initial={},options={}){
  const elements=[];
  const el=(_,props,...children)=>({
    ...props,children,dataset:{},classList:{toggle(name,on){this[name]=on;}},isConnected:true,
    get firstChild(){return this.children[0];},
    replaceChildren(...items){this.children=items[0]?.fragment || items;},
    contains:()=>false,querySelector:()=>null,setAttribute(){},append(){},before(){},close(){},remove(){}
  });
  let now=10000;
  t.mock.method(Date,'now',()=>now);
  const context={
    state:{me:{id:1}},Api:{base:'local'},window:{MusicLinks:require('../renderer/music-links'),OwlDeck:{savedLevel:()=>10},desktop:{positionMusicPage(){}}},
    el:(...args)=>{const node=el(...args);elements.push(node);return node;},
    smallButton:(_,className,onclick)=>{const node=el('button',{className,onclick});elements.push(node);return node;},
    paintRange(){},requestAnimationFrame(){},cancelAnimationFrame(){},
    document:{createElementNS:()=>el(),createDocumentFragment(){return {fragment:[],append(i){this.fragment.push(i);}};}}};
  for (const [key,value] of Object.entries(context)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    globalThis[key]=value;
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key];});
  }
  const path=require.resolve('../renderer/studio/stream-view');
  delete require.cache[path];
  require('../renderer/studio/stream-view');
  t.after(()=>{delete require.cache[path];});
  const commands=[];
  const settings={url,catalogue:true,...options,
    control:async(action,opts)=>{commands.push([action,opts.track,opts.silentStart]);return onCommand?.(action,opts) ?? {changed:true};}};
  const deck=window.OwlSurface.mount(el(),randomUUID(),settings);
  const base={queue:[{id:'4'},{id:'3'}],track:'4',playing:false,position:0,duration:190000,...initial};
  const delayed={...base,track:'3',position:0,playing:false,streamTimeout:true,buffering:true,receiving:false,canResume:true};
  deck.update(base);deck.selectTrack('3',base.queue.findIndex(row=>row.id==='3'));
  return {commands,deck,settings,element:name=>elements.findLast(node=>node.className===name),
    tick(ms,override={}){now=10000+ms;deck.update({...delayed,...override});}};
}
for (const [service,page] of [['ya',url],['vk','https://vk.ru/music/playlist/12_23'],['zv','https://zvuk.com/artist/123']]) {
  test(service+' managed profile login keeps the deck visible and only reopens the provider on request',async t=>{
    const {deck,element,settings}=makeDeck(t,()=>({challenge:true}),{},{url:page,browserAudio:service!=='zv'});
    // The personal player learns its audio mode when the page finishes opening.
    settings.browserAudio=true;
    const logins=[];
    window.desktop.connectMusicService=async code=>{logins.push(code);return true;};
    await new Promise(resolve=>setImmediate(resolve));
    const check=element('owl-profile-login');
    assert.equal(check.hidden,false);
    for (const reason of ['challenge','auth']) {
      deck.update({[reason]:true,waiting:true});
      assert.equal(element('owl-deck').classList.hidden,false);
      assert.equal(element('owl-screen').classList.hidden,true);
      assert.equal(element('owl-verify').hidden,true);
      assert.equal(element('owl-retry').hidden,true);
      assert.match(element('owl-feedback').textContent,/закроет плеер/);
    }
    assert.deepEqual(logins,[]);
    await Promise.all([check.onclick(),check.onclick()]);
    assert.deepEqual(logins,[service]);
    deck.update({playing:true,track:'3',queue:[{id:'3'}]});
    assert.equal(check.hidden,true);
    await check.onclick();
    assert.deepEqual(logins,[service]);
  });
}
test('built-in catalogue still presents its visible verification page',t=>{
  const {deck,element}=makeDeck(t);
  deck.update({challenge:true,waiting:true});
  assert.equal(element('owl-deck').classList.hidden,true);
  assert.equal(element('owl-screen').classList.hidden,false);
  assert.equal(element('owl-verify').hidden,false);
  assert.equal(element('owl-profile-login').hidden,true);
});
test('a relay listener never opens a provider or requests their own login for a host challenge',async t=>{
  const {deck,element}=makeDeck(t,null,{},{viewer:true,relay:true});
  window.desktop.connectMusicService=async()=>{assert.fail('provider cannot be opened by a listener');};
  deck.update({challenge:true,waiting:true});
  assert.equal(element('owl-deck').classList.hidden,false);
  assert.equal(element('owl-screen').classList.hidden,true);
  assert.equal(element('owl-profile-login').hidden,true);
  assert.match(element('owl-feedback').textContent,/у ведущего/);
  await element('owl-profile-login').onclick();
});
for (const [name,signal] of Object.entries({
  'missing network sample': {buffering:false,streamTimeout:false},
  'browser buffering': {buffering:true,streamTimeout:true},
  'receiving without current row': {track:'4',buffering:false,receiving:true,streamTimeout:false},
  'delayed response for requested row': {receivingTrack:'3',streamDelayed:true,streamTimeout:true}
})) {
  test('managed Yandex does not restart on '+name+' and leaves manual retry available',async t=>{
    const {tick,commands,element,deck}=makeDeck(t,null,{},{browserAudio:true});
    for (const ms of [1100,2700,4600,5800]) tick(ms,signal);
    assert.deepEqual(commands.map(x=>x[0]),['pick']);
    assert.equal(deck.bufferingTrack,'3');
    const retry=element('owl-retry');
    assert.equal(retry.hidden,false);
    await retry.onclick();
    assert.deepEqual(commands.map(x=>x[0]),['pick','reload']);
    tick(6100,{returned:true,streamTimeout:false,buffering:false,track:'4'});
    assert.deepEqual(commands.map(x=>x.slice(0,2)),[['pick','3'],['reload',undefined],['pick','3']]);
  });
}
test('managed Yandex keeps the source alive through late starts, including a stale provider bar',t=>{
  const {tick,commands,element}=makeDeck(t,null,{},{browserAudio:true});
  const incoming={track:'4',playing:true,receiving:true,buffering:false,streamTimeout:false};
  tick(200,{...incoming,position:130});
  tick(1600,{...incoming,position:1520});
  tick(5100,{buffering:true,streamTimeout:false,receiving:true});
  tick(8500,{buffering:false,streamTimeout:false,playing:true,position:900});
  assert.deepEqual(commands.map(x=>x[0]),['pick']);
  assert.equal(element('owl-retry').hidden,true);
  assert.equal(element('owl-feedback').textContent,'');
});
test('managed Yandex permits a guarded recovery on confirmed failure after the browser goes idle',t=>{
  const {tick,commands}=makeDeck(t,null,{},{browserAudio:true});
  tick(2200,{buffering:true,streamTimeout:true});
  assert.equal(commands.length,1);
  tick(4100,{buffering:false,streamTimeout:true,canResume:false});
  assert.deepEqual(commands.map(x=>x[0]),['pick','reload']);
});
test('pause and a new pick supersede a slow managed Yandex request',async t=>{
  const {tick,commands,deck,element}=makeDeck(t,null,{},{browserAudio:true});
  tick(4800,{receiving:true});
  assert.equal(element('owl-toggle').disabled,false);
  await element('owl-toggle').onclick();
  tick(6200,{receiving:true});
  assert.equal(element('owl-retry').hidden,true);
  deck.selectTrack('4',0);
  assert.deepEqual(commands.map(x=>x.slice(0,2)),[['pick','3'],['transport','3'],['pick','4']]);
});
test('a different advancing album row after idle startup gets one conditional correction',t=>{
  const calls=[];
  const {tick}=makeDeck(t,(action,opts)=>calls.push([action,opts.track,opts.index,opts.ifCurrent]));
  const other={track:'4',playing:true,receivingTrack:'3',buffering:false,streamTimeout:false};
  tick(500,{...other,position:400});
  tick(1450,{...other,position:400});
  assert.equal(calls.length,1);
  tick(1700,{...other,position:1500});
  tick(3400,{...other,position:3200});
  assert.deepEqual(calls,[['pick','3',1,undefined],['pick','3',1,'4']]);
});
test('a delayed label or a pause cannot trigger an extra album selection',t=>{
  const {tick,commands,deck}=makeDeck(t);
  const other={track:'4',playing:true,receivingTrack:'3',buffering:false,streamTimeout:false};
  tick(500,{...other,position:400});
  tick(650,{...other,selecting:true,position:500});
  tick(1700,{...other,position:1500});
  deck.cancelStart();
  tick(3200,{...other,position:3100});
  assert.equal(commands.length,1);
});
test('slow open range keeps the new selection through missing and stale labels, exposes manual retry',t=>{
  const {commands,tick,element}=makeDeck(t);
  const active={receivingTrack:'3',streamDelayed:true,buffering:false,streamTimeout:false};
  tick(4100,{...active,receiving:true});
  assert.match(element('owl-feedback').textContent,/дольше обычного/);
  assert.equal(element('owl-retry').hidden,false);
  tick(6000,{...active,track:'4'});
  tick(10300,{...active,track:undefined,waiting:true});
  tick(19000,{...active,receiving:true,streamTimeout:true});
  tick(25000,{...active,receiving:true});
  tick(26100,{playing:true,position:290});
  assert.deepEqual(commands.map(x=>x[0]),['pick']);
  assert.equal(element('owl-feedback').textContent,'');
  assert.equal(element('owl-retry').hidden,true);
});
test('a stale paused fourth row after cold reload cannot replace row three on timeout or manual Retry',async t=>{
  const queue=['1','2','3','4','5'].map(id=>({id,title:'Row '+id}));
  const calls=[];
  const {tick,element}=makeDeck(t,(action,opts)=>{calls.push([action,opts.track,opts.index]);},
    {queue,track:'4',playing:true,position:1500});
  const selected=ms=>{
    const card=element('owl-deck');
    assert.equal(card.dataset.current,'3','selected track at '+ms+' ms');
    assert.equal(card.dataset.index,'2');
    assert.equal(element('owl-record').children[1].firstChild.textContent,'Row 3');
  };
  tick(20,{receiving:true,receivingTrack:'3',streamTimeout:false});
  tick(2446,{canResume:false});
  tick(2511,{waiting:true,loading:true,queue:[],track:undefined});
  const restored={returned:true,streamTimeout:false,buffering:false,track:undefined};
  tick(4912,restored);
  const loading={receivingTrack:'3',receiving:true,streamTimeout:false,canResume:false};
  tick(5158,loading);
  tick(9494,{...loading,streamDelayed:true});
  selected(9494);
  const stale={track:'4',playing:false,position:0,buffering:false,receiving:false,canResume:false};
  tick(10344,{...stale,streamDelayed:true,receivingTrack:'3',streamTimeout:false});
  selected(10344);
  tick(16292,{...stale,streamDelayed:true,receivingTrack:'3',streamTimeout:true});
  selected(16292);
  for (const ms of [30328,37048]) {
    tick(ms,{...stale,streamTimeout:true});
    await Promise.resolve();
    selected(ms);
  }
  assert.deepEqual(calls,[['pick','3',2],['reload',undefined,undefined],['pick','3',2],['pick','3',2]]);
  const retry=element('owl-retry');
  assert.equal(retry.hidden,false);
  assert.ok(!retry.disabled);
  await retry.onclick();
  if(calls.at(-1)[0]==='reload')tick(39600,{...restored,track:'4'});
  const retried=calls.slice(4).filter(([action])=>action!=='reload');
  assert.equal(retried.length,1);
  assert.ok(['pick','resume'].includes(retried[0][0]));
  assert.equal(retried[0][1],'3');
  if(retried[0][0]==='pick')assert.equal(retried[0][2],2);
  tick(40200,{playing:true,position:120,streamTimeout:false,buffering:false,canResume:false});
  selected(40200);
  assert.equal(retry.hidden,true);
});
test('a stable idle rollback after reload can be corrected once, before a transport failure',t=>{
  const calls=[];
  const {tick}=makeDeck(t,(action,opts)=>calls.push([action,opts.track,opts.ifCurrent,opts.ifPaused]));
  tick(2450,{canResume:false});
  tick(4912,{returned:true,streamTimeout:false,buffering:false,track:undefined});
  tick(5140,{receivingTrack:'3',receiving:true,streamTimeout:false});
  const old={track:'4',streamDelayed:true,receivingTrack:'3',streamTimeout:false,buffering:false};
  tick(10344,old);
  tick(10900,old);
  assert.equal(calls.length,3);
  tick(11200,old);
  tick(13000,old);
  tick(24500,{...old,streamTimeout:true});
  tick(30328,{track:'4',streamTimeout:true,buffering:false});
  assert.deepEqual(calls.slice(3),[['pick','3','4',true]]);
});
for(const end of ['expired','pause','switch','started','changed','moving','cancel','late'])test('album reset while the service retries, '+end,async t=>{
  const calls=[];
  const {tick,deck,element}=makeDeck(t,(action,opts)=>calls.push([action,opts.track,opts.index,opts.ifCurrent,opts.ifPaused,opts.ifIdle]));
  tick(2450,{canResume:false});
  tick(4912,{returned:true,streamTimeout:false,buffering:false,track:undefined});
  tick(5140,{receivingTrack:'3',receiving:true,streamTimeout:false});
  // The range reset, then the service opened a retry and rolled back to row 4.
  const old={track:'4',streamDelayed:true,receivingTrack:'3',streamTimeout:true,buffering:false};
  tick(25150,old);
  tick(26500,old);
  assert.equal(calls.length,3,'do not disturb a live retry');
  if(end==='pause')deck.cancelStart();
  if(end==='switch')deck.selectTrack('4',0);
  const expired={track:'4',streamTimeout:true,buffering:false,canResume:false};
  if(end==='switch')Object.assign(expired,{playing:true,position:150,streamTimeout:false});
  if(end==='started')Object.assign(expired,{track:'3',playing:true,position:130,streamTimeout:false});
  if(end==='changed')expired.queue=[{id:'3'},{id:'4'}];
  if(end==='moving')Object.assign(expired,{playing:true,position:170});
  tick(30328,expired);
  if(end==='cancel')deck.cancelStart();
  if(end==='late')Object.assign(expired,{track:'3',playing:true,position:150,streamTimeout:false});
  tick(31028,expired);
  await Promise.resolve();
  assert.deepEqual(calls.slice(3),end==='expired'?[['pick','3',1,'4',true,'3']]:
    end==='switch'?[['pick','4',0,undefined,undefined,undefined]]:[]);
  if(end==='expired')assert.equal(element('owl-deck').dataset.current,'3');
});
for(const pause of [false,true]) test('a late album start after timeout respects a room pause: '+pause,async t=>{
  const calls=[];
  const {tick,deck,element}=makeDeck(t,(action,opts)=>calls.push([action,opts.track,opts.playing]));
  tick(2450,{canResume:false});
  tick(4912,{returned:true,streamTimeout:false,buffering:false,track:undefined});
  tick(5140,{receivingTrack:'3',receiving:true,streamTimeout:false});
  tick(10344,{track:'4',streamDelayed:true,receivingTrack:'3',streamTimeout:false,buffering:false});
  tick(30328,{track:'4',streamTimeout:true,buffering:false,canResume:false});
  await Promise.resolve();
  assert.equal(element('owl-retry').hidden,false);
  if(pause)deck.cancelStart();
  const late={track:'3',playing:true,position:150,streamTimeout:false,buffering:false,canResume:false};
  tick(31000,late);
  tick(31500,{...late,position:650});
  assert.deepEqual(calls.slice(3),[['pick','3',undefined],...(pause?[['transport','3',false]]:[])]);
  assert.equal(element('owl-toggle').dataset.icon,pause?'play':'pause');
});
test('switching rows cancels a stale idle correction during album recovery',t=>{
  const calls=[];
  const {tick,deck}=makeDeck(t,(action,opts)=>calls.push([action,opts.track]));
  tick(2450,{canResume:false});
  tick(4912,{returned:true,streamTimeout:false,buffering:false,track:undefined});
  tick(5140,{receivingTrack:'3',receiving:true,streamTimeout:false});
  const old={track:'4',streamDelayed:true,receivingTrack:'3',streamTimeout:false,buffering:false};
  tick(10344,old);
  deck.selectTrack('4',0);
  tick(11344,old);
  tick(12344,{track:'4',playing:true,position:400,streamTimeout:false,buffering:false});
  assert.deepEqual(calls.slice(3),[['pick','4']]);
});
for(const intent of ['automatic','same row','guest switch','switch back','resume','retry']){
  test('only an uninterrupted automatic album reload inherits the original deadline: '+intent,async t=>{
    const calls=[];
    const {tick,deck,element}=makeDeck(t,(action,opts)=>{calls.push([action,opts.track,opts.retryAfterReload]);});
    tick(25050,{canResume:false});
    deck.update({waiting:true,loading:true});
    if(intent==='guest switch' || intent==='switch back')deck.selectTrack('4',0);
    if(intent==='same row' || intent==='switch back')element('owl-tracks').children[1].firstChild.onclick();
    if(intent==='resume'){
      deck.cancelStart();
      deck.resumeRecovery();
    }
    if(intent==='retry'){
      deck.update({waiting:true,failed:true});
      await element('owl-retry').onclick();
    }
    deck.update({returned:true,queue:[{id:'4'},{id:'3'}],position:0,playing:false});
    assert.deepEqual(calls.filter(([action])=>action==='pick'),[
      ['pick','3',undefined],
      ['pick',intent==='guest switch'?'4':'3',intent==='automatic'?true:undefined],
    ]);
  });
}
test('a late guarded reload rejection cannot discard a room pause or admit a late start',async t=>{
  const deferred=Promise.withResolvers();
  const calls=[];
  const {tick,deck,element}=makeDeck(t,(action,opts)=>{
    calls.push([action,opts.track,opts.playing]);
    if(action==='reload')return deferred.promise;
  });
  tick(25050,{canResume:false});
  deck.cancelStart();
  deferred.resolve({superseded:true,receivingTrack:'3'});
  await new Promise(resolve=>setImmediate(resolve));
  const late={playing:true,position:250,streamTimeout:false,buffering:false,track:'3'};
  tick(26200,late);
  tick(26500,{...late,position:550});
  assert.deepEqual(calls.slice(2),[['transport','3',false]]);
  assert.equal(element('owl-toggle').dataset.icon,'play');
  assert.equal(element('owl-toggle').disabled,false);
  tick(27000,{streamTimeout:false,buffering:false,track:'3'});
  element('owl-toggle').onclick();
  assert.deepEqual(calls.at(-1),['pick','3',undefined]);
});
for(const next of ['same row','other row','retry'])test('an expired album command preserves the choice for '+next,async t=>{
  const calls=[];
  const {tick,element}=makeDeck(t,(action,opts)=>{
    calls.push([action,opts.track,opts.retryAfterReload]);
    if(opts.retryAfterReload)return {superseded:true,expired:true};
  });
  tick(25050,{canResume:false});
  tick(36100,{waiting:true,loading:true,queue:[],track:undefined});
  const old={streamTimeout:false,buffering:false,track:'4'};
  tick(37700,{...old,returned:true});
  await new Promise(resolve=>setImmediate(resolve));
  tick(38000,old);
  tick(42000,old);
  assert.deepEqual(calls,[['pick','3',undefined],['reload',undefined,undefined],['pick','3',true]]);
  assert.equal(element('owl-deck').dataset.current,'3');
  assert.equal(element('owl-retry').hidden,false);
  assert.equal(element('owl-toggle').disabled,false);
  if(next==='retry'){
    await element('owl-retry').onclick();
    assert.equal(calls.at(-1)[0],'reload');
    tick(43800,{...old,returned:true});
  }else element('owl-tracks').children[next==='same row'?1:0].firstChild.onclick();
  assert.deepEqual(calls.at(-1),['pick',next==='other row'?'4':'3',undefined]);
});
for(const prior of ['playing','failed','failed retry','loading'])test('new Yandex row gets one reload after '+prior+' row 3',async t=>{
  const queue=['1','2','3','4'].map(id=>({id}));
  const calls=[];
  const {tick,element,deck}=makeDeck(t,(action,opts)=>{calls.push([action,opts.track,opts.retryAfterReload]);},{queue});
  const ready={buffering:false,streamTimeout:false};
  if(prior==='playing')tick(37000,{...ready,playing:true,position:2900});
  else {
    tick(25000,{canResume:false});
    tick(26000,{loading:true,waiting:true,queue:[],track:undefined});
    if(prior==='loading')deck.selectTrack('1',0);
    tick(27000,{...ready,returned:true,track:'4'});
    if(prior!=='loading'){
      tick(28000,{streamTimeout:false,receiving:true,receivingTrack:'3'});
      tick(37000,{expiredTrack:'3',canResume:false});
      if(prior==='failed retry'){
        await element('owl-retry').onclick();
        tick(39000,{...ready,returned:true,track:'4'});
        tick(40000,{streamTimeout:false,receiving:true,receivingTrack:'3'});
        tick(76000,{expiredTrack:'3',canResume:false});
      }
      assert.equal(element('owl-retry').hidden,false);
    }
  }
  const start=prior==='loading'?27000:prior==='failed retry'?76000:37000;
  if(prior!=='loading')element('owl-tracks').children[0].firstChild.onclick();
  assert.deepEqual(calls.at(-1),['pick','1',undefined]);
  const count=calls.length;
  const row={track:'1',canResume:false};
  tick(start+450,{...row,streamTimeout:false,receiving:true,receivingTrack:'1'});
  tick(start+25411,row);
  assert.deepEqual(calls.slice(count).map(c=>c[0]),['reload']);
  tick(start+27300,{...ready,returned:true,track:'4'});
  tick(start+27800,{...row,streamTimeout:false,receiving:true,receivingTrack:'1'});
  tick(start+35400,row);
  tick(start+36100,{...row,expiredTrack:'1'});
  assert.deepEqual(calls.slice(count),[['reload',undefined,undefined],['pick','1',true]]);
  assert.equal(element('owl-deck').dataset.current,'1');
  assert.equal(element('owl-retry').hidden,false);
});
test('a late expired reply cannot replace a fresh click on another row',async t=>{
  const delayed=Promise.withResolvers();
  const {tick,element,commands}=makeDeck(t,(action,opts)=>opts.retryAfterReload ? delayed.promise : undefined);
  tick(25050,{canResume:false});
  tick(37700,{returned:true,streamTimeout:false,buffering:false,track:'4'});
  element('owl-tracks').children[0].firstChild.onclick();
  delayed.resolve({superseded:true,expired:true});
  await new Promise(resolve=>setImmediate(resolve));
  tick(38100,{playing:true,track:'4',position:270,buffering:false,streamTimeout:false});
  assert.equal(element('owl-deck').dataset.current,'4');
  assert.equal(element('owl-retry').hidden,true);
  assert.deepEqual(commands.at(-1).slice(0,2),['pick','4']);
});
test('automatic reload refused by a fresh range restores the pending selection',async t=>{
  const {commands,tick}=makeDeck(t,(action,opts)=>{
    if(action==='reload')return {superseded:true,receivingTrack:opts.ifIdle};
  });
  tick(4100,{canResume:false});
  await new Promise(resolve=>setImmediate(resolve));
  tick(6300,{returned:true,receiving:true,receivingTrack:'3'});
  tick(7500,{playing:true,position:90});
  assert.deepEqual(commands.map(x=>x[0]),['pick','reload']);
});
test('a cold album reload retains the queue and resolves a guest change only against fresh rows',t=>{
  const calls=[];
  const {tick,deck,element}=makeDeck(t,(action,opts)=>calls.push([action,opts.track,opts.index]));
  const rows=element('owl-tracks');
  const original=rows.firstChild;
  tick(36000,{canResume:false});
  deck.update({waiting:true,loading:true,queue:[]});
  assert.equal(rows.firstChild,original);
  assert.equal(element('owl-deck').dataset.current,'3');
  assert.equal(element('owl-previous').disabled,false);
  deck.selectTrack('4',0);
  deck.update({waiting:true,restoring:true});
  assert.equal(element('owl-deck').dataset.current,'4');
  assert.equal(rows.inert,false);
  deck.update({returned:true,queue:[{id:'3'}],track:'3',position:0,playing:false});
  assert.equal(rows.children.length,2);
  assert.equal(calls.length,2);
  deck.update({track:'3',queue:[{id:'3'},{id:'4'}],position:0,playing:false});
  assert.deepEqual(calls,[['pick','3',1],['reload',undefined,undefined],['pick','4',1]]);
});
test('local clicks during cold recovery replace the intent without sending to a loading page',t=>{
  const {tick,deck,commands,element}=makeDeck(t);
  tick(36000,{canResume:false});
  deck.update({waiting:true,loading:true});
  const rows=element('owl-tracks');
  assert.equal(rows.children.length,2);
  rows.firstChild.firstChild.onclick();
  rows.children[1].firstChild.onclick();
  rows.firstChild.firstChild.onclick();
  assert.equal(commands.length,2);
  deck.update({returned:true,queue:[{id:'3'},{id:'4'}],playing:false,position:0});
  assert.deepEqual(commands.map(x=>x.slice(0,2)),[['pick','3'],['reload',undefined],['pick','4']]);
});
for(const pause of ['during reload','on return','none'])test('rapid 3 → 2 → 1 → 3 during album reload, pause: '+pause,async t=>{
  const queue=['1','2','3','4'].map(id=>({id}));
  const calls=[];
  const {tick,deck,element}=makeDeck(t,(action,opts)=>{calls.push([action,opts.track,opts.playing,opts.retryAfterReload]);},{queue});
  const loading={loading:true,waiting:true,queue:[],track:undefined};
  const idle={streamTimeout:false,buffering:false};
  tick(25000,{canResume:false});
  tick(26000,loading);
  for(const index of [1,0,2])element('owl-tracks').children[index].firstChild.onclick();
  tick(26400,loading);
  const button=element('owl-toggle');
  assert.equal(button.dataset.icon,'pause');
  assert.equal(element('owl-deck').dataset.current,'3');
  if(pause==='during reload')await button.onclick();
  tick(27000,{...idle,returned:true,track:'4'});
  const expected=[['pick','3',undefined,undefined],['reload',undefined,undefined,undefined]];
  if(pause!=='during reload')expected.push(['pick','3',undefined,undefined]);
  if(pause==='on return'){
    assert.equal(button.dataset.icon,'pause');
    assert.equal(button.disabled,false);
    await button.onclick();
    expected.push(['transport','3',false,undefined]);
  }
  tick(28000,idle);
  if(pause==='none')tick(28900,{...idle,playing:true,position:300});
  else tick(38000,{canResume:false});
  assert.deepEqual(calls,expected);
  assert.equal(button.dataset.icon,pause==='none'?'pause':'play');
  assert.equal(deck.bufferingTrack,undefined);
});
test('a room pause during cold reload cancels replay, retaining the selected row for manual play',t=>{
  const {tick,deck,commands,element}=makeDeck(t);
  tick(36000,{canResume:false});
  deck.update({waiting:true,loading:true});
  deck.cancelStart();
  const restored={returned:true,queue:[{id:'4'},{id:'3'}],track:'4',playing:false,position:0};
  deck.update(restored);
  assert.equal(commands.length,2);
  assert.equal(element('owl-deck').dataset.current,'3');
  assert.equal(element('owl-toggle').disabled,false);
  deck.update({...restored,playing:true});
  deck.update({...restored,playing:true});
  assert.equal(commands.length,3);
  assert.deepEqual(commands.at(-1).slice(0,2),['transport','4']);
  element('owl-toggle').onclick();
  assert.deepEqual(commands.at(-1).slice(0,2),['pick','3']);
});
test('an unavailable target is never replaced with the first row or replayed after expiry',t=>{
  const {tick,deck,commands,element}=makeDeck(t);
  tick(36000,{canResume:false});
  const missing={track:'4',queue:[{id:'4'}],canResume:false,streamTimeout:false,buffering:false};
  tick(37000,{...missing,returned:true});
  tick(56500,missing);
  assert.equal(commands.length,2);
  assert.equal(element('owl-deck').dataset.current,'3');
  assert.equal(element('owl-retry').hidden,false);
  deck.update({track:'4',queue:[{id:'4'},{id:'3'}],position:0,playing:false});
  assert.equal(commands.length,2);
  element('owl-tracks').firstChild.firstChild.onclick();
  assert.deepEqual(commands.at(-1).slice(0,2),['pick','4']);
});
test('a late guarded reload rejection preserves a newer pick, but never restarts after pause',async t=>{
  let deferred=Promise.withResolvers();
  const {tick,deck,commands,element}=makeDeck(t,(action)=>action==='reload'?deferred.promise:undefined);
  tick(36000,{canResume:false});
  deck.selectTrack('4',0);
  deferred.resolve({superseded:true,receivingTrack:'3'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(commands.map(x=>x.slice(0,2)),[['pick','3'],['reload',undefined],['pick','4']]);
  deferred=Promise.withResolvers();
  tick(41000,{track:'4',canResume:false});
  deck.selectTrack('3',1);
  element('owl-toggle').onclick();
  deferred.resolve({superseded:true,receivingTrack:'4'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(commands.map(x=>x[0]),['pick','reload','pick','reload']);
});
test('a failed navigation keeps the explicit row for retry and never guesses a replacement',async t=>{
  const {tick,deck,commands,element}=makeDeck(t);
  tick(36000,{canResume:false});
  deck.selectTrack('4',0);
  deck.update({waiting:true,failed:true});
  assert.equal(element('owl-deck').dataset.current,'4');
  assert.equal(element('owl-retry').hidden,false);
  await element('owl-retry').onclick();
  deck.update({waiting:true,loading:true});
  deck.update({returned:true,queue:[{id:'3'}],track:'3',playing:false,position:0});
  assert.deepEqual(commands.map(x=>x[0]),['pick','reload','reload']);
  deck.update({queue:[{id:'3'},{id:'4'}],track:'3',playing:false,position:0});
  assert.deepEqual(commands.at(-1).slice(0,2),['pick','4']);
});
for(const outcome of ['manual','late','pause','ipc race'])test('album budget exhausted before the first reload: '+outcome,async t=>{
  const race=outcome==='ipc race';
  const {tick,deck,commands,element}=makeDeck(t,(action,opts)=>{
    if(action==='reload' && opts.ifIdle)return {superseded:true,expired:true};
  });
  tick(24500,{streamTimeout:false,receiving:true,receivingTrack:'3'});
  tick(35800,{streamTimeout:false,receiving:true,receivingTrack:'3'});
  tick(race?35990:36010,race?{canResume:false}:{expiredTrack:'3'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(commands.map(c=>c[0]),race?['pick','reload']:['pick']);
  tick(36100,{expiredTrack:'3'});
  assert.ok(deck.startFailed);
  assert.equal(deck.bufferingTrack,undefined);
  assert.equal(element('owl-retry').hidden,false);
  assert.equal(element('owl-toggle').disabled,false);
  assert.equal(element('owl-tracks').inert,false);
  assert.equal(element('owl-deck').dataset.current,'3');
  if(outcome==='late' || outcome==='pause'){
    if(outcome==='pause')deck.cancelStart();
    tick(36800,{playing:true,position:250,streamTimeout:false,buffering:false});
    assert.equal(element('owl-toggle').dataset.icon,outcome==='pause'?'play':'pause');
    if(outcome==='late')assert.equal(element('owl-retry').hidden,true);
    else assert.deepEqual(commands.at(-1).slice(0,2),['transport','3']);
  }else{
    element('owl-toggle').onclick();
    assert.deepEqual(commands.at(-1).slice(0,2),['pick','3']);
  }
});
test('a same-row click racing an expired reload keeps the new manual request',async t=>{
  const deferred=Promise.withResolvers();
  const {tick,commands,element,deck}=makeDeck(t,action=>action==='reload'?deferred.promise:undefined);
  tick(35990,{canResume:false});
  element('owl-tracks').children[1].firstChild.onclick();
  deferred.resolve({superseded:true,expired:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(commands.map(x=>x.slice(0,2)),[['pick','3'],['reload',undefined],['pick','3']]);
  assert.equal(deck.bufferingTrack,'3');
  assert.equal(element('owl-retry').hidden,true);
});
test('a permanently open stream has a finite UI wait even without a terminal network event',t=>{
  const {commands,tick,deck}=makeDeck(t);
  tick(5000,{receiving:true});
  tick(46000,{receiving:true});
  assert.equal(deck.startFailed,true);
  tick(64000);
  assert.deepEqual(commands.map(x=>x[0]),['pick']);
});
test('a repeated row is resolved by occurrence after reload, without falling back to the first copy',t=>{
  const calls=[];
  const {tick,deck}=makeDeck(t,(action,opts)=>calls.push([action,opts.track,opts.index]));
  const queue=[{id:'4'},{id:'3'},{id:'4'}];
  tick(1000,{queue,playing:true,position:250});
  deck.selectTrack('4',2);
  tick(37000,{track:'4',queue,canResume:false});
  deck.update({waiting:true,loading:true});
  deck.update({returned:true,queue:[{id:'3'},{id:'4'}],playing:false,position:0});
  assert.equal(calls.at(-1)[0],'reload');
  deck.update({queue:[{id:'4'},{id:'4'},{id:'3'}],playing:false,position:0});
  assert.deepEqual(calls.at(-1),['pick','4',1]);
});
test('one verified Play before reload, no further command if clock starts moving',t=>{
  const {commands,tick}=makeDeck(t);
  tick(4100,{receiving:true});
  assert.equal(commands.length,1);
  tick(4800);
  assert.deepEqual(commands,[['pick','3',undefined],['resume','3',true]]);
  tick(5050);
  tick(5400,{playing:true,position:250});
  tick(8700,{playing:true,position:3550});
  assert.equal(commands.length,2);
});
test('one cold fallback, never repeat on another timeout',t=>{
  const {commands,tick}=makeDeck(t);
  tick(4100);tick(4800);tick(5500);
  assert.deepEqual(commands.map(x=>x[0]),['pick','resume','reload']);
  tick(8000,{returned:true});
  tick(12400);
  assert.deepEqual(commands.map(x=>x[0]),['pick','resume','reload','pick']);
});
test('a remote pause during the bounded wait cancels recovery',t=>{
  const {commands,deck,tick}=makeDeck(t);
  tick(4100); deck.cancelStart();tick(9000);
  assert.deepEqual(commands.map(x=>x[0]),['pick','resume']);
});
test('no explicit Play signal preserves the original one-shot fallback',t=>{
  const {commands,tick}=makeDeck(t);
  tick(4100,{canResume:undefined});
  assert.deepEqual(commands.map(x=>x[0]),['pick','reload']);
});
async function fixture(t){
  let now=10000;
  t.mock.method(Date,'now',()=>now);
  const state={id:'3',label:'Воспроизвести',time:'0',clicks:0};
  const region={getAttribute:key=>key==='data-track-id'?state.id:null,
    querySelector:s=>s.includes('таймкод')?timeline:null,
    querySelectorAll:s=>s.includes('audio_row_play_button')?[button]:s.includes('таймкод')?[timeline]:
      state.pausing && s.includes('Пауза')?[button]:[],
    contains:b=>b===button
  };
  const button={getAttribute:key=>key==='aria-label'?state.label:null,closest:()=>null,getClientRects:()=>[{}],
    scrollIntoView(){},click(){state.clicks++;}};
  const timeline={...button,max:'190',get value(){return state.time;}};
  const rows=['4','3'].map(id=>({
    play:{...button,isConnected:true,getBoundingClientRect:()=>({left:0,top:0,width:20,height:20}),
      dispatchEvent(e){if(e.type==='click'){state.clicks++;state.picked=id;}}},
    getAttribute:key=>key==='data-track-id'?id:null,closest(s){return s.includes('[data-track-id]')?this:null;},
    isConnected:true,matches:()=>false,querySelector(s){return this.querySelectorAll(s)[0];},
    querySelectorAll(s){return s.includes('audio_row_play_button')?[this.play]:[];}
  }));
  const world=vm.createContext({location:new URL(url),Date,navigator:{},performance,Event,MouseEvent:Event,PointerEvent:Event,
    getComputedStyle:()=>({visibility:'visible'}),
    document:{addEventListener(){},dispatchEvent(){},querySelector:s=>s.includes('player-region')?region:null,
      querySelectorAll:s=>s.startsWith('[data-audio],')?rows:[]}
  });
  let wc,before;
  class View {
    constructor(){
      wc=this.webContents=Object.assign(new EventEmitter(),{id:1,getURL:()=>world.location.href,async loadURL(){},
        isDestroyed:()=>false,isLoadingMainFrame:()=>false,setAudioMuted(value){state.muted=value;},setWindowOpenHandler(){},close(){},
        async executeJavaScriptInIsolatedWorld(_, [{code}]){return vm.runInContext(code,world);}
      });
    }
    setVisible(){} setBounds(){}
  }
  const storage=Object.assign(new EventEmitter(),{
    setPermissionCheckHandler(){},setPermissionRequestHandler(){},async clearStorageData(){},
    webRequest:{onBeforeRequest(fn){before=fn;},onBeforeSendHeaders(){},onResponseStarted(){},onErrorOccurred(){}}
  });
  const api=createMusicPage({session:{fromPartition:()=>storage},WebContentsView:View});
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,getContentSize:()=>[1200,860],
    webContents:{getZoomFactor:()=>1},contentView:{addChildView(){},removeChildView(){}}});
  let id=randomUUID();
  t.after(()=>api.shutdown());
  assert.ok(await api.open(url,parent,{id,personal:true}));
  wc.emit('dom-ready');
  const clock=(cmd={})=>api.clock(id,cmd);
  const range=num=>before({url:'https://media.strm.yandex.net/example',resourceType:'xhr',method:'GET',id:num,webContentsId:1},()=>{});
  await clock();
  assert.ok((await clock({action:'pick',track:'3',index:1})).changed);
  state.clicks=0;
  state.picked=null;
  range(10);
  now+=25200;
  async function otherAlbum(){
    world.location=new URL('/album/43',url);
    id=randomUUID();
    assert.ok(await api.open(world.location.href,parent,{id,personal:true}));
    wc.emit('dom-ready');
  }
  return {state,clock,range,wc,otherAlbum,advance:ms=>{now+=ms;},resume:()=>clock({action:'resume',silentStart:true,track:'3'})};
}
for(const cover of [false,true]) test('a frozen 0:01 bar after a delayed first read must not consume the pick, cover='+cover,async t=>{
  const {state,clock,wc,advance}=await fixture(t);
  if(cover) wc.emit('media-started-playing');
  Object.assign(state,{label:'Пауза',pausing:true,time:'1'});
  const first=await clock();
  assert.equal(first.position,0);
  assert.equal(first.playing,false);
  assert.ok(first.streamTimeout);
  advance(11000);
  const late=await clock();
  assert.equal(late.expiredTrack,'3');
  assert.equal(late.position,0);
  assert.equal(late.playing,false);
  assert.equal(state.clicks,0);
  state.time='2';
  const started=await clock();
  assert.ok(started.playing && started.position===2000 && !started.expiredTrack);
  assert.equal(state.clicks,0);
});
test('a document reload keeps the personal pause, opening a different album releases it',async t=>{
  const {state,clock,wc,otherAlbum}=await fixture(t);
  await clock({action:'transport',track:'3',playing:false});
  wc.emit('did-start-navigation',{}, {isMainFrame:true,isSameDocument:false,url});
  wc.emit('dom-ready');
  Object.assign(state,{label:'Пауза',pausing:true,time:'0.3'});
  wc.emit('media-started-playing');
  const late=await clock();
  assert.equal(state.muted,true);
  assert.equal(late.playing,false);
  assert.equal(late.position,0);
  await otherAlbum();
  state.id='4';
  const next=await clock();
  assert.equal(next.track,'4');
  assert.equal(next.playing,true);
  assert.equal(state.muted,false);
});
test('Play after a personal pause reselects the held row when the provider still shows the outgoing one',async t=>{
  const {state,clock}=await fixture(t);
  state.id='4';
  await clock({action:'transport',track:'3',playing:false});
  const paused=await clock();
  assert.equal(paused.track,'3');
  assert.equal(state.clicks,0);
  await clock({action:'resume',track:paused.track});
  assert.equal(state.picked,'3');
  assert.equal(state.clicks,1);
  Object.assign(state,{label:'Пауза',pausing:true,time:'0.3'});
  const outgoing=await clock();
  assert.equal(outgoing.playing,false);
  assert.equal(outgoing.track,'3');
  assert.equal(state.muted,true);
  state.id='3';
  state.time='0.5';
  assert.equal((await clock()).playing,true);
  assert.equal(state.muted,false);
});
test('a second personal pause before the resumed song starts also silences late playback',async t=>{
  const {state,clock,wc}=await fixture(t);
  const pause=()=>clock({action:'transport',track:'3',playing:false});
  await pause();
  assert.ok((await clock({action:'resume',track:'3'})).selecting);
  await pause();
  assert.equal(state.muted,true);
  Object.assign(state,{label:'Пауза',pausing:true,time:'0.3'});
  wc.emit('media-started-playing');
  assert.equal((await clock()).playing,false);
  assert.equal(state.muted,true);
});
for(const next of ['3','4'])test('personal pause at zero silences a late album start until explicit Play on '+next,async t=>{
  const {state,clock,advance,wc}=await fixture(t);
  assert.equal((await clock()).track,'3');
  await clock({action:'transport',track:'3',playing:false});
  advance(12000);
  await clock();
  assert.equal(state.muted,true,'the tab must already be silent before the late media event');
  state.pausing=true;
  state.label='Пауза';
  state.time='0.25';
  wc.emit('media-started-playing');
  const late=await clock();
  assert.equal(late.playing,false);
  assert.equal(late.position,0);
  assert.equal(state.muted,true);
  assert.equal(state.clicks,1,'stop only the matching late transport');
  state.pausing=false;
  state.label='Воспроизвести';
  state.time='0';
  wc.emit('media-paused');
  await clock();
  assert.equal(state.clicks,1,'never click Play during the hold');
  const manual=await clock(next==='3'?{action:'resume',track:next}:{action:'pick',track:next,index:0});
  assert.ok(next==='3'?manual.selecting:manual.changed);
  state.id=next;
  state.pausing=true;
  state.label='Пауза';
  state.time='0.5';
  wc.emit('media-started-playing');
  const live=await clock();
  assert.equal(live.playing,true);
  assert.equal(state.muted,false);
});
for(const mode of ['idle','moved','playing','switched'])test('paused rollback guard in the actual page, '+mode,async t=>{
  const {state,clock}=await fixture(t);
  state.id='4';
  await clock();
  if(mode==='moved')state.time='3';
  if(mode==='playing')state.pausing=true;
  if(mode==='switched')state.id='3';
  const cmd={action:'pick',track:'3',index:1,ifCurrent:'4',ifPaused:true};
  await clock(cmd);
  await clock(cmd);
  assert.equal(state.clicks,mode==='idle'?1:0);
});
for (const changed of [true,false]) test('album correction checks the live region before clicking, switched='+changed,async t=>{
  const {state,clock,wc}=await fixture(t);
  await clock({action:'pick',track:'3',index:1});
  state.clicks=0;
  state.id='4';
  state.time='2';
  state.pausing=true;
  wc.emit('media-started-playing');
  const wrong=await clock();
  assert.ok(wrong.playing && wrong.track==='4');
  if (changed) state.id='3';
  const result=await clock({action:'pick',track:'3',index:1,ifCurrent:'4'});
  assert.equal(state.clicks,changed?0:1);
  assert.ok(changed?result.superseded:result.changed);
});
for(const phase of ['delayed','reloading','before range','delayed again','expired']) {
  test('slow album interruption from the host controls: '+phase,async t=>{
    const calls=[];
    const {tick,element,deck}=makeDeck(t,(action,opts)=>calls.push([action,opts.track,opts.playing]));
    const receiving={streamTimeout:false,receiving:true,receivingTrack:'3',streamDelayed:true};
    const idle={streamTimeout:false,buffering:false};
    tick(4171,receiving);
    if(phase!=='delayed'){
      tick(25422,{canResume:false});
      tick(25488,{waiting:true,loading:true,queue:[],track:undefined});
    }
    if(!['delayed','reloading'].includes(phase)){
      tick(27881,{...idle,returned:true,track:'4'});
      tick(27938,idle);
    }
    if(['delayed again','expired'].includes(phase))tick(33332,receiving);
    if(phase==='expired'){
      tick(35456,{...receiving,streamTimeout:true});
      tick(36307);
      tick(38064);
    }
    const button=element('owl-toggle'),rows=element('owl-tracks');
    assert.equal(rows.inert,false);
    assert.equal(rows.children.length,2);
    assert.equal(button.disabled,false);
    assert.equal(button.dataset.icon,phase==='expired'?'play':'pause');
    assert.equal(deck.bufferingTrack,phase==='expired'?undefined:'3');
    if(phase==='expired'){
      const retry=element('owl-deck').children.at(-1);
      assert.equal(retry.className,'owl-retry');
      assert.equal(retry.hidden,false);
      await retry.onclick();
      assert.equal(calls.at(-1)[0],'reload');
    }else{
      await button.onclick();
      assert.equal(deck.bufferingTrack,undefined);
      const count=calls.length;
      if(phase!=='reloading')assert.deepEqual(calls.at(-1),['transport','3',false]);
      tick(38500,{...idle,returned:true});
      tick(41000);
      assert.equal(calls.length,count);
      assert.equal(button.dataset.icon,'play');
    }
    rows.children[0].firstChild.onclick();
    assert.equal(deck.bufferingTrack,'4');
    tick(43000,{...idle,returned:true});
    assert.deepEqual(calls.at(-1).slice(0,2),['pick','4']);
    tick(43100,{...idle,track:'4',playing:true,position:100});
    assert.equal(deck.bufferingTrack,undefined);
  });
}
for(const bar of ['3','4'])test('guest Play after pausing a cold album owns a fresh deadline, bar '+bar,async t=>{
  const calls=[];
  const {tick,deck,element}=makeDeck(t,(action,opts)=>calls.push([action,opts.track,opts.index]));
  const idle={streamTimeout:false,buffering:false};
  const receiving={streamTimeout:false,receiving:true,receivingTrack:'3'};
  tick(42,receiving);
  deck.cancelStart();
  tick(1656,{...idle,track:bar});
  tick(4828,{...idle,track:bar});
  assert.equal(deck.retryTrack('missing'),false);
  assert.equal(deck.retryTrack('3'),true);
  assert.equal(deck.retryTrack('3'),false);
  assert.equal(deck.bufferingTrack,'3');
  assert.deepEqual(calls,[['pick','3',1],['pick','3',1]]);
  tick(7406,receiving);
  tick(11235,{...receiving,streamDelayed:true});
  assert.equal(element('owl-retry').hidden,false);
  tick(32487,{canResume:false});
  assert.equal(calls.at(-1)[0],'reload');
  tick(33500,{...idle,returned:true,track:'4'});
  assert.deepEqual(calls.at(-1),['pick','3',1]);
  tick(35000,receiving);
  tick(41800);
  assert.equal(deck.startFailed,true);
  assert.equal(deck.bufferingTrack,undefined);
  assert.equal(element('owl-toggle').dataset.icon,'play');
  const retry=element('owl-deck').children.at(-1);
  assert.equal(retry.hidden,false);
  await retry.onclick();
  assert.equal(calls.at(-1)[0],'reload');
  tick(44000,{...idle,returned:true,track:'4'});
  assert.deepEqual(calls.at(-1),['pick','3',1]);
});
test('a guest pause still cancels a restarted selection before a late album timeout',t=>{
  const {tick,deck,element,commands}=makeDeck(t);
  tick(42,{streamTimeout:false,receiving:true,receivingTrack:'3'});
  deck.cancelStart();
  tick(4828,{streamTimeout:false,buffering:false});
  assert.equal(deck.retryTrack('3'),true);
  tick(7406,{streamTimeout:false,receiving:true,receivingTrack:'3'});
  deck.cancelStart();
  tick(32600);
  tick(41800);
  assert.equal(deck.bufferingTrack,undefined);
  assert.equal(deck.startFailed,false);
  assert.equal(element('owl-retry').hidden,true);
  assert.deepEqual(commands.map(x=>x[0]),['pick','pick']);
});
test('the host can pause a pending album row without restarting it',async t=>{
  const calls=[];
  const {tick,element}=makeDeck(t,(action,opts)=>calls.push([action,opts.track,opts.playing]));
  tick(710,{streamTimeout:false,receivingTrack:'3'});
  const button=element('owl-toggle');
  assert.equal(button.disabled,false);
  assert.equal(button.dataset.icon,'pause');
  await button.onclick();
  tick(9500);
  assert.deepEqual(calls.at(-1),['transport','3',false]);
  assert.equal(button.dataset.icon,'play');
});
test('a zero-clock pause only operates the matching provider Pause control',async t=>{
  const {state,clock}=await fixture(t);
  state.pausing=true;
  state.label='Пауза';
  await clock({action:'transport',track:'4',playing:false});
  assert.equal(state.clicks,0);
  await clock({action:'transport',track:'3',playing:false});
  assert.equal(state.clicks,1);
});
for(const active of [false,true])test('expired album rollback rechecks transport before a conditional pick, active='+active,async t=>{
  const {state,clock,range}=await fixture(t);
  state.id='4';
  await clock();
  if(active) range(11);
  const result=await clock({action:'pick',track:'3',index:1,ifCurrent:'4',ifPaused:true,ifIdle:'3'});
  assert.equal(state.clicks,active?0:1);
  assert.ok(active?result.superseded:result.changed);
});
test('real isolated clock rechecks ID and Play after timeout',async t=>{
  const {state,clock,resume}=await fixture(t);
  const stuck=await clock();
  assert.ok(stuck.streamTimeout && stuck.canResume && !stuck.receiving);
  await resume();
  assert.equal(state.clicks,1);
});
for(const variant of ['parallel','time','track','ambiguous'])test('skip recovery after a change: '+variant,async t=>{
  const {state,clock,range,resume}=await fixture(t);
  assert.ok((await clock()).streamTimeout);
  if(variant==='parallel')range(11);
  if(variant==='time')state.time='3';
  if(variant==='track')state.id='4';
  if(variant==='ambiguous')state.label='Воспроизведение';
  await resume();
  assert.equal(state.clicks,0);
});
