'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

function fixture() {
  const values=new Map(), nodes={}, state={me:{id:1}};
  const $=id=>nodes[id]??={};
  const window={};
  vm.runInNewContext(fs.readFileSync(require.resolve('../renderer/studio/deck.js'),'utf8'),{
    $,window,state,Api:{base:'local'},TextDecoder,Blob,URL,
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
