'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

function fixture(values=new Map(),base='local') {
  const nodes={}, state={me:{id:1}};
  const $=id=>nodes[id]??={};
  const window={};
  vm.runInNewContext(fs.readFileSync(require.resolve('../renderer/studio/deck.js'),'utf8'),{
    $,window,state,Api:{base},TextDecoder,Blob,URL,
    store:{get:(k,d)=>values.get(k)??d,set:(k,v)=>values.set(k,v)},
    paintRange:n=>{n.fill=+n.value/+n.max;}
  });
  return {deck:window.OwlDeck,$,state};
}

test('music level is local to profile, including zero and first playback',()=>{
  const {deck,$,state}=fixture();
  const audio={};
  deck.bind({audio});
  assert.equal(audio.volume,.28);
  const control=$('owl-volume');
  control.value='0';
  control.oninput({});
  assert.equal(audio.volume,0);
  state.me.id=2;
  assert.equal(deck.savedLevel(),28);
  deck.rememberLevel(52);
  state.me.id=1;
  const gain={gain:{}};
  deck.bind({audio,gain});
  assert.equal(gain.gain.value,0);
  state.me.id=2;
  assert.equal(deck.savedLevel(),52);
});

test('video and music retain independent levels after restart, including migrated mute',()=>{
  const storage=new Map();
  const {deck,state}=fixture(storage);
  deck.rememberLevel(0);
  assert.equal(deck.savedLevel('video'),0);
  const profile=deck.volumeProfile;
  assert.ok(deck.rememberLevel(13,profile,'video'));
  state.me.id=2;
  assert.equal(deck.rememberLevel(100,profile,'video'),false);
  assert.equal(deck.savedLevel('video'),28);
  deck.rememberLevel(0,deck.volumeProfile,'video');
  deck.rememberLevel(17);
  const fresh=fixture(storage);
  assert.equal(fresh.deck.savedLevel(),0);
  assert.equal(fresh.deck.savedLevel('video'),13);
  fresh.state.me.id=2;
  assert.equal(fresh.deck.savedLevel(),17);
  assert.equal(fresh.deck.savedLevel('video'),0);
  assert.equal(fixture(storage,'different').deck.savedLevel('video'),28);
});

test('a late volume input cannot overwrite another profile after logout and restart',()=>{
  const storage=new Map();
  const {deck,$,state}=fixture(storage);
  const audio={};
  deck.bind({audio});
  const control=$('owl-volume');
  control.value='1';
  control.oninput({});
  state.me=null;
  assert.equal(deck.savedLevel(),28);
  state.me={id:2};
  deck.rememberLevel(42);
  control.value='93';
  control.oninput({});
  assert.equal(audio.volume,.01);
  const next=fixture(storage);
  assert.equal(next.deck.savedLevel(),1);
  next.state.me={id:2};
  assert.equal(next.deck.savedLevel(),42);
  assert.equal(fixture(storage,'different').deck.savedLevel(),28);
});

test('ID3 text and progress update together on track change, stale reads are ignored',async()=>{
  const {deck,$}=fixture();
  const frames=Object.entries({TIT2:'Дождь',TPE1:'Студия',TALB:'Весна'}).map(([id,text])=>{
    const size=Buffer.byteLength(text)+1;
    return Buffer.concat([Buffer.from(id),Buffer.from([0,0,0,size,0,0,3]),Buffer.from(text)]);
  });
  const body=Buffer.concat(frames);
  const file=Object.assign(new Blob([Buffer.from([73,68,51,3,0,0,0,0,0,body.length]),body]),{name:'first.mp3'});
  const audio={duration:90,currentTime:75};
  deck.bind({audio});
  deck.update({file});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('owl-now').textContent,'Дождь');
  assert.equal($('owl-tags').textContent,'Студия · Весна');
  audio.ontimeupdate();
  assert.equal($('owl-seek').fill,75/90);
  deck.update({file:{name:'next.wav'}});
  assert.equal($('owl-seek').fill,0);
  assert.equal($('owl-tags').textContent,'');
  deck.update({file});
  deck.update({file:{name:'last.wav'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('owl-now').textContent,'last.wav');
  assert.equal($('owl-tags').textContent,'');
});
