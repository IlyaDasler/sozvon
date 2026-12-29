'use strict';
const assert=require('node:assert/strict');
const {protocol,ipcMain,session}=require('electron');
const {execFileSync}=require('node:child_process');
const {api,register,befriend,openClient,closeClient,runTest,js,waitFor,sleep,screenshot,SERVER}=require('./e2e-lib');
protocol.registerSchemesAsPrivileged([{scheme:'sozvon-preview',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true,corsEnabled:true}}]);
function fixture(){
  const file=require('node:path').join(process.env.SOZVON_E2E_USER_DATA,'film.webm');
  // Distinct frequency and colour in each interval. A blinking square verifies
  // that frames really change, even if a decoder presents repeated stills.
  const args=['-nostdin','-v','error','-n'];
  for(const [color,hz] of [['red',500],['lime',1000],['blue',1500]]) {
    args.push('-f','lavfi','-i','color='+color+':size=480x270:r=15:d=25',
              '-f','lavfi','-i','sine=frequency='+hz+':sample_rate=48000:duration=25');
  }
  args.push('-filter_complex',"[0:v][1:a][2:v][3:a][4:v][5:a]concat=n=3:v=1:a=1[clip][a];[clip]drawbox=x=0:y=0:w=128:h=128:color=white:t=fill:enable='lt(mod(t,0.5),0.25)'[v]",
    '-map','[v]','-map','[a]','-c:v','libvpx','-deadline','realtime','-cpu-used','8',
    '-pix_fmt','yuv420p','-g','15','-c:a','libopus','-b:a','48k','-f','webm',file);
  execFileSync('ffmpeg',args,{windowsHide:true,timeout:30000});
  return require('node:fs').readFileSync(file);
}

