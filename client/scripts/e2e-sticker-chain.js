const assert = require('node:assert/strict');
const { register, js, sleep, openClient, befriend, runTest, waitFor, screenshot } = require('./e2e-lib');

runTest(async () => {
  const a = await register('sova', 'Илья');
  const b = await register('owls', 'Анна Морозова');
  await befriend(a,b);
  const win = await openClient('owl',a);
  const peer = await openClient('peer',b);
  const run = script => js(win,script);
  const wait = (expr,name) => waitFor(win,expr,name,4500);
  const shot = async name => {
    await sleep(350);
    await screenshot(win,name);
    if (!process.env.E2E_SHOTS) return;
    const rect = await run(`(() => {
      const bar=dmComposer.area.closest('.composer-bar').getBoundingClientRect();
      const height = ${name === 'sent' ? 520 : name === 'word' ? 369 : 315};
      return {x:Math.floor(bar.x)-10,y:innerHeight-height,width:Math.ceil(bar.width)+20,height};
    })()`);
    if (rect) {
      const image=await win.webContents.capturePage(rect,{stayHidden:true});
      require('node:fs').writeFileSync(require('node:path').join(process.env.E2E_SHOTS,name+'-detail.png'),image.toPNG());
    }
  };
  const input = (value,field='message-input') => run(`(() => {
    const area = $('${field}');
    area.focus(); area.value = ${JSON.stringify(value)};
    area.dispatchEvent(new Event('input',{bubbles:true}));
    return true;
  })()`);
  const click = selector => run(`document.querySelector('${selector}').click();true`);
  win.setContentSize(1000,720);
  for (const w of [win,peer]) await waitFor(w,'e2eeReady() && state.contacts.size','профиль');
  await js(peer,`selectContact(${a.user.id});true`);
  await run(`selectContact(${b.user.id});true`);
  await sleep(500);
  await run(`(async () => {
    // Two personal sticker packs and one custom emoji. All assets live in this temporary profile.
    function draw(glyph, accent, size=256) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.scale(size/256,size/256);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '186px "Segoe UI Emoji"';
      ctx.fillText(glyph,124,134);
      ctx.font = '74px "Segoe UI Emoji"';
      ctx.fillText(accent,202,56);
      return new Promise(resolve => canvas.toBlob(resolve,'image/png'));
    }
    const items = await Promise.all(['😸','😄','🐶','🥳','😹','🤩','🦊','🤗','😎','😆','🐸','😻','🥰','😃','🐵','😂','🐼','🤭','🐯','🥹'].map((s,i)=>draw(s,['✨','💫','💕','⭐','🎉'][i%5])));
    for (const [j,name] of ['Улыбки','Друзья'].entries()) {
      await stickerPacks.keep({id:'happy'+j,type:'sticker',name,labels:Array(10).fill('😁'),items:items.slice(j*10,j*10+10)});
    }
    await stickerPacks.keep({id:'spark',type:'emoji',name:'Искорки',labels:['😁'],items:[await draw('😸','❤️',128)]});
    return true;
  })()`);
  const grid = "document.querySelectorAll('.suggest-grid button').length";
  const custom = '.suggest-emoji [data-pack=copy-spark]';
  const face = "dmComposer.area.classList.contains('has-draft-face')";
  const empty = "dmComposer.area.value===''";
  const only = async name => {
    await wait(grid+'===21',name);
    assert(await run("!document.querySelector('.suggest-emoji') && !document.querySelector('.suggest-grid [data-kind=emoji]')"));
    assert.deepEqual(await run("[...new Set(Array.from(document.querySelectorAll('.suggest-grid button'),b=>b.dataset.pack))].sort()"),['copy-happy0','copy-happy1','sovon']);
  };
  await input('улыбка');
  await wait("!!document.querySelector('"+custom+"')",'свой смайлик');
  const barHeight = "dmComposer.area.closest('.composer-bar').offsetHeight";
  const height = await run(barHeight);
  await shot('word');
  await click('.suggest-emoji button:first-child');
  assert.equal(await run('dmComposer.area.value'),'😁');
  await only('эмодзи из подсказки');
  await input('😁');
  await only('прямой ввод одного эмодзи');
  await shot('emoji');
  await input('улыбка');
  await wait("!!document.querySelector('"+custom+"')",'кастомный смайлик');
  await click(custom);
  await only('стикеры для кастомного смайлика');
  assert(await run(face));
  assert.equal(await js(peer,"document.querySelectorAll('#messages .msg').length"),0);
  assert.equal(await run(barHeight),height);
  await shot('custom');
  await run("document.querySelector('.suggest-grid [data-pack=copy-happy0]').click();dmComposer.area.form.requestSubmit();true");
  await waitFor(peer,"document.querySelector('#messages .pack-sticker img')?.naturalWidth===256",'получен личный стикер');
  await wait(empty,'черновик пуст');
  await shot('sent');
  assert(!(await run(face)));
  assert.equal(await js(peer,"document.querySelectorAll('#messages .msg').length"),1);
  console.log('✔ Слово, обычный и кастомный эмодзи, три набора, доставка одного стикера');
  await input('улыбка');
  await wait("!!document.querySelector('"+custom+"')",'прямой выбор');
  await click('.suggest-grid [data-pack=copy-happy1]');
  await wait(empty,'отправка по слову');
  await waitFor(peer,"document.querySelectorAll('#messages .pack-sticker img').length===2",'второй стикер');
  await input('😁');
  await only('повтор');
  await run("window.restoreSend=dmComposer.sendFileNow;dmComposer.sendFileNow=async()=>false;document.querySelector('.suggest-grid button').click();true");
  await sleep(120);
  assert.equal(await run('dmComposer.area.value'),'😁');
  await input('улыбка');
  await wait("!!document.querySelector('"+custom+"')",'эмодзи для отправки');
  await click(custom);
  await run(`selectContact(null);true`);
  assert(!(await run(face)));
  await run(`selectContact(${b.user.id});true`);
  assert(await run(face));
  await run("dmComposer.sendFileNow=window.restoreSend;dmComposer.area.form.requestSubmit();true");
  await waitFor(peer,"document.querySelector('#messages .pack-emoji img')?.naturalWidth===128",'получен кастомный смайлик');
  await wait(empty,'очищен смайлик');
  await input('😁');
  await only('новый текст');
  await run("dmComposer.sendFileNow=()=>new Promise(resolve=>{window.finishSend=resolve});document.querySelector('.suggest-grid button').click();true");
  await input('Новый черновик');
  await run("window.finishSend(true);dmComposer.sendFileNow=window.restoreSend;true");
  await sleep(160);
  assert.equal(await run('dmComposer.area.value'),'Новый черновик');
  assert.equal(await js(peer,"document.querySelectorAll('#messages .msg').length"),3);
  console.log('✔ Ошибка не сбрасывает смайлик, новый текст сохранён, отправка эмодзи отдельно работает');
});
