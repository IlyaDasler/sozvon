'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {createLibrary}=require('../music-lists');

test('only an unambiguous VK copy is resolved on the host device without changing public entries',async()=>{
  const url='https://vk.ru/music/playlist/123_45', entries=[{url,label:'Моя'},{url:'https://zvuk.com/track/1'}];
  const local=[{url:url+'_privateSuffix'},{url:url+'_privateSuffix'},{url:url+'6_other'}];
  const window={MusicLinks:require('../renderer/music-links'),desktop:{musicLibrary:async()=>({lists:[{entries:local}]})}};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../renderer/studio/music-lists.js'),'utf8'),{window});
  const open=()=>window.MusicLists.forChannel(entries);
  const result=await open();
  assert.equal(result[0].url,local[0].url);
  assert.equal(result[0].label,'Моя');
  assert.equal(result[1].url,entries[1].url);
  assert.equal(entries[0].url,url);
  assert.equal(window.MusicLinks.parse(result[0].url).publicCopy,'vk:music/playlist/123_45');
  local.push({url:url+'_other'});
  assert.equal((await open())[0].url,url);
  local.length=0;
  assert.equal((await open())[0].url,url);
  delete window.desktop;
  assert.equal((await open())[0].url,url);
});

test('ordered links, repetitions, stale writes and encrypted per-profile persistence',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mix-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let profile='a'.repeat(64), secure=true;
  const storage={
    isSecureEncryptionAvailable:async()=>secure,
    encryptString:async text=>Buffer.from(Buffer.from(text).toString('base64')),
    decryptString:async bytes=>({result:Buffer.from(bytes.toString(),'base64').toString()})
  };
  const make=()=>createLibrary(()=>profile,()=>dir,storage);
  const library=make();
  const links=['https://vk.ru/music/playlist/123_45_privateSuffix','https://zvuk.com/track/1','https://music.yandex.ru/album/234'];
  const entries=Array.from({length:501},(_,i)=>({label:'',url:links[i%3]}));
  const lists=[{id:randomUUID(),name:'Дорога',entries}];
  const saved=await library({revision:0,lists});
  assert.equal(saved.revision,1);
  assert.deepEqual((await make()()).lists,lists);
  assert.ok(!fs.readFileSync(path.join(dir,fs.readdirSync(dir)[0])).includes('privateSuffix'));
  await assert.rejects(library({revision:0,lists:[]}));
  profile='b'.repeat(64);
  assert.deepEqual(await library(),{revision:0,lists:[]});
  profile='a'.repeat(64);
  secure=false;
  await assert.rejects(library({revision:1,lists:[]}));
  secure=true;
  for (const url of ['https://localhost/test','https://zvuk.com/track/1?token=abc','https://vk.ru/video-1_2']) {
    await assert.rejects(library({revision:1,lists:[{...lists[0],entries:[{url,label:''}]}]}));
  }
  assert.deepEqual(await library(),saved);
  await library({revision:1,lists:[]});
  assert.deepEqual((await make()()).lists,[]);
});

test('playlist handles selected track within a queue, stall, pause, end and duplicate notifications',()=>{
  const window={};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../renderer/studio/music-lists.js'),'utf8'),{window});
  const visited=[],played=[];
  const sequence={list:{entries:[1,2]},index:0,go:i=>visited.push(i)};
  const queue=['99','75','42'].map(id=>({id}));
  const sample={queue,track:'75',duration:10000,playing:true,position:9990};
  const follow=window.MusicLists.follow({url:'https://music.yandex.ru/album/999/track/75',sequence});
  follow({waiting:true,queue},(...args)=>played.push(args));
  assert.deepEqual(played,[['75',1]]);
  follow(sample);
  follow({waiting:true,loading:true});
  follow({...sample,playing:false,position:9500});
  assert.deepEqual(visited,[]);
  follow(sample);
  follow({waiting:true,ended:'75'});
  follow({waiting:true,ended:'75'});
  assert.deepEqual(visited,[1]);
  sequence.index=1;
  const album=window.MusicLists.follow({url:'https://music.yandex.ru/album/999',sequence});
  album({...sample,track:'99'});
  album(sample);
  album({...sample,track:'42'});
  assert.deepEqual(visited,[1]);
  album({waiting:true,ended:'42'});
  assert.deepEqual(visited,[1,0]);
});

