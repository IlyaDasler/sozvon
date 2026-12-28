'use strict';
const assert=require('node:assert/strict');
const {protocol}=require('electron');
const {execFileSync}=require('node:child_process');
const {api,register,befriend,openClient,runTest,js,waitFor,sleep,screenshot}=require('./e2e-lib');
protocol.registerSchemesAsPrivileged([{scheme:'sozvon-preview',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
runTest(async()=>{
  // Small non-musical video generated for this run. Real Chromium decoder, seekable ranges.
  require("electron").ipcMain.handle("music-page:last",()=>null);
  const file=require("node:path").join(process.env.SOZVON_E2E_USER_DATA,"film.webm");
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=480x270:rate=15','-f','lavfi','-i','sine=frequency=600','-t','36','-c:v','libvpx','-deadline','realtime','-g','15','-c:a','libopus','-f','webm',file],{windowsHide:true,maxBuffer:16000000});
  const clip=require("node:fs").readFileSync(file);
  const a=await register('videoqa','Анна'), b=await register('videoqb','Борис');
  await befriend(a,b);
  const hub=await api('POST','/hubs',{name:'Просмотр'},a.token);
  await api('POST','/hubs/'+hub.id+'/invites',{userIds:[b.user.id]},a.token);
  await api('POST','/hub-invites/'+hub.id+'/accept',null,b.token);
  const room=await api('POST','/rooms',{name:'Фильм',kind:'voice',hubId:hub.id},a.token);
  await api('PUT','/hubs/'+hub.id+'/sovon',{enabled:true,replies:true,music:true,playlists:true},a.token);
  const url='https://media.example.org/show/test.webm';
  for(const i of [0,1]){
    require('electron').session.fromPartition('e2e-film-'+i).protocol.handle('sozvon-preview',req=>{
      if(new URL(req.url).searchParams.get('url')!==url)return new Response(null,{status:404});
      const range=req.headers.get('range')?.match(/^bytes=(\d+)-(\d*)$/);
      const start=range?+range[1]:0,end=Math.min(clip.length-1,Number(range?.[2]||clip.length-1));
      const headers={'content-type':'video/webm','accept-ranges':'bytes','content-length':String(end-start+1)};
      if(range)headers['content-range']='bytes '+start+'-'+end+'/'+clip.length;
      return new Response(clip.subarray(start,end+1),{status:range?206:200,headers});
    });
  }
  const clients=await Promise.all([a,b].map((u,i)=>openClient('film-'+i,u)));
  const [host,guest]=clients;
  for(const w of clients){
    w.webContents.setAudioMuted(true);
    await js(w,`openHub(${hub.id});openRoomChat(${room.id});joinRoomVoice(${room.id});true`);
    await waitFor(w,'state.room?.joined','Join',15000);
  }
  const v="document.querySelector('#owl-listen video')";
  const all=async(condition,label)=>Promise.all(clients.map(w=>waitFor(w,`(()=>{const v=${v};return Boolean(v && !v.error && (${condition}))})()`,label,7000)));
  await js(host,"$('owl-invite').click();true");
  await waitFor(host,'state.room.owlInvited','Host',5000);
  await js(host,"$('owl-link').click();true");
  await waitFor(host,"document.querySelector('.ask-text-input')",'URL',4000);
  await js(host,`document.querySelector('.ask-text-input').value='${url}';document.querySelector('.ask-text-card [data-ok]').click();true`);
  await waitFor(host,"document.querySelector('#owl-listen .owl-open')",'Open',4000);
  await js(host,"document.querySelector('#owl-listen .owl-open').click();true");
  await waitFor(host,v+"?.readyState>=1",'Metadata',7000);
  await js(host,v+'.play().then(()=>true)');
  await waitFor(host,v+'?.readyState>=2','Decode host',7000);
  await waitFor(guest,"$('owl-resume').offsetWidth",'Watch',6000);
  await js(guest,"$('owl-resume').querySelector('button').click();true");
  await all('v.videoWidth===480 && !v.paused && v.currentTime>.4','Both decoding');
  for(const [i,w] of clients.entries())await js(w,v+'.volume='+(i ? .27 : .11)+';true');
  await js(guest,"document.querySelector('#owl-listen .owl-float').click();true");
  await waitFor(guest,"$('owl-listen').classList.contains('owl-floating')",'Video floating',4000);
  await screenshot(guest,'film-floating');
  // The media clock can run with a frozen picture. Count actual frames sent
  // for presentation on both clients, excluding drops, also while floating.
  const snapshot=()=>Promise.all(clients.map(w=>js(w,`(()=>{
    const video=${v},q=video.getVideoPlaybackQuality();
    return {time:video.currentTime,frames:q.totalVideoFrames-q.droppedVideoFrames,volume:video.volume};
  })()`)));
  for (const [i,pause] of [[1,true],[0,false],[0,true],[1,false]]) {
    const start=Date.now();
    await js(clients[i],v+(pause?'.pause();true':'.play().then(()=>true)'));
    await all('v.paused==='+pause,'Common pause '+i);
    console.log('client',i,pause?'pause':'resume',Date.now()-start,'ms');
    const before=await snapshot();
    await sleep(900);
    await all('v.paused==='+pause,'Stable pause '+i);
    const after=await snapshot();
    for(const [k,sample] of after.entries()){
      assert.equal(sample.volume,k ? .27 : .11);
      const delta=sample.time-before[k].time,frames=sample.frames-before[k].frames;
      console.log('client',k,'time delta',delta,'frame delta',frames);
      assert.ok(pause?Math.abs(delta)<.3:delta>.35,'Time change '+delta);
      assert.ok(pause?frames<=1:frames>=4,'Presented frames '+frames+' on client '+k);
    }
  }
  await js(host,v+'.currentTime=12;true');
  await all('v.currentTime>=11 && v.currentTime<16','Seek');
  await js(host,"OwlPlaylist.close();true");
  await waitFor(guest,"!$('owl-listen').children.length",'Stop',5000);
});
