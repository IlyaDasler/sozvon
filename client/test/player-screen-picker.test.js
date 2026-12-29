'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=name=>fs.readFileSync(require.resolve('../renderer/'+name),'utf8');

// No real sources, desktop access or sound. Exercise both entry points into
// the actual picker including the choice sent to IPC and the session.
function picker(savedAudio) {
  const saved=new Map([['screenAudio',savedAudio],['screenTab','screen'],['screenMode','1080p60'],['screenText',true]]);
  const writes=[],grants=[],starts=[],nodes=new Map();
  const el=()=>({
    classList:{toggle(){},add(){},remove(){}},children:[],
    append(...items){this.children.push(...items);},replaceChildren(){this.children=[];},
    click(){if(!this.disabled)return this.onclick?.();},
    showModal(){this.open=true;},close(){this.open=false;},
    querySelector(selector){return this.querySelectorAll(selector)[0];},
    querySelectorAll(selector){return this.children.flatMap(n=>n.className===selector.slice(1)?[n]:n.querySelectorAll(selector));}
  });
  const $=id=>{
    if (!nodes.has(id)) nodes.set(id,el());
    return nodes.get(id);
  };
  const desktop={screen:{
    sources:async()=>[{id:'window:1',name:'Test',screen:false}],
    choose:async(id,audio)=>{grants.push({id,audio});return true;}
  }};
  const session={local:{tracks:{}},startScreen:async({audio})=>{
    starts.push(audio);
    session.local.tracks.screen={readyState:'live'};
  }};
  const voice={joined:true,session};
  const context=vm.createContext({
    $,window:{desktop,ChannelOwl:{allowed:()=>true}},state:{room:voice},
    document:{querySelectorAll:()=>[],querySelector:()=>null,createElement:el},
    store:{get:(key,fallback)=>saved.get(key)??fallback,set:(key,value)=>{writes.push(key);saved.set(key,value);}},
    screenMode:x=>x,DEFAULT_SCREEN_MODE:'1080p60',AbortController,
    setTimeout(){},activeSession:()=>session,noVideoRight:()=>false,mediaErrorText:err=>err.message,
  });
  const ui=source('voice-ui.js');
  vm.runInContext(ui.slice(ui.indexOf('let pickedSource ='),ui.indexOf('// ---------- Шумоподавление')),context);
  return {context,$,writes,grants,starts,saved,async share(audio){
    if (audio!==undefined) $('screen-audio').checked=audio;
    vm.runInContext("pickedSource='window:1'",context);
    await context.startScreenShare();
  }};
}

test('switching from an active share via the player requires a fresh window selection',async()=>{
  const {context,$,grants}=picker(true);
  const previous={id:'window:1',name:'Other app',screen:false};
  const browser={id:'window:2',name:'Chrome',screen:false};
  const desktop={id:'screen:0',name:'Monitor',screen:true};
  context.window.desktop.screen.sources=async()=>[previous,browser,desktop];
  const sources=$('screen-sources'),start=$('screen-start');
  await context.openScreenPicker({initialTab:'window'});
  sources.querySelector('.source').click();
  await context.startScreenShare();
  let started=0;
  await context.openScreenPicker({initialTab:'window',change:true,onStarted:()=>started++});
  assert.equal(start.disabled,true,'the other application must not be preselected');
  context.showScreenTab('screen');
  assert.equal(start.disabled,true,'the single monitor must not be preselected');
  context.showScreenTab('window');
  const chrome=sources.querySelectorAll('.source').find(button=>button.title==='Chrome');
  chrome.click();
  assert.equal(start.disabled,false);
  await context.loadScreenSources();
  assert.equal(start.disabled,true,'a refreshed list needs confirmation of the current window');
  sources.querySelectorAll('.source').find(button=>button.title==='Chrome').click();
  await context.startScreenShare();
  assert.deepEqual(grants,[{id:previous.id,audio:true},{id:browser.id,audio:false}]);
  assert.equal(started,1);
  await context.openScreenPicker({change:true,initialTab:'window'});
  assert.equal(start.disabled,false,'normal sharing keeps its existing selection');
});

for(const failure of ['cancel','denied','missing','ended','unchanged'])test('player keeps the old feed until a live replacement after '+failure,async()=>{
  const {context,$,share,starts}=picker(true);
  const session=context.activeSession();
  const begin=session.startScreen;
  let handoffs=0;
  const open=()=>context.openScreenPicker({initialTab:'window',onStarted:()=>handoffs++});
  await open();
  if(failure==='unchanged') session.local.tracks.screen={readyState:'live'};
  session.startScreen=async()=>{
    if(failure==='denied') throw new Error('Показ отклонён');
    if(failure==='ended') session.local.tracks.screen={readyState:'ended'};
    if(failure==='cancel') context.closeScreenPicker();
  };
  await share();
  assert.equal(handoffs,0);
  if(failure==='cancel')await open();
  else {
    assert.ok($('screen-picker').open);
    assert.ok($('screen-error').textContent);
    assert.equal($('screen-start').disabled,false);
  }
  session.startScreen=begin;
  await share();
  assert.equal(handoffs,1);
  assert.equal($('screen-picker').open,false);
  assert.deepEqual(starts,[false]);
});

for (const savedAudio of [true,false]) test('player window sharing requires fresh audio consent and keeps saved preference '+savedAudio,async()=>{
  const {context,$,writes,grants,starts,saved,share}=picker(savedAudio);
  let started=0;
  for (const options of [{fromPlayer:true},{onStarted:()=>started++}]) {
    const open=()=>context.openScreenPicker({...options,initialTab:'window'});
    await open();
    assert.equal($('screen-audio').checked,false);
    await share();
    await open();
    await share(true);
    await open();
    assert.equal($('screen-audio').checked,false);
    context.closeScreenPicker();
  }
  assert.deepEqual(grants.map(g=>g.audio),[false,true,false,true]);
  assert.deepEqual(starts,[false,true,false,true]);
  assert.equal(started,2);
  assert.deepEqual(writes,[]);
  await context.openScreenPicker();
  assert.equal($('screen-audio').checked,savedAudio);
  await share(!savedAudio);
  assert.equal(saved.get('screenAudio'),!savedAudio);
});

test('playlist window action opts into a one-off display choice and the audio label warns about other sources',()=>{
  const playlist=source('studio/playlist.js');
  const start=playlist.indexOf("smallButton('Выбрать окно для показа','owl-window'");
  const action=playlist.slice(start,playlist.indexOf('}));',start)+2);
  let choice,ended=0;
  const session={local:{tracks:{}}},voice={joined:true,session};
  const click=vm.runInNewContext(action,{
    session:voice,state:{room:voice},activeSession:()=>session,noVideoRight:()=>false,
    window:{ChannelOwl:{allowed:()=>true},OwlOnline:{windowHandoff:v=>v===voice?()=>ended++:null}},
    smallButton:(_,cls,fn)=>fn,openScreenPicker:c=>choice=c
  });
  click();
  assert.equal(choice.initialTab,'window');
  assert.equal(choice.fromPlayer,true);
  assert.equal(ended,0);
  choice.onStarted();
  assert.equal(ended,1);
  const html=source('index.html');
  assert.match(html,/id="screen-audio"[^>]*aria-describedby="screen-audio-note"/);
  assert.match(html,/id="screen-audio-note">[^<]*одного окна[^<]*другие приложения, вкладки и уведомления/);
});
