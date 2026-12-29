'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {ipcMain}=require('electron');
const {chromium}=require('playwright-core');
const {send}=require('../browser-audio');
const {runTest,openClient,register,js,waitFor,SERVER,sleep}=require('./e2e-lib');

// Synthetic WAV in a separate, muted browser. The receiver runs in Electron
// through the real preload. Both are isolated from personal browser profiles.
runTest(async()=>{
  assert.equal(new URL(SERVER).hostname,'127.0.0.1');
  const channel=process.env.E2E_BROWSER || 'chrome';
  assert.ok(['msedge','chrome'].includes(channel));
  const ctx=await chromium.launchPersistentContext(path.join(process.env.SOZVON_E2E_USER_DATA,'browser'),{
    channel,headless:true,chromiumSandbox:true,acceptDownloads:false,
    args:['--mute-audio','--disable-background-networking','--disable-notifications']
  });
  try {
    const win=await openClient('receiver',await register('audio','Анна'),undefined,{serverUrl:SERVER});
    const run=code=>js(win,code);
    await ctx.route('**/*',r=>r.request().url()==='https://media.invalid/'?
      r.fulfill({contentType:'text/html',body:'<title>Local test</title>'}):r.abort());
    const page=ctx.pages()[0];
    await page.goto('https://media.invalid/');
    const cdp=await ctx.newCDPSession(page);
    const {frameTree}=await cdp.send('Page.getFrameTree');
    const {executionContextId}=await cdp.send('Page.createIsolatedWorld',{
      frameId:frameTree.frame.id,worldName:'sozvon-audio-test'
    });
    const isolated=async(expression,userGesture=false)=>{
      const {result,exceptionDetails}=await cdp.send('Runtime.evaluate',{
        contextId:executionContextId,expression,awaitPromise:true,returnByValue:true,userGesture
      });
      assert.equal(exceptionDetails,undefined,exceptionDetails?.exception?.description);
      return result.value;
    };
    let player='synthetic';
    ipcMain.handle('music-page:browser-audio',async(event,id,offer)=>{
      assert.equal(event.sender,win.webContents);
      assert.equal(id,player);
      return isolated('('+send.toString()+')('+JSON.stringify(offer)+')');
    });
    await isolated(`globalThis.tone=async (hz,audio=new Audio())=>{
      const bytes=new ArrayBuffer(48044),v=new DataView(bytes);
      for (const [offset,s] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])
        for(let i=0;i<s.length;i++) v.setUint8(offset+i,s.charCodeAt(i));
      for (const [offset,n] of [[4,48036],[16,16],[24,48000],[28,48000],[40,48000]]) v.setUint32(offset,n,true);
      for (const [offset,n] of [[20,1],[22,1],[32,1],[34,8]]) v.setUint16(offset,n,true);
      for(let i=0;i<48000;i++) v.setUint8(44+i,128+64*Math.sin(2*Math.PI*hz*i/48000));
      audio.src=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));
      audio.loop=true;
      await audio.play();
      globalThis.sozvonMusicElement=audio;
    };true`,true);
    await run(`
      window.lost=0;
      window.beginAudio=()=>{
        window.bridge=window.BrowserMusicAudio.start('synthetic',()=>window.lost++);
        return bridge.ready.then(stream=>{
          window.received=stream;
          bridge.playing(true);
          return stream.getTracks().map(t=>t.kind);
        });
      };true`);
    // The element can be published after the offer, including detached Audio().
    const start=run('beginAudio()');
    await sleep(350);
    await isolated('tone(440)',true);
    assert.deepEqual(await start,['audio']);
    await run(`(async()=>{
      const clock=window.meter=new AudioContext({sampleRate:48000,sinkId:{type:'none'}});
      const input=clock.createMediaStreamSource(received);
      const analyser=clock.createAnalyser();
      analyser.smoothingTimeConstant=0;
      input.connect(analyser);
      await clock.resume();
      window.hz=()=>{
        const data=new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(data);
        const peak=Math.max(...data);
        return peak<80?0:data.indexOf(peak)*clock.sampleRate/analyser.fftSize;
      };
      return true;
    })()`);
    const signal=hz=>waitFor(win,'Math.abs(hz()-'+hz+')<30','Ожидаемая частота '+hz,4000);
    await signal(440);
    await run('bridge.playing(false);true');
    await isolated('sozvonMusicElement.pause()');
    await signal(0);
    await isolated('sozvonMusicElement.play()',true);
    await run('bridge.playing(true);true');
    await signal(440);
    await isolated('tone(880)',true);
    await signal(880);
    await isolated('tone(660,sozvonMusicElement)',true);
    await signal(660);
    // Explicitly end the isolated sender. Silence on a still-connected
    // peer must never count as a successful start.
    await run('bridge.close();meter.close().then(()=>true)');
    assert.equal(await run('received.getAudioTracks()[0].readyState'),'ended');
    await isolated('sozvonStopMusic?.();tone(0)',true);
    assert.equal(await run('beginAudio().then(()=>false,()=>true)'),true);
    await isolated('sozvonStopMusic?.();globalThis.sozvonMusicElement=document.createElement("video");true');
    assert.equal(await run('beginAudio().then(()=>false,()=>true)'),true);
    // Exercise the real personal player, including the volume control and
    // closing the card. Only the provider clock is synthetic.
    let ended=false;
    ipcMain.handle('music-page:open',(_event,_url,config)=>{
      assert.equal(config.personal,true);
      player=config.id;
      return {browserAudio:true};
    });
    ipcMain.handle('music-page:clock',(_event,id,options)=>{
      assert.equal(id,player);
      assert.equal(options.volume,1);
      return {playing:true,track:'1',position:100,duration:60000,
        queue:[{id:'1',title:'Local tone',artist:'QA',duration:60000}]};
    });
    ipcMain.on('music-page:close',(_event,id)=>{if (player===id) ended=true;});
    await isolated('tone(440)',true);
    await run("showFriendsTab('all');$('sovon-friend').click();true");
    await waitFor(win,'state.sovonOpen','Личный чат',5000);
    await run(`
      window.monitors=[];
      window.Audio=class extends Audio { constructor(){super(); monitors.push(this);} };
      OwlPlaylist.personalLink(MusicLinks.fromResource('ya:album/823')).then(()=>true)
    `);
    await waitFor(win,'monitors.some(a=>a.srcObject && !a.muted && !a.paused && a.srcObject.getAudioTracks()[0].enabled)','Личный плеер',9000);
    assert.equal(await run(`(()=>{
      window.monitor=monitors.find(a=>a.srcObject && !a.muted && a.srcObject.getAudioTracks()[0].enabled);
      window.sourceTrack=monitor.srcObject.getAudioTracks()[0];
      const slider=document.querySelector('#personal-online input[aria-label="Моя громкость"]');
      slider.value=17;
      slider.dispatchEvent(new Event('input'));
      return monitor.volume;
    })()`),0.17);
    assert.equal(await run('OwlPlaylist.closePersonal();monitor.srcObject===null && sourceTrack.readyState==="ended"'),true);
    await sleep(100);
    assert.equal(ended,true);
    player='synthetic';
    await isolated('tone(660)',true);
    assert.deepEqual(await run('beginAudio()'),['audio']);
    await page.goto('about:blank');
    await waitFor(win,'lost===1 && received.getAudioTracks()[0].readyState==="ended"','Остановка при навигации',15000);
  } finally {await ctx.close();}
});