const calls=[0,0];
const video="document.querySelector('#owl-listen video')";
const url='https://media.example.org/show/test.webm';
const watch='#owl-offer .room-film video';
const toggle='.room-film-player .owl-room-toggle';
const volume='.room-film-player input[aria-label="Громкость"]';
const position='.room-film-player input[aria-label="Позиция"]';
const q=sel=>'document.querySelector('+JSON.stringify(sel)+')';
function isolate(i,clip){
  const ses=session.fromPartition('e2e-film-'+i);
  ses.webRequest.onBeforeRequest((req,next)=>{
    const target=new URL(req.url);
    const external=['http:','https:','ws:','wss:'].includes(target.protocol)&&target.hostname!==new URL(SERVER).hostname;
    if(external && target.href===url)calls[i]++;
    next({cancel:external});
  });
  ses.protocol.handle('sozvon-preview',req=>{
    if(new URL(req.url).searchParams.get('url')!==url)return new Response(null,{status:404});
    calls[i]++;
    // No listener can load the video itself, even if a duplicate player is opened.
    if(i!==0)return new Response(null,{status:403});
    const range=req.headers.get('range')?.match(/^bytes=(\d+)-(\d*)$/);
    const start=range?+range[1]:0,end=Math.min(clip.length-1,Number(range?.[2]||clip.length-1));
    if(start>end)return new Response(null,{status:416});
    const headers={'content-type':'video/webm','accept-ranges':'bytes','content-length':String(end-start+1),
      'access-control-allow-origin':'*','access-control-expose-headers':'Content-Range, Accept-Ranges'};
    if(range)headers['content-range']='bytes '+start+'-'+end+'/'+clip.length;
    return new Response(clip.subarray(start,end+1),{status:range?206:200,headers});
  });
}
async function installMeter(id){
  const ctx=new AudioContext();await ctx.resume();
  const analyser=ctx.createAnalyser();
  analyser.fftSize=4096;analyser.smoothingTimeConstant=0;
  let input,track;
  const canvas=document.createElement('canvas');canvas.width=32;canvas.height=18;
  const draw=canvas.getContext('2d',{willReadFrequently:true});
  window.readFilm=()=>{
    const s=state.room?.session;
    const peer=s?.peers?.get(id);
    const audio=peer?.audio?.roomMusic;
    const a=audio?.srcObject?.getAudioTracks()[0];
    const v=document.querySelector('.room-film-player video');
    const remote=s?.roomVideoTrack?.(id);
    const vt=v?.srcObject?.getVideoTracks()[0];
    const btn=document.querySelector('.room-film-player .owl-room-toggle');
    const sample={visible:v?.checkVisibility() && v.clientWidth>0 && v.clientHeight>0,players:document.querySelectorAll('.room-film-player video,#owl-listen video').length,
      same:!!remote&&remote===vt,ready:vt?.readyState,remoteVideo:!!remote,
      source:!!v?.getAttribute('src'),audioInVideo:v?.srcObject?.getAudioTracks().length,
      level:audio?.volume,mic:peer?.audio.mic?.volume,muted:audio?.muted||audio?.paused,
      transport:s?.constructor.name,clock:document.querySelector('.room-film-player input[aria-label="Позиция"]')?.value,
      button:btn?.dataset.icon||btn?.dataset.action||(/Продолжить|Воспроизвести/.test(btn?.ariaLabel)?'play':btn?.ariaLabel),
      paused:v?.paused,videoSize:[v?.videoWidth,v?.videoHeight]};
    if(a?.readyState==='live'){
      if(a!==track){
        track=a;input?.disconnect();
        input=ctx.createMediaStreamSource(new MediaStream([a]));input.connect(analyser);
      }
      const buf=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(buf);
      sample.raw=Math.sqrt(buf.reduce((sum,n)=>sum+n*n,0)/buf.length);
      const spectrum=new Float32Array(analyser.frequencyBinCount);analyser.getFloatFrequencyData(spectrum);
      sample.hz=Math.round(spectrum.indexOf(Math.max(...spectrum))*ctx.sampleRate/analyser.fftSize);
      sample.effective=sample.muted?0:sample.raw*sample.level;
    }else sample.effective=0;
    if(v?.readyState>=2 && v.videoWidth){
      draw.drawImage(v,0,0,32,18);
      const rgb=Array.from(draw.getImageData(16,9,1,1).data).slice(0,3);
      sample.color=Math.max(...rgb)>130 ? rgb.indexOf(Math.max(...rgb)):-1;
      sample.blink=draw.getImageData(2,2,1,1).data.slice(0,3).every(n=>n>165);
      const quality=v.getVideoPlaybackQuality();sample.frames=quality.totalVideoFrames-quality.droppedVideoFrames;
    }
    return sample;
  };
  return true;
}
async function waitSample(w,fn,label,timeout=8700){
  const start=Date.now();let last;
  do{
    last=await js(w,'readFilm()');
    if(fn(last))return last;
    await sleep(95);
  }while(Date.now()-start<timeout);
  throw Error(label+' '+JSON.stringify(last));
}
async function expectMedia(w,color,level){
  const match=m=>m.same && !m.paused && m.visible && m.players===1 && !m.source && !m.audioInVideo &&
    m.ready==='live' && m.color===color && !m.muted && m.raw>.005 && m.effective>.0001 &&
    Math.abs(m.hz-(color+1)*500)<55 && Math.abs(m.level-level)<.005;
  const before=await waitSample(w,match,'No synchronized video and audio');
  const after=await waitSample(w,m=>match(m)&&m.blink!==before.blink && m.frames>=before.frames+2,'No actual frame changes',3900);
  console.log('listener','signal',after.hz,'Hz, color',after.color,'volume',after.level,'rms',after.raw.toFixed(5));
  return after;
}
async function range(w,sel,value){
  const control=q(sel);
  await waitFor(w,control+'?.checkVisibility() && !'+control+'.disabled && +'+control+'.max>0','Enabled '+sel,5500);
  await js(w,'(()=>{const el='+control+';el.value='+value+';'+
    'for(const event of ["input","change"])el.dispatchEvent(new Event(event,{bubbles:true}));return true;})()');
}
async function click(w,sel){
  await waitFor(w,q(sel)+'?.checkVisibility() && !'+q(sel)+'.disabled','Clickable '+sel,5500);
  await js(w,q(sel)+'.click();true');
}
runTest(async()=>{
  ipcMain.handle('music-page:last',()=>null);
  ipcMain.handle('music-page:library',()=>({lists:[]}));
  const clip=fixture();
  for(const i of [0,1])isolate(i,clip);
  const a=await register('videoqa','Анна'), b=await register('videoqb','Борис');
  await befriend(a,b);
  const hub=await api('POST','/hubs',{name:'Просмотр'},a.token);
  await api('POST','/hubs/'+hub.id+'/invites',{userIds:[b.user.id]},a.token);
  await api('POST','/hub-invites/'+hub.id+'/accept',null,b.token);
  const room=await api('POST','/rooms',{name:'Фильм',kind:'voice',hubId:hub.id},a.token);
  await api('PUT','/hubs/'+hub.id+'/sovon',{enabled:true,replies:true,music:true,playlists:true},a.token);
  const clients=await Promise.all([a,b].map((u,i)=>openClient('film-'+i,u,undefined,{serverUrl:SERVER})));
  let [host,guest]=clients;
  async function openFilm(){
    for(const w of [host,guest]){
      w.webContents.setAudioMuted(true);
      w.setContentSize(1280,850);
      await js(w,`openHub(${hub.id});openRoomChat(${room.id});joinRoomVoice(${room.id});true`);
      await waitFor(w,'state.room?.joined','Join',15000);
    }
    await waitFor(guest,'state.room.session.peers.get('+a.user.id+')?.audio?.mic?.readyState>=2','RTC audio',18000);
    await js(guest,'('+installMeter.toString()+')('+a.user.id+')');
    await click(host,'#owl-invite');
    await waitFor(host,'state.room.owlInvited','Host',6000);
    await loadSource();
  }
  async function loadSource(){
    await click(host,'#owl-link');
    await waitFor(host,"document.querySelector('.ask-text-input')",'URL',4000);
    await js(host,"document.querySelector('.ask-text-input').value='"+url+"';document.querySelector('.ask-text-card [data-ok]').click();true");
    await click(host,'#owl-listen .owl-open');
    await waitFor(host,video+'?.readyState>=1','Decode metadata',7500);
  }
  await openFilm();
  await js(host,video+'.volume=.11;'+video+'.play().then(()=>true)');
  await waitFor(guest,q(watch)+'?.srcObject','Single incoming MediaStream',15500);
  await range(guest,volume,27);
  await expectMedia(guest,0,.27);
  const mic=(await js(guest,'readFilm()')).mic;
  await range(guest,volume,0);
  await waitSample(guest,m=>m.effective===0&&m.level===0&&m.mic===mic&&m.color===0,'Local mute');
  assert.equal(await js(host,video+'.volume'),.11);
  await range(guest,volume,27);
  await click(guest,'#owl-offer .owl-float');
  await waitFor(guest,q('.player-pop .room-film-player video')+'?.srcObject','Floating player',4000);
  await expectMedia(guest,0,.27);
  await screenshot(guest,'film-floating');
  for(const [w,pause] of [[guest,true],[host,false],[host,true],[guest,false]]){
    if(w===guest)await click(guest,toggle);
    else await js(host,video+(pause?'.pause();true':'.play().then(()=>true)'));
    await waitFor(host,video+'.paused==='+pause,'Host pause '+pause,4900);
    if(!pause){await expectMedia(guest,0,.27);continue;}
    // A remote live video need not be paused itself. Its image, clock and
    // audio must stay still once the jitter buffer has drained.
    await waitSample(guest,m=>m.button==='play' && m.effective<.0005,'Pause or silence');
    const time=await js(host,video+'.currentTime');
    await sleep(350);
    const before=await js(guest,'readFilm()');
    for(let i=0;i<6;i++){
      await sleep(133);
      const m=await js(guest,'readFilm()');
      assert.equal(m.button,'play');assert(m.effective<.0005,'Audio during pause');
      assert.equal(m.blink,before.blink,'Video motion during pause');
      assert.equal(m.clock,before.clock,'Clock during pause');
    }
    assert(Math.abs(await js(host,video+'.currentTime')-time)<.15,'Host advanced on pause');
  }
  for(const [w,sec,color] of [[guest,32,1],[host,58,2],[guest,3,0]]){
    if(w===host)await js(host,video+'.currentTime='+sec+';true');
    else await range(guest,position,sec*1000);
    await waitFor(host,'Math.abs('+video+'.currentTime-'+sec+')<5','Host seek '+sec,5000);
    await expectMedia(guest,color,.27);
    await waitSample(guest,m=>Math.abs(+m.clock-sec*1000)<5000,'Guest seek '+sec);
    assert.equal(await js(host,video+'.volume'),.11);
  }
  await click(host,'#owl-listen .owl-close');
  await waitFor(host,'!state.room.session.local.tracks.roomVideo && !state.room.session.local.tracks.roomMusic','Release source',5000);
  await waitFor(guest,'!document.querySelector("#owl-offer .room-film,.player-pop,.room-film-player")','Close guest and popout',6500);
  await waitSample(guest,m=>m.effective<.0005,'Audio after stop');
  // Restart both renderers in their original isolated storage partitions.
  // No volume or storage injection on reopen. Check both the controls and
  // actual received sound, including while only the host has muted playback.
  await Promise.all(clients.map(w=>js(w,'leaveRoomVoice();true')));
  for(const [i,w] of clients.entries()){
    const old=w.webContents.id;
    await closeClient(w);
    const fresh=await openClient('film-'+i,null);
    assert.notEqual(fresh.webContents.id,old);
    assert.equal(await js(fresh,'state.me.id'),[a,b][i].user.id);
    clients[i]=fresh;
  }
  [host,guest]=clients;
  await openFilm();
  assert.equal(await js(host,video+'.volume'),.11);
  assert.equal(await js(host,video+'.muted'),false);
  await js(host,video+'.play().then(()=>true)');
  await waitFor(guest,q(watch)+'?.srcObject','Reopened room video',15500);
  assert.equal(await js(guest,'+'+q(volume)+'.value'),27);
  await expectMedia(guest,0,.27);
  console.log('Reopened clients: host 11%, listener 27%');
  await js(host,video+'.muted=true;true');
  await waitFor(host,"OwlDeck.savedLevel('video')===0",'Host mute saved');
  assert.equal(await js(host,'OwlDeck.savedLevel()'),28,'video mute must not mute music');
  assert.equal(await js(guest,'OwlDeck.savedLevel()'),28,'video slider must not change music');
  await expectMedia(guest,0,.27);
  await click(host,'#owl-listen .owl-close');
  await waitFor(guest,'!document.querySelector(".room-film-player")','Close reopened film',6500);
  await loadSource();
  assert.equal(await js(host,video+'.muted'),true);
  await js(host,video+'.play().then(()=>true)');
  await waitFor(guest,q(watch)+'?.srcObject','Reopened while muted',15500);
  await expectMedia(guest,0,.27);
  console.log('Reopened film: host muted, listener 27%');
  await click(host,'#owl-listen .owl-close');
  await waitFor(guest,'!document.querySelector(".room-film-player")','Close muted film',6500);
  assert.ok(calls[0]>0 && calls[1]===0,'Source requests by client '+calls);
  console.log('Source requests by client',calls);
});
