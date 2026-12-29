'use strict';
const assert = require('node:assert/strict');
const {ipcMain} = require('electron');
const {api, js, openClient, register, runTest, screenshot, SERVER, waitFor} = require('./e2e-lib');

// Use the real playlist dialogs and a disposable channel without loading any provider.
runTest(async () => {
  assert.equal(new URL(SERVER).hostname, '127.0.0.1');
  const owner=await register('mixlayout','Илья');
  const create=(route,body)=>api('POST',route,body,owner.token);
  const hub=await create('/hubs',{name:'Музыка'});
  const room=await create('/rooms',{name:'Эфир',kind:'voice',hubId:hub.id});
  const base='/hubs/'+hub.id;
  await api('PUT',base+'/sovon',{enabled:true,replies:true,music:true,playlists:true},owner.token);
  const name='Подборка'.repeat(10);
  await api('PUT',base+'/music/import',{name,links:[{label:name,resource:'ya:album/823'}]},owner.token);
  const files=(await create(base+'/music',{name:'Файлы'})).lists.find(l=>l.name==='Файлы');
  const library=require('../music-lists').createLibrary(()=> 'b'.repeat(64),()=>process.env.SOZVON_E2E_USER_DATA,require('../safe-storage'));
  ipcMain.handle('music-page:library',(_event,change)=>library(change));
  const win=await openClient('mix-layout',owner,undefined,{serverUrl:SERVER});
  const run=script=>js(win,script);
  const wait=expr=>waitFor(win,expr,expr,10000);
  await win.webContents.insertCSS('*{animation:none!important;transition:none!important}');
  win.setContentSize(820,540);
  async function checkLayout(channel) {
    for (const zoom of [1,1.25,1.5,1.75,2]) {
      win.webContents.setZoomFactor(zoom);
      await wait('Math.abs(innerWidth-820/'+zoom+')<2');
      const problem=await run(`(()=>{
        const channel=${channel};
        const card=document.querySelector(channel?'#music-library':'.mixes .modal-card');
        for(const el of [card,...card.querySelectorAll('section,.music-list-head,.mix-line,.mix-entry,.mix-rows,.mix-pair')]){
          if(el.scrollWidth>el.clientWidth+1)return 'overflow '+el.className;
        }
        if(channel){
          const button=card.querySelector('.music-list-head .music-online-play');
          const section=button.closest('section');
          if(section.querySelector('details').open || section.querySelector('.music-link-editor').checkVisibility())return 'expanded';
          if(button.textContent!=='Включить для канала' || section.querySelectorAll('.music-online-play').length!==1)return 'action';
          const title=section.querySelector('b');
          if(title.offsetHeight>Math.ceil(parseFloat(getComputedStyle(title).lineHeight)*4))return 'narrow title';
          button.scrollIntoView({block:'center'});
          const r=button.getBoundingClientRect();
          if(!button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))return 'covered';
        }else{
          const input=card.querySelector('.mix-url'),label=card.querySelector('.mix-label');
          if(input.offsetWidth!==label.offsetWidth || input.offsetHeight!==label.offsetHeight || !input.offsetWidth)return 'unequal inputs';
          if(card.querySelectorAll('.mix-entry [data-action=trash]').length!==2)return 'remove buttons';
        }
        return null;
      })()`);
      assert.equal(problem,null,'playlist layout '+zoom+'x / '+problem);
      await screenshot(win,(channel?'channel':'personal')+'-mix-'+Math.round(zoom*100));
    }
    win.webContents.setZoomFactor(1);
    await wait('innerWidth===820');
  }
  await run("showFriendsTab('all');$('sovon-friend').click();true");
  await wait('state.sovonOpen');
  await run('MusicLists.open().then(()=>true)');
  await run(`document.querySelector('.mixes form input').value='${name}';document.querySelector('.mixes form').requestSubmit();true`);
  await wait("!!document.querySelector('.mixes .mix-url')");
  assert.ok(await run("document.activeElement.matches('.mix-url')"));
  await run(`(()=>{
    const url=document.querySelector('.mix-url');
    url.value='https://zvuk.com/track/72 https://music.yandex.ru/album/823';
    url.dispatchEvent(new Event('input'));
    const labels=document.querySelectorAll('.mix-label');
    labels[0].value='${name}';labels[1].value='Альбом';
    document.querySelector('.mix-add').click();
    return true;
  })()`);
  await wait("document.querySelectorAll('.mix-entry').length===2");
  await checkLayout(false);
  await run("document.querySelector('.mix-grip').focus();true");
  for(const [key,index] of [['ArrowDown',2],['ArrowUp',1]]) {
    await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'${key}'}));true`);
    await wait(`document.querySelector('.mix-entry:nth-child(${index}) b').textContent==='${name}'`);
    assert.ok(await run(`document.activeElement.matches('.mix-entry:nth-child(${index}) .mix-grip')`));
  }
  await run("document.activeElement.closest('.mix-entry').querySelector('[data-action=trash]').click();true");
  await wait("document.querySelectorAll('.mix-entry').length===1");
  assert.equal((await library()).lists[0].entries[0].label,'Альбом');
  await run(`document.querySelector('.mixes').close();openHub(${hub.id});openRoomChat(${room.id});joinRoomVoice(${room.id});true`);
  await wait('state.room?.joined && !state.room.owlInvited');
  await run("$('owl-library').click();true");
  await wait("!!document.querySelector('#music-library .music-online-play')");
  // Two silent local WAVs exercise a whole-list launch before Sovon is invited.
  await run(`(()=>{
    const bytes=new ArrayBuffer(80044), view=new DataView(bytes);
    for (const [offset,s] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) {
      for (let i=0;i<s.length;i++) view.setUint8(offset+i,s.charCodeAt(i));
    }
    for (const [p,n] of [[4,80036],[16,16],[24,8000],[28,8000],[40,80000]]) view.setUint32(p,n,true);
    for (const [p,n] of [[20,1],[22,1],[32,1],[34,8]]) view.setUint16(p,n,true);
    new Uint8Array(bytes,44).fill(128);
    const dt=new DataTransfer();
    for (const name of ['a.wav','b.wav']) dt.items.add(new File([bytes],name,{type:'audio/wav'}));
    const picker=document.querySelector('#music-library [data-list="${files.id}"] input[type=file]');
    picker.files=dt.files;
    picker.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await wait("!document.querySelector('.music-body').inert && document.querySelectorAll('.music-file-name').length===2");
  assert.ok(await run(`!state.room.owlInvited && document.querySelectorAll('.music-file-play').length===1 &&
    document.querySelector('.music-list-head .music-file-play').textContent==='Включить для канала'`));
  await checkLayout(true);
  await run("document.querySelector('.music-file-play').click();true");
  await wait("!$('music-library').open && state.room.owlInvited && state.room.session.local.music?.queue.length===1");
  await run("$('owl-stop').click();true");
  await wait('!state.room.session.local.music');
});
