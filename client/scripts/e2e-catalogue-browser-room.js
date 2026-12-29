'use strict';
// node scripts/run-e2e.js e2e-catalogue-browser-room, E2E_BROWSER=chrome|edge
// Real isolated browser and two Electron clients. Keep all provider requests
// local and identify tracks from decoded audio rather than UI state alone.
const assert=require('node:assert/strict');
const path=require('node:path');
const {writeFileSync}=require('node:fs');
const {app,session,ipcMain}=require('electron');
const {chromium}=require('playwright-core');
const {createMediaBrowser}=require('../media-browser');
const {createMusicPage}=require('../music-window');
const {api,register,befriend,openClient,runTest,js,waitFor,sleep,SERVER,screenshot}=require('./e2e-lib');
const {silentWav}=require('./music-probe');

app.on('web-contents-created',(_e,wc)=>wc.setAudioMuted(true));
const tones=[0,440,660,880,1100];
const url='https://music.yandex.ru/album/56';
const resource='ya:album/56';
function album(){
  const rows=tones.slice(1).map((_,i)=>`<li data-testid="track">
    <a href="/album/56/track/${i+1}">Local ${i+1}</a>
    <span data-testid="track-artist">Band ${i+1}</span><button aria-label="Play">${i+1}</button></li>`);
  return `<!doctype html><audio loop></audio><ul>${rows.join('')}</ul><script>
    const audio=document.querySelector('audio');
    const src=${JSON.stringify(tones)}.map(hz=>{
      const wav=Uint8Array.from(atob('${silentWav(60).split(',')[1]}'),x=>x.charCodeAt(0));
      for (let i=44;i<wav.length;i++) wav[i]=128+Math.round(40*Math.sin((i-44)*2*Math.PI*hz/8000));
      return URL.createObjectURL(new Blob([wav],{type:'audio/wav'}));
    });
    audio.src=src[1];
    for (const b of document.querySelectorAll('button')) b.onclick=()=>{
      document.querySelector('[data-playing]')?.removeAttribute('data-playing');
      b.closest('li').dataset.playing='true';
      audio.src=src[b.textContent];
      audio.play();
    };
  </script>`;
}

async function installMeter(w,ownerId,host){
  assert.ok(w.webContents.isAudioMuted());
  await js(w,`(async()=>{
    const ctx=new AudioContext({sinkId:{type:'none'}});
    const meter=ctx.createAnalyser();
    meter.fftSize=4096;
    meter.smoothingTimeConstant=0;
    const bins=new Float32Array(meter.frequencyBinCount),samples=new Float32Array(meter.fftSize);
    const src=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'srcObject');
    let monitor,source;
    Object.defineProperty(HTMLMediaElement.prototype,'srcObject',{...src,set(stream){
      src.set.call(this,stream);
      if(stream?.getAudioTracks().some(t=>t.contentHint==='music'))monitor=this;
    }});
    await ctx.resume();
    window.measure=()=>{
      const peer=state.room.session.peers.get(${ownerId});
      const el=${host}?monitor:peer?.audio?.roomMusic;
      const deck=document.querySelector('${host?'#owl-listen':'#owl-offer'} .owl-deck');
      const info={row:deck?.dataset.current,pause:deck?.querySelector('.owl-toggle,.owl-room-toggle')?.dataset.icon==='play',
        volume:el?.volume,muted:el?.muted||el?.paused,mic:peer?.audio?.mic?.volume};
      if (el?.srcObject?.getAudioTracks()[0]?.readyState!=='live') return {...info,status:$('${host?'owl-listen':'owl-offer'}').innerText.slice(0,120)};
      if(source?.mediaStream!==el.srcObject){
        source?.disconnect();
        source=ctx.createMediaStreamSource(el.srcObject);
        source.connect(meter);
      }
      meter.getFloatTimeDomainData(samples);
      meter.getFloatFrequencyData(bins);
      const rms=Math.sqrt(samples.reduce((sum,n)=>sum+n*n,0)/samples.length);
      const hz=Math.round(bins.indexOf(Math.max(...bins))*ctx.sampleRate/meter.fftSize);
      return {...info,hz,rms:+rms.toFixed(5)};
    };
    return true;
  })()`);
}

