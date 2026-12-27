// Exercise the real CSS transitions. Other layout tests disable animation.
const assert = require('node:assert/strict');
const { api, register, js, openClient, runTest, waitFor, screenshot, sleep } = require('./e2e-lib');

runTest(async () => {
  const account = await register('packmotion','Илья');
  const hub = await api('POST','/hubs',{name:'Высота'},account.token);
  const win = await openClient('motion',account);
  const run = script => js(win,script);
  await waitFor(win,`!!hubById(${hub.id}) && e2eeReady()`,'канал');
  await run(`openHub(${hub.id}); openHubSettings(${hub.id},'emojis');true`);
  await waitFor(win,"!!document.querySelector('.hub-media-actions button')",'создание набора');
  const layout = `(() => {
    const row=document.querySelector('.hub-publish-row');
    const [picker,input,button]=['.gs-select','input','button'].map(s=>row.querySelector(s));
    return [picker.offsetWidth,row.clientWidth,input.offsetTop-picker.offsetTop-picker.offsetHeight,
      input.offsetTop+input.offsetHeight/2-button.offsetTop-button.offsetHeight/2];
  })()`;
  assert(await run("!!document.querySelector('.hub-publish-row .gs-select')"));
  await sleep(400);
  const initial=await run(layout);
  assert(initial[0]===initial[1] && initial[2]>=9 && Math.abs(initial[3])<=1,JSON.stringify(initial));
  await screenshot(win,'channel-publish-empty');
  const publisher = '.hub-publish-row';
  await run(`(() => {
    const file = document.querySelector('.hub-media-actions input[type=file]');
    const dt = new DataTransfer();
    dt.items.add(new File(['test'],'test.gif',{type:'image/gif'}));
    file.files=dt.files;
    file.dispatchEvent(new Event('change'));
    document.querySelector('${publisher} input').value='Мой черновик';
    return true;
  })()`);
  for (const index of [0,1,0,1]) {
    const frames = await run(`(async () => {
      const parent = $('hub-settings'), modal = $('sticker-packs'), card = modal.firstElementChild;
      const button = document.querySelectorAll('.hub-media-actions button')[${index}];
      button.focus();
      button.click();
      await Promise.resolve(); // Apply the modal observer before the first paint.
      const frames = [];
      const row=document.querySelector('.hub-publish-row');
      const initial=JSON.stringify(${layout});
      for (let frame=0; frame<17; frame++) {
        if (frame===3 || frame===9) applyHub({...hubById(${hub.id})});
        if (!row.isConnected || JSON.stringify(${layout})!==initial) throw Error('Поля сдвинулись');
        const rect = card.getBoundingClientRect();
        frames.push({
          title:$('packs-title')?.textContent,
          parent:getComputedStyle(parent).visibility,
          opacity:getComputedStyle(modal).opacity,
          card:getComputedStyle(card).opacity,
          blur:getComputedStyle(modal).backdropFilter,
          height:card.offsetHeight,
          onTop:card.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))
        });
        await new Promise(resolve=>setTimeout(resolve,16));
      }
      return frames;
    })()`);
    console.log(index,frames.length,frames[0]);
    await screenshot(win,'pack-create-'+index);
    assert(frames.every(f=>f.onTop && f.opacity==='1' && f.card==='1' && f.height===frames[0].height));
    assert(frames.every(f=>f.parent==='hidden' && f.title===frames[0].title));
    assert.match(frames[0].title, index ? /смайлик/i : /стикер/i);
    await run(index ? "document.querySelector('.packs-card button').click();true" :
      "window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true");
    assert(await run(`getComputedStyle($('hub-settings')).visibility==='visible' &&
      !$('hub-settings').classList.contains('hidden') && $('sticker-packs').classList.contains('hidden') &&
      document.querySelector('${publisher} input').value==='Мой черновик' &&
      document.querySelector('${publisher} select').selectedOptions[0].textContent.includes('test') &&
      document.activeElement===document.querySelectorAll('.hub-media-actions button')[${index}]`));
    if(index===1) await run("document.documentElement.classList.add('calm');true");
  }
  console.log('✔ Создание обоих видов наборов и возврат без повторного открытия настроек');
  await run(`(async () => {
    const select=document.querySelector('.hub-publish-row select');
    select.value=''; select.onchange();
    document.querySelector('.hub-media-actions button').click();
    const name=document.querySelector('.packs-card input[type=text]');
    name.value='Совята'; name.dispatchEvent(new Event('input'));
    const canvas=document.createElement('canvas');
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    const dt=new DataTransfer();
    for (const n of [1,2]) dt.items.add(new File([blob],n+'.png',{type:blob.type}));
    const file=document.querySelector('.packs-card input[type=file]');
    file.files=dt.files;file.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await waitFor(win,"document.querySelectorAll('.pack-grid button').length===2",'добавление файлов',5000);
  await run("document.querySelector('.packs-card .primary').click();true");
  await waitFor(win,"!!document.querySelector('.packs-card .danger-outline')",'сохранение набора',5000);
  await run("document.querySelector('.packs-card button').click();true");
  assert(await run(`document.querySelector('.hub-publish-row input').value==='Совята' &&
    document.querySelector('.hub-publish-row select').selectedOptions[0].textContent.includes('Совята') &&
    !document.querySelector('.hub-publish-row button').disabled`));
  assert(await run("document.querySelector('.hub-publish-row .gs-value').textContent.includes('Совята')"));
  assert.deepEqual(await run(layout),initial);
  await screenshot(win,'channel-publish-ready');
  await run("document.querySelector('.hub-publish-row button').click();true");
  await waitFor(win,"!!document.querySelector('.hub-media-row')",'набор опубликован',5000);
  assert.deepEqual(await run(layout),initial);
  assert(await run("document.querySelector('.hub-publish-row .gs-value').textContent==='Выберите свой набор'"));
  for (const width of [960,1197,1440]) {
    win.setContentSize(width,760);
    await sleep(300);
    const [picker,row,gap,offset]=await run(layout);
    assert(picker===row && gap>=9 && Math.abs(offset)<=1,JSON.stringify({width,picker,row,gap,offset}));
    console.log('✔',width,'px',picker,gap,offset);
  }
  await sleep(2400);
  await screenshot(win,'channel-publish');
  console.log('✔ Сохранённый набор выбран для публикации');
});
