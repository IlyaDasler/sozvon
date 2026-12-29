'use strict';
// Opt-in catalogue UI check, disposable clients only. No playback, no credentials,
// no remote media. The unredacted input links stay outside the repository and logs.
const {app,session,WebContentsView,BrowserWindow,ipcMain}=require('electron');
const {api,register,openClient,runTest,js,waitFor,screenshot,sleep}=require('./e2e-lib');
const {clientRoot}=require('./e2e-client-root');
const {createMusicPage}=require(require('node:path').join(clientRoot,'music-window.js'));
const assert=require('node:assert/strict');
runTest(async()=>{
  assert(!app.commandLine.hasSwitch('no-sandbox'));
  if(!process.env.E2E_CATALOGUE) return;
  const links=JSON.parse(process.env.E2E_CATALOGUE || '{}');
  assert.deepEqual(Object.keys(links).sort(),['vk','ya','zv']);
  const account=await register('playerqa','Тест');
  const hub=await api('POST','/hubs',{name:'Студия'},account.token);
  const room=await api('POST','/rooms',{name:'Музыка',kind:'voice',hubId:hub.id},account.token);
  const win=await openClient('catalogue',account);
  win.setContentSize(1280,800);
  const run=s=>js(win,s);
  const wait=expr=>waitFor(win,expr,'Интерфейс плеера '+expr,12000);
  await wait('state.me && e2eeReady()');
  let login,latest,albumView;
  const albumOnly=process.env.E2E_LOGIN_ONLY==='album';
  const zvOnly=process.env.E2E_CATALOGUE_ZV_ONLY==='1';
  const profiles=new Map();
  const player=createMusicPage({session:{fromPartition(id,options){
    if (profiles.has(id)) return profiles.get(id);
    const s=session.fromPartition(id,options);
    const before=s.webRequest.onBeforeRequest.bind(s.webRequest);
    if(zvOnly){
      const onError=s.webRequest.onErrorOccurred.bind(s.webRequest);
      s.webRequest.onErrorOccurred=handler=>onError(r=>{
        if(r.resourceType==='script' || r.resourceType==='mainFrame')
          console.log('Catalogue request failed',r.resourceType,new URL(r.url).hostname,r.error);
        handler(r);
      });
    }
    s.webRequest.onBeforeRequest=h=>before((q,cb)=>{
      if (!['mainFrame','script','stylesheet','image','xhr','font','webSocket','other','subFrame'].includes(q.resourceType) ||
        /\.(m3u8|aac|ogg|mp3|wav|mp4|flac|m4a|ts|opus|m4s|mpd|webm)(\?|$)|audio_stream|playback-token|\/stream\/|\/get-mp3\/|playback-info|musicstorage|music-stor|audio-cdn|audio\.vk|useraudio|\/streaming\//i.test(q.url)) return cb({cancel:true});
      h(q,result=>{
        if(q.resourceType==='mainFrame' && result.cancel)console.log('Frame blocked',new URL(q.url).origin);
        cb(result);
      });
    });
    profiles.set(id,s);
    return s;
  }},WebContentsView:class extends WebContentsView{constructor(opts){
    super(opts);
    if (zvOnly) {
      const wc=this.webContents;
      const start=Date.now();
      for (const event of ['dom-ready','did-finish-load','did-start-loading','did-stop-loading','render-process-gone']) {
        wc.on(event,()=>console.log('Catalogue lifecycle',event,Date.now()-start));
      }
    }
    if(albumOnly)albumView=this;
    this.webContents.on('did-fail-load',(_e,code,_desc,url,main)=>{
      if(main)console.log('Catalogue navigation error',code,URL.canParse(url)?new URL(url).origin:'-');
    });
    this.webContents.on('did-navigate',(_e,url,status)=>console.log('Catalogue navigation',new URL(url).origin,status));
  }},
  BrowserWindow:class extends BrowserWindow{constructor(opts){
    super({...opts,show:false});login=this;
    this.webContents.on('did-fail-load',(_e,code,_desc,url,main)=>{
      if(main)console.log('Login navigation error',code,URL.canParse(url)?new URL(url).origin:'-');
    });
    this.webContents.on('did-navigate',(_e,url,status)=>console.log('Login navigation',new URL(url).origin,status));
  }}});
  player.account('https://example.org','catalogue');
  ipcMain.handle('music-page:last',()=>null);
  ipcMain.handle('music-page:open',(_ev,url,cfg)=>{latest=null;return player.open(url,win,cfg)});
  ipcMain.handle('music-page:clock',async(_ev,id,cmd)=>{
    assert(!cmd.action);
    latest=await player.clock(id,cmd);
    return latest;
  });
  ipcMain.on('music-page:bounds',(_e,id,r)=>player.place(id,r));
  ipcMain.on('music-page:close',(_e,id,handoff)=>player.close(id,handoff));
  ipcMain.handle('music-page:status',()=>player.status());
  ipcMain.handle('music-page:connect',(_e,code)=>player.connect(code,win));
  await run("showFriendsTab('all');$('sovon-nav').click();true");
  await wait('state.sovonOpen');
  const problems=[];
  for(const area of albumOnly && process.env.E2E_VOICE_ONLY==='1'?['owl-listen']:process.env.E2E_LOGIN_ONLY==='cold'?[]:(process.env.E2E_LOGIN_ONLY && !albumOnly)?['personal-online']:['personal-online','owl-listen']){
    if(area==='owl-listen'){
      await run("openHub("+hub.id+");openRoomChat("+room.id+");openHubSettings("+hub.id+",'sovon');true");
      await wait("document.querySelector('.owl-role button')");
      await run("document.querySelector('.owl-role button').click();true");
      await wait("document.querySelector('.owl-role input')");
      for(const key of ['music','playlists']){
        await run("document.querySelector('.owl-role [name="+key+"]').click();true");
        await wait("hubById("+hub.id+").sovon?."+key+" && !document.querySelector('.owl-role').inert");
      }
      await run("closeHubSettings();joinRoomVoice("+room.id+");true");
      await wait("state.room?.joined && $('owl-invite').offsetWidth");
      await run("$('owl-invite').click();true");
      await wait('state.room.owlInvited');
    }
    for(const [code,url] of Object.entries(links)){
      if(zvOnly && code!=='zv')continue;
      if(process.env.E2E_LOGIN_ONLY && code!==(albumOnly?'ya':'zv'))continue;
      assert(['ya','vk','zv'].includes(code));
      assert.equal(new URL(url).hostname,{ya:'music.yandex.ru',vk:'vk.ru',zv:'zvuk.com'}[code]);
      console.log('Opening',area,code);
      latest=null;
      if(area==='personal-online') await run("$('sovon-music').click();document.querySelector('.personal-link').click();true");
      else await run("$('owl-link').click();true");
      await wait("document.querySelector('.ask-text-input')");
      await run("document.querySelector('.ask-text-input').value="+JSON.stringify(url)+";document.querySelector('.ask-text-card [data-ok]').click();true");
      if(area==='owl-listen'){
        await wait("document.querySelector('#owl-listen .owl-sync')");
        await run("document.querySelector('#owl-listen .owl-sync').click();true");
      }
      const root="document.getElementById('"+area+"')";
      await wait(root+".querySelector('.owl-deck')");
      for(let j=0;j<35;j++){
        await sleep(1000);
        if(zvOnly && j%5===0)console.log('Catalogue clock',j,JSON.stringify({failed:latest?.failed,loading:latest?.loading,
          restoring:latest?.restoring,waiting:latest?.waiting,cdnError:latest?.cdnError,challenge:latest?.challenge,count:latest?.queue?.length}));
        if(latest?.failed || latest?.challenge || latest?.denied || (j>=8 && latest?.queue?.length))break;
      }
      const report=await run("(()=>{const d="+root+".querySelector('.owl-deck'),q=d.querySelector('.owl-tracks'),b=d.querySelector('.owl-list-toggle');if(!b.disabled&&q.hidden)b.click();q.scrollTop=q.scrollHeight;const rows=[...q.querySelectorAll('button')];return {ids:rows.map(n=>n.dataset.track),count:rows.length,distinct:new Set(rows.map(n=>n.dataset.track)).size,visible:!!q.offsetWidth,overflow:d.scrollWidth>d.clientWidth+1,missing:rows.filter(n=>!n.querySelector('b').textContent).length,disabled:d.querySelector('.owl-toggle').disabled,feedback:!!d.querySelector('.owl-feedback').textContent}})()");
      if(albumOnly && report.count){
        const controls=await Promise.race([sleep(5000).then(()=>-1),albumView.webContents.executeJavaScriptInIsolatedWorld(997,[{code:`(()=>{
          const rows=new Set(Array.from(document.querySelectorAll('a[href*="/track/"]'),link=>
            link.closest('li,[class*="HorizontalCardContainer"],[class*="TrackCard"],[role=row]')).filter(Boolean));
          return [...rows].filter(row=>row.querySelector('button[aria-label^="Воспроизведение"]:not(:disabled)')?.offsetWidth).length;
        })()`}])]);
        console.log('Album row controls',controls);
        if(controls<report.count)problems.push(area+' missing album Play buttons');
      }
      const inOrder=report.ids.every((id,i)=>latest?.queue?.[i]?.id===id);
      delete report.ids;
      const stats={inOrder,lengths:latest?.queue?.filter(r=>r.duration>0).length,firstLength:latest?.queue?.[0]?.duration};
      console.log(code,JSON.stringify({report,stats,queue:latest?.queue?.length,failed:latest?.failed,challenge:latest?.challenge,auth:latest?.auth,denied:latest?.denied}));
      if(!report.visible || report.missing || report.overflow || !report.count || stats.lengths!==report.count || report.disabled ||
         report.count!==latest?.queue?.length || !inOrder || latest?.failed)
        problems.push(area+' '+code);
      if(report.visible){
        await screenshot(win,area+'-'+code);
        assert(await run(root+".querySelector('.owl-list-toggle').click();"+root+".querySelector('.owl-tracks').hidden"));
      }
      await run(area==='personal-online'?'OwlPlaylist.closePersonal();true':'OwlPlaylist.close();true');
      await sleep(550);
    }
  }
  if(albumOnly || process.env.E2E_CATALOGUE_ONLY==='1'){player.reset();assert.deepEqual(problems,[]);return;}
  if(process.env.E2E_LOGIN_ONLY==='probe'){
    player.reset();
    player.account('https://example.org','catalogue');
    let state=(await player.status()).zv;
    for(let i=0;i<42 && state==='checking';i++){
      await sleep(500);
      state=(await player.status()).zv;
    }
    console.log('Restored anonymous Zvuk profile',state);
    player.reset();
    assert.ok(['guest','verifyZvuk'].includes(state),'Expected a guest profile or an explicit challenge');
    if(state==='verifyZvuk')throw new Error('Zvuk requires a manual check, guest verification is incomplete');
    assert.deepEqual(problems,[]);
    return;
  }
  await run("openSettings('services');true");
  await wait("document.querySelectorAll('.owl-connect').length>=3");
  await run("document.querySelectorAll('.owl-connect')[2].click();true");
  for(let i=0;i<32;i++){
    await sleep(1000);
    const status=(await player.status()).zv;
    if(i%5===0)console.log('Zvuk login',i+1,status,'overlay',login?.contentView.children.length);
    if(status==='zvukHome' || status==='loginFailed' || status==='zvukId')break;
  }
  const wc=login?.webContents;
  const origin=()=>wc && !wc.isDestroyed() && URL.canParse(wc.getURL()) && new URL(wc.getURL()).origin;
  if(origin()==='https://zvuk.com' && (await player.status()).zv==='zvukHome'){
    // Only the public guest button. Never fill in, read or submit any fields.
    await wc.executeJavaScriptInIsolatedWorld(997,[{code:`Array.from(document.querySelectorAll('button,a,[role=button]')).find(b=>b.getClientRects().length && b.innerText.trim()==='Войти')?.click();true`}],true);
  }
  let form=false;
  for(let i=0;i<40;i++){
    await sleep(350);
    const status=(await player.status()).zv;
    if(status==='loginFailed' || status==='challenge')break;
    if(origin()!=='https://id.zvuk.com' || status!=='zvukId' || login.contentView.children.length)continue;
    form=await wc.executeJavaScriptInIsolatedWorld(997,[{code:`Array.from(document.querySelectorAll('input[type=tel],input[autocomplete=tel]')).some(n=>n.getClientRects().length && !n.disabled)`}]).catch(()=>false);
    if(form)break;
  }
  console.log('Zvuk ID', (await player.status()).zv,'phone form visible',form);
  if(!form)problems.push('Zvuk ID phone form');
  player.reset();
  assert.deepEqual(problems,[]);
});
