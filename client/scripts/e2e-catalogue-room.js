'use strict';
// Two disposable clients, real room signalling, isolated local catalogues and a non-musical probe.
const assert=require('node:assert/strict');
const path=require('node:path');
const {app,session,WebContentsView,ipcMain,nativeImage}=require('electron');
const {clientRoot}=require('./e2e-client-root');
const {api,register,befriend,openClient,runTest,js,waitFor,sleep,SERVER,screenshot}=require('./e2e-lib');
const {createMusicPage}=require(path.join(clientRoot,'music-window.js'));
const {fixture,silentWav}=require('./music-probe');
// Fake permissions break Chromium tab capture. Keep fake hardware and mute each
// trusted client before joining. The isolated provider tab is muted by the app.
app.commandLine.removeSwitch('use-fake-ui-for-media-stream');
app.on('web-contents-created',(_e,wc)=>wc.setAudioMuted(true));
// A constant amplitude makes the ratio independent of the sampling window.
const tones={1:1000,2:500,3:1500};
function tone(hz){
  const data=Buffer.from(silentWav(60).split(',')[1],'base64');
  for(let i=44;i<data.length;i++)data[i]=128+Math.round(32*Math.sin((i-44)*2*Math.PI*hz/8000));
  return data;
}
const bytes=tone(tones[1]);
const signal='data:audio/wav;base64,'+bytes.toString('base64');
// Two rows deliberately share their title. Change the actual source on the
// provider's button click, independently of the track ID shown by the app.
const switchSource=`<script>
  const sources={1:a.src,2:'data:audio/wav;base64,${tone(tones[2]).toString('base64')}',
    3:'data:audio/wav;base64,${tone(tones[3]).toString('base64')}'};
  document.addEventListener('click',event=>{
    const source=sources[event.target.closest('button')?.textContent];
    if(source && a.src!==source)a.src=source;
  },true);
</script>`;
const meter=`const meter=ctx.createAnalyser();
  meter.fftSize=4096;
  const rms=()=>{
    const samples=new Float32Array(meter.fftSize);
    meter.getFloatTimeDomainData(samples);
    return Math.sqrt(samples.reduce((sum,n)=>sum+n*n,0)/samples.length);
  };`;
