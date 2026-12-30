'use strict';
const assert = require('node:assert/strict');
const { api, runTest, befriend, register, openClient, js, waitFor, screenshot, sleep } = require('./e2e-lib');
// A separate Electron process has no access to the first device's vault.
async function freshDevice(username) {
  const login = await api('POST','/login',{username,password:'test-pass-1'});
  const win = await openClient('owl-fresh',login);
  await js(win,"showFriendsTab('all');$('sovon-friend').click();true");
  await waitFor(win,"!$('sovon-input').disabled && $('sovon-feed').textContent.includes('YouTube') && $('sovon-feed').textContent.includes('Я Совон') && $('sovon-feed').textContent.includes('старая переписка')","Восстановление диалога после входа",15000);
  await js(win,"$('sovon-input').value='Привет';$('sovon-form').requestSubmit();true");
  await waitFor(win,"!$('sovon-input').disabled && $('sovon-feed').textContent.includes('О чём поговорим')","Ответ на новом устройстве");
  win.setContentSize(1280,920);
  await sleep(650);
  await screenshot(win,'sovon-fresh');
}
async function checkDevice(username) {
  const fs = require('node:fs'), path = require('node:path');
  const root = process.env.SOZVON_E2E_USER_DATA;
  const result = path.join(root,'second-result.json');
  const env = {...process.env, E2E_RESULT_FILE:result, E2E_SOVON_LOGIN:username,
    SOZVON_E2E_DEVICE_KEY:'sovon-device-2', SOZVON_E2E_USER_DATA:fs.mkdtempSync(path.join(root,'clean-')),
    SOZVON_E2E_SESSION_DATA:fs.mkdtempSync(path.join(root,'data-'))};
  const child = require('node:child_process').spawn(process.execPath,['--no-sandbox','--disable-gpu','scripts/e2e-entry.js'],
    {env,windowsHide:true,stdio:'inherit',timeout:55000});
  const [code] = await require('node:events').once(child,'exit');
  assert.equal(code,0);
  assert.equal(JSON.parse(fs.readFileSync(result,'utf8')).status,'passed');
}
runTest(async () => {
  if (process.env.E2E_SOVON_LOGIN) return freshDevice(process.env.E2E_SOVON_LOGIN);
  const account = await register('sovon', 'Анна');
  const hub = await api('POST','/hubs',{name:'Высота'},account.token);
  const observer = await register('owlsilent','Вера');
  await befriend(account, observer);
  await api('POST','/hubs/'+hub.id+'/invites',{userIds:[observer.user.id]},account.token);
  await api('POST','/hub-invites/'+hub.id+'/accept',null,observer.token);
  const guest = await register('owlguest','Борис');
  await befriend(account, guest);
  await api('POST', '/hubs/'+hub.id+'/invites', {userIds:[guest.user.id]}, account.token);
  await api('POST', '/hub-invites/'+hub.id+'/accept', null, guest.token);
  const room = await api('POST','/rooms',{name:'Голосовая',kind:'voice',hubId:hub.id},account.token);
  const third = await openClient('owlsilent',observer);
  const second = await openClient('owlguest',guest);
  const win = await openClient('sovon', account);
  const run = script => js(win, script);
  const checkActions=(w,where)=>waitFor(w,`(()=>{
    const row=document.querySelector('${where} .player-tools');
    if(!row)return false;
    const buttons=[...row.querySelectorAll('button')].filter(n=>n.offsetWidth);
    const rects=buttons.map(n=>n.getBoundingClientRect()).sort((a,b)=>a.left-b.left);
    return buttons.length>=('${where}'==='#owl-offer'?1:2) && buttons.every(b=>b.ariaLabel && b.querySelector('svg') && !b.innerText.trim())
      && rects.every((r,i)=>Math.abs(r.top-rects[0].top)<2 && r.width>=26 && (!i||r.left>=rects[i-1].right+1));
  })()`,'Иконки в один ряд '+where,3500);
  const wait = expr => waitFor(win, expr, 'Чат с Совоном ' + expr, 10000);
  win.setContentSize(1280, 800);
  await wait('state.me && e2eeReady()');
  await waitFor(second,'state.me && e2eeReady()','Второй клиент',15000);
  await waitFor(third,'state.me && e2eeReady()','Наблюдатель',15000);
  await js(third,`openHub(${hub.id});openRoomChat(${room.id});true`);
  const mix = process.env.E2E_OWL_MIX || 'RDaBcDeFgHiJk';
  assert.match(mix,/^RD[\w-]{11}$/);
  await run("showFriendsTab('all');true");
  await run("openProfileCard(state.me.id, document.querySelector('#studio-tools .avatar')); true");
  for (const expanded of [true,false]) {
    await sleep(250);
    const pos=await run(`(() => {
      const b=document.querySelector('#profile-card .expand-profile'), r=b.getBoundingClientRect();
      return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),region:getComputedStyle(b).getPropertyValue('app-region') || getComputedStyle(b).getPropertyValue('-webkit-app-region')};
    })()`);
    assert.equal(pos.region,'no-drag');
    for (const type of ['mouseDown','mouseUp']) win.webContents.sendInputEvent({type,button:'left',clickCount:1,x:pos.x,y:pos.y});
    await wait(`document.querySelector('#profile-card:not(.hidden) .expand-profile')?.ariaExpanded==='${expanded}' && ($('profile-card').offsetWidth>400)===${expanded}`);
  }
  await run("closeProfileCard();true");
  const checkSidebar = async () => {
    const aligned = await run(`(() => {
      const row = $('sovon-nav'), friends = $('friends-nav');
      const a = row.getBoundingClientRect(), b = friends.getBoundingClientRect();
      const tag = row.querySelector('.sovon-tag').getBoundingClientRect();
      const parent = $('home-nav').getBoundingClientRect();
      const labelX = el => el.querySelector('.name').getBoundingClientRect().left;
      return a.width > 0 && a.left === b.left && a.right === b.right &&
        a.left - parent.left >= 8 && parent.right - a.right >= 8 &&
        a.top - b.bottom >= 4 && a.right - tag.right >= 8 &&
        labelX(row) === labelX(friends) && row.scrollWidth <= row.clientWidth;
    })()`);
    assert.ok(aligned, 'Совон и Друзья должны иметь одинаковые отступы');
  };
  await checkSidebar();
  await run("$('sovon-nav').click();true");
  await wait("state.sovonOpen && !$('sovon-input').disabled");
  await checkSidebar();
  await sleep(350);
  await screenshot(win, 'sovon-start');
  await run("$('sovon-prompts').firstElementChild.click();true");
  await wait("$('sovon-feed').textContent.includes('tlgrm.ru')");
  await wait("!$('sovon-input').disabled");
  const history = () => api('GET','/sovon/history',null,account.token);
  const firstPage = await history();
  assert.equal(firstPage.last,1);
  assert.ok(firstPage.sealed && !JSON.stringify(firstPage).includes('tlgrm.ru'));
  assert.equal(await run("JSON.stringify(localStorage).includes('tlgrm.ru')"), false);
  await run("store.setSecret('sovon:'+encodeURIComponent(Api.base)+':'+state.me.id,[{mine:true,text:'старая переписка'},{text:'старый ответ'}])");
  await run("window.SovonChat.reset();selectContact(null,{sovon:true});true");
  await wait("!$('sovon-input').disabled && $('sovon-feed').textContent.includes('старая переписка')");
  assert.equal((await history()).last,2);
  assert.equal(await run("localStorage.getItem('sovon:'+encodeURIComponent(Api.base)+':'+state.me.id)"), null);
  await run("goBack();true");
  assert.equal(await run("state.sovonOpen"), false);
  await run("goForward();true");
  assert.equal(await run("state.sovonOpen"), true);
  await run("$('sovon-input').value='Кто ты?';$('sovon-form').requestSubmit();true");
  await wait("$('sovon-feed').textContent.includes('Я Совон')");
  await sleep(250);
  assert.equal(await run("$('sovon-feed').lastChild.lastChild.textContent"),'Я Совон');
  await run("$('sovon-input').value='А если честно?';$('sovon-form').requestSubmit();true");
  await wait("!$('sovon-input').disabled && $('sovon-feed').textContent.includes('А если честно?')");
  assert.equal(await run("$('sovon-feed').lastChild.lastChild.textContent"),'Я Совон');
  await screenshot(win, 'sovon-reply');
  const originalSize = win.getContentSize();
  win.setContentSize(1660,990);
  await wait("document.querySelector('.companion-side').offsetWidth > 100");
  assert.ok(await run("document.querySelector('.companion-side').getBoundingClientRect().right < $('sovon-feed').getBoundingClientRect().left"));
  await run("$('sovon-input').value='Пишу';$('sovon-input').dispatchEvent(new Event('input'));true");
  await wait("$('sovon-dialog').dataset.pose==='listen'");
  for (const [draft,pose] of [['Почему?','curious'],['Подмигни','wink'],['Ого!','wow'],['С Новым годом','party'],['Спокойной ночи','sleep']]) {
    assert.equal(await run(`$('sovon-input').value=${JSON.stringify(draft)};$('sovon-input').dispatchEvent(new Event('input'));$('sovon-dialog').dataset.pose`),pose);
  }
  await run("$('sovon-input').value='Давай поговорим о погоде?';$('sovon-input').dispatchEvent(new Event('input'));true");
  await wait("$('sovon-dialog').dataset.pose==='weather' && document.querySelector('.companion-side .owl-weather').offsetWidth>0 && $('sovon-dialog').querySelector('.chat-head .muted').textContent==='О погоде'");
  await run("SovonCompanion.begin('Привет!',false);true");
  await wait("$('sovon-dialog').dataset.pose==='think'");
  await wait("$('sovon-dialog').dataset.pose==='typing'");
  await run("SovonCompanion.finish(true);$('sovon-input').value='';true");
  await wait("$('sovon-dialog').dataset.pose==='hello'");
  await sleep(350);
  await screenshot(win,'sovon-chat-98');
  await run("window.qaQuotaGet=Api.get;window.qaLeft=20;Api.get=function(u,...args){return u==='/sovon/limits'?Promise.resolve({windowSeconds:3600,limit:60,remaining:window.qaLeft*3,resetSeconds:window.qaLeft===20?0:1738,free:window.qaFree||'available'}):window.qaQuotaGet.call(this,u,...args)};true");
  for (const [left,energy] of [[20,'awake'],[12,'relaxed'],[7,'tired'],[2,'dozing'],[0,'asleep']]) {
    await run(`window.qaLeft=${left};window.dispatchEvent(new Event('online'));true`);
    await wait(`$('sovon-dialog').dataset.energy==='${energy}' && $('sovon-percent').textContent==='${left*5}%'`);
    await sleep(720);
    assert.ok(await run("$('sovon-meter').getBoundingClientRect().right<$('sovon-input').getBoundingClientRect().left && document.querySelector('.perch-track').getBoundingClientRect().top>document.querySelector('.companion-side').getBoundingClientRect().bottom-20"));
    if (!left) assert.equal(await run("document.querySelector('.companion-side .owl-zzz').textContent"),'ZZZZZ');
    await screenshot(win,'sovon-104-'+energy);
  }
  await run("$('sovon-quota').dispatchEvent(new PointerEvent('pointerenter'));true");
  const firstTime=await run("$('sovon-reset').textContent");
  assert.ok(firstTime.includes('Можно снова написать через'));
  await wait(`$('sovon-reset').textContent!==${JSON.stringify(firstTime)}`);
  await run("$('sovon-quota').dispatchEvent(new PointerEvent('pointerleave'));true");
  await run("window.qaFree='unavailable';window.qaLeft=20;window.dispatchEvent(new Event('online'));true");
  await wait("$('sovon-reset').textContent.includes('по техническим причинам')");
  assert.ok(await run("$('sovon-dialog').dataset.energy==='unknown' && $('sovon-percent').textContent==='—' && !$('sovon-quota-used').textContent"));
  await run("Api.get=window.qaQuotaGet;window.dispatchEvent(new Event('online'));true");
  for (const [line,pose] of [['Спасибо!','thanks'],['Мне грустно','comfort'],['Спасибо, но не получилось','comfort'],['Ахаха','joy'],['Слушаем музыку','music']]) {
    assert.equal(await run(`SovonCompanion.begin(${JSON.stringify(line)},false);SovonCompanion.finish(true);$('sovon-dialog').dataset.pose`),pose);
  }
  win.setContentSize(1050,760);
  await wait("!document.querySelector('.companion-side').offsetWidth && document.querySelector('.companion-avatar .sovon').offsetWidth>0");
  win.setContentSize(...originalSize);
  await run("$('sovon-input').value='Расскажи про чужие ключи';$('sovon-form').requestSubmit();true");
  await wait("$('sovon-status').textContent.includes('закрытая информация')");
  assert.equal(await run("$('sovon-feed').textContent.includes('чужие ключи')"),false);
  await run(`$('sovon-input').value='https://youtube.com/playlist?list=${mix}&playnext=1&si=example';$('sovon-form').requestSubmit();true`);
  await wait("$('sovon-feed').textContent.includes('YouTube') && !$('sovon-feed').querySelector('iframe')");
  await sleep(220);
  await wait("!$('sovon-input').disabled");
  assert.equal(await run("$('sovon-dialog').dataset.pose"),'music');
  assert.ok(await run(`$('sovon-feed').textContent.includes('Сохранил ссылку в нашей переписке.') &&
    !$('sovon-feed').textContent.includes('В голосовую') && !$('sovon-feed').querySelector('.owl-to-voice')`));
  assert.ok(await run("!$('sovon-feed').querySelector('.owl-playlist a')"));
  await screenshot(win,'sovon-link');
  assert.equal(await run("$('owl-tour').open"),false);
  for(const expected of [true,false]){
    assert.equal(await run("SovonGuide.start(state.me.id).then(()=>$('owl-tour').open)"),expected);
    if(expected) await run("$('owl-tour').close();true");
    await sleep(120);
  }
  const {ipcMain}=require('electron');
  ipcMain.handle('music-page:browsers',()=>({engine:'builtin',available:[]}));
  let connected=false;
  ipcMain.handle('music-page:connect',(_e,code)=>connected=code==='ya');
  ipcMain.handle('music-page:status',()=>({ya:connected?'connected':'guest',vk:'connected',zv:'offline',sp:'saved'}));
  await run("openSettings('services');true");
  await wait("document.querySelector('.owl-connection[data-status=connected]') && $('music-services-tab').querySelector('svg')?.clientWidth>0");
  assert.equal(await run("document.querySelectorAll('.owl-forget:not([hidden])').length"),2);
  assert.ok(await run("document.querySelector('.owl-connection[data-status=guest]').closest('.owl-service-row').querySelector('.owl-forget').hidden"));
  await run("$('settings').getAnimations({subtree:true}).filter(a=>Number.isFinite(a.effect?.getTiming().iterations)).forEach(a=>a.finish());true");
  await sleep(1400);
  await wait("document.querySelectorAll('.owl-service-row img.owl-brand').length===4 && [...document.querySelectorAll('.owl-service-row img.owl-brand')].every(n=>n.complete && n.naturalWidth>=76)");
  assert.ok(await run("providerBadge('yandex').querySelector('img')?.src.endsWith('/studio/brands/yandex-id.svg')"));
  assert.ok(await run(`(() => {
    const rows=[...document.querySelectorAll('.owl-service-row')];
    if (rows.length!==4 || rows.some(row=>!row.querySelector('img.owl-brand')?.clientWidth)) return false;
    const row=document.querySelector('.owl-connection[data-status=saved]').closest('.owl-service-row');
    const [login,logout]=[...row.querySelectorAll('button')].map(b=>b.getBoundingClientRect());
    return login.width>0 && logout.width>0 && Math.abs(login.top-logout.top)<1 &&
      logout.left-login.right>=4 && logout.left-login.right<=12 && Math.abs(row.getBoundingClientRect().right-logout.right)<=1;
  })()`),'Service icons and grouped actions');
  await screenshot(win,'sovon-services107');
  await run("document.querySelector('.owl-connection[data-status=guest]').closest('.owl-service-row').querySelector('.owl-connect').click();true");
  await wait("document.querySelectorAll('.owl-connection[data-status=connected]').length===2");
  assert.ok(connected);
  ipcMain.removeHandler('music-page:status');
  ipcMain.handle('music-page:status',()=>({ya:'connected',vk:'connected',zv:'connected',sp:'connected'}));
  await run("closeSettings();openSettings('services');true");
  await wait("document.querySelectorAll('.owl-connection[data-status=connected]').length===4");
  assert.ok(await run(`[...document.querySelectorAll('.owl-service-row')].every(row=>
    row.querySelector('.owl-connection').textContent==='Подключено' &&
    row.querySelector('.owl-connect').hidden && !row.querySelector('.owl-forget').hidden &&
    row.querySelector('.owl-forget').textContent==='Выйти')`),'Same confirmed login badge for all services');
  await sleep(600);
  await screenshot(win,'services-confirmed');
  ipcMain.removeHandler('music-page:connect');
  await run("closeSettings();true");
  ipcMain.removeHandler('music-page:status');
  assert.ok(await run(`(async()=>{
    const host=document.createElement('div'),calls=[];
    host.style.cssText='position:fixed;inset:10px;overflow:auto';
    document.body.append(host);
    const api=window.OwlSurface.mount(host,crypto.randomUUID(),{url:'https://vk.ru/music/playlist/10_1',catalogue:true,
      control:async(action,d)=>{calls.push([action,d.track,d.index]);return {changed:true}}});
    try {
      const queue=Array.from({length:50},(_,i)=>({id:'10_'+(i+1),title:'Запись '+i}));
      const sample={track:'10_1',playing:true,position:1300,duration:30000,queue};
      api.update(sample);
      host.querySelector('.owl-list-toggle').click();
      const list=host.querySelector('.owl-tracks');
      const key=k=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
      list.querySelector('button').focus();
      key('End');key('ArrowUp');
      const button=document.activeElement,top=list.scrollTop;
      if(button.dataset.track!=='10_49' || !top || calls.length)return false;
      api.update({...sample,queue:queue.map(r=>({...r,artist:'Band'}))});
      if(document.activeElement!==button || list.scrollTop!==top)return false;
      button.click();
      return calls.length===1 && calls[0].join()==='pick,10_49,48';
    } finally {api.remove();host.remove()}
  })()`),'Keyboard selection and scroll stay inside the player on metadata updates');
  assert.ok(await run(`(async()=>{
    const host=document.createElement('div');
    document.body.append(host);
    const calls=[],queue=Array.from({length:5},(_,i)=>({id:String(i+1),title:'Запись '+(i+1),duration:197000}));
    const api=window.OwlSurface.mount(host,crypto.randomUUID(),{url:'https://music.yandex.ru/album/10974683',catalogue:true,
      control:async(action,details)=>{calls.push([action,details.track]);return {changed:true}}});
    const clock=Date.now;
    try{
      const data={track:'5',position:0,playing:false,queue,linked:true,duration:197000};
      for (const track of [undefined,'previous-album']) {
        api.update({...data,track,position:18000,duration:205000});
        if(host.querySelector('.owl-time').textContent!=='0:00 / 3:17' ||
            host.querySelector('.owl-progress input').value!=='0' || calls.length)return false;
      }
      api.update(data);
      host.querySelector('.owl-deck .owl-toggle').click();
      await Promise.resolve();
      Date.now=()=>clock()+5000;
      api.update(data);
      api.update({waiting:true,loading:true});
      api.update(data);
      if(calls.length!==2 || calls[1][0]!=='reload')return false;
      api.update({...data,returned:true,queue:queue.slice(0,3)});
      if(calls.length!==2)return false;
      api.update({...data,queue:[...queue].reverse()});
      if(calls[2]?.join()!=='pick,5')return false;
      Date.now=()=>clock()+7000;
      api.update(data);
      Date.now=()=>clock()+15000;
      api.update(data);
      const message=host.querySelector('.owl-feedback');
      if(!message.textContent.includes('Повторить') || message.textContent.includes('доступ'))return false;
      host.querySelector('.owl-deck .owl-retry').click();
      await Promise.resolve();
      api.update({...data,returned:true});
      if(calls.map(c=>c[0]).join()!=='resume,reload,pick,resume,reload,pick' ||
          calls.some(([action,id])=>action!=='reload' && id!=='5'))return false;
      api.update({...data,playing:true,position:1200,duration:196800});
      const seek=host.querySelector('.owl-progress input'),timer=host.querySelector('.owl-time');
      if(timer.textContent!=='0:01 / 3:17')return false;
      seek.value='52000';
      seek.dispatchEvent(new Event('input'));
      if(timer.textContent!=='0:52 / 3:17')return false;
      seek.dispatchEvent(new Event('blur'));
      api.update({...data,position:0,duration:100});
      if(timer.textContent!=='0:00 / 3:17')return false;
      host.querySelector('.owl-deck .owl-toggle').click();
      Date.now=()=>clock()+20000;
      api.update(data);
      if(calls.at(-1)[0]!=='reload')return false;
      api.cancelStart();
      api.update({...data,returned:true});
      if(calls.length!==8 || !host.querySelector('.owl-deck .owl-retry').hidden || message.textContent)return false;
      host.querySelector('.owl-list-toggle').click();
      const choose=id=>host.querySelector('button[data-track="'+id+'"]').click();
      for (const id of ['2','4','1','5','3']) {
        choose(id);
        choose(id);
        await Promise.resolve();
        if(calls.at(-1).join()!=='pick,'+id)return false;
        api.update({...data,track:id,playing:true,position:850});
        if(host.querySelector('[aria-current=true]')?.dataset.track!==id || message.textContent)return false;
      }
      choose('1');
      choose('3');
      await Promise.resolve();
      api.update({...data,track:'3',playing:true,position:1200});
      if(calls.length!==15 || calls.at(-1).join()!=='pick,3' || message.textContent)return false;
      choose('5');
      await Promise.resolve();
      for (const ms of [22000,25500,32000]) {
        Date.now=()=>clock()+ms;
        // A parallel range request is still healthy. A previous timeout
        // must not restart this transfer, even at position zero.
        api.update({...data,buffering:true,receiving:true,streamTimeout:ms===25500});
        if(calls.length!==16 || !message.textContent.includes('загружает'))return false;
      }
      host.querySelector('.owl-previous').click();
      await Promise.resolve();
      api.update({...data,track:'4',playing:true,position:1300});
      if(calls.length!==17 || calls.at(-1).join()!=='pick,4' || message.textContent)return false;
      choose('5');
      await Promise.resolve();
      api.update({...data,buffering:true});
      Date.now=()=>clock()+35000;
      api.update(data);
      if(calls.length!==19 || calls.at(-1).join()!=='resume,5')return false;
      // When all range requests stall, recover once even if the page
      // still reports buffering. A second timeout must offer manual Retry.
      const stalled={...data,buffering:true,streamTimeout:true,receiving:false};
      Date.now=()=>clock()+40000;
      api.update(stalled);
      api.update(stalled);
      if(calls.length!==20 || calls.at(-1)[0]!=='reload')return false;
      api.update({...data,returned:true,queue:[...queue].reverse()});
      if(calls.length!==21 || calls.at(-1).join()!=='pick,5')return false;
      Date.now=()=>clock()+45000;
      api.update(stalled);
      if(calls.length!==21 || host.querySelector('.owl-deck .owl-retry').hidden ||
          !message.textContent.includes('прервалось'))return false;
      api.update({...data,playing:true,position:1300});
      return calls.length===21 && host.querySelector('.owl-deck .owl-retry').hidden &&
        !message.textContent && timer.textContent==='0:01 / 3:17';
    }finally{Date.now=clock;api.remove();host.remove()}
  })()`),'Recover a stalled album once, keep the exact row on retry and respect room pause');
  assert.ok(await run(`(async()=>{
    const host=document.createElement('div'),calls=[],clock=Date.now;
    let reads=0;
    document.body.append(host);
    const api=window.OwlSurface.mount(host,crypto.randomUUID(),{
      url:'https://zvuk.com/artist/1975841/tracks',catalogue:true,
      refreshClock:()=>{reads++;},
      control:async(action,details)=>{calls.push([action,details.track]);return {changed:true}}
    });
    try {
      const sample={queue:[{id:'17',title:'One'},{id:'42',title:'Two'}],track:'17',position:0,playing:false,duration:190000};
      const retry=host.querySelector('.owl-deck .owl-retry'),message=host.querySelector('.owl-feedback');
      api.update(sample);
      const original=host.querySelector('[data-track="42"]');
      host.querySelector('.owl-toggle').click();
      await Promise.resolve();
      await Promise.resolve();
      for (const ms of [6000,11000,21000]) {
        Date.now=()=>clock()+ms;
        api.update({...sample,buffering:true});
        host.querySelector('[data-track="17"]').click();
        if(!retry.hidden || !message.textContent.includes('загружает') || calls.length!==1)return false;
      }
      host.querySelector('.owl-next').click();
      await Promise.resolve();
      await Promise.resolve();
      if(calls.length!==2 || calls[1].join()!=='pick,42')return false;
      const current={...sample,track:'42',position:12000};
      api.update({...current,playing:true});
      if(message.textContent || !retry.hidden)return false;
      api.update({...current,buffering:true});
      if(!message.textContent.includes('продолжение') || !retry.hidden)return false;
      Date.now=()=>clock()+35000;
      api.update({...current,buffering:true});
      if(retry.hidden)return false;
      api.update({...current,playing:true,position:13000});
      if(!retry.hidden || message.textContent || calls.length!==2 || reads!==2)return false;
      const duplicate={...current,playing:true,queue:[...sample.queue,sample.queue[1]]};
      api.update(duplicate);
      if(original.isConnected)return false;
      const buttons=host.querySelectorAll('[data-track="42"]');
      api.update({...duplicate,queue:duplicate.queue.map((r,i)=>({...r,current:i===2,duration:190000}))});
      if(!buttons[1].isConnected || !buttons[1].hasAttribute('aria-current') || buttons[0].hasAttribute('aria-current'))return false;
      for (const i of [0,2,0]) host.querySelectorAll('[data-track]')[i].click();
      await Promise.resolve();
      await Promise.resolve();
      api.update({...sample,playing:true,position:400});
      if(calls.slice(-3).map(e=>e.join()).join('|')!=='pick,17|pick,42|pick,17' ||
        reads!==3 || message.textContent || host.querySelector('[aria-current=true]')?.dataset.track!=='17')return false;
      api.update({...sample,track:'42',buffering:true});
      Date.now=()=>clock()+41000;
      api.update({...sample,track:'42',buffering:true});
      if(calls.at(-1)[0]!=='reload')return false;
      api.update({...sample,returned:true});
      return calls.at(-1).join()==='pick,42';
    } finally {Date.now=clock;api.remove();host.remove()}
  })()`),'Zvuk keeps buffering distinct from failure, permits switching and recovers after a stall');
  assert.ok(await run(`(async()=>{
    const host=document.createElement('div');
    document.body.append(host);
    const queue=[{id:'-1_1',title:'One'},{id:'-1_2',title:'Two'}];
    const api=window.OwlSurface.mount(host,crypto.randomUUID(),{url:'https://vk.ru/music/playlist/1_2',catalogue:true,control:async()=>({changed:true})});
    const clock=Date.now;
    try{
      const data={track:'-1_1',position:8000,playing:true,queue,linked:true,duration:199000};
      const feedback=host.querySelector('.owl-feedback');
      api.update({...data,track:undefined,playing:false,position:0});
      host.querySelector('.owl-deck .owl-toggle').click();
      await Promise.resolve();
      Date.now=()=>clock()+8000;
      api.update({...data,track:'-9_9'});
      if(feedback.textContent)return false;
      api.update(data);
      host.querySelector('.owl-next').click();
      await Promise.resolve();
      Date.now=()=>clock()+16000;
      api.update({...data,position:16000});
      if(!feedback.textContent.includes('не переключился'))return false;
      api.update({...data,track:'-1_2',position:500});
      return !feedback.textContent && host.querySelector('.owl-deck .owl-retry').hidden;
    }finally{Date.now=clock;api.remove();host.remove()}
  })()`),'VK late IDs, genuine switch failure and recovery');
  let personalID,rect,returned=false,challenge=false,failed=false,auth=false;
  ipcMain.handle('music-page:open',(_event,url,config)=>{
    assert.equal(url,'https://vk.ru/music/playlist/-500_12_personal');
    assert.equal(config.personal,true);
    personalID=config.id;
    return true;
  });
  ipcMain.on('music-page:bounds',(_event,id,bounds)=>{ if(id===personalID)rect=bounds; });
  ipcMain.handle('music-page:clock',(_event,_id,cmd)=>{if(cmd.action==='reload')failed=false;
    return auth?{waiting:true,auth:true}:failed?{waiting:true,failed:true}:challenge?{waiting:true,challenge:true}:({returned,playing:true,position:13000,duration:185000,track:'-500_1',queue:[{id:'-500_1',title:'Личная запись'}]});});
  ipcMain.handle('music-page:last',()=> 'https://vk.ru/music/playlist/-500_12_personal');
  const db=require('../music-lists').createLibrary(()=>'a'.repeat(64),()=>process.env.SOZVON_E2E_USER_DATA,require('../safe-storage'));
  ipcMain.handle('music-page:library',(_event,change)=>db(change));
  await run("$('sovon-music').click();true");
  await checkActions(win,'#personal-player');
  win.setContentSize(1720,1390);
  await wait("innerWidth===1720 && !$('personal-player').classList.contains('hidden')");
  await wait(`(()=>{
    const owl=document.querySelector('.companion-side').getBoundingClientRect();
    const perch=$('sovon-meter').getBoundingClientRect();
    return owl.width>100 && Math.abs(owl.x+owl.width/2-perch.x-perch.width/2)<2 &&
      Math.abs(owl.bottom-perch.y-perch.height/2)<12 && owl.top>$('personal-player').getBoundingClientRect().bottom;
  })()`);
  await screenshot(win,'personal-perch-open');
  win.setContentSize(1280,850);
  await wait('innerWidth===1280');
  await screenshot(win,'personal-actions');
  await run("document.querySelector('.personal-link').click();true");
  await wait("document.querySelector('.ask-text-input')");
  assert.ok(await run("!document.querySelector('.ask-text-input').value && !document.querySelector('.ask-text-card').innerText.includes('_personal')"));
  const checkSpacing=async()=>{
    await wait("document.querySelector('.ask-text-recent')");
    await sleep(250);
    assert.ok(await run(`document.querySelector('.ask-text-card [data-cancel]').getBoundingClientRect().top-
      document.querySelector('.ask-text-recent').getBoundingClientRect().bottom>=10`));
  };
  await checkSpacing();
  await screenshot(win,'personal-recent');
  await run("document.querySelector('.ask-text-recent').click();true");
  await wait("document.querySelector('#personal-online .owl-toggle')?.disabled===false");
  await wait("$('sovon-dialog').dataset.pose==='soundtrack'");
  const companionShot=async name=>{
    if (!process.env.E2E_COMPANION_SHOTS) return;
    await sleep(450);
    const rect=await run(`(()=>{
      const r=document.querySelector('.companion-side').getBoundingClientRect();
      return {x:Math.round(r.x-12),y:Math.round(r.y-12),width:Math.round(r.width+24),height:Math.round(r.height+24)};
    })()`);
    const count=name==='sovon-cinema'?72:33;
    for (let i=0;i<count;i++) {
      await run(`for(const a of document.querySelector('.companion-side').getAnimations({subtree:true})){
        if(!a.animationName?.startsWith('companion-')) continue;
        a.pause();a.currentTime=${i*50};
      }true`);
      win.webContents.invalidate();
      await sleep(40);
      const image=await win.webContents.capturePage(rect,{stayHidden:true});
      const file=require('node:path').join(process.env.E2E_COMPANION_SHOTS,name+'-'+String(i).padStart(2,'0')+'.png');
      require('node:fs').writeFileSync(file,image.toPNG());
    }
  };
  assert.ok(!rect && await run("document.querySelector('#personal-online .owl-deck').textContent.includes('Личная запись')"));
  assert.ok(await run(`!$('personal-online').textContent.includes('В голосовую') &&
    !$('personal-online').querySelector('.owl-to-voice') && !!$('personal-online').querySelector('.owl-replace')`));
  await screenshot(win,'personal-inline-99');
  await run("document.querySelector('#personal-online .owl-float').click();true");
  await wait("document.querySelector('.player-pop #personal-online .owl-deck').offsetWidth>200");
  await run("document.querySelector('.player-pop .pop-return').click();true");
  await wait("document.querySelector('#sovon-dialog #personal-online .owl-deck')");
  await run("document.querySelector('#personal-online .mix-open').click();true");
  await wait("document.querySelector('.mixes .mix-content')?.inert===false");
  await run("document.querySelector('.mixes input').value='На вечер';document.querySelector('.mixes form').requestSubmit();true");
  await wait("document.querySelector('.mixes .mix-url')");
  assert.ok(await run(`(()=>{
    const input=document.querySelector('.mixes .mix-url');
    const label=document.querySelector('.mixes .mix-label');
    if (!label || input.offsetWidth!==label.offsetWidth || input.offsetHeight!==label.offsetHeight ||
      getComputedStyle(input).backgroundColor!==getComputedStyle(label).backgroundColor ||
      document.querySelector('.mix-play').textContent!=='Воспроизвести')return false;
    const clipboardData=new DataTransfer();
    clipboardData.setData('text/plain','https://zvuk.com/track/72\\nhttps://music.yandex.ru/album/823');
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,cancelable:true}));
    const fields=document.querySelectorAll('.mix-pair .mix-label');
    if(fields.length!==2)return false;
    fields[0].value='Первая песня';
    fields[1].value='Вечерний альбом';
    document.querySelector('.mix-add').click();
    return true;
  })()`));
  await wait("document.querySelectorAll('.mix-entry').length===2");
  await run("document.querySelector('.mix-current').click();true");
  await wait("document.querySelectorAll('.mix-entry').length===3");
  assert.ok(await run(`[...document.querySelectorAll('.mix-entry .player-action')].length===9 &&
    [...document.querySelectorAll('.mix-entry .player-action')].every(b=>{
      const a=b.getBoundingClientRect(),i=b.querySelector('svg').getBoundingClientRect();
      return Math.abs(a.x+a.width/2-i.x-i.width/2)<1 && Math.abs(a.y+a.height/2-i.y-i.height/2)<1;
    }) && document.querySelectorAll('.mix-entry [data-action=trash]').length===3`));
  await run(`(()=>{
    const [first,second]=document.querySelectorAll('.mix-entry');
    const grip=first.querySelector('.mix-grip');
    if (!grip.draggable || first.querySelector('[title=Ниже],[title=Выше]')) throw Error('drag grip');
    const dataTransfer=new DataTransfer();
    const drag=(node,type)=>node.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer}));
    drag(grip,'dragstart');drag(second,'dragover');drag(second,'drop');drag(grip,'dragend');
    return true;
  })()`);
  await wait("document.querySelector('.mix-entry').textContent.includes('Яндекс')");
  assert.ok(await run("!document.querySelector('.mixes').innerHTML.includes('_personal')"));
  assert.ok(await run("document.querySelector('.mix-entry .mix-title b').textContent==='Вечерний альбом'"));
  await screenshot(win,'online-playlists');
  await run("document.querySelector('.mixes header button').click();true");
  await wait("!document.querySelector('.mixes')");
  for(const [width,height] of [[1720,1040],[1660,860],[1050,760]]) {
    win.setContentSize(width,height);
    await wait('innerWidth==='+width);
    const layout=await run(`(()=>{
      const owl=document.querySelector('.companion-side').getBoundingClientRect();
      const perch=$('sovon-meter').getBoundingClientRect();
      const side=$('sovon-dialog').clientWidth>=1120;
      const aligned=Math.abs(owl.x+owl.width/2-perch.x-perch.width/2)<2 && Math.abs(owl.bottom-perch.y-perch.height/2)<12;
      return side ? owl.width>0 && aligned && owl.top>=$('personal-online').getBoundingClientRect().bottom :
        !owl.width && perch.width>0;
    })()`);
    assert.ok(layout,'Sovon and branch stay together with player open at '+width);
    if(width===1720)await screenshot(win,'sovon-perch-player');
    if(width===1720)await companionShot('sovon-music');
  }
  failed=true;
  await wait("document.querySelector('#personal-online .owl-deck .owl-retry').offsetWidth>0");
  await wait("$('sovon-dialog').dataset.pose!=='soundtrack'");
  await run("document.querySelector('#personal-online .owl-deck .owl-retry').click();true");
  await wait("document.querySelector('#personal-online .owl-deck').textContent.includes('Личная запись')");
  assert.ok(!await run("document.querySelector('#personal-online .owl-deck').textContent.includes('Вход и проверка') || !!document.querySelector('#personal-online .owl-access')"));
  auth=true;
  await wait("document.querySelector('#personal-online .owl-deck').textContent.includes('Музыкальные сервисы')");
  assert.ok(!rect,'music login stays in settings');
  auth=false;
  challenge=true;
  for (let i=0;!rect && i<40;i++) await sleep(100);
  if(!rect) await screenshot(win,'failed-challenge');
  assert.ok(rect?.width>100 && rect.height>70,'native view positioned inside personal chat');
  await wait("document.querySelector('#personal-online .owl-verify').offsetWidth>0");
  await run("document.querySelector('#personal-online .owl-verify').click();true");
  await wait("document.querySelector('.owl-check[open] .owl-screen').offsetWidth>400");
  for (let i=0;!(rect?.height>320) && i<30;i++) await sleep(100);
  assert.ok(rect?.height>320,'native view expands into verification dialog');
  challenge=false;
  returned=true;
  await wait("document.querySelector('#personal-online .owl-deck').offsetHeight>80");
  await run("window.OwlPlaylist.closePersonal();true");
  assert.ok(!await run("$('sovon-feed').textContent.includes('_personal')"));
  ipcMain.removeHandler('music-page:open');
  ipcMain.removeHandler('music-page:clock');
  await run(`(()=>{
    const create=document.createElement;
    document.createElement=function(tag,...args){
      const n=create.call(this,tag,...args);
      if(tag==='iframe') Object.defineProperty(n,'src',{set(){n.srcdoc='<body>Личный кадр</body>';}});
      return n;
    };
    try {document.querySelector('#sovon-feed .owl-open').click();} finally {document.createElement=create;}
    return true;
  })()`);
  await wait("document.querySelector('#personal-online iframe')?.contentDocument?.body?.textContent==='Личный кадр'");
  const youtubeState=(info,origin='https://www.youtube-nocookie.com')=>run(`window.dispatchEvent(new MessageEvent('message',{
    source:document.querySelector('#personal-online iframe').contentWindow,origin:'${origin}',
    data:JSON.stringify({event:'onStateChange',info:${info}})}));$('sovon-dialog').dataset.pose`);
  assert.notEqual(await youtubeState(1,'https://example.org'),'cinema');
  assert.equal(await youtubeState(1),'cinema');
  assert.notEqual(await youtubeState(2),'cinema');
  assert.equal(await youtubeState(1),'cinema');
  win.setContentSize(1720,1040);
  await wait("innerWidth===1720 && document.querySelector('.companion-side .companion-cinema').getBoundingClientRect().width>80");
  await companionShot('sovon-cinema');
  win.setContentSize(1050,760);
  await wait("innerWidth===1050");
  await run("window.privateFrame=document.querySelector('#personal-online iframe').contentDocument;selectContact(null);true");
  await wait("document.querySelector('.player-pop iframe')?.contentDocument===window.privateFrame");
  await screenshot(win,'personal-movie-pop');
  await run("document.querySelector('.player-pop .pop-return').click();true");
  await wait("state.sovonOpen && document.querySelector('#sovon-dialog #personal-online iframe')?.contentDocument===window.privateFrame");
  await wait("$('sovon-dialog').dataset.pose==='cinema'");
  await run("window.privateFrame=null;window.OwlPlaylist.closePersonal();true");
  assert.notEqual(await run("$('sovon-dialog').dataset.pose"),'cinema');
  await run(`window.testAudio=()=>{
    const bytes=new ArrayBuffer(240044), view=new DataView(bytes);
    for(const [offset,str] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) for(let i=0;i<str.length;i++)view.setUint8(offset+i,str.charCodeAt(i));
    for(const [offset,n] of [[4,240036],[16,16],[24,8000],[28,8000],[40,240000]])view.setUint32(offset,n,true);
    for(const [offset,n] of [[20,1],[22,1],[32,1],[34,8]])view.setUint16(offset,n,true);
    new Uint8Array(bytes,44).fill(128);
    const dt=new DataTransfer();
    for(const name of ['Тихая гавань.wav','После дождя.wav'])dt.items.add(new File([bytes],name,{type:'audio/wav'}));
    return dt.files;
  };$('sovon-music').click();$('personal-files').files=window.testAudio();$('personal-files').dispatchEvent(new Event('change'));true`);
  await wait("!$('personal-seek').disabled && $('personal-now').textContent.includes('гавань')");
  await wait("$('sovon-dialog').dataset.pose==='soundtrack'");
  await run("$('personal-tracks').click();$('personal-pause').click();$('personal-seek').value=12;$('personal-seek').dispatchEvent(new Event('input'));true");
  await wait("$('personal-time').textContent.includes('0:12')");
  await wait("$('sovon-dialog').dataset.pose!=='soundtrack'");
  await sleep(250);
  await screenshot(win,'sovon-personal');
  await run("$('personal-queue').lastElementChild.click();true");
  await wait("$('personal-now').textContent.includes('дождя')");
  await run("$('sovon-music').click();true");
  assert.equal(JSON.stringify(await history()).includes('youtube'),false);
  assert.equal((await api('GET','/sovon/history',null,guest.token)).last,0);
  const other = await openClient('owl-other-device',account);
  const otherRun = code=>js(other,code);
  const otherWait = expr=>waitFor(other,expr,'История на другом устройстве',15000);
  await otherRun("showFriendsTab('all');$('sovon-friend').click();true");
  await otherWait("!$('sovon-input').disabled && $('sovon-feed').textContent.includes('YouTube') && $('sovon-feed').textContent.includes('Я Совон')");
  await checkDevice(account.user.username);
  await wait("$('sovon-feed').textContent.includes('О чём поговорим')");
  await sleep(250);
  await screenshot(win,'sovon-synced');
  // Lose the HTTP acknowledgement after commit and reconnect. Keep one copy.
  const before = (await history()).last;
  await run(`(() => {
    const post = Api.post;
    Api.post = async (...args) => {
      const result = await post(...args);
      if (args[0]==='/sovon/history') { Api.post=post; throw new Error('fixture: lost acknowledgement'); }
      return result;
    };
    $('sovon-input').value='Добрый вечер';$('sovon-form').requestSubmit();return true;
  })()`);
  await wait("!$('sovon-input').disabled");
  await run("window.SovonChat.sync();true");
  await wait("$('sovon-feed').textContent.includes('Добрый вечер') && !Object.keys(localStorage).some(k=>k.includes(':pending:') && k.startsWith('sovon:'))");
  assert.equal((await history()).last,before+1);
  await Promise.all([run("$('sovon-input').value='Здравствуй';$('sovon-form').requestSubmit();true"),
    otherRun("$('sovon-input').value='Доброе утро';$('sovon-form').requestSubmit();true")]);
  const both = "!$('sovon-input').disabled && ['Здравствуй','Доброе утро'].every(s=>$('sovon-feed').textContent.includes(s))";
  await wait(both);
  await otherWait(both);
  assert.equal((await history()).last,before+3);
  win.setContentSize(960, 620);
  await run("$('sovon-input').value='Незнакомый вопрос';$('sovon-form').requestSubmit();true");
  await wait("!$('sovon-input').disabled && !!$('sovon-status').textContent");
  assert.equal(await run("$('sovon-input').value"),'Незнакомый вопрос');
  assert.equal(await run("$('sovon-dialog').scrollWidth <= $('sovon-dialog').clientWidth"),true);
  await run("$('sovon-clear').click();$('sovon-clear').click();true");
  await wait("!$('sovon-feed').children.length && !$('sovon-input').disabled");
  await otherWait("!$('sovon-feed').children.length");
  assert.equal((await history()).generation,2);
  other.destroy();
  await run("window.SovonChat.reset();selectContact(null,{sovon:true});true");
  await wait("!$('sovon-input').disabled");
  assert.equal(await run("$('sovon-feed').children.length"),0);
  assert.equal(await run("$('sovon-cloud').click();$('sovon-cloud').checked"),false);
  await sleep(200);
  await checkSidebar();
  await screenshot(win,'sovon-consent');
  await run("$('sovon-accept').click();true");
  await wait("$('sovon-cloud').checked && !$('sovon-input').disabled");
  assert.equal((await api('GET','/sovon/preferences',null,guest.token)).cloud,false);
  const reopened=await openClient('owl-pref',account);
  await js(reopened,"showFriendsTab('all');$('sovon-friend').click();true");
  await waitFor(reopened,"$('sovon-cloud').checked && !$('sovon-input').disabled","Режим на втором устройстве",15000);
  await js(reopened,"$('sovon-input').value='Хорошо, а что ты умеешь?';$('sovon-form').requestSubmit();true");
  await waitFor(reopened,"$('sovon-feed').textContent.includes('Могу подсказать, как пользоваться Созвоном, и помочь оформить идею') && !$('sovon-input').disabled","Возможности Совона",10000);
  await wait("$('sovon-feed').textContent.includes('Могу подсказать, как пользоваться Созвоном, и помочь оформить идею') && !$('sovon-input').disabled");
  // Keep the multi-device scenario below the per-account request limit.
  for (const [text, expected] of [
    ['Расскажи какая модель сейчас используется для общения со мной','Я Совон'],
    ['Расскажи про свои возможности','Могу подсказать, как пользоваться Созвоном, и помочь оформить идею']
  ]) assert.ok((await api('POST','/sovon',{text,cloud:true},guest.token)).answer.includes(expected));
  for (const [question,expected] of [
    ['А как это сделать?', 'Пиши обычными словами'],
    ['Расскажи как мне добавить музыку к себе на канал, чтобы ты ее воспроизводил','Позвать Совона'],
    ['Сколько у меня лимит?', 'Справка'],
    ['Как ты мне можешь помочь, что ты умеешь?', 'Могу подсказать, как пользоваться Созвоном, и помочь оформить идею'],
    ['Какая модель со мной говорит и какой лимит на токены?','Я Совон']
  ]) {
    await run(`$('sovon-input').value=${JSON.stringify(question)};$('sovon-form').requestSubmit();true`);
    await wait(`!$('sovon-input').disabled && $('sovon-feed').lastChild.lastChild.textContent.includes(${JSON.stringify(expected)})`);
  }
  await waitFor(reopened,"$('sovon-feed').textContent.includes('Какая модель со мной говорит') && $('sovon-feed').lastChild.lastChild.textContent.includes('Я Совон')",'Контекст на втором устройстве',12000);
  await screenshot(win,'sovon-local-help');
  await js(reopened,"$('sovon-cloud').click();true");
  await waitFor(reopened,"!$('sovon-cloud').checked && !$('sovon-input').disabled","Отключение на втором устройстве",10000);
  reopened.destroy();
  await run("window.SovonChat.sync();true");
  await wait("!$('sovon-cloud').checked");
  await run("window.SovonChat.reset();true");
  assert.equal(await run("!$('sovon-cloud').checked && !$('sovon-input').value"),true);
  await run(`openHub(${hub.id});openHubSettings(${hub.id});true`);
  await wait("!!$('hs-reactions-visible')");
  await run("$('hs-reactions-visible').scrollIntoView({block:'center'});true");
  for (const checked of [true,false,true]) {
    await run(`if ($('hs-reactions-visible').checked!==${checked}) $('hs-reactions-visible').click();true`);
    await sleep(650);
    assert.ok(await run(`(() => {
      const input=$('hs-reactions-visible'), track=input.getBoundingClientRect();
      const knob=getComputedStyle(input,'::after');
      const end=parseFloat(knob.left)+parseFloat(knob.width)+new DOMMatrix(knob.transform==='none'?undefined:knob.transform).m41;
      return track.width===44 && track.height===27 && end<=track.width && input.nextElementSibling.getBoundingClientRect().left>=track.right+8;
    })()`),'reaction switch and label must not overlap');
  }
  await screenshot(win,'hub-reaction-switch');
  await run(`openHubSettings(${hub.id},'sovon');true`);
  await run("document.querySelector('.owl-role button').click();true");
  await wait("!!document.querySelector('.owl-role input')");
  await run("document.querySelector('.owl-role [name=music]').click();true");
  await wait(`hubById(${hub.id}).sovon?.music`);
  for (const key of ['playlists','links','repeats']) {
    await run(`document.querySelector('.owl-role [name=${key}]').click();true`);
    await wait(`hubById(${hub.id}).sovon?.${key}`);
  }
  win.setContentSize(1280,920);
  await sleep(350);
  await screenshot(win,'sovon-role');
  const chooseHost = async value => {
    await run(`(() => {const s=document.querySelector('select[name=djRole]');s.value=${JSON.stringify(value)};s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
    await wait(`hubById(${hub.id}).sovon.djEveryone===${value==='all'} && hubById(${hub.id}).sovon.djRole===${Number(value)||0} && !document.querySelector('.owl-role').inert`);
  };
  assert.ok(await run(`(() => {
    const s=document.querySelector('select[name=djRole]');
    return s.value==='0' && s.querySelector('[value=all]').textContent==='Для всех' &&
      hubById(${hub.id}).roles.every(r=>Array.from(s.options).some(o=>o.value===String(r.id) && o.textContent===r.name));
  })()`));
  await chooseHost('all');
  await sleep(350);
  await screenshot(win,'sovon-everyone');
  const library='/hubs/'+hub.id+'/music';
  const rights='/hubs/'+hub.id+'/members/'+guest.user.id+'/music-perms';
  await assert.rejects(api('PUT',rights,{perms:3072},guest.token));
  await assert.rejects(api('POST',library,{name:'Подборка'},guest.token));
  await api('PUT',rights,{perms:1024},account.token);
  await assert.rejects(api('POST',library,{name:'Старое разрешение'},guest.token));
  const added=await api('POST',library,{name:'У озера'},account.token);
  const url=library+'/'+added.lists[0].id;
  const pub={resource:'ya:album/823',label:'Проверка'};
  await assert.rejects(api('PUT',library+'/import',{name:'Без прав',links:[pub]},guest.token));
  for(const resource of ['vk:music/playlist/-500_12_private','ya:album/823?token=private','vkv:video-1_2','web:https://example.org/a'])
    await assert.rejects(api('PUT',url+'/links',{revision:0,links:[{resource,label:''}]},account.token));
  await assert.rejects(api('POST',url,{},guest.token));
  await api('PUT',rights,{perms:2048},account.token);
  await assert.rejects(api('POST',library,{name:'Вторая'},guest.token));
  await run(`openHubSettings(${hub.id},'members');true`);
  await wait("!!document.querySelector('.music-perms')");
  await run("for(const e of document.querySelectorAll('.music-perms')) e.open=true;true");
  await sleep(350);
  await screenshot(win,'sovon-rights');
  await js(second,`openHub(${hub.id});openRoomChat(${room.id});joinRoomVoice(${room.id});true`);
  await waitFor(second,"state.room?.joined","Вход слушателя",15000);
  await waitFor(second,"$('owl-invite').offsetWidth","Общий доступ к эфиру");
  const guestHost = () => js(second,`Api.post('/hubs/${hub.id}/sovon/music',{room:${room.id},online:false}).then(r=>r.allowed,e=>e.status)`);
  assert.equal(await guestHost(),true);
  await run(`openHubSettings(${hub.id},'sovon');true`);
  await chooseHost('0');
  await waitFor(second,"!$('owl-invite').offsetWidth","Доступ отозван");
  assert.equal(await guestHost(),403);
  await run(`closeHubSettings();joinRoomVoice(${room.id});true`);
  await wait("state.room?.joined && $('owl-invite').offsetWidth");
  await sleep(250);
  await screenshot(win,'sovon-invite');
  const header=await run(`(() => {
    const b=$('hub-menu-btn'),r=b.getBoundingClientRect();
    return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};
  })()`);
  win.webContents.sendInputEvent({type:'mouseMove',...header});
  await sleep(720);
  assert.ok(await run("!$('hub-menu-btn').title && !$('hub-menu-btn').dataset.tip && getComputedStyle($('hub-menu-btn')).backgroundColor==='rgba(0, 0, 0, 0)'"));
  await screenshot(win,'hub-cover-hover');
  await run("$('hub-menu-btn').click();true");
  await wait("$('popup-menu').offsetWidth");
  await run("hideMenu();true");
  await run("$('owl-invite').click();true");
  await wait("state.room.owlInvited && $('owl-pick').offsetWidth");
  await checkActions(win,'#owl-player');
  await screenshot(win,'voice-actions');
  await run("$('owl-link').dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));true");
  await wait("document.querySelector('.app-tip:not(.hidden)')?.textContent==='Онлайн-эфир по ссылке'");
  await run("$('owl-link').dispatchEvent(new MouseEvent('mouseout',{bubbles:true}));true");
  await wait("$('owl-lists').offsetWidth");
  // This case exercises the legacy iframe. The stream cases use a room
  // with video negotiation enabled and a real audio/video decoder.
  await run("state.room.roomVideo=false;true");
  await run("$('owl-link').click();true");
  await wait("document.querySelector('.ask-text-input')");
  await checkSpacing();
  await run(`document.querySelector('.ask-text-input').value='https://youtube.com/playlist?list=${mix}&si=example';document.querySelector('.ask-text-card [data-ok]').click();true`);
  await wait("$('owl-listen').textContent.includes('YouTube') && !$('owl-listen').querySelector('iframe')");
  assert.equal(await run("$('owl-listen').innerHTML.includes('si=')"),false);
  await sleep(250);
  assert.ok(await run("!$('owl-listen').querySelector('.owl-playlist a')"));
  await screenshot(win,'sovon-private-mix');
  assert.equal(await run("window.OwlPlaylist.parse('https://zvuk.com/track/123456?utm_source=a').url"),'https://zvuk.com/track/123456');
  assert.equal(await run("!!window.OwlPlaylist.parse('https://zvuk.com/track/123456?token=no')"),false);
  // A local document exercises real Chromium iframe moves without loading any third-party media.
  // Legacy server rooms use page sync. e2e-video-room separately exercises
  // the negotiated WebRTC path with a real video and audio decoder.
  await run(`(() => {
    const create=document.createElement;
    document.createElement=function(tag,...args){
      const n=create.call(this,tag,...args);
      if(tag==='iframe') Object.defineProperty(n,'src',{set(){
        n.srcdoc='<body style="margin:0;height:100vh;background:#191c29;color:white;font:18px sans-serif;display:grid;place-items:center">Тестовый кадр</body>';
      }});
      return n;
    };
    try { $('owl-listen').querySelector('.owl-open').click(); } finally { document.createElement=create; }
    return true;
  })()`);
  const frame = "$('owl-listen').querySelector('iframe')";
  await wait(frame+".contentDocument?.body?.textContent.includes('Тестовый')");
  await run("window.qaFrame="+frame+".contentDocument;true");
  const sameFrame = frame+".contentDocument===window.qaFrame";
  const testFullscreen=async selector=>{
    await win.webContents.executeJavaScript(`document.querySelector('${selector}').click();true`,true);
    await wait("!!document.fullscreenElement && document.fullscreenElement==="+frame);
    await run("document.exitFullscreen()");
    await wait("!document.fullscreenElement");
    assert.ok(await run(sameFrame));
  };
  await testFullscreen('#owl-listen .owl-full');
  await run("$('room-message-input').value='Проверка плеера';$('room-message-form').requestSubmit();true");
  await wait(`state.roomHistory.get(${room.id})?.some(m=>m.id>0)`);
  // Hidden Electron windows do not necessarily submit compositor frames between
  // input events. Make hit testing independent of whether screenshots are enabled.
  const paint = async () => {
    if (win.isVisible()) return;
    win.webContents.invalidate();
    await win.webContents.capturePage(undefined,{stayHidden:true});
    await sleep(120);
  };
  const hover = async selector => {
    await paint();
    const pos = await run(`(() => {
      const r=document.querySelector('${selector}').getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};
    })()`);
    win.webContents.sendInputEvent({type:'mouseMove',...pos});
    await sleep(250);
  };
  await wait("!!document.querySelector('#room-messages .msg:last-child .msg-react')");
  await sleep(350);
  for (let attempt=0;attempt<4;attempt++) {
    await hover('#room-messages .msg:last-child');
    if (await run("document.querySelector('#room-messages .msg:last-child').matches(':hover')")) break;
  }
  await wait("document.querySelector('#room-messages .msg:last-child').matches(':hover')");
  await hover('#room-messages .msg:last-child .msg-react');
  await wait("!!document.querySelector('.reaction-pop button')");
  await hover('.reaction-pop button:first-of-type');
  await hover('.reaction-pop');
  assert.ok(await run("!!document.querySelector('.reaction-pop')"));
  await screenshot(win,'reactions-hover-94');
  await hover('#room-title');
  await wait("!document.querySelector('.reaction-pop')");
  await run(`openThread({id:state.roomHistory.get(${room.id}).find(m=>m.id>0).id},{roomId:${room.id}}).then(()=>true)`);
  await sleep(350);
  assert.ok(await run(`['owl-player','owl-listen','room-messages'].every(id=>$(id).getBoundingClientRect().right <= $('thread-panel').getBoundingClientRect().left+1)`));
  await screenshot(win,'owl-thread-94');
  await run("closeThread();showFriendsTab('all');true");
  await wait("$('owl-listen').classList.contains('owl-floating')");
  await run("openSettings('profile');true");
  await sleep(300);
  assert.ok(await run(sameFrame));
  await run(`closeSettings();openRoomChat(${room.id});true`);
  await wait("!$('owl-listen').classList.contains('owl-floating')");
  await run("document.querySelector('.owl-float').click();true");
  await wait("document.querySelector('.owl-resize')?.offsetWidth");
  await testFullscreen('.owl-float-bar .owl-full');
  await paint();
  assert.ok(await run(`(()=>{
    const btn=document.querySelector('.owl-float-bar .owl-full'), bounds=btn.getBoundingClientRect();
    const svg=btn.querySelector('svg').getBoundingClientRect();
    return Math.abs(bounds.width-bounds.height)<1 && Math.abs(svg.left+svg.width/2-bounds.left-bounds.width/2)<1 &&
      Math.abs(svg.top+svg.height/2-bounds.top-bounds.height/2)<1;
  })()`),'Центрирование кнопки');
  await screenshot(win,'owl-full-96');
  const width = await run("$('owl-listen').offsetWidth");
  await run("document.querySelector('.owl-resize').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}));true");
  assert.ok(await run("$('owl-listen').offsetWidth") > width);
  // Drag over the iframe, then resize and check the same browsing context survives.
  const dragHandle = async (selector,dx,dy) => {
    await paint();
    const {x,y}=await run(`(() => {
      const r=document.querySelector('${selector}').getBoundingClientRect();
      return {x:Math.round(r.left+18),y:Math.round(r.top+r.height/2)};
    })()`);
    win.webContents.sendInputEvent({type:'mouseMove',x,y});
    win.webContents.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1});
    win.webContents.sendInputEvent({type:'mouseMove',x:x+dx,y:y+dy,modifiers:['leftButtonDown']});
    win.webContents.sendInputEvent({type:'mouseUp',x:x+dx,y:y+dy,button:'left',clickCount:1});
    await sleep(200);
  };
  await sleep(450);
  const oldLeft = await run("$('owl-listen').getBoundingClientRect().left");
  await dragHandle('.owl-float-bar',-120,-65);
  assert.ok(await run("$('owl-listen').getBoundingClientRect().left") < oldLeft-100);
  await dragHandle('.owl-resize',48,28);
  assert.ok(await run("$('owl-listen').offsetWidth") > width+60);
  await screenshot(win,'owl-floating-94');
  await run("showFriendsTab('all');true");
  await sleep(350);
  await run("document.querySelector('.owl-float-bar button').click();true");
  await sleep(500);
  await wait(`state.selectedRoomId===${room.id} && !$('owl-listen').classList.contains('owl-floating')`);
  assert.ok(await run(sameFrame));
  for (const [action,value] of [['cancel',''],['ok','invalid']]) {
    await run("document.querySelector('#owl-listen .owl-replace').click();true");
    await wait("document.querySelector('.ask-text-input')");
    await run(`document.querySelector('.ask-text-input').value='${value}';document.querySelector('.ask-text-card [data-${action}]').click();true`);
    await sleep(100);
    assert.ok(await run(sameFrame));
    if (action==='ok') {
      assert.ok(await run("document.querySelector('.ask-text-input[aria-invalid=true]')?.value==='invalid'"));
      await run("document.querySelector('.ask-text-card [data-cancel]').click();true");
    }
  }
  await js(second,`window.qaCreate=document.createElement;
    document.createElement=function(tag,...args){
      const n=window.qaCreate.call(this,tag,...args);
      if(tag==='iframe') Object.defineProperty(n,'src',{set(){
        n.srcdoc='<body style="margin:0;height:100vh;background:#191c29;color:white;font:18px sans-serif;display:grid;place-items:center">Тестовый эфир</body>';
      }});
      return n;
    };window.qaOnline=[];const qaReceive=window.OwlOnline.receive;
    window.OwlOnline.receive=(v,msg)=>{window.qaOnline.push(msg);qaReceive(v,msg);};true`);
  const update=(status,seconds,video='synthetic01')=>run(`window.dispatchEvent(new MessageEvent('message',{
    origin:'https://www.youtube-nocookie.com',source:${frame}.contentWindow,
    data:JSON.stringify({event:'infoDelivery',info:{videoData:{video_id:'${video}'},currentTime:${seconds},playerState:${status}}})
  }));true`);
  await update(1,12);
  await waitFor(second,frame+"?.contentDocument?.body?.textContent.includes('Тестовый эфир')",'Подключение слушателя',8000);
  assert.ok(await js(second,"!document.querySelector('#owl-listen .owl-replace') && window.qaOnline.some(m=>m.playback?.playing)"));
  assert.ok(await js(third,"!$('owl-listen').children.length"));
  await js(second,`window.qaCommands=[];
    const context=$('owl-listen').querySelector('iframe').contentWindow;
    context.postMessage=data=>window.qaCommands.push(JSON.parse(data));
    window.dispatchEvent(new MessageEvent('message',{source:context,origin:'https://www.youtube-nocookie.com',
      data:JSON.stringify({event:'initialDelivery',info:{playerState:-1,currentTime:0}})}));
    true`);
  await waitFor(second,"window.qaCommands.some(m=>m.func==='playVideo')",'Старт у слушателя');
  await js(second,`window.dispatchEvent(new MessageEvent('message',{source:${frame}.contentWindow,origin:'https://www.youtube-nocookie.com',
    data:JSON.stringify({event:'infoDelivery',info:{playerState:1,currentTime:12}})}));true`);
  await sleep(500);
  await update(2,34);
  await waitFor(second,"window.qaOnline.some(m=>m.playback?.position===34000 && !m.playback.playing)",'Пауза и перемотка',5000);
  assert.ok(await js(second,"window.qaCommands.some(m=>m.func==='pauseVideo') && window.qaCommands.some(m=>m.func==='seekTo' && m.args[0]===34)"));
  await js(second,`socket.send({type:'room:online',hub:${hub.id},roomId:${room.id},position:0,video:'synthetic02',playing:true});true`);
  await waitFor(second,"window.qaOnline.some(m=>m.type==='room:online:denied')",'У слушателя нет права управлять',5000);
  assert.ok(await js(second,`!JSON.stringify(window.qaOnline).includes('${mix}')`));
  await sleep(350);
  await update(1,0,'synthetic02');
  await waitFor(second,"window.qaCommands.some(m=>m.func==='loadVideoById' && m.args[0]==='synthetic02')",'Смена трека',5000);
  await screenshot(second,'owl-watching-94');
  await js(second,"document.querySelector('#owl-listen .owl-open').click();true");
  await waitFor(second,"$('owl-resume').offsetWidth && !$('owl-listen').children.length",'Личное отключение',5000);
  await js(second,"$('owl-resume').querySelector('button').click();true");
  await waitFor(second,frame+"?.contentDocument?.body?.textContent.includes('Тестовый эфир')",'Вернуться к эфиру',5000);
  await run("showFriendsTab('all');true");
  await wait("document.querySelector('.owl-collapse')?.offsetWidth");
  await run("document.querySelector('.owl-collapse').click();true");
  await wait("document.querySelector('.owl-restore')?.offsetWidth");
  await sleep(250);
  const dockFits = sameFrame+" && "+frame+".offsetWidth>=200 && "+frame+".offsetHeight>=200";
  assert.ok(await run(dockFits));
  await screenshot(win,'owl-dock-95');
  await run("openSettings('profile');true");
  await sleep(350);
  assert.ok(await run(dockFits));
  await screenshot(win,'owl-dock-settings-95');
  await run("document.querySelector('.owl-restore').click();true");
  await wait("document.querySelector('.owl-collapse')?.offsetWidth");
  await run("document.querySelector('.owl-collapse').click();closeSettings();openRoomChat("+room.id+");true");
  await wait("!$('owl-listen').classList.contains('owl-floating')");
  assert.ok(await run(sameFrame));
  assert.ok(await js(second,frame+"?.isConnected"));
  await run("window.qaFrame=null;document.querySelector('#owl-listen .owl-close').click();true");
  await wait("!$('owl-listen').querySelector('iframe')");
  await run("window.OwlPlaylist.close();true");
  await waitFor(second,"!$('owl-listen').children.length",'Завершение онлайн-эфира',5000);
  await js(second,"document.createElement=window.qaCreate;true");
  // Only synthetic transport data. Never load a provider, song or private URL.
  let sample={playing:true,position:13000}, observed;
  const bindings=new Map(), videoRects=new Map();
  let viewerRequest;
  ipcMain.on('music-page:bounds',(ev,id,bounds)=>{
    if (bindings.get(ev.sender.id)?.id===id) videoRects.set(ev.sender.id,bounds);
  });
  ipcMain.handle('music-page:open',(ev,url,config)=>{
    if (config.viewer) assert(!url.includes('testPrivateKey'));
    if (!config.viewer && config.resource==='vk:music/playlist/-500_12')
      assert.ok(['https://vk.ru/music/playlist/-500_12_testPrivateKey','https://vk.ru/music/playlist/-500_12_personal'].includes(url));
    bindings.set(ev.sender.id,config);
    return true;
  });
  ipcMain.handle('music-page:clock',(ev,id,cmd)=>{
    const binding=bindings.get(ev.sender.id);
    if(!binding || binding.id!==id)return null;
    if(binding.viewer) {
      observed=cmd;
      if (!cmd.track) {
        const answer={...cmd,viewerRequest};
        viewerRequest=undefined;
        return answer;
      }
      const linked=cmd.track.includes('_');
      return {...cmd,linked,queue:[73,74,72].map(n=>({id:(linked?'-21_':'')+n,title:'Трек '+n}))};
    }
    if (cmd?.action==='transport') sample.playing=cmd.playing;
    if (cmd?.action==='toggle') sample.playing=cmd.playing ?? !sample.playing;
    if (cmd?.action==='resume' && cmd.track===sample.track) sample.playing=true;
    if (cmd?.action==='seek') sample.position=cmd.position;
    if (cmd?.action==='pick') {
      sample={...sample,track:cmd.track,playing:true,position:0};
      return {changed:true};
    }
    if (!sample.track) return sample;
    const queue=['Северный ветер','Тёплый вечер','После дождя'].map((title,i)=>({
      id:(sample.track.includes('_')?'-21_':'')+(72+i),title,artist:'Студия Созвона',album:'Вокруг озера'}));
    return {...sample,queue,duration:192000};
  });
  ipcMain.on('music-page:close',(ev,id)=>{if(bindings.get(ev.sender.id)?.id===id)bindings.delete(ev.sender.id);});
  for (const [i,[link,label,resource]] of [
    ['https://music.yandex.ru/playlists/12345678-2222-aaaa-bbbb-222222222222','Плейлист','ya:playlists/12345678-2222-aaaa-bbbb-222222222222'],
    ['https://music.yandex.ru/artist/431935','Исполнитель','ya:artist/431935'],
    ['https://vk.ru/music/playlist/-500_12_testPrivateKey','VK Музыка','vk:music/playlist/-500_12'],
    ['https://zvuk.com/playlist/12345','Звук','zv:playlist/12345'],
    ['https://zvuk.com/artist/1975841/tracks?utm_source=private','Треки','zv:artist/1975841/tracks'],
    ['https://vkvideo.ru/live-219125124_456240269','VK Видео','vkv:live-219125124_456240269'],
    ['https://rutube.ru/video/7716bd3e665725c3c008ae7ab4ff02e2/','RUTUBE','web:https://rutube.ru/video/7716bd3e665725c3c008ae7ab4ff02e2/'],
    ['https://mover.uz/watch/Mcjx7eaI','mover.uz','web:https://mover.uz/watch/Mcjx7eaI'],
  ].entries()) {
    if (i===0) {
      await run(`$('room-message-input').value='@Совон включи ${link}';$('room-message-form').requestSubmit();true`);
      await wait("!roomComposer.pending.size && !$('room-message-input').value && document.querySelector('#owl-listen .owl-sync')");
      assert.ok(await run(`!$('room-messages').textContent.includes('${link}')`));
    } else {
    await run("$('owl-link').click();true");
    await wait("document.querySelector('.ask-text-input')");
    await run(`document.querySelector('.ask-text-input').value='${link}';document.querySelector('.ask-text-card [data-ok]').click();true`);
    }
    await wait(`$('owl-listen').textContent.includes('${label}') && $('owl-listen').querySelector('.owl-sync')`);
    assert.ok(await run("!document.querySelector('.owl-share')"));
    {
      observed=null;
      let track=/^(vkv|web):/.test(resource)?'':resource.startsWith('vk:')?'-21_72':'72';
      sample={playing:true,position:13000,track};
      await run("document.querySelector('#owl-listen .owl-sync').click();true");
      if (resource.startsWith('web:')) {
        await wait("!$('dialog').classList.contains('hidden')");
        await run("$('dialog-ok').click();true");
      }
      await waitFor(second,"!!document.querySelector('.owl-sync-join')",'Общий плеер',5000);
      await waitFor(second,"document.querySelector('.owl-sync-join')?.ariaLabel==='Отключиться от эфира'",'Автоматическое подключение участника',5000);
      assert.equal(bindings.size,2);
      for (const [w,where] of [[win,'#owl-listen'],[second,'#owl-offer']]) {
        await waitFor(w,`document.querySelector('${where} .room-companion.is-playing[data-pose="${track?'soundtrack':'cinema'}"]')?.offsetWidth>=32`,'Совон в голосовой',5000);
        assert.ok(await js(w,`!document.querySelector('${where} #sovon-meter')`));
      }
      if (!track) {
        for (const w of [win,second]) {
          const where=w===win?'#owl-listen':'#owl-offer';
          await checkActions(w,where);
          if(w===win && resource.startsWith('vkv:'))await screenshot(win,'vk-tools');
          await js(w,`document.querySelector('${where} .owl-float').click();true`);
          await waitFor(w,"document.querySelector('.player-pop .owl-screen')?.offsetHeight>80",'Плавающее видео',3500);
          const left=await js(w,"document.querySelector('.player-pop .owl-screen').getBoundingClientRect().left");
          for(let attempt=0;attempt<30 && videoRects.get(w.webContents.id)?.x!==left;attempt++) await sleep(50);
          assert.equal(videoRects.get(w.webContents.id)?.x,left,'Координаты видео в плавающем окне');
          if(w===win && resource.startsWith('vkv:')) {
            await win.webContents.executeJavaScript("document.querySelector('.player-pop .owl-full').click();true",true);
            await wait("document.fullscreenElement?.matches('.owl-surface')");
            await run("document.exitFullscreen()");
            await wait("!document.fullscreenElement");
            await sleep(250);
            await screenshot(win,'vk-movie-pop');
          }
          await js(w,"document.querySelector('.player-pop .pop-return').click();true");
          await waitFor(w,`document.querySelector('${where} .owl-screen')?.offsetHeight>80`,'Возврат видео',3500);
          assert.equal(bindings.size,2);
        }
        const original=bindings.get(win.webContents.id);
        await run("showFriendsTab('all');true");
        await wait("document.querySelector('.player-pop .owl-screen')?.offsetHeight>80");
        await run(`openRoomChat(${room.id});true`);
        await wait("document.querySelector('#owl-listen .owl-screen')?.offsetHeight>80");
        assert.ok(original && bindings.get(win.webContents.id)===original);
      }
      if (track) {
        assert.ok(await run("document.querySelector('#owl-listen .owl-deck').offsetHeight>80 && !document.querySelector('#owl-listen .owl-screen').offsetHeight"));
        assert.ok(await run("document.querySelectorAll('#owl-listen .owl-tracks button').length===3"));
        if (!i) {
          await checkActions(win,'#owl-listen');
          await checkActions(second,'#owl-offer');
          await screenshot(win,'music-compact');
          assert.ok(await run(`(() => {
            const d=document.querySelector('#owl-listen .owl-deck'),q=d.querySelector('.owl-tracks');
            if (!q.hidden || d.querySelector('.owl-album').textContent!=='Вокруг озера') return false;
            d.querySelector('.owl-list-toggle').click();
            const volume=d.querySelector('.owl-level input');
            volume.value='0';volume.dispatchEvent(new Event('input'));
            return !q.hidden && OwlDeck.savedLevel()===0;
          })()`));
          await sleep(550);
          await screenshot(win,'owl-queue-103');
        } else if (i===1) assert.equal(await run("document.querySelector('#owl-listen .owl-level input').value"),'0');
      } else assert.ok(await run("document.querySelector('#owl-listen .owl-screen').offsetHeight>80"));
      assert.ok(await js(second,`window.qaOnline.some(m=>m.playback?.resource==='sync:${resource}') && !/utm_source|testPrivateKey|Северный ветер/.test(JSON.stringify(window.qaOnline))`));
      assert.ok(await js(third,"!$('owl-offer').children.length"));
      if (!i) {
        await js(second,"document.querySelector('.owl-sync-join').click();true");
        await waitFor(second,"!document.querySelector('#owl-offer .owl-deck')",'Отключение от музыки',3000);
        await sleep(600);
        assert.equal(bindings.size,1);
        await js(second,"document.querySelector('.owl-sync-join').click();true");
      }
      await waitFor(second,"$('owl-offer').textContent.includes('Идёт эфир')",'Управление ведущего',5000);
      assert.ok(observed.playing && observed.position>=13000);
      if (!i || !track) {
        for (const play of [false,true]) {
          if (track) {
            await waitFor(second,"document.querySelector('#owl-offer .owl-room-toggle:enabled')",'Пауза для участника',4000);
            await js(second,"document.querySelector('#owl-offer .owl-room-toggle').click();true");
          } else {
            for (const w of [win,second])
              assert.ok(await js(w,"!document.querySelector('.owl-web-controls :is(.owl-toggle,.owl-room-toggle)')"));
            viewerRequest=play;
          }
          for (let retry=0;observed.playing!==play && retry<40;retry++) await sleep(100);
          assert.equal(observed.playing,play,'Состояние общего эфира');
        }
      }
      if (resource.startsWith('web:')) {
        for (const w of [win,second]) {
          await w.webContents.executeJavaScript("document.querySelector('.owl-theater').click();true",true);
          await waitFor(w,"document.fullscreenElement?.classList.contains('owl-surface')",'Плеер на весь экран',4500);
          await js(w,"document.exitFullscreen()");
          await waitFor(w,"!document.fullscreenElement",'Возврат к просмотру',4500);
        }
      }
      if (track) {
        assert.equal(observed.track,track);
        assert.ok(await run("!!document.querySelector('#owl-listen .owl-next')"));
        const deck="#owl-listen .owl-deck";
        if (i===2) {
          assert.ok(await run(`(()=>{
            const d=document.querySelector('${deck}');
            if (!d.querySelector('.owl-previous').disabled) return false;
            const volume=d.querySelector('.owl-level input');
            volume.value='7';volume.dispatchEvent(new Event('input'));
            return OwlDeck.savedLevel()===7 && d.querySelector('.owl-level span').textContent==='7%';
          })()`));
          await sleep(600);
          assert.notEqual(observed.volume,0.07);
          assert.ok(await run(`(()=>{
            const s=document.querySelector('${deck} .owl-progress input');
            s.value=87000;
            s.dispatchEvent(new Event('input'));
            return true;
          })()`));
          await sleep(1000);
          assert.equal(await run("document.querySelector('#owl-listen .owl-progress input').value"),'87000');
          await run("document.querySelector('#owl-listen .owl-progress input').dispatchEvent(new Event('pointercancel'));true");
        }
        await wait("document.querySelector('#owl-listen .owl-toggle:enabled')");
        await run("document.querySelector('#owl-listen .owl-toggle').click();true");
        await wait("document.querySelector('#owl-listen .owl-toggle').dataset.icon==='play'");
        await waitFor(second,"document.querySelector('#owl-offer .owl-room-toggle').dataset.icon==='play'",'Пауза с ведущего',4200);
        const seek=pos=>run(`(()=>{
          const slider=document.querySelector('${deck} .owl-progress input');
          slider.value=${pos};slider.dispatchEvent(new Event('input'));
          slider.dispatchEvent(new Event('change'));
          return !slider.disabled;
        })()`);
        for(const pos of [96000,19200,144000]) assert.ok(await seek(pos));
        await wait("document.querySelector('#owl-listen .owl-time').textContent==='2:24 / 3:12'");
        await waitFor(second,"document.querySelector('#owl-offer .owl-progress input').disabled && document.querySelector('#owl-offer .owl-time').textContent.startsWith('2:24')",'Позиция после перемотки',4400);
        assert.equal(observed.playing,false);
        assert.ok(await seek(13000));
        await run("document.querySelector('#owl-listen .owl-toggle').click();true");
        await waitFor(second,"document.querySelector('#owl-offer .owl-room-toggle').dataset.icon==='pause'",'Продолжение с ведущего',4200);
        await wait("document.querySelector('#owl-listen .owl-toggle:enabled')");
        if(i!==2) assert.ok(await js(second,"!document.querySelector('#owl-offer :is(.owl-next,.owl-previous,.owl-toggle)')"));
        if (i===2) {
          assert.ok(await run("$('owl-intro').textContent.includes('Музыка и видео')"));
          await run("document.querySelector('#owl-listen .owl-next').click();true");
          await wait("document.querySelector('#owl-listen .owl-record b').textContent==='Тёплый вечер'");
          await waitFor(second,"window.qaOnline.some(m=>m.playback?.track==='-21_73')",'Трек из очереди на втором устройстве',4000);
          for(let retry=0;observed.track!=='-21_73' && retry<25;retry++)await sleep(100);
          assert.equal(observed.track,'-21_73','Следующая запись у слушателя');
          await run("document.querySelector('#owl-listen .owl-previous').click();true");
          await wait("document.querySelector('#owl-listen .owl-record b').textContent==='Северный ветер'");
          await wait("!document.querySelector('#owl-listen .owl-feedback').textContent");
          for(let retry=0;observed.track!==track && retry<25;retry++)await sleep(100);
          assert.equal(observed.track,track,'Возврат к предыдущей записи у слушателя');
          await waitFor(second,"document.querySelector('#owl-offer .owl-next:enabled')",'Привязка VK',3500);
          await js(second,"document.querySelector('#owl-offer .owl-next').click();true");
          await wait("document.querySelector('#owl-listen .owl-deck').dataset.current==='-21_73'");
          await waitFor(second,"document.querySelector('#owl-offer .owl-deck').dataset.current==='-21_73'",'Подтверждение выбора',3500);
          await js(second,"document.querySelector('#owl-offer .owl-previous').click();true");
          await wait("document.querySelector('#owl-listen .owl-deck').dataset.current==='-21_72'");
          await waitFor(second,"document.querySelector('#owl-offer .owl-deck').dataset.current==='-21_72'",'Общий возврат',3500);
          await run(`(()=>{
            const d=document.querySelector('${deck}');
            d.querySelector('.owl-list-toggle').click();
            const rows=d.querySelectorAll('.owl-tracks button');
            for (const n of [1,2,1,2,1,2,1,2,1,2]) rows[n].click();
            return true;
          })()`);
          await wait("document.querySelector('#owl-listen .owl-deck').dataset.current==='-21_74' && document.querySelector('#owl-listen .owl-next').disabled");
          await waitFor(second,"document.querySelector('#owl-offer .owl-deck').dataset.current==='-21_74' && document.querySelector('#owl-offer .owl-next').disabled",'Конец очереди',4500);
          await run("document.querySelector('#owl-listen .owl-tracks button').click();true");
          await wait("document.querySelector('#owl-listen .owl-deck').dataset.current==='-21_72'");
          await waitFor(second,"document.querySelector('#owl-offer .owl-deck').dataset.current==='-21_72'",'Возврат к началу',4500);
        }
        // A new track must be sent even when both clocks have the same position.
        track=resource.startsWith('vk:')?'-21_74':'73';
        sample={...sample,track};
        await waitFor(second,`window.qaOnline.some(m=>m.playback?.resource==='sync:${resource}' && m.playback.track==='${track}')`,'Смена записи',3200);
        for(let retry=0;observed.track!==track && retry<20;retry++)await sleep(100);
        assert.equal(observed.track,track);
        if (!i) {
          sample={...sample,position:1000};
          await wait("parseFloat(document.querySelector('#owl-listen .owl-progress input').style.getPropertyValue('--range-p'))<1");
        }
        if (i===2) {
          sample={waiting:true};
          await waitFor(second,"$('owl-offer').textContent.includes('На паузе')",'Загрузка без выхода',4500);
          assert.equal(bindings.size,2);
          for(let retry=0;observed.playing && retry<25;retry++)await sleep(100);
          assert.equal(observed.playing,false);
          assert.equal(observed.track,track,'Слушатель сохранил трек при загрузке');
        }
      }
      sample={playing:false,position:24000,track};
      for(let retry=0;observed.position!==24000 && retry<25;retry++)await sleep(100);
      await waitFor(second,"$('owl-offer').textContent.includes('На паузе')",'Общая пауза',5000);
      assert.ok(!observed.playing && observed.position===24000);
      if (i===2) await screenshot(win,'owl-shared-97');
      sample={playing:true,position:24000,track};
      await waitFor(second,"$('owl-offer').textContent.includes('Идёт эфир')",'Возобновление эфира',5000);
      for (let retry=0;(!observed.playing || observed.position<24000) && retry<20;retry++) await sleep(100);
      assert.ok(observed.playing && observed.position>=24000,'Возобновление у слушателя '+resource.split(':')[0]);
      assert.ok(await js(second,"!JSON.stringify(window.qaOnline).includes('testPrivateKey')"));
      assert.ok(await run(`!document.querySelector('#owl-listen .owl-sync').offsetWidth &&
        document.querySelector('#owl-listen .owl-close').ariaLabel.includes('для всех')`));
      await run("document.querySelector('#owl-listen .owl-close').click();true");
      await waitFor(second,"!$('owl-offer').children.length",'Завершение общего плеера',5000);
    }
  }
  await run("window.OwlPlaylist.close();true");
  await waitFor(second,"!$('owl-offer').children.length",'Закрытие общего плеера',5000);
  await run("$('owl-lists').click();true");
  await wait("document.querySelectorAll('.mix-entry').length===3");
  assert.equal(await run("document.querySelector('.mix-play').textContent"),'Включить для канала');
  assert.ok(await run("document.querySelector('.mix-entry').textContent.includes('Яндекс') && document.querySelector('.mix-entry .mix-title b').textContent==='Вечерний альбом'"));
  sample={track:'72',playing:false,position:0};
  await run("document.querySelector('.mix-play').click();true");
  await wait("document.querySelector('#owl-listen .mix-playing')?.textContent.includes('1 / 3')");
  await wait("document.querySelector('#owl-listen .owl-deck.is-playing')");
  await sleep(250);
  await screenshot(win,'playlist-in-room');
  await waitFor(second,"window.qaOnline.at(-1)?.playback?.resource==='sync:ya:album/823' && document.querySelector('#owl-offer .owl-deck.is-playing')",'Эфир из личной подборки',6500);
  sample={track:'74',playing:true,position:191500};
  await wait("document.querySelector('#owl-listen .owl-deck').dataset.current==='74'");
  sample={track:'72',playing:true,position:100};
  await wait("document.querySelector('#owl-listen .mix-playing')?.textContent.includes('2 / 3')");
  await waitFor(second,"window.qaOnline.at(-1)?.playback?.resource==='sync:zv:track/72' && document.querySelector('#owl-offer .owl-deck.is-playing')",'Смена сервиса у слушателя',6500);
  assert.ok(await js(second,"!$('owl-offer').textContent.includes('На вечер') && !$('owl-offer').textContent.includes('Вечерний альбом')"));
  sample={track:'-21_72',playing:false,position:0,ended:'72'};
  await wait("document.querySelector('#owl-listen .mix-playing')?.textContent.includes('3 / 3')");
  await waitFor(second,"window.qaOnline.at(-1)?.playback?.resource==='sync:vk:music/playlist/-500_12' && document.querySelector('#owl-offer .owl-deck.is-playing')",'Последняя ссылка у слушателя',6500);
  sample={track:'-21_74',playing:true,position:191500};
  await wait("document.querySelector('#owl-listen .owl-deck').dataset.current==='-21_74'");
  sample={track:'72',playing:false,position:0,ended:'-21_74'};
  await wait("document.querySelector('#owl-listen .mix-playing')?.textContent.includes('1 / 3')");
  await waitFor(second,"window.qaOnline.at(-1)?.playback?.resource==='sync:ya:album/823' && window.qaOnline.at(-1)?.playback?.track==='72' && document.querySelector('#owl-offer .owl-deck.is-playing')",'Повтор с первого трека у слушателя',6500);
  await run("window.OwlPlaylist.close();true");
  await waitFor(second,"!$('owl-offer').children.length",'Остановка подборки',5000);
  await run("showFriendsTab('all');$('sovon-friend').click();true");
  await wait("state.sovonOpen && state.room?.joined");
  await run("window.MusicLists.open();true");
  await wait("document.querySelectorAll('.mix-entry').length===3");
  assert.equal(await run("document.querySelector('.mix-play').textContent"),'Включить для канала');
  await sleep(250);
  await screenshot(win,'playlist-from-sovon-room');
  sample={track:'72',playing:false,position:0};
  await run("document.querySelector('.mix-entry .mix-title').click();true");
  await waitFor(second,"window.qaOnline.at(-1)?.playback?.resource==='sync:ya:album/823' && !!document.querySelector('#owl-offer .owl-deck.is-playing')",'Из Совона в подключённую комнату',6500);
  await run('window.OwlPlaylist.close();true');
  await waitFor(second,"!$('owl-offer').children.length",'Закрытие эфира из чата Совона',5000);
  await run("window.qaAsk=askText;askText=async(t,v,opts)=>{const u='https://invalid.invalid/episodes/1/';const s=await opts.validate(u);return s?null:u;};true");
  await run("$('owl-link').onclick().then(()=>{askText=window.qaAsk;return true;})");
  await wait("document.querySelector('#owl-listen .owl-window') && !document.querySelector('#owl-listen iframe')");
  await screenshot(win,'owl-page-96');
  await run("window.OwlPlaylist.close();true");
  // Use a deterministic media clock, never request external media in CI.
  const movie="document.querySelector('#owl-listen video')";
  const mockVideo=`window.qaCreate=document.createElement;
    document.createElement=function(tag,...args){
      const n=window.qaCreate.call(this,tag,...args);
      if(tag==='video') Object.defineProperties(n,{
        src:{set(v){window.qaSource=v;}},readyState:{value:4},paused:{value:true,writable:true},
        currentTime:{value:0,writable:true},play:{value:async()=>{
          if(n.paused){n.paused=false;n.dispatchEvent(new Event('play'));n.dispatchEvent(new Event('playing'));}
        }},
        pause:{value:()=>{if(!n.paused){n.paused=true;n.dispatchEvent(new Event('pause'));}}},load:{value:()=>{}}
      });
      return n;
    };true`;
  await run(mockVideo);
  await js(second,mockVideo);
  await run("$('owl-link').click();true");
  await wait("document.querySelector('.ask-text-input')");
  await run("document.querySelector('.ask-text-input').value='https://media.example.org/show/test.mp4';document.querySelector('.ask-text-card [data-ok]').click();true");
  await wait("document.querySelector('#owl-listen .owl-open')");
  await run("document.querySelector('#owl-listen .owl-open').click();true");
  await run(movie+".currentTime=5;"+movie+".play(); true");
  await waitFor(second,"$('owl-resume').offsetWidth && $('owl-resume').textContent.includes('media.example.org')",'Согласие на просмотр',6000);
  assert.ok(await js(second,"!window.qaSource"));
  assert.ok(await js(third,"!$('owl-resume').offsetWidth"));
  await js(second,"$('owl-resume').querySelector('button').click();true");
  await waitFor(second,movie+"?.currentTime>=5 && !"+movie+".paused && window.qaSource.startsWith('sozvon-preview:')",'Просмотр в комнате',6000);
  for (const paused of [true,false]) {
    assert.ok(await js(second,"!document.querySelector('#owl-listen .owl-room-toggle')"));
    await js(second,movie+(paused?".pause();true":".play().then(()=>true)"));
    await wait(movie+".paused==="+paused);
    await waitFor(second,movie+".paused==="+paused,'Пауза фильма по запросу зрителя',5000);
  }
  await run(movie+".currentTime=21;"+movie+".pause();true");
  await waitFor(second,movie+".currentTime===21 && "+movie+".paused",'Пауза и перемотка',6000);
  await run("window.OwlPlaylist.close();document.createElement=window.qaCreate;true");
  await waitFor(second,"!$('owl-listen').children.length",'Конец фильма',6000);
  await js(second,"document.createElement=window.qaCreate;true");
  await run("$('owl-library').click();true");
  await wait("$('music-library').querySelector('input[type=file]')");
  await run("const picker=$('music-library').querySelector('input[type=file]');picker.files=window.testAudio();picker.dispatchEvent(new Event('change'));true");
  // The progress message includes the filename before upload finishes. Only
  // click the new picker once both rows are rendered and perform() unlocks it.
  await wait(`(() => {
    const body = document.querySelector('#music-library[open] .music-body');
    if (!body || body.inert) return false;
    const tracks = body.querySelectorAll('button.music-file-name');
    return tracks.length === 2 && tracks[1].textContent === 'После дождя.wav' &&
      !!body.querySelector('.music-import summary');
  })()`);
  await screenshot(win,'sovon-library');
  await run("document.querySelector('#music-library .music-import summary').click();true");
  await wait("!!document.querySelector('#music-library .music-import[open] .music-copy:enabled')");
  assert.equal(await run("document.querySelectorAll('#music-library .music-file-play').length"),1);
  assert.equal(await run("document.querySelectorAll('#music-library button.music-file-name').length"),2);
  await screenshot(win,'channel-import');
  await run("document.querySelector('.music-copy').click();true");
  await wait("document.querySelectorAll('#music-library .mix-entry').length===3");
  const imported=await api('GET',library,null,observer.token);
  assert.equal(imported.lists[1].name,'На вечер');
  assert.deepEqual(imported.lists[1].links.map(l=>l.resource),['ya:album/823','zv:track/72','vk:music/playlist/-500_12']);
  assert.equal(imported.lists[1].links[0].label,'Вечерний альбом');
  assert.ok(!JSON.stringify(imported).includes('_personal'));
  await run("document.querySelector('#music-library .music-import summary').click();true");
  await wait("!!document.querySelector('.music-target')");
  await run(`(()=>{const targetList=document.querySelector('.music-target');targetList.selectedIndex=1;targetList.dispatchEvent(new Event('change'));document.querySelector('.music-copy').click();return true;})()`);
  await wait("document.querySelectorAll('#music-library .mix-entry').length===6");
  await run(`(()=>{const editor=document.querySelector('#music-library section .music-link-editor');
    editor.querySelector('.mix-url').value='https://music.yandex.ru/album/154487';
    editor.querySelector('.mix-label').value='Ещё один альбом';editor.querySelector('.mix-add').click();return true;})()`);
  await wait("document.querySelectorAll('#music-library .mix-entry').length===7");
  await run("document.querySelector('#music-library section .mix-entry:last-child [data-action=trash]').click();true");
  await wait("document.querySelectorAll('#music-library .mix-entry').length===6");
  await screenshot(win,'channel-links');
  await run("for(const panel of document.querySelectorAll('#music-library details')) panel.open=false;$('music-library').scrollTop=0;true");
  await wait(`[...document.querySelectorAll('#music-library section')].every(section=>
    !section.querySelector('.music-links').open && section.querySelector('.music-list-head .music-online-play')?.checkVisibility() &&
    !section.querySelector('.music-link-editor').checkVisibility())`);
  await screenshot(win,'channel-links-closed');
  sample={track:'72',playing:false,position:0};
  await run("document.querySelector('.music-online-play').click();true");
  await waitFor(second,"window.qaOnline.at(-1)?.playback?.resource==='sync:ya:album/823' && document.querySelector('#owl-offer .owl-deck.is-playing')",'Импортированный плейлист у слушателя',6500);
  await js(second,"document.querySelector('#owl-offer .owl-room-toggle').click();true");
  await wait("document.querySelector('#owl-listen .owl-toggle').dataset.icon==='play'");
  await waitFor(second,"document.querySelector('#owl-offer .owl-room-toggle').dataset.icon==='play'",'Общая пауза из импортированного плейлиста',4200);
  await run("window.OwlPlaylist.close();true");
  await waitFor(second,"!$('owl-offer').children.length",'Закрытие импортированной подборки',5000);
  await run("$('owl-library').click();true");
  await wait("$('music-library').querySelector('input[type=file]')");
  const publicLists=await api('GET',library,null,observer.token);
  assert.equal(publicLists.lists[0].tracks.length,2);
  assert.ok(!JSON.stringify(publicLists).includes(mix));
  await assert.rejects(api('GET',url+'/'+publicLists.lists[0].tracks[0].id+'?room='+room.id,null,observer.token));
  await run("$('music-library').querySelectorAll('button.music-file-name')[1].click();true");
  await wait("!$('music-library').open && state.room.session.local.music?.file?.name==='После дождя.wav'");
  await waitFor(second,"!!$('owl-live').offsetWidth",'Запуск по названию трека у слушателя',12000);
  await run("$('owl-stop').click();true");
  await wait("!state.room.session.local.music");
  await run("$('owl-library').click();true");
  await wait("!!$('music-library').querySelector('.music-file-play')");
  await run("$('music-library').querySelector('.music-file-play').click();true");
  await wait("!$('music-library').open && state.room.session.local.music?.file?.name==='Тихая гавань.wav' && state.room.session.local.music.queue.length===1");
  await run("$('owl-stop').click();true");
  await run(`(() => {
    $('owl-files').click=()=>{};
    $('owl-pick').dispatchEvent(new Event('click'));
    $('owl-files').files=window.testAudio();
    $('owl-files').dispatchEvent(new Event('change'));
    return true;
  })()`);
  await sleep(600);
  await waitFor(second,"$('owl-live').offsetWidth && $('owl-gains').querySelector('input')","Плеер слушателя",12000);
  assert.equal(await js(third,"$('owl-live').offsetWidth"),0);
  await screenshot(second,'sovon-listener');
  await js(second,"document.querySelector('#owl-gains .owl-room-toggle').click();true");
  await wait("state.room.session.local.music.audio.paused");
  await waitFor(second,"$('owl-gains').querySelector('.owl-room-toggle')?.ariaLabel==='Продолжить для всех'",'Общая пауза загруженного трека',4000);
  await js(second,"document.querySelector('#owl-gains .owl-room-toggle').click();true");
  await wait("!state.room.session.local.music.audio.paused");
  await run("$('owl-tracks').click();$('owl-seek').value=12;$('owl-seek').dispatchEvent(new Event('input'));true");
  await wait("$('owl-time').textContent.includes('0:12')");
  await screenshot(win,'sovon-player');
  await run("window.qaMusic=state.room.session.local.music;showFriendsTab('all');openSettings('profile');true");
  await sleep(350);
  assert.ok(await run("window.qaMusic===state.room.session.local.music && !window.qaMusic.audio.paused"));
  await run(`closeSettings();openRoomChat(${room.id});true`);
  await run("onUpdateStatus({state:'available',version:'4.0.0-test.123'});true");
  await wait("$('update-bar').offsetHeight && $('voice-panel').offsetHeight");
  assert.ok(await run(`(() => {
    const [bar,voice,profile]=[$('update-bar'),$('voice-panel'),document.querySelector('.me-panel')].map(el=>el.getBoundingClientRect());
    return bar.bottom<=voice.top+.5 && voice.bottom<=profile.top+.5 && profile.bottom<=innerHeight+.5;
  })()`),'update offer must not cover the active call or profile');
  assert.ok(await run(`['deafen-btn','voice-leave'].every(id=>{
    const button=$(id), svg=button.querySelector('svg');
    const icon=svg.getBoundingClientRect(), parent=button.parentElement.getBoundingClientRect();
    const box=svg.getBBox();
    return icon.width>=16 && icon.right+4<=parent.right && box.x>=1 && box.x+box.width<=23;
  })`),'voice buttons must stay inside the panel and SVG viewport');
  await screenshot(win,'sovon-update-voice');
  await run("onUpdateStatus({state:'latest'});true");
  await wait("!!state.room?.session.local.music && !$('owl-next').disabled");
  await run("$('owl-pause').click();$('owl-volume').value=17;$('owl-volume').dispatchEvent(new Event('input'));$('owl-seek').value=1;$('owl-seek').dispatchEvent(new Event('input'));true");
  await wait("state.room.session.local.music.audio.paused && state.room.session.local.music.audio.currentTime>=0.95");
  await waitFor(second,"$('owl-live').offsetWidth && $('owl-gains').querySelector('.owl-room-toggle')?.ariaLabel==='Продолжить для всех'","Пауза у слушателя");
  await run("$('owl-next').click();true");
  await wait("$('owl-now').textContent.includes('После дождя.wav')");
  await run("$('owl-prev').click();true");
  await wait("$('owl-now').textContent.includes('Тихая гавань.wav')");
  await run("state.room.session.local.setMuted(true);true");
  assert.equal(await run("!state.room.session.local.music && !state.room.session.local.tracks.mic.enabled"),true);
  for (const listener of [second,third]) {
    assert.equal(await js(listener,"$('owl-link').offsetWidth + $('owl-invite').offsetWidth"),0);
    assert.equal(await js(listener,`document.body.innerHTML.includes('${mix}') || !!$('owl-listen').children.length`),false);
  }
  assert.equal(await js(third,'!!state.room'),false);
  await js(second,"leaveRoomVoice();true");
  await run("leaveRoomVoice();true");
  await wait("!$('owl-listen').children.length");
  await run(`openRoomChat(${room.id});$('room-message-input').value='@сов';roomComposer.updateMentions();true`);
  await wait("roomComposer.mentions?.list[0].username==='Совон'");
  await run("roomComposer.closeMentions();$('room-message-input').value='@Совон кто ты?';$('room-message-form').requestSubmit();true");
  await wait("$('dialog-ok').offsetWidth");
  assert.ok(await run("!$('owl-remember').checked"));
  await run("$('owl-remember').click();$('dialog-cancel').click();true");
  await wait("!$('room-message-form').querySelector('[type=submit]').disabled");
  await run("$('room-message-form').requestSubmit();true");
  await wait("$('dialog-ok').offsetWidth && !$('owl-remember').checked");
  await screenshot(win,'owl-consent-95');
  assert.ok(await run("$('owl-remember').click();$('owl-remember').checked"));
  await run("$('dialog-ok').click();true");
  await wait("document.querySelector('#room-messages .owl-answer')?.textContent.includes('Я Совон')");
  await sleep(300);
  await screenshot(win,'sovon-room');
  for (const [question,answer] of [
    ['какой набор команд у тебя есть?', 'Напиши @Совон'],
    ['Как включить через тебя тут музыку?', 'Проигрывать файлы ведущего'],
    ['Как ты можешь помочь каналу?', 'Напиши @Совон']
  ]) {
    await run(`$('room-message-input').value='@Совон ${question}';$('room-message-form').requestSubmit();true`);
    if (question.startsWith('какой')) {
      await wait("!roomComposer.pending.size || $('dialog-ok').offsetWidth");
      assert.ok(await run("!$('dialog-ok').offsetWidth && Object.keys(localStorage).some(k=>k.startsWith('room-sovon-consent-'))"),'Согласие должно сохраниться');
    }
    if (question.startsWith('Как')) {
      await wait("$('dialog-ok').offsetWidth && !$('owl-remember').checked");
      await run("$('dialog-ok').click();true");
    }
    await wait(`!roomComposer.pending.size && state.roomHistory.get(${room.id}).some(m=>m.plain?.text==='@Совон ${question}' && m.plain?.sovonAnswer?.includes('${answer}'))`);
    if (question.startsWith('какой')) {
      assert.ok(await run("!$('dialog-ok').offsetWidth"));
      // A server-side change in handling needs new consent even within this room.
      await run(`window.qaSettings=hubById(${hub.id}).sovon;
        hubById(${hub.id}).sovon={...window.qaSettings,cloud:true};
        $('room-message-input').value='@Совон привет';
        $('room-message-form').requestSubmit();true`);
      await wait("$('dialog-ok').offsetWidth && $('dialog-text').textContent.includes('внешнему') && !$('owl-remember').checked");
      await run(`$('dialog-cancel').click();hubById(${hub.id}).sovon=window.qaSettings;true`);
      await wait("!roomComposer.pending.size");
      await run("$('owl-confirm-reset').click();true");
    }
  }
  await js(second,`openRoomChat(${room.id});true`);
  await waitFor(second,"document.querySelector('#room-messages .owl-answer')?.textContent.includes('Я Совон')","Получен ответ Совона",13000);
  assert.equal(await js(second,`!!state.roomHistory.get(${room.id}).find(m=>m.enc && m.plain?.sovonAnswer==='Я Совон')`),true);
  assert.equal(await run(`window.RoomAssistant.flags(${room.id},[{id:1,text:'https://example.com'},{id:2,text:'x',createdAt:1},{id:3,text:'x',createdAt:2},{id:4,text:'x',createdAt:3}]).size`),2);
  await run(`openHubSettings(${hub.id},'sovon');document.querySelector('.owl-role [name=replies]').click();true`);
  await wait(`!hubById(${hub.id}).sovon.replies`);
  assert.equal(await run(`window.RoomAssistant.candidates(roomById(${room.id})).length`),0);
  await run("closeHubSettings();openSettings('about');true");
  await wait("$('owl-tour-open').offsetWidth");
  await run("$('owl-tour-open').click();true");
  await wait("$('owl-tour').open");
  ipcMain.handle('music-page:status',()=>({ya:'connected',vk:'saved',zv:'guest',sp:'guest'}));
  for(let i=0;i<7;i++){
    await sleep(300);
    await screenshot(win,'guide-'+i);
    assert(await run(`(()=>{
      const r=document.querySelector('.tour-focus').getBoundingClientRect();
      const c=document.querySelector('.tour-card').getBoundingClientRect();
      return r.width>12 && r.height>12 && (c.left>=r.right || c.right<=r.left || c.top>=r.bottom || c.bottom<=r.top)
        && $('owl-tour').querySelector('h2').textContent===sovonTour.pages[${i}][1];
    })()`),'tour step '+i);
    await run("$('owl-tour').querySelector('.tour-controls button:last-child').click();true");
  }
  await sleep(150);
  ipcMain.removeHandler('music-page:status');
  assert(await run("!$('owl-tour').open && document.querySelector('#set-nav .active').dataset.tab==='about'"));
  await run("showSettingsTab('training');true");
  await wait("$('tour-topics').children.length===sovonTour.pages.length && $('tour-replay').offsetWidth");
  await wait("$('toast').classList.contains('hidden')");
  await sleep(750);
  await screenshot(win,'training-topics');
  await run("$('tour-topics').children[3].click();true");
  await wait("$('owl-tour').open && $('owl-tour').querySelector('h2').textContent==='Плеер и очередь'");
  await run("$('owl-tour').close();true");
  await sleep(100);
  assert.equal(await run("safeAttachmentName('test.exe.')"),'test.exe.blocked');
  await run("closeSettings();true");
  await wait("$('toast').classList.contains('hidden')");
  // Closing a topic restores focus and scroll. Scroll cancels pointer tooltips.
  await sleep(800);
  await run(`document.querySelector('.room-section[data-section="voice"] button').dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));true`);
  await wait("document.querySelector('.app-tip:not(.hidden)')?.textContent==='Создать голосовую комнату'");
  await sleep(220);
  assert.ok(await run("document.querySelector('.app-tip').getBoundingClientRect().right <= document.querySelector('.sidebar').getBoundingClientRect().right"));
  await screenshot(win,'room-tip-101');
  await run(`document.querySelector('.room-section[data-section="voice"] button').dispatchEvent(new MouseEvent('mouseout',{bubbles:true}));
    document.querySelector('.room-section[data-section="voice"] button').click();true`);
  await run(`document.querySelector('[name="room-kind"][value="forum"]').click();
    $('room-private').click();
    $('room-name').value='Идеи ';
    $('rc-emoji').click();$('rc-symbols').children[6].click();
    document.querySelector('#rc-options input[name="memberIds"][value="${guest.user.id}"]').click();true`);
  await sleep(350);
  await screenshot(win,'room-create-101');
  await run("$('room-create-submit').click();true");
  await wait("roomById(state.selectedRoomId)?.kind==='forum' && $('room-messages').classList.contains('forum-feed')");
  const forumId = await run('state.selectedRoomId');
  await waitFor(second, `roomById(${forumId})?.name.includes("💡")`, 'Приглашённый видит форум');
  assert.equal(await js(third,`!!roomById(${forumId})`), false);
  await run("$('room-message-input').value='Что добавим в следующей версии?';$('room-message-form').requestSubmit();true");
  await wait("document.querySelector('#room-messages .msg-thread-link')?.textContent==='Обсудить тему'");
  await run("document.querySelector('#room-messages .msg-thread-link').click();true");
  await wait("$('thread-panel').classList.contains('thread-open')");
  await sleep(350);
  await screenshot(win,'forum-101');
  await js(third,"showFriendsTab('all');$('sovon-friend').click();true");
  await waitFor(third,"state.sovonOpen && !$('sovon-input').disabled","Личный чат для предложения");
  await js(third,"$('sovon-input').value='Какие функции ты можешь делать?';$('sovon-form').requestSubmit();true");
  await waitFor(third,"!$('sovon-input').disabled && !$('sovon-cloud').checked && ['В базовом режиме','В свободном диалоге'].every(t=>$('sovon-feed').lastChild.textContent.includes(t))","Справка без свободного диалога");
  await js(third,"$('sovon-cloud').click();$('sovon-accept').click();true");
  await waitFor(third,"$('sovon-cloud').checked && !$('sovon-input').disabled","Режим диалога");
  for (const [question,expected] of [
    ['Давай поговорим о погоде?', 'погода'],
    ['Какие у тебя есть режимы работы и что ты в них умеешь?', 'В свободном диалоге'],
    ['А что включает в себя базовый режим?', 'настроить звук'],
    ['А в свободном?', 'предыдущие реплики'],
    ['Сколько у нас лимитов*?', 'Справка'],
    ['Какие функции ты можешь делать?', 'настроить звук'],
    ['А что ты можешь тут сделать?', 'оформить идею'],
    ['У меня есть идея для твоего приложения, послушаешь?', 'черновик'],
    ['Добавить закладки в форум', 'Кому это пригодится'],
    ['Так проще вернуться к важным темам', 'на примере'],
    ['Нажимаю звёздочку рядом с темой', 'Пример — Нажимаю звёздочку']
  ]) {
    await js(third,`$('sovon-input').value=${JSON.stringify(question)};$('sovon-form').requestSubmit();true`);
    await waitFor(third,`!$('sovon-input').disabled && $('sovon-feed').lastChild.lastChild.textContent.includes(${JSON.stringify(expected)})`,'Черновик '+expected,10000);
  }
  assert.ok(await js(third,"$('sovon-feed').lastChild.textContent.includes('Идея — Добавить закладки') && $('sovon-feed').lastChild.textContent.includes('Польза — Так проще')"));
  await sleep(350);
  await screenshot(third,'sovon-idea-102');
  await js(third,"$('sovon-quota').click();true");
  await waitFor(third,"$('sovon-percent').textContent==='—' && $('sovon-reset').textContent.includes('справка')",'Остаток Совона',5000);
  assert.ok(await js(third,`(async()=>{
    const {remaining,limit}=await Api.get('/sovon/limits');
    return remaining===limit && limit===60 &&
      $('sovon-quota-used').textContent==='' && $('sovon-quota-access').textContent.includes('справка') &&
      !$('sovon-quota-info').classList.contains('hidden');
  })()`));
  await screenshot(third,'sovon-quota-104');
  await js(third,"$('sovon-quota').dispatchEvent(new PointerEvent('pointerenter'));true");
  assert.ok(await js(third,"$('sovon-reset').matches(':popover-open') && $('sovon-reset').getBoundingClientRect().bottom<$('sovon-meter').getBoundingClientRect().top"));
  await screenshot(third,'sovon-tip-104');
  assert.ok(await js(third,"$('sovon-reset').textContent.includes('справка')"));
  await js(third,"$('sovon-quota').dispatchEvent(new PointerEvent('pointerleave'));true");
  assert.ok(await js(third,"!$('sovon-reset').matches(':popover-open')"));
  console.log('Совон · справка, защищённая история, навигация, ошибка, сброс — OK');
});
