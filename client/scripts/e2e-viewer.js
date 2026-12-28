'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {ipcMain,screen}=require('electron');
const {clientRoot}=require('./e2e-client-root');
const {api,register,befriend,openClient,runTest,js,waitFor,sleep,SERVER,screenshot}=require('./e2e-lib');
const {createPipWindow}=require(path.join(clientRoot,'pip-window.js'));
const {isSafePipFrameData}=require(path.join(clientRoot,'pip-bridge-policy.js'));

runTest(async()=>{
  const a=await register('screenqa','Анна'), b=await register('screenqb','Борис');
  await befriend(a,b);
  const hub=await api('POST','/hubs',{name:'Просмотр'},a.token);
  await api('POST','/hubs/'+hub.id+'/invites',{userIds:[b.user.id]},a.token);
  await api('POST','/hub-invites/'+hub.id+'/accept',null,b.token);
  const room=await api('POST','/rooms',{name:'Демонстрация',kind:'voice',hubId:hub.id},a.token);
  const [host,guest]=await Promise.all([a,b].map((u,i)=>openClient('screen-'+i,u,clientRoot,{serverUrl:SERVER})));
  for (const w of [host,guest]){
    await js(w,`openHub(${hub.id});openRoomChat(${room.id});joinRoomVoice(${room.id});true`);
    await waitFor(w,'state.room?.joined','Join',15000);
  }
  // Send a real video stream, without capturing the user's desktop.
  await js(host,`(()=>{
    const c=document.createElement('canvas');c.width=1280;c.height=536;
    const g=c.getContext('2d');let n=0;
    window.paintTimer=setInterval(()=>{
      g.fillStyle='#15394b';g.fillRect(0,0,c.width,c.height);g.fillStyle='#76e3ca';g.fillRect(++n%1250,220,32,96);
      g.font='36px sans-serif';g.fillText('Созвон   ·   Проверка трансляции',320,160);
    },50);
    activeSession().local.replace('screen',c.captureStream(20).getVideoTracks()[0]);return true;
  })()`);
  const key='u'+a.user.id+':screen';
  await waitFor(guest,`voiceTiles().some(t=>t.key==='${key}')`,'Screen offer',12000);
  await js(guest,`activeSession().setWatching(${a.user.id},true);true`);
  await waitFor(guest,`voiceTiles().some(t=>t.key==='${key}' && t.video)`,'Receiving screen',12000);
  const visible=process.env.E2E_SHOW==='1';
  let popup,caller,frames=0,fail=false;
  ipcMain.removeHandler('pip:open');
  ipcMain.handle('pip:open',async(e,opts)=>{
    if (fail) return {ok:false};
    caller=e.sender;
    popup=createPipWindow(caller.getOwnerBrowserWindow(),opts.bounds,visible);
    await popup.loadFile(path.join(clientRoot,'renderer','pip.html'));
    const r=popup.getBounds(),area=screen.getDisplayMatching(r).workArea;
    console.log('PiP bounds',r,'display',area,'always on top',popup.isAlwaysOnTop());
    assert.ok(r.x<area.x+area.width && r.y<area.y+area.height && r.x+r.width>area.x && r.y+r.height>area.y);

    return {ok:true};
  });
  ipcMain.on('pip:frame',(e,data)=>{
    if(e.sender===caller && popup && !popup.isDestroyed() && isSafePipFrameData(data)){
      frames++;popup.webContents.send('pip:frame',data);
    }
  });
  ipcMain.on('pip:close',e=>{
    if(popup && !popup.isDestroyed() && e.sender===popup.webContents) {
      caller.send('pip:closed',popup.getBounds());popup.destroy();
    }
  });
  for (const [win,id] of [[host,'me:screen'],[guest,key]]) {
    const run=s=>js(win,s);
    const wait=(s,label)=>waitFor(win,s,label,6000);
    const click=async name=>{
      const pos=await run(`(()=>{
        const el=$('fullview-${name}'),r=el.getBoundingClientRect();
        const x=Math.floor(r.left+r.width/2),y=Math.floor(r.top+r.height/2);
        if(!el.contains(document.elementFromPoint(x,y)))throw Error('Button obscured '+el.id);
        return {x,y};
      })()`);
      for(const type of ['mouseMove','mouseDown','mouseUp'])win.webContents.sendInputEvent({type,...pos,button:'left',clickCount:1});
      await sleep(180);
    };
    await run(`store.set('pip:bounds',{x:90000,y:80000,width:480,height:300});openFullView('${id}');true`);
    await wait("$('fullview-video').videoWidth>0",'Video');
    await screenshot(win,'viewer-'+id.replace(':','-'));
    await click('screen');
    await wait("document.fullscreenElement===$('fullview') && $('fullview-screen').ariaLabel==='Вернуть в окно'",'Fullscreen');
    assert.ok(win.isFullScreen());
    await click('screen');
    await wait('!document.fullscreenElement && !!fullView','Restore');
    await click('screen');
    await wait('!!document.fullscreenElement','Fullscreen again');
    frames=0;
    await click('float');
    await wait('!fullView && !document.fullscreenElement && pipActive','Native floating');
    await waitFor(popup,"document.querySelector('#pip-image').naturalWidth>0",'Picture',6000);
    await sleep(280);
    if (visible) await sleep(900);
    console.log('After frames:',popup.isVisible(),popup.isAlwaysOnTop());
    assert.ok(frames>2);
    if (visible) assert.ok(popup.isVisible() && popup.isAlwaysOnTop());
    console.log(id,'frames',frames);
    await js(popup,"document.querySelector('#pip-close').click();true");
    await wait('!floatView && !pipActive && !pipTimer','Close native floating');
    await run(`openFullView('${id}');true`);
    await click('exit');
    await wait('!fullView && !$("fullview-video").srcObject','Exit');
    assert.ok(await run(`voiceTiles().find(t=>t.key==='${id}').video.readyState==='live'`));
  }
  fail=true;
  await js(host,"openFullView('me:screen');$('fullview-float').click();true");
  await waitFor(host,"$('stream-float-video').videoWidth>0 && !$('stream-float').classList.contains('hidden')",'Inline fallback',4000);
  await js(host,"$('stream-float-restore').click();true");
  await waitFor(host,"fullView==='me:screen'",'Return from floating',4000);
  await js(host,"clearInterval(window.paintTimer);activeSession().local.replace('screen',null);true");
  await waitFor(host,'!fullView','Stop',4000);
});