test('a manual selection during catalogue hydration supersedes the first-row autoplay',()=>{
  const window={};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../renderer/studio/music-lists.js'),'utf8'),{window});
  const url='https://vk.ru/music/playlist/123_45';
  const queue=['99','75','42'].map(id=>({id}));
  const sequence={list:{entries:[{url},{url:'https://zvuk.com/artist/123'}]},index:0,go:assert.fail};
  const follow=window.MusicLists.follow({url,sequence});
  follow({queue,selecting:true},assert.fail);
  follow.manual();
  follow({queue,track:'75',playing:false,position:0},assert.fail);
  follow({queue,track:'75',playing:true,position:8900,duration:9000},assert.fail);
  const played=[];
  follow({queue,track:'75',playing:false,position:9000,ended:'75'},(...args)=>played.push(args));
  assert.deepEqual(played,[['42',2]]);
});

test('one collection loops in place without reloading, toggling or double picking',()=>{
  const window={};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../renderer/studio/music-lists.js'),'utf8'),{window});
  const url='https://vk.ru/music/playlist/123_45';
  const sequence={list:{entries:[{url}]},index:0,go:assert.fail};
  const follow=window.MusicLists.follow({url,sequence});
  const queue=['99','75','42'].map(id=>({id}));
  const played=[];
  const tick=(track,position,extra)=>follow({queue,track,position,playing:true,duration:9000,...extra},(...args)=>played.push(args));
  tick('99',0);
  tick('42',8940);
  tick('42',9000,{ended:'42',playing:false});
  tick('42',9000,{ended:'42',playing:false});
  assert.deepEqual(played,[['99',0]]);
  tick('99',0);
  tick('42',8950);
  tick('99',80,{ended:'42'});
  assert.equal(played.length,1);
  tick('99',350);
  tick('42',8920);
  tick('42',0,{playing:false});
  assert.equal(played.length,2);
});

test('loop primes one next catalogue, rolls over once and respects seek and pause',()=>{
  const window={};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../renderer/studio/music-lists.js'),'utf8'),{window});
  for (const count of [1,2,7,501]) {
    const list={entries:Array.from({length:count},(_,i)=>({url:'https://zvuk.com/playlist/'+(i+1)}))};
    const visited=[],prepared=[],restarted=[];
    const queue=[{id:'92'},{id:'10'},{id:'92',current:true}];
    const sequence={list,index:count-1,go:i=>visited.push(i)};
    const follow=window.MusicLists.follow({url:list.entries.at(-1).url,sequence});
    const tick=s=>follow({track:'92',playing:true,duration:95000,queue,...s},assert.fail,
      id=>restarted.push(id),url=>prepared.push(url));
    tick({position:41000,playing:false});
    assert.deepEqual(restarted,['92']);
    tick({position:0});
    assert.deepEqual(prepared,count===1?[]:[list.entries[0].url]);
    tick({track:'10',position:94000});
    assert.ok(follow.nearEnd());
    tick({track:'10',position:0,buffering:true,playing:false});
    assert.deepEqual(visited,[]);
    tick({position:70000});
    tick({position:94800});
    assert.deepEqual(prepared,count===1?[]:[list.entries[0].url]);
    assert.ok(follow.nearEnd());
    follow.manual();
    tick({position:0,playing:false});
    tick({position:94900});
    tick({waiting:true});
    tick({position:94900,playing:false});
    assert.deepEqual(visited,[]);
    tick({position:94990});
    tick({position:110});
    tick({ended:'92'});
    assert.deepEqual(visited,[0]);
  }
});