function catalogue(win,viewer){
  let service;
  const views=new Set();
  class LocalView extends WebContentsView {constructor(opts){
    super(opts);views.add(this);this.webContents.once('destroyed',()=>views.delete(this));
  }}
  const page=createMusicPage({session:{fromPartition(id,options){
    const s=session.fromPartition(id,options);
    s.preconnect=()=>{};
    s.protocol.handle('https',req=>{
      if(req.url.startsWith('https://cdn-image.zvuk.com/') || req.url.startsWith('https://music-avatars.music.yandex.net/')){
        if(service==='vk')return new Response(require('node:fs').readFileSync(path.join(clientRoot,'renderer/studio/brands/vk.webp')),{headers:{'content-type':'image/webp'}});
        const image=nativeImage.createFromPath(path.join(clientRoot,'renderer/studio/owl-icon.png')).resize({width:160});
        assert.ok(!image.isEmpty());
        return new Response(image.toPNG(),{headers:{'content-type':'image/png'}});
      }
      const html=fixture(service,viewer,signal).replace(/Song (\d)<\/a>/g,
        'Song $1</a><span data-testid="track-artist">Band $1</span><span data-testid="track-album">Album $1</span><img src="https://'+(service==='ya'?'music-avatars.music.yandex.net':'cdn-image.zvuk.com')+'/$1?sign=private">')
        .replace('Song 3</a>','Song 2</a>')+switchSource;
      return new Response(html,{headers:{'content-type':'text/html'}});
    });
    return s;
  }},WebContentsView:LocalView});
  return {page,open(url,config){
    assert.equal(!!config.viewer,viewer);
    service=config.resource.slice(0,2);
    return page.open(url,win,config);
  },async current(){
    const playing=[];
    for (const view of views) {
      assert.ok(view.webContents.isAudioMuted());
      const selected=await view.webContents.executeJavaScript("document.querySelector('[data-playing] button')?.textContent");
      if (selected) playing.push(selected);
    }
    assert.equal(playing.length,1);
    return playing[0];
  }};
}
async function checkPair(read,label,levels,paused=false,track){
  let last;
  const start=Date.now();
  do{
    await sleep(180);
    last=await Promise.all(read.map(f=>f()));
    if(last.every((s,i)=>s.paused===paused && (!track || s.track===track) && Math.abs(s.level-levels[i]/100)<.002 &&
        (paused || !levels[i]?s.rms<.0001:!s.muted && s.raw>.02 && s.rms>.0003 && Math.abs(s.hz-tones[track])<45))){
      console.log(label,Date.now()-start,'ms',JSON.stringify(last));
      return last;
    }
  }while(Date.now()-start<8500);
  throw Error(label+' '+JSON.stringify(last));
}
async function volume(w,selector,n){
  await js(w,`(()=>{const s=document.querySelector('${selector}');s.value=${n};s.dispatchEvent(new Event('input'));return true})()`);
}
runTest(async()=>{
  assert.notEqual(process.env.E2E_REAL_DEVICES,'1');
  const owner=await register('listenera','Анна'),guest=await register('listenerb','Борис');
  const hub=await api('POST','/hubs',{name:'Звук'},owner.token);
  await befriend(owner,guest);
  await api('POST','/hubs/'+hub.id+'/invites',{userIds:[guest.user.id]},owner.token);
  await api('POST','/hub-invites/'+hub.id+'/accept',null,guest.token);
  const room=await api('POST','/rooms',{name:'Эфир',kind:'voice',hubId:hub.id},owner.token);
  await api('PUT','/hubs/'+hub.id+'/sovon',{enabled:true,replies:true,music:true,playlists:true},owner.token);
  const [host,listener]=await Promise.all([openClient('music-a',owner,clientRoot,{serverUrl:SERVER}),openClient('music-b',guest,clientRoot,{serverUrl:SERVER})]);
  const clients=[host,listener];
  const devices=clients.map((w,i)=>catalogue(w,!!i));
  const imageFromDisk=()=>new Response(require('node:fs').readFileSync(path.join(clientRoot,'renderer/studio/brands/zv.webp')),{headers:{'content-type':'image/webp'}});
  host.webContents.session.protocol.handle('https',imageFromDisk);
  let guestCovers=0;
  listener.webContents.session.protocol.handle('https',()=>{guestCovers++;return imageFromDisk();});
  const device=e=>devices[clients.findIndex(w=>w.webContents===e.sender)];
  ipcMain.handle('music-page:last',()=>null);
  ipcMain.handle('music-page:library',()=>({lists:[]}));
  let guestRequests=0;
  ipcMain.handle('music-page:open',(e,url,cfg)=>{
    if(e.sender===listener.webContents){guestRequests++;return false;}
    assert.equal(cfg.roomAudio,true);
    return device(e).open(url,cfg);
  });
  ipcMain.handle('music-page:audio',(e,id)=>{const token=device(e).page.audioSource(id,e.sender);assert.ok(token);return token;});
  ipcMain.handle('music-page:linked',()=>false);
  // Simulate missing first bytes only in the clock response.
  // Navigation, row selection, audio capture and room delivery stay real.
  let simulateTimeout=false,reloads=0,rejectPlay=false;
  ipcMain.handle('music-page:clock',async(e,id,cmd)=>{
    if(rejectPlay && cmd?.action==='resume' && e.sender===host.webContents){
      rejectPlay=false;
      return {changed:false};
    }
    if(simulateTimeout && cmd?.action==='reload'){
      reloads++;
      simulateTimeout=false;
    }
    const sample=await device(e).page.clock(id,cmd);
    if(simulateTimeout && !cmd?.action && sample?.track==='2'){
      return {...sample,playing:false,position:0,buffering:true,streamTimeout:true};
    }
    return sample;
  });
  ipcMain.on('music-page:close',(e,id,handoff)=>device(e).page.close(id,handoff));
  ipcMain.on('music-page:bounds',(e,id,r)=>device(e).page.place(id,r));
  const run=s=>js(host,s);
  const wait=s=>waitFor(host,s,s,12000);
  // Replay the failure after an automatic service change. The old row can
  // still be selected while the service is returning a reordered list.
  for (const catalogueUrl of ['https://zvuk.com/artist/123','https://music.yandex.ru/album/123']) {
    assert.ok(await run(`(async()=>{
      const calls=[],clock=Date.now,root=document.createElement('div');
      document.body.append(root);
      const api=window.OwlSurface.mount(root,crypto.randomUUID(),{
        url:'${catalogueUrl}',catalogue:true,
        control:async(action,opts)=>{calls.push([action,opts.track,opts.index]);return {changed:true}}
      });
      const queue=[{id:'17',title:'One'},{id:'42',title:'Two'}];
      const data={track:'17',queue,position:0,playing:false,duration:190000};
      try {
        api.update(data);
        root.querySelector('[data-track="42"]').click();
        await Promise.resolve();
        const stalled={...data,track:'42',buffering:true,streamTimeout:true};
        Date.now=()=>clock()+4200;
        api.update({...stalled,receiving:true});
        if(calls.length!==1)return false;
        api.update(stalled);
        api.update(stalled);
        if(calls.length!==2 || calls[1][0]!=='reload')return false;
        api.update({...data,queue:[queue[0]],returned:true});
        if(calls.length!==2)return false;
        api.update({...data,queue:[queue[1],queue[0]]});
        if(calls.at(-1).join()!=='pick,42,0')return false;
        Date.now=()=>clock()+8900;
        api.update(stalled);
        if(calls.length!==3 || root.querySelector('.owl-deck .owl-retry').hidden)return false;
        api.update({...data,track:'42',position:1000,playing:true});
        root.querySelector('[data-track="17"]').click();
        await Promise.resolve();
        Date.now=()=>clock()+14000;
        api.update({...data,streamTimeout:true});
        if(calls.at(-1)[0]!=='reload')return false;
        api.cancelStart();
        api.update({...data,returned:true});
        return calls.length===5 && calls.at(-1)[0]==='reload';
      } finally {Date.now=clock;api.remove();root.remove()}
    })()`),'Recover exactly one silent start by row ID, honor room pause: '+catalogueUrl);
  }
  // The host can receive a stale mini-player while a new playlist opens.
  // Simulate a delayed navigation, a failed retry and a reordered catalogue
  // without contacting a music service or changing the machine's network.
  assert.equal(await run(`(async()=>{
    const calls=[],clock=Date.now,root=document.createElement('div');
    const url='https://zvuk.com/artist/123',queue=[{id:'17',title:'One'},{id:'42',title:'Two'}];
    const data={track:'17',queue,position:0,playing:false,duration:190000};
    document.body.append(root);
    const api=window.OwlSurface.mount(root,crypto.randomUUID(),{
      url,catalogue:true,sequence:{index:0,list:{entries:[{url}]},go:()=>calls.push('advance')},
      control:async(action,opts)=>{calls.push([action,opts.track,opts.index].join());return {changed:true}}
    });
    const retry=root.querySelector('.owl-deck .owl-retry');
    const tick=(ms,s)=>{Date.now=()=>clock()+ms;api.update(s)};
    try {
      tick(0,{...data,track:'99',position:17000,buffering:true});
      if(calls[0]!=='pick,17,0')return 'stale mini-player delayed first row';
      tick(500,{...data,playing:true,position:100});
      root.querySelector('[data-track="42"]').click();
      const stalled={...data,track:'42',buffering:true,streamTimeout:true};
      tick(5000,stalled);
      if(calls.at(-1)!=='reload,,')return 'first recovery missing';
      tick(27000,{waiting:true,loading:true});
      if(!retry.hidden)return 'gave up during legitimate page load';
      tick(29000,{...data,returned:true,queue:[queue[1],queue[0]]});
      if(calls.at(-1)!=='pick,42,0')return 'slow reload lost row';
      tick(31000,{...stalled,receiving:true});
      if(!retry.hidden)return 'interrupted an active parallel request';
      tick(33000,stalled);
      if(retry.hidden || calls.at(-1)!=='pick,42,0')return 'second timeout should permit manual retry only';
      tick(33500,{...data,track:'42',playing:true,position:400});
      if(!retry.hidden)return 'late recovery still shows retry';
      root.querySelector('[data-track="17"]').click();
      tick(38000,{...data,streamTimeout:true});
      tick(39000,{waiting:true,failed:true,cdnError:true});
      if(retry.hidden)return 'retry missing after navigation failure';
      retry.click();
      await Promise.resolve();
      tick(40000,{...data,track:'42',returned:true,queue:[queue[1],queue[0]]});
      if(calls.slice(-3).join('|')!=='reload,,|reload,,|pick,17,1')return 'retry lost selected row';
      api.cancelStart();
      const count=calls.length;
      tick(40500,stalled);
      tick(48000,stalled);
      if(calls.length!==count)return 'restarted after shared pause';
      root.querySelector('[data-track="17"]').click();
      tick(49000,{...data,playing:true,position:200});
      tick(50000,{...data,playing:true,position:189500});
      tick(50500,{...data,ended:'17'});
      if(calls.at(-1)!=='pick,42,1')return 'manual resume did not re-enable playlist following';
      return 'OK';
    } finally {Date.now=clock;api.remove();root.remove()}
  })()`),'OK','Zvuk preserves selection across timeout, reorder, retry and shared pause');
  for(const w of clients){
    w.setContentSize(1280,850);
    await js(w,`openHub(${hub.id});openRoomChat(${room.id});joinRoomVoice(${room.id});true`);
    await waitFor(w,'state.room?.joined','Join',15000);
  }
  await waitFor(listener,`state.room.session.peers.get(${owner.user.id})?.audio?.mic?.readyState>=2`,'WebRTC audio',18000);
  const resources=process.env.E2E_ROOM_RESOURCES?.split(',') ||
    ['ya:album/10974683','zv:artist/1975841/tracks','vk:music/playlist/-500_12'];
  assert.deepEqual(resources.map(r=>r.slice(0,2)).sort(),['vk','ya','zv']);
  const origins={ya:'https://music.yandex.ru/',zv:'https://zvuk.com/',vk:'https://vk.ru/'};
  for (const r of resources) assert.match(r,/^(ya:album\/\d+|zv:artist\/\d+(?:\/tracks)?|vk:music\/playlist\/-?\d+_\d+)$/);
  await api('PUT','/hubs/'+hub.id+'/music/import',{name:'Моя',
    links:resources.map((resource,i)=>({resource,label:'Подборка '+(i+1)}))},owner.token);
  // The host can attach its monitor before the library dialog even closes.
  // Install both meters before clicking play to avoid missing srcObject.
  await installMeters();
  const launchButton='#music-library .music-list-head .music-online-play';
  for (const w of [listener,host]) {
    await js(w,"$('owl-library').click();true");
    await waitFor(w,`document.querySelector('${launchButton}')?.checkVisibility() && !document.querySelector('#music-library section details').open && !state.room.owlInvited`,'Visible launch before invitation',5000);
    await screenshot(w,w===host?'playlist-host':'playlist-guest');
    assert.equal(await js(w,`document.querySelector('${launchButton}').textContent`),'Включить для канала');
    await js(w,`document.querySelector('${launchButton}').click();true`);
    if (w===listener) {
      await waitFor(w,"document.querySelector('#music-library .music-list-head + .mix-note')?.innerText.includes('права ведущего') && !state.room.owlInvited",'No DJ rights',4000);
      await js(w,"$('music-library').close();true");
    }
  }
  await wait("state.room.owlInvited && !$('music-library').open");
  async function installMeters(){
  assert.ok(app.commandLine.hasSwitch('use-fake-device-for-media-stream'));
  await run("state.room.session.local.tracks.mic.enabled=false;true");
  for(const w of clients){
    assert.ok(w.webContents.isAudioMuted());
    await js(w,`(async()=>{
      const ctx=new AudioContext({sinkId:{type:'none'}});
      ${meter}
      meter.smoothingTimeConstant=0;
      const bins=new Float32Array(meter.frequencyBinCount);
      function peakHz(){
        meter.getFloatFrequencyData(bins);
        let peak=0;
        for(let i=1;i<bins.length;i++)if(bins[i]>bins[peak])peak=i;
        return Math.round(peak*ctx.sampleRate/meter.fftSize);
      }
      const src=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'srcObject');
      Object.defineProperty(HTMLMediaElement.prototype,'srcObject',{...src,set(v){
        src.set.call(this,v);
        // A rejoining peer also creates remote audio elements on the host.
        // Only the captured tab's local monitor has this content hint.
        if(v?.getAudioTracks().some(t=>t.contentHint==='music'))window.monitor=this;
      }});
      const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia=async c=>{
        try {return await gum(c)}catch(e){window.probeError=e.name+' '+e.message;throw e}
      };
      await ctx.resume();
      let source;
      window.measureRoom=(host)=>{
        const peer=state.room.session.peers.get(${owner.user.id});
        const el=host?window.monitor:peer?.audio.roomMusic;
        const track=el?.srcObject?.getAudioTracks()[0];
        if(!track || track.readyState!=='live')return {err:window.probeError, text:$('owl-listen').innerText.slice(0,125)};
        if(source?.mediaStream!==el.srcObject){
          source?.disconnect();
          source=ctx.createMediaStreamSource(el.srcObject);
          source.connect(meter);
        }
        const deck=document.querySelector(host?'#owl-listen .owl-deck':'#owl-offer .owl-deck');
        const signal=rms();
        return {rms:signal*el.volume,raw:signal,hz:peakHz(),level:el.volume,muted:el.muted||el.paused,
          paused:deck?.querySelector('.owl-toggle,.owl-room-toggle')?.dataset.icon==='play',
          track:deck?.dataset.current?.split('_').pop(),t:el.currentTime,mic:peer?.audio.mic?.volume};
      };
      return true;
    })()`);
  }
  }
  const read=clients.map((w,i)=>()=>js(w,'measureRoom('+!i+')'));
  async function checkCard(id,code) {
    const root="document.querySelector('#owl-offer .owl-record')";
    await waitFor(listener,`(()=>{const row=${root},img=row?.querySelector('.owl-disc .room-companion .sovon');
      return row?.querySelector('b').textContent==='Song ${id===3?2:id}' &&
        row.querySelector(':scope > div:not(.owl-disc) > span').textContent==='Band ${id}' && row.querySelector('.owl-album').textContent==='Album ${id}' &&
        img && img.getBoundingClientRect().width>=32 && document.querySelectorAll('#owl-offer .room-companion').length===1 &&
        document.querySelector('#owl-offer > .owl-brand')?.src.endsWith('/${code}.webp') &&
        document.querySelector('#owl-offer > .owl-meta b')?.textContent &&
        !/Пауза общая|Общая пауза|Эфир ведущего|Музыка из голосовой/i.test($('owl-offer').textContent)})()`,'Listener card '+code+' '+id,6500);
    assert.equal(guestCovers,0);
    assert.equal(await js(listener,"$('owl-offer').innerHTML.includes('sign=private')"),false);
    console.log('Listener card verified',code,id);
  }
  // The guest has no linked services and opening a provider tab is forbidden
  // above. Check the actual host's ordering, including two identical titles.
  async function guestQueue(code,current){
    const root='#owl-offer .owl-deck';
    const toggle=root+' .owl-list-toggle';
    await waitFor(listener,`document.querySelector('${toggle}:enabled')?.checkVisibility()`,'Guest queue '+code,6500);
    await js(listener,`(()=>{const b=document.querySelector('${toggle}');if(b.getAttribute('aria-expanded')!=='true')b.click();return true})()`);
    const rows=root+' .owl-tracks button[data-track]';
    await waitFor(listener,`(()=>{const rows=[...document.querySelectorAll('${rows}')];
      return rows.length===3 && rows.every(b=>b.checkVisibility() && !b.disabled && !b.closest('[inert]'))})()`,
      'Visible selectable guest rows '+code,6500);
    const readQueue=win=>js(win,`[...document.querySelectorAll('#${win===host?'owl-listen':'owl-offer'} .owl-tracks button')]
      .map(b=>[b.dataset.track,b.textContent,b.hasAttribute('aria-current')])`);
    const [published,received]=await Promise.all(clients.map(readQueue));
    assert.deepEqual(received,published,code+' listener must receive the host queue in order');
    assert.deepEqual(received.map(row=>row[2]),received.map((_,i)=>i===current-1));
    assert.equal(await js(listener,`document.querySelector('${root} .owl-progress input').disabled`),true);
    assert.equal(guestRequests,0);
    return received.map(row=>row[0]);
  }
  async function guestTransport(code,levels){
    const ids=await guestQueue(code,1);
    await screenshot(listener,'listener-queue-'+code);
    const choose=async(selector,id)=>{
      const target='#owl-offer .owl-deck '+selector+':enabled';
      await waitFor(listener,`document.querySelector('${target}')?.checkVisibility()`,'Guest control '+target,4000);
      await js(listener,`document.querySelector('${target}').click();true`);
      await checkPair(read,code+' guest '+selector,levels,false,String(id));
      await checkCard(id,code);
      assert.deepEqual(await guestQueue(code,id),ids,code+' switching must preserve queue order');
      assert.equal(await devices[0].current(),String(id),'host picked guest selection');
      assert.equal(guestRequests,0);
    };
    assert.equal(await js(listener,"document.querySelector('#owl-offer .owl-previous').disabled"),true);
    await choose('.owl-next',2);
    await choose('.owl-previous',1);
    // Both jumps skip a row, so an implementation that only sends the
    // immediate neighbours cannot pass by accidentally invoking next/prev.
    await choose('.owl-tracks button[data-track="'+ids[2]+'"]',3);
    assert.equal(await js(listener,"document.querySelector('#owl-offer .owl-next').disabled"),true);
    await choose('.owl-tracks button[data-track="'+ids[0]+'"]',1);
    await js(listener,"document.querySelector('#owl-offer .owl-list-toggle').click();true");
  }
  for (const [index,resource] of resources.entries()){
    const [code,slug]=resource.split(':');
    const url=origins[code]+slug;
    if(index) await run(`OwlPlaylist.playListItem(OwlPlaylist.parse('${url}'),state.room);true`);
    await wait("document.querySelectorAll('#owl-listen .owl-tracks button').length===3");
    // The channel playlist starts its first track automatically.
    if(index) await run("document.querySelector('#owl-listen .owl-tracks button').click();true");
    const levels=index?[40,60]:[28,28];
    const start=await checkPair(read,code+' auto join',levels,false,'1');
    await checkCard(1,code);
    await js(listener,`(()=>{
      const img=document.querySelector('#owl-offer .owl-disc');
      window.coverProbe={img,src:getComputedStyle(img).backgroundImage,changes:0};
      coverProbe.observer=new MutationObserver(records=>coverProbe.changes+=records.length);
      coverProbe.observer.observe(img,{attributes:true,attributeFilter:['style','class']});
      return true;
    })()`);
    assert.ok(await js(listener,`(()=>{
      const avatar=document.querySelector('.owl-member .studio-owl-icon');
      return avatar && getComputedStyle(avatar).backgroundImage.includes('winter.svg')===document.documentElement.classList.contains('new-year')
          && avatar.clientWidth===44 && avatar.clientHeight===44;
    })()`));
    assert.equal(guestRequests,0);
    const sliders=['#owl-listen .owl-level input','#owl-offer .owl-level input'];
    const set=async(i,n)=>{
      await volume(clients[i],sliders[i],n);
      levels[i]=n;
      const pair=await checkPair(read,code+' volume '+levels,levels,false,'1');
      assert.equal(pair[1].mic,start[1].mic);
      assert.ok(pair[1].raw>.002);
    };
    await set(0,0);await set(0,40);await set(1,0);await set(1,60);
    const buttons=['#owl-listen .owl-toggle','#owl-offer .owl-room-toggle'];
    for(const [i,pause] of [[1,true],[0,false],[0,true],[1,false]]){
      const selector=buttons[i]+':enabled[data-icon='+(pause?'pause':'play')+']';
      await waitFor(clients[i],`document.querySelector('${selector}')`,'Transport '+selector,6000);
      await js(clients[i],`document.querySelector('${selector}').click();true`);
      await checkPair(read,code+' '+(pause?'pause':'play')+' by '+i,levels,pause,'1');
      await sleep(500);
      await checkPair(read,code+' stable',levels,pause,'1');
      await checkCard(1,code);
      for (const [j,root] of ['#owl-listen','#owl-offer'].entries()) {
        await waitFor(clients[j],`document.querySelectorAll('${root} .room-companion').length===1 &&
          document.querySelector('${root} .owl-disc .room-companion[data-pose=soundtrack]')?.classList.contains('is-playing')===${!pause}`,'Sovon at disc '+root,4000);
      }
      assert.equal(await js(listener,`coverProbe.img===document.querySelector('#owl-offer .owl-disc') &&
        getComputedStyle(coverProbe.img).backgroundImage===coverProbe.src && coverProbe.changes===0`),true,code+' mascot must stay mounted through transport');
    }
    await js(listener,'coverProbe.observer.disconnect();delete window.coverProbe;true');
    if(code==='ya'){
      const guestPlay="document.querySelector('#owl-offer .owl-room-toggle:enabled[data-icon=play]')";
      const failed="document.querySelector('#owl-offer').innerText.includes('Не удалось запустить трек')";
      await run("document.querySelector('#owl-listen .owl-toggle').click();true");
      await checkPair(read,'before rejected play',levels,true,'1');
      rejectPlay=true;
      await run("document.querySelector('#owl-listen .owl-toggle').click();true");
      await waitFor(listener,failed+' && '+guestPlay,'Retry available to listener after rejected start',5500);
      assert.equal(rejectPlay,false);
      const measurement=await js(listener,`(async()=>{
        await document.fonts.ready;
        const panel=$('owl-offer'),hint=panel.querySelector(':scope > .owl-meta span');
        const saved=panel.style.cssText;
        try {
          panel.style.width='420px';
          const box=panel.getBoundingClientRect(),rect=hint.getBoundingClientRect();
          return {width:box.width,visible:hint.checkVisibility(),text:hint.textContent,
            client:[hint.clientWidth,hint.clientHeight],scroll:[hint.scrollWidth,hint.scrollHeight],
            inside:rect.left>=box.left-1 && rect.right<=box.right+1 && rect.bottom<=box.bottom+1};
        } finally {panel.style.cssText=saved;}
      })()`);
      console.log('Listener error at 420px',measurement);
      assert.equal(measurement.width,420);
      assert.equal(measurement.text,'Не удалось запустить трек. Попробуй ещё раз или выбери другой');
      assert.ok(measurement.visible && measurement.inside && measurement.client.every((size,index)=>
        size>0 && measurement.scroll[index]<=size+1),'Listener error clipped: '+JSON.stringify(measurement));
      await js(listener,guestPlay+'.click();true');
      await checkPair(read,'listener recovered from rejected play',levels,false,'1');
      assert.equal(await js(listener,failed),false);
      assert.equal(guestRequests,0);
    }
    await guestTransport(code,levels);
    await run("document.querySelectorAll('#owl-listen .owl-tracks button')[1].click();true");
    await checkPair(read,code+' second tone',levels,false,'2');
    await checkCard(2,code);
    await run("document.querySelectorAll('#owl-listen .owl-tracks button')[2].click();true");
    await checkPair(read,code+' switch',levels,false,'3');
    await checkCard(3,code);
    assert.equal(await devices[0].current(),'3');
    if(code==='zv'){
      simulateTimeout=true;
      await run("document.querySelectorAll('#owl-listen .owl-tracks button')[1].click();true");
      for(let i=0;i<60 && !reloads;i++)await sleep(100);
      assert.equal(reloads,1,'silent row triggered catalogue reload');
      await checkPair(read,'zv after forced stream timeout',levels,false,'2');
      assert.equal(reloads,1);
      assert.equal(await devices[0].current(),'2');
      await checkCard(2,code);
    }
    if(code==='ya'){
      const toggle="document.querySelector('#owl-offer .owl-sync-join').click();true";
      await js(listener,toggle);
      await waitFor(listener,`!state.room.session.musicHost && state.room.session.peers.get(${owner.user.id}).audio.roomMusic.muted`,'Disconnect from broadcast',4500);
      await js(listener,toggle);
      await checkPair(read,code+' rejoin',levels,false,'3');
      await checkCard(3,code);
      // The listener must render its local mascot and the current metadata even on a late join.
      await js(listener,'leaveRoomVoice();true');
      await waitFor(host,'!state.room.session.peers.has('+guest.user.id+')','Peer left',6000);
      await sleep(4500);
      await js(listener,'joinRoomVoice('+room.id+');true');
      await waitFor(listener,'state.room?.joined','Return to room',15000);
      await checkPair(read,code+' late join',levels,false,'3');
      await checkCard(3,code);
      await guestQueue(code,3);
      await screenshot(listener,'listener-late-join');
    }
    await screenshot(host,'voice-'+code);
    await screenshot(listener,'listener-'+code);
    await run("document.querySelector('#owl-listen .owl-close').click();true");
    await waitFor(listener,"!$('owl-offer').children.length && !state.room.session.musicHost",'End',6000);
    assert.ok(await run('!state.room.session.local.tracks.roomMusic'));
    assert.equal(guestRequests,0);
  }
  for(const d of devices)d.page.reset();
  // Uploaded music shares WebRTC's mic slot. Silence the fake mic so it cannot
  // make an empty or paused player look like a successful transmission.
  await run(`(async()=>{
    const local=state.room.session.local;
    local.tracks.mic.enabled=false;
    const data=Uint8Array.from(atob('${bytes.toString('base64')}'),c=>c.charCodeAt(0));
    await ChannelOwl.playLibrary(state.room,[new File([data],'signal.wav',{type:'audio/wav'})]);
    return true;
  })()`);
  await wait("state.room.session.local.music?.audio.currentTime>0.15");
  await waitFor(listener,"$('owl-live').offsetWidth && $('owl-gains').querySelector('input')",'Local viewer',6000);
  await run(`(()=>{
    const {gain,ctx,audio}=state.room.session.local.music;
    ${meter}
    gain.connect(meter);
    window.measure=()=>({rms:rms(),level:gain.gain.value,paused:audio.paused,t:audio.currentTime});
    return true;
  })()`);
  await js(listener,`(async()=>{
    const peer=state.room.session.peers.get(${owner.user.id});
    const audio=peer.audio.mic,ctx=new AudioContext({sinkId:{type:'none'}});
    ${meter}
    ctx.createMediaStreamSource(audio.srcObject).connect(meter);
    await ctx.resume();
    window.measure=()=>({rms:rms(),level:audio.volume,paused:audio.paused,muted:audio.muted,t:audio.currentTime,
      roomPaused:$('owl-gains').querySelector('.owl-room-toggle')?.dataset.action==='play'});
    return true;
  })()`);
  async function localCheck(label,paused,h,v){
    let a,b;
    for(let i=0;i<32;i++){
      await sleep(180);
      [a,b]=await Promise.all(clients.map(w=>js(w,'measure()')));
      if(a.paused===paused && b.roomPaused===paused && !b.paused && !b.muted &&
        Math.abs(a.level-h/100)<.001 && Math.abs(b.level-v/100)<.001 &&
        (paused || h===0 ? a.rms<.0002 : a.rms>.002) && (paused ? b.rms<.0002 : b.rms>.002)){
        console.log('WebRTC',label,JSON.stringify([a,b]));
        return;
      }
    }
    throw Error('WebRTC '+label+' '+JSON.stringify([a,b]));
  }
  await volume(listener,'#owl-gains input',60);
  await localCheck('both playing',false,40,60);
  await volume(host,'#owl-volume',0);
  await localCheck('host zero, remote signal',false,0,60);
  await volume(host,'#owl-volume',40);
  await volume(listener,'#owl-gains input',0);
  await localCheck('viewer zero, host signal',false,40,0);
  await volume(listener,'#owl-gains input',60);
  for(const [i,pause] of [[1,true],[0,false],[0,true],[1,false]]){
    await js(clients[i],i?"document.querySelector('#owl-gains .owl-room-toggle').click();true":"$('owl-pause').click();true");
    await localCheck((pause?'pause':'resume')+' by '+i,pause,40,60);
  }
  await run("$('owl-stop').click();true");
  await waitFor(listener,"!$('owl-live').offsetWidth",'Local stop',5000);
});