runTest(async()=>{
  assert.equal(new URL(SERVER).hostname,'127.0.0.1');
  assert.ok(app.commandLine.hasSwitch('use-fake-device-for-media-stream'));
  const engine=process.env.E2E_BROWSER || 'edge';
  assert.ok(['edge','chrome'].includes(engine));
  const owner=await register('audioa','Анна'),guest=await register('audiob','Борис');
  const hub=await api('POST','/hubs',{name:'Звук'},owner.token);
  const base='/hubs/'+hub.id;
  await befriend(owner,guest);
  await api('POST',base+'/invites',{userIds:[guest.user.id]},owner.token);
  await api('POST','/hub-invites/'+hub.id+'/accept',null,guest.token);
  const room=await api('POST','/rooms',{name:'Эфир',kind:'voice',hubId:hub.id},owner.token);
  await api('PUT',base+'/sovon',{enabled:true,replies:true,music:true,playlists:true},owner.token);
  await api('PUT',base+'/music/import',{name:'Моя',links:[{label:'Тоны',resource}]},owner.token);
  const clients=await Promise.all([openClient('audio-a',owner,undefined,{serverUrl:SERVER}),
    openClient('audio-b',guest,undefined,{serverUrl:SERVER})]);
  const [host,listener]=clients;
  let guestRequests=0,opens=0,bridges=0,ctx;
  const driver={async launchPersistentContext(dir,opts){
    assert.ok(opts.args.includes('--mute-audio'));
    ctx=await chromium.launchPersistentContext(dir,{...opts,headless:true,serviceWorkers:'block'});
    await ctx.route('**/*',r=>r.request().url()===url?
      r.fulfill({contentType:'text/html',body:album()}):r.abort());
    return ctx;
  }};
  const browser=createMediaBrowser({root:()=>process.env.SOZVON_E2E_USER_DATA,driver,available:()=>[engine]});
  const page=createMusicPage({session,browser});
  page.account(SERVER,owner.user.id);
  assert.ok(page.selectBrowser(engine));
  const fromHost=fn=>(e,...args)=>{
    if (e.sender!==host.webContents) guestRequests++;
    assert.equal(e.sender,host.webContents);
    return fn(...args);
  };
  ipcMain.handle('music-page:last',()=>null);
  ipcMain.handle('music-page:library',()=>({lists:[]}));
  ipcMain.handle('music-page:linked',()=>false);
  ipcMain.handle('music-page:open',fromHost(async(link,cfg)=>{
    opens++;
    assert.equal(link,url);
    assert.equal(cfg.roomAudio,true);
    const opened=await page.open(link,host,cfg);
    assert.equal(opened?.browserAudio,true);
    return opened;
  }));
  ipcMain.handle('music-page:browser-audio',fromHost((id,offer)=>{
    bridges++;
    return page.browserMusicSource(id,host.webContents,offer);
  }));
  ipcMain.handle('music-page:clock',fromHost((id,cmd)=>page.clock(id,cmd)));
  ipcMain.on('music-page:close',fromHost((id,handoff)=>page.close(id,handoff)));
  ipcMain.on('music-page:bounds',fromHost((id,r)=>page.place(id,r)));
  const roots=['#owl-listen','#owl-offer'];
  const levels=[28,28];
  const measurements=[];
  const click=async(w,target)=>{
    await waitFor(w,`document.querySelector('${target}')?.checkVisibility()`,target,8000);
    await js(w,`document.querySelector('${target}').click();true`);
  };
  const pair=async(row,pause=false)=>{
    const start=Date.now();
    let samples;
    do{
      await sleep(160);
      samples=await Promise.all(clients.map(w=>js(w,'measure()')));
      if(samples.every((s,i)=>s.row===String(row) && s.pause===pause && Math.abs(s.volume-levels[i]/100)<.002 &&
        (pause?s.rms<.0002:!s.muted && s.rms>.005 && Math.abs(s.hz-tones[row])<35))){
        measurements.push({row,pause,ms:Date.now()-start,samples});
        console.log(engine,'row',row,pause?'pause':'play',Date.now()-start,'ms',JSON.stringify(samples));
        return samples;
      }
    }while(Date.now()-start<11000);
    throw Error('row '+row+' pause '+pause+' '+JSON.stringify(samples)+' bridges '+bridges+' opens '+opens);
  };
  try {
    for (const w of clients){
      w.setContentSize(1280,850);
      await js(w,`openHub(${hub.id});openRoomChat(${room.id});joinRoomVoice(${room.id});true`);
      await waitFor(w,'state.room?.joined','Join',15000);
    }
    await waitFor(listener,`state.room.session.peers.get(${owner.user.id})?.audio?.mic?.readyState>=2`,'WebRTC audio',18000);
    await Promise.all(clients.map(w=>installMeter(w,owner.user.id,w===host)));
    await js(host,"$('owl-library').click();true");
    await click(host,'#music-library .music-list-head .music-online-play');
    const initial=await pair(1);
    for(const [i,n] of [[0,0],[0,17],[1,0],[1,61]]){
      levels[i]=n;
      await js(clients[i],`(()=>{const s=document.querySelector('${roots[i]} .owl-level input');
        s.value=${n};s.dispatchEvent(new Event('input'));return true})()`);
      const actual=await pair(1);
      assert.equal(actual[1].mic,initial[1].mic);
    }
    await click(listener,'#owl-offer .owl-list-toggle:enabled');
    for(const n of [4,2]){
      await click(listener,'#owl-offer .owl-tracks button[data-track="'+n+'"]:enabled');
      await pair(n);
      assert.equal(await ctx.pages()[0].evaluate(()=>document.querySelector('[data-playing] button').textContent),String(n));
    }
    for(const pause of [true,false]){
      await click(listener,'#owl-offer .owl-room-toggle:enabled[data-icon='+(pause?'pause':'play')+']');
      await pair(2,pause);
      await sleep(500);
      await pair(2,pause);
      assert.equal(await ctx.pages()[0].evaluate(()=>document.querySelector('audio').paused),pause);
    }
    await screenshot(host,'browser-audio-host');
    await screenshot(listener,'browser-audio-guest');
    await js(listener,'leaveRoomVoice();true');
    await waitFor(host,'!state.room.session.peers.has('+guest.user.id+')','Peer left',6000);
    await sleep(4500);
    await js(listener,'joinRoomVoice('+room.id+');true');
    await waitFor(listener,'state.room?.joined','Return to room',15000);
    await pair(2);
    await screenshot(listener,'browser-audio-rejoin');
    await click(host,'#owl-listen .owl-close');
    await waitFor(listener,"!$('owl-offer').children.length && !state.room.session.musicHost",'End',6000);
    assert.ok(await js(host,'!state.room.session.local.tracks.roomMusic'));
    assert.equal(guestRequests,0);
    assert.equal(opens,1);
    assert.equal(bridges,1);
    if(process.env.E2E_SHOTS) writeFileSync(path.join(process.env.E2E_SHOTS,'audio-measurements.json'),
      JSON.stringify({engine,guestRequests,opens,bridges,tones,measurements},null,2));
  } finally {await page.shutdown();}
});
