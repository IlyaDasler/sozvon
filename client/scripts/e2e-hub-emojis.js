// Свои смайлики канала: создатель добавляет в настройках, все видят в окне смайликов и в сообщениях.
// Запуск (сервер должен работать): node_modules/electron/dist/electron.exe scripts/e2e-hub-emojis.js
const fs = require('fs');
const { screenshot, api, befriend, register, js, waitFor, sleep, openClient, runTest } = require('./e2e-lib');

const fill = (id, value) => `(() => { const i = document.getElementById('${id}'); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
const send = (id, text) => `(() => { const a = document.getElementById('${id}'); a.focus(); a.value = ${JSON.stringify(text)}; a.dispatchEvent(new Event('input', { bubbles: true })); a.form.requestSubmit(); return true; })()`;
const image = `document.querySelector('#room-messages .msg:last-child img.hub-emoji')`;

// Настоящий файл: зелёный квадрат, как если бы его выбрали на диске
const pick = `(async () => {
  const c = document.createElement('canvas'); c.width = c.height = 300;
  const g = c.getContext('2d'); g.fillStyle = '#2ecc71'; g.fillRect(0, 0, 300, 300);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  await addHubEmoji(new File([blob], 'кот.png', { type: 'image/png' }));
  return true;
})()`;

runTest(async () => {
  const a = await register('hea', 'Аня');
  const b = await register('heb', 'Боря');
  await befriend(a, b);
  const hub = await api('POST', '/hubs', { name: 'Смайлы' }, a.token);
  await api('POST', `/hubs/${hub.id}/invites`, { userIds: [b.user.id] }, a.token);
  await api('POST', `/hub-invites/${hub.id}/accept`, null, b.token);
  const room = await api('POST', '/rooms', { name: 'чат', kind: 'text', hubId: hub.id }, a.token);
  const winA = await openClient('hea', a);
  const winB = await openClient('heb', b);
  for(const w of [winA,winB]) await w.webContents.insertCSS('*{animation:none!important;transition:none!important}');
  for (const w of [winA, winB]) await waitFor(w, 'e2eeReady()', 'ключ');
  for (const w of [winA, winB]) await js(w, `openHub(${hub.id}); selectRoom(${room.id}); true`);

  // Обычный участник видит список без управления
  await js(winB, `openHubSettings(${hub.id}); true`);
  await waitFor(winB, `!document.querySelector('#hs-nav [data-tab="emojis"]').classList.contains('hidden')`, 'вкладка у участника', 3000);
  await js(winB, `document.querySelector('#hs-nav [data-tab="emojis"]').click(); true`);
  if (await js(winB, "!!document.getElementById('hs-emoji-name')")) throw Error('Участник получил редактор');
  await require('node:assert/strict').rejects(api('PUT','/hubs/'+hub.id+'/emojis/cat',{},b.token),/Нет прав/);
  await js(winA, `openHubSettings(${hub.id},'emojis'); true`);
  await waitFor(winA, `Boolean(document.getElementById('hs-emoji-name'))`, 'поле имени', 2000);
  await js(winA, fill('hs-emoji-name', 'кот'));
  await js(winA, pick);
  await waitFor(winA, `hubById(${hub.id}).emojis.some((e) => e.name === 'кот')`, 'смайлик дошёл до Ани', 4000);
  await waitFor(winB, `document.querySelector('.hs-emoji')?.textContent.includes(':кот:')`, 'смайлик в списке', 3000);
  console.log('✔ участнику отказано, создатель добавил смайлик');

  // Занятое имя: понятная ошибка
  await js(winA, fill('hs-emoji-name', 'кот'));
  await js(winA, pick);
  await waitFor(winA, `document.getElementById('hs-error').textContent.includes('уже есть')`, 'ошибка занятого имени', 3000);
  await js(winB, 'closeHubSettings(); true');
  await js(winA, 'closeHubSettings(); true');
  console.log('✔ занятое имя отклоняется');

  // Выбор из окна смайликов
  await js(winA, `roomComposer.emojiBtn.click(); true`);
  await waitFor(winA, `document.querySelector('.emoji-tab.active')?.dataset.group === 'Канал'`, 'вкладка канала', 2000);
  await js(winA, `document.querySelector('.emoji-grid .emoji img.hub-emoji').closest('button').click(); true`);
  await waitFor(winA, `document.getElementById('room-message-input').value === ':кот: '`, 'смайлик в черновике', 2000);
  await js(winA, `document.getElementById('room-message-form').requestSubmit(); true`);
  await waitFor(winB, `Boolean(${image}?.naturalWidth)`, 'смайлик в сообщении у Бори', 5000);
  if ((await js(winB, `${image}.naturalWidth`)) !== 128) throw new Error('Картинка не приведена к 128×128');
  console.log('✔ смайлик выбирается и виден в сообщении');

  const checkReactions = async token => {
    await js(winB, `(() => {
      const row=document.querySelector('#room-messages .msg:last-child');
      openReactions(row.message, {kind:'room',roomId:${room.id}}, row);
      return true;
    })()`);
    const button = `document.querySelector('.reaction-pop [data-reaction="${token}"]')`;
    await waitFor(winB,button+".querySelector('img')?.naturalWidth>0",'иконка реакции',5000);
    if (process.env.E2E_SHOTS) {
      await sleep(350);
      await screenshot(winB,'channel-reactions');
    }
    await js(winB,button+'.click();true');
    for (const w of [winA,winB]) await waitFor(w,`document.querySelector('#room-messages .reaction-chip[data-emoji="${token}"] img')?.naturalWidth>0`,'реакция у обоих',5000);
  };
  await checkReactions('e:'+await js(winA,`hubById(${hub.id}).emojis[0].id`));
  console.log('✔ реакция из смайликов у двух участников');

  const assert = require('node:assert/strict');
  const base = '/hubs/'+hub.id;
  const endpoint = base+'/packs';
  const data = await js(winA,`(() => {
    const c=document.createElement('canvas');c.width=c.height=64;
    const g=c.getContext('2d'); g.font='50px sans-serif';g.fillText('🦉',2,49);
    return c.toDataURL('image/webp').split(',')[1];
  })()`);
  const item = {type:'image/webp',data};
  const post = (kind,name,token=a.token) => api('POST',endpoint,{kind,name,items:[item], labels:kind==='emoji' ? ['😺'] : []},token);
  await assert.rejects(post('emoji','Проверка',b.token),/прав/);
  const admin = hub.roles.find(r => (r.perms&256)!==0);
  assert(admin && (admin.perms&512));
  await api('PUT',base+'/members/'+b.user.id+'/role',{roleId:admin.id},a.token);
  await waitFor(winB,`canManagePacks(hubById(${hub.id}))`,'назначение роли');
  const published = await post('emoji','Совон',b.token);
  const meta = published.packs.find(p => p.kind==='emoji');
  await js(winA,`openHubSettings(${hub.id},'roles');document.querySelector('[data-role="${admin.id}"]').click();true`);
  await waitFor(winA,`document.querySelector('[data-perm="packs"]')?.checked`,'разрешение на наборы');
  await js(winA,"document.querySelector('[data-perm=packs]').scrollIntoView({block:'center'});true");
  await sleep(350);
  await screenshot(winA,'channel-admin');
  await js(winA,`document.querySelector('[data-perm="packs"]').click();document.querySelector('#rm-role-editor').requestSubmit();true`);
  await waitFor(winB,`!canManagePacks(hubById(${hub.id}))`,'отзыв права');
  await assert.rejects(post('sticker','Запрет',b.token),/прав/);
  await assert.rejects(api('DELETE',endpoint+'/'+meta.id,null,b.token),/прав/);
  await js(winA,'closeHubSettings();true');
  await checkReactions('p:'+meta.id+':0');
  const reaction = `document.querySelector('#room-messages .reaction-chip[data-emoji="p:${meta.id}:0"]')`;
  assert.equal(await js(winA,reaction+".classList.contains('mine')"),false);
  assert.equal(await js(winB,reaction+".classList.contains('mine')"),true);
  await js(winB,reaction+'.click();true');
  await waitFor(winA,'!'+reaction,'повторный клик снимает реакцию');
  console.log('✔ назначение и отзыв прав, реакции набора');
  await api('PUT',base+'/members/'+b.user.id+'/role',{roleId:0},a.token);
  await js(winA,`(async()=>{
    await stickerPacks.keep({id:'owl',type:'sticker',name:'Совы',labels:['😺'],items:[new Blob([Uint8Array.fromBase64('${data}')],{type:'image/webp'})]});
    openHubSettings(${hub.id},'emojis');return true;
  })()`);
  await waitFor(winA,`document.querySelector('.hub-publish-row select')?.options.length>1`,'мой набор');
  await js(winA,`(() => {
    const select=document.querySelector('.hub-publish-row select');
    select.selectedIndex=1;select.onchange();document.querySelector('.hub-publish-row button').click();return true;
  })()`);
  await waitFor(winB,`hubById(${hub.id}).packs.some(p=>p.name==='Совы')`,'публикация из настроек');
  await post('gif','Анимации');
  await waitFor(winA,"document.querySelectorAll('.hub-media-row').length===4",'список наборов');
  if (process.env.E2E_SHOTS) {
    await sleep(2700);
    await screenshot(winA,'channel-media');
  }
  await js(winA,'closeHubSettings();true');
  await js(winB,`openHubSettings(${hub.id},'emojis');true`);
  assert.equal(await js(winB,"!!document.querySelector('.hub-publisher')"),false);
  await js(winB,"document.querySelectorAll('.pack-copy').forEach(b=>b.click());true");
  await waitFor(winB,`[...document.querySelectorAll('.pack-copy')].filter(x=>x.textContent==='В коллекции').length===4`,'копии всех трёх видов и смайлика',5000);
  await js(winB,`closeHubSettings();roomComposer.emojiBtn.click();document.querySelector('.media-tab[data-type="sticker"]').click();true`);
  await waitFor(winB,"document.querySelector('.media-pack[data-pack]')?.dataset.pack.startsWith('channel-')",'набор канала');
  assert.equal(await js(winB,"document.querySelectorAll('.media-pack[data-pack]').length"),1);
  await js(winB,"document.querySelector('.media-tab[data-type=gif]').click();true");
  await waitFor(winB,"document.querySelectorAll('.gif-item').length===1",'только GIF канала');
  await js(winB,"mediaPicker.close();true");
  console.log('✔ сохранение наборов и отдельная коллекция канала');

  const roomInput = "document.getElementById('room-message-input')";
  const channelGrid = "document.querySelectorAll('.suggest-grid [data-kind=sticker]').length===1 && document.querySelector('.suggest-grid button').dataset.pack.startsWith('channel-')";
  await js(winB,roomInput+".focus();"+fill('room-message-input','кот'));
  await waitFor(winB,channelGrid+" && !!document.querySelector('.suggest-emoji [data-kind=emoji]')",'смайлик и стикер канала');
  await js(winB,"document.querySelector('.suggest-emoji [data-kind=emoji]').click(); true");
  await waitFor(winB,channelGrid+" && !document.querySelector('.suggest-emoji')",'кастомный смайлик канала');
  await js(winB,fill('room-message-input',':кот:'));
  await waitFor(winB,channelGrid+" && !document.querySelector('.suggest-emoji')",'смайлик канала по имени');
  await js(winB,"document.querySelector('.suggest-grid button').click();true");
  await waitFor(winA,"!!document.querySelector('#room-messages .pack-sticker img')",'получен стикер канала',6000);
  await waitFor(winB,roomInput+".value===''",'поле пустое');
  console.log('✔ В подсказках участника только смайлики и стикеры канала');

  // Текстом, рядом со словами, а в коде остаётся текстом
  await js(winB, send('room-message-input', 'смотри :кот: кот и :нет_такого:'));
  await waitFor(winA, `[...document.querySelectorAll('#room-messages .msg')].at(-1)?.textContent.includes('смотри')`, 'сообщение у Ани', 4000);
  await sleep(200);
  const last = `[...document.querySelectorAll('#room-messages .msg')].at(-1)`;
  if (!(await js(winA, `Boolean(${last}.querySelector('img.hub-emoji'))`))) throw new Error(':кот: в тексте не стал картинкой');
  if (!(await js(winA, `${last}.textContent.includes(':нет_такого:')`))) throw new Error('Неизвестное имя пропало');
  await js(winB, send('room-message-input', '`:кот:`'));
  await waitFor(winA, `${last}?.querySelector('code')?.textContent === ':кот:'`, 'код у Ани', 4000);
  if (await js(winA, `Boolean(${last}.querySelector('img.hub-emoji'))`)) throw new Error('В коде появилась картинка');
  console.log('✔ в тексте — картинка, в коде — текст, неизвестное имя не трогаем');

  if (process.env.E2E_SHOTS) {
    await js(winA, `openHubSettings(${hub.id}); document.querySelector('#hs-nav [data-tab="emojis"]').click(); true`);
    await sleep(600);
    winA.webContents.invalidate();
    await sleep(300);
    fs.writeFileSync(`${process.env.E2E_SHOTS}/emojis.png`, (await winA.webContents.capturePage()).toPNG());
    await js(winA, 'closeHubSettings(); true');
    await sleep(300);
    winA.webContents.invalidate();
    await sleep(300);
    fs.writeFileSync(`${process.env.E2E_SHOTS}/emojis-chat.png`, (await winA.webContents.capturePage()).toPNG());
  }

  // В личном чате вкладки канала нет
  await js(winA, `selectContact(${b.user.id}).then(() => true)`);
  await js(winA, `dmComposer.emojiBtn.click(); true`);
  await sleep(200);
  if (!(await js(winA, `document.querySelector('.emoji-tab[data-group="Канал"]').classList.contains('hidden')`))) throw new Error('Вкладка канала в личном чате');
  await js(winA, `document.body.click(); true`);
  console.log('✔ в личном чате вкладки канала нет');

  // Чужой смайлик удаляет управляющий
  const emoji = await js(winA, `hubById(${hub.id}).emojis[0].id`);
  await api('DELETE', `/hubs/${hub.id}/emojis/${emoji}`, null, a.token);
  await waitFor(winB, "!document.querySelector('#room-messages .reaction-chip')",'удалённый смайлик исчез из реакций',5000);
  await waitFor(winB, `hubById(${hub.id}).emojis.length === 0`, 'смайлик удалён у Бори', 4000);
  console.log('✔ управляющий удалил смайлик');
});
