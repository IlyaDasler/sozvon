'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {createLibrary}=require('../music-lists');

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
  const sequence={list:{entries:[1,2]},index:0,go:i=>visited.push(i),finish:()=>visited.push('done')};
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
  assert.deepEqual(visited,[1,'done']);
});
