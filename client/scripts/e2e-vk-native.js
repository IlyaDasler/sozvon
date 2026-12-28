'use strict';
// Opt-in integration check using a public video in two disposable client profiles.
const assert=require('node:assert/strict');
const path=require('node:path');
const {api,runTest,befriend,register,openClient,js,waitFor,sleep,screenshot}=require('./e2e-lib');
const {app,ipcMain,session,WebContentsView}=require('electron');
const base=process.env.SOZVON_TEST_ASAR || path.join(__dirname,'..');
const {createMusicPage}=require(path.join(base,'music-window'));
runTest(async()=>{
  assert(!app.commandLine.hasSwitch('no-sandbox'));
  const link=process.env.SOZVON_QA_VK_VIDEO;
  if (!link) return console.log('Live VK scenario requires SOZVON_QA_VK_VIDEO');
  assert.equal(process.env.E2E_SHOW,'1','Live VK requires visible windows');
  const item=require(path.join(base,'renderer/music-links')).parse(link);
  assert.ok(item?.vkVideo && app.commandLine.hasSwitch('mute-audio'));
  const account=await register('videoowner','Анна'),guest=await register('videoguest','Борис');
  const hub=await api('POST','/hubs',{name:'Зал'},account.token);
  await befriend(account,guest);
  await api('POST','/hubs/'+hub.id+'/invites',{userIds:[guest.user.id]},account.token);
  await api('POST','/hub-invites/'+hub.id+'/accept',null,guest.token);
  const room=await api('POST','/rooms',{name:'Голосовая',kind:'voice',hubId:hub.id},account.token);
  const a=await openClient('host',account),b=await openClient('viewer',guest);
  const players=new Map();
  const wait=(w,expr)=>waitFor(w,expr,expr,15000);
  for(const w of [a,b]){
    const ctx={w};
    class View extends WebContentsView {constructor(opts){super(opts);ctx.view=this;}}
    ctx.page=createMusicPage({session,WebContentsView:View});
    players.set(w.webContents.id,ctx);
    w.setBounds({width:1370,height:1030,x:w===a?0:955,y:0});
    await wait(w,'state.me && e2eeReady()');
    await js(w,"$('owl-tour').close();openHub("+hub.id+");openRoomChat("+room.id+");true");
  }
  ipcMain.handle('music-page:last',()=>null);
  ipcMain.handle('music-page:open',(ev,url,config)=>{
    const ctx=players.get(ev.sender.id);
    assert.ok(ctx && config.resource===item.resource);
    return ctx.page.open(url,ctx.w,config);
  });
  ipcMain.handle('music-page:clock',async(ev,id,cmd)=>{
    const ctx=players.get(ev.sender.id);
    const s=await ctx.page.clock(id,cmd);
    if(!cmd.action)ctx.sample=s;
    if(typeof s?.viewerRequest==='boolean')console.log('Native gesture',s.viewerRequest);
    if(cmd.action==='transport')console.log('Host received',cmd.playing);
    return s;
  });
  ipcMain.on('music-page:bounds',(e,id,rect)=>players.get(e.sender.id).page.place(id,rect));
  ipcMain.on('music-page:close',(e,id)=>players.get(e.sender.id).page.close(id));
  await js(a,"openHubSettings("+hub.id+",'sovon');true");
  await wait(a,"document.querySelector('.owl-role button')");
  await js(a,"document.querySelector('.owl-role button').click();true");
  for (const key of ['music','playlists','links']) {
    await wait(a,"document.querySelector('.owl-role [name="+key+"]')");
    await js(a,"document.querySelector('.owl-role [name="+key+"]').click();true");
    await wait(a,"hubById("+hub.id+").sovon?."+key);
  }
  for(const w of [a,b]){
    await js(w,"closeHubSettings();openRoomChat("+room.id+");joinRoomVoice("+room.id+");true");
    await wait(w,"state.room?.joined");
  }
  await js(a,"OwlPlaylist.fromChat("+room.id+","+JSON.stringify(item.url)+")");
  await wait(a,"document.querySelector('#owl-listen .owl-sync')");
  await js(a,"document.querySelector('#owl-listen .owl-sync').click();true");
  const host=players.get(a.webContents.id),viewer=players.get(b.webContents.id);
  const check=async(test,label)=>{
    for(let i=0;i<100;i++){
      await sleep(180);
      if(test()){console.log(label,host.sample?.position,viewer.sample?.position);return;}
    }
    throw Error(label+' '+JSON.stringify([host,viewer].map(({sample})=>({
      playing:sample?.playing,position:sample?.position,waiting:sample?.waiting
    }))));
  };
  const both=playing=>host.sample?.playing===playing && viewer.sample?.playing===playing;
  await check(()=>host.view?.getVisible() && viewer.view?.getVisible(),'Initial connection');
  await sleep(3500);
  for(const w of [a,b])assert.ok(await js(w,"!document.querySelector('.owl-web-controls :is(.owl-toggle,.owl-room-toggle)')"));
  const click=async ctx=>{
    const wc=ctx.view.webContents;
    ctx.w.focus();
    wc.focus();
    await sleep(250);
    const {height}=ctx.view.getBounds();
    wc.sendInputEvent({type:'mouseMove',x:125,y:105});
    await sleep(110);
    wc.sendInputEvent({type:'mouseMove',x:30,y:height-27});
    await sleep(300);
    const inspect=()=>wc.executeJavaScriptInIsolatedWorld(997,[{code:`(()=>{
      const roots=globalThis.videoRoots?.roots || [];
      const root=roots.find(r=>r.querySelector('video.player-media')) || roots.find(r=>r.querySelector('[aria-label="Смотреть"]'));
      if (!root) return {missing:true,roots:globalThis.videoRoots?.roots.map(r=>r.host.nodeName),videos:document.querySelectorAll('video').length,loaded:document.readyState};
      const label=root.querySelector('video.player-media')?.paused!==false?'Смотреть':'Приостановить';
      for(const btn of root.querySelectorAll('button,[role=button]')){
        if(btn.getAttribute('aria-label')!==label)continue;
        const r=btn.getBoundingClientRect();
        const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
        if(r.width && btn.contains(root.elementFromPoint(x,y)))return {x,y};
      }
      // In compact mode VK covers the controls with a recommendations panel.
      const close=document.elementFromPoint(innerWidth-26,26)?.closest('button,[role=button]');
      if(close && close.innerText.trim()==='Закрыть') return {close:true,x:innerWidth-26,y:26};
      return {missing:true,label,btn:[...root.querySelectorAll('button,[role=button]')].slice(0,3).map(n=>[n.getAttribute('aria-label'),n.clientWidth,n.clientHeight])};
    })()`}]);
    let pos=await inspect();
    for(let i=0;pos.missing && i<48;i++){
      await sleep(350);
      if(i%4===3) wc.sendInputEvent({type:'mouseMove',x:26+i%3,y:ctx.view.getBounds().height-24});
      pos=await inspect();
    }
    if(pos.close){
      for(const type of ['mouseMove','mouseDown','mouseUp'])wc.sendInputEvent({type,x:pos.x,y:pos.y,button:'left',clickCount:1});
      await sleep(600);
      wc.sendInputEvent({type:'mouseMove',x:26,y:height-24});
      await sleep(350);
      pos=await inspect();
    }
    assert.ok(!pos.close && !pos.missing,'VK control visible '+JSON.stringify(pos));
    for(const type of ['mouseMove','mouseDown','mouseUp']){
      wc.sendInputEvent({type,...pos,button:'left',clickCount:1});
      await sleep(100);
    }
  };
  await click(host);
  await check(()=>both(true) && viewer.sample.position>2000,'VK playback');
  await sleep(550);
  await screenshot(a,'vk-host-tools');
  await js(b,"document.querySelector('#owl-offer .owl-float').click();true");
  await wait(b,"document.querySelector('.player-pop .owl-screen')?.offsetWidth>200");
  await sleep(750);
  await screenshot(b,'vk-pop');
  await click(viewer);
  await check(()=>both(false) && Math.abs(host.sample.position-viewer.sample.position)<200,'Viewer pause');
  await js(b,"document.querySelector('.pop-return').click();true");
  await sleep(900);
  await click(viewer);
  await check(()=>both(true),'Viewer resume');
  const before=host.sample.position;
  a.minimize();
  await sleep(4500);
  assert.ok(a.isMinimized());
  a.restore();
  await check(()=>both(true) && host.sample.position>before+3100,'Minimize and restore');
  await click(host);
  await check(()=>both(false) && Math.abs(host.sample.position-viewer.sample.position)<200,'Host pause');
  assert.ok(await js(a,"!document.querySelector('#owl-listen .owl-sync').offsetWidth"));
  await js(a,"document.querySelector('#owl-listen .owl-close').click();true");
  await wait(b,"!$('owl-offer').children.length");
});
