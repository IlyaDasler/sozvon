'use strict';
// Disposable local profiles only. No real service or hardware is involved.
const assert=require('node:assert/strict');
const {ipcMain,BrowserWindow}=require('electron');
const {runTest,register,openClient,js,waitFor,sleep}=require('./e2e-lib');
runTest(async()=>{
  const account=await register('volume','Проверка');
  const guest=await register('separate','Гость');
  // Keep the Electron process alive across the last client window closing.
  const owner=new BrowserWindow({show:false});
  let win;
  const run=expr=>js(win,expr);
  const wait=expr=>waitFor(win,expr,'Плеер '+expr,9000);
  let current;
  ipcMain.handle('music-page:last',()=>null);
  ipcMain.handle('music-page:open',()=>true);
  ipcMain.handle('music-page:clock',(_event,_id,cmd)=>{
    if(cmd.volume!==undefined)current=cmd.volume;
    return {playing:true,position:13000,duration:185000,track:'-500_1',queue:[{id:'-500_1',title:'Проверка'}]};
  });
  const slider="document.querySelector('#personal-online .owl-level input')";
  async function open(user){
    win=await openClient('volume',user);
    win.setContentSize(1280,800);
    await wait('state.me && e2eeReady()');
    assert.equal(await run('state.me.id'),user.user.id);
    await run("showFriendsTab('all');$('sovon-nav').click();true");
    await wait("state.sovonOpen && !$('sovon-input').disabled");
    await run("$('sovon-music').click();document.querySelector('.personal-link').click();true");
    await wait("document.querySelector('.ask-text-input')");
    await run("document.querySelector('.ask-text-input').value='https://vk.ru/music/playlist/-500_12_personal';document.querySelector('.ask-text-card [data-ok]').click();true");
    await wait("document.querySelector('#personal-online .owl-toggle')?.disabled===false");
  }
  async function check(n){
    await wait(slider+".value==='"+n+"' && OwlDeck.savedLevel()==="+n+" && document.querySelector('#personal-online .owl-level span').textContent==='"+n+"%'");
    for(let i=0;i<30 && current!==n/100;i++)await sleep(100);
    assert.equal(current,n/100);
    console.log('Slider + display + storage + IPC',n);
  }
  await open(account);
  const pos=await run("(()=>{const r="+slider+".getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:r.width}})()");
  assert.ok(pos.w>30);
  function mouse(type,x){
    win.webContents.sendInputEvent({type,button:'left',clickCount:1,x,y:pos.y,modifiers:['leftButtonDown']});
  }
  mouse('mouseDown',pos.x);
  mouse('mouseUp',pos.x);
  await sleep(200);
  const half=Number(await run(slider+'.value'));
  assert.ok(Math.abs(half-50)<=2,'click midpoint '+half);
  await check(half);
  mouse('mouseDown',pos.x);
  mouse('mouseMove',pos.x-Math.round(pos.w/2));
  mouse('mouseUp',pos.x-Math.round(pos.w/2));
  await check(0);
  // Only the hidden, disposable renderer receives keyboard focus.
  const driver=win.webContents.debugger;
  driver.attach();
  await driver.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  await run(slider+'.focus();true');
  for(const [key,n,code] of [['End',100,35],['Home',0,36],['ArrowRight',1,39],['ArrowRight',2,39],['ArrowLeft',1,37]]){
    for(const type of ['rawKeyDown','keyUp'])await driver.sendCommand('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code});
    await check(n);
  }
  driver.detach();
  win.destroy();
  await open(guest);
  await check(28);
  win.destroy();
  await open(account);
  await check(1);
  console.log('Reopened profile + account isolation OK');
  await run(`window.OwlPlaylist.closePersonal();
    const bytes=new ArrayBuffer(12044), view=new DataView(bytes);
    for(const [offset,str] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) for(let i=0;i<str.length;i++)view.setUint8(offset+i,str.charCodeAt(i));
    for(const [offset,n] of [[4,12036],[16,16],[24,8000],[28,8000],[40,12000]])view.setUint32(offset,n,true);
    for(const [offset,n] of [[20,1],[22,1],[32,1],[34,8]])view.setUint16(offset,n,true);
    new Uint8Array(bytes,44).fill(128);
    const dt=new DataTransfer();
    for(const name of ['First.wav','Second.wav'])dt.items.add(new File([bytes],name,{type:'audio/wav'}));
    if($('personal-player').classList.contains('hidden'))$('sovon-music').click();
    $('personal-files').files=dt.files;$('personal-files').dispatchEvent(new Event('change'));true`);
  for(const name of ['First','Second']){
    await wait("$('personal-player').classList.contains('playing') && $('personal-now').textContent.includes('"+name+"')");
    assert.equal(await run("$('personal-volume').value"),'1');
  }
  await wait("!$('personal-player').classList.contains('playing')");
  owner.destroy();
  console.log('Auto-advance + final stop OK');
});
