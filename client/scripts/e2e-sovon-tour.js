'use strict';
const assert = require('node:assert/strict');
const { ipcMain } = require('electron');
const { runTest, register, openClient, js, waitFor, sleep, screenshot } = require('./e2e-lib');

runTest(async () => {
  const account = await register('sovontour', 'Анна');
  ipcMain.handle('music-page:status', () => ({ya:'connected',vk:'saved',zv:'guest',sp:'guest'}));
  ipcMain.handle('music-page:browsers', async () => {
    await sleep(60);
    return {engine:'edge',available:['edge','chrome']};
  });
  const win = await openClient('tour', account);
  const run = script => js(win, script);
  const wait = code => waitFor(win,code,'Совон и обучение');
  await run("if ($('owl-tour').open) $('owl-tour').close();openSettings('training');true");
  await wait("$('tour-topics').children.length===7 && $('tour-replay').offsetWidth");
  const errors = [];
  for (const [width, height, zoom] of [[1440,900,1],[1100,720,1],[820,540,1],[820,540,1.25],[820,540,1.5]]) {
    win.setContentSize(width,height);
    win.webContents.setZoomFactor(zoom);
    await sleep(220);
    await run("$('tour-replay').click();true");
    for (let i=0; i<7; i++) {
      await sleep(235);
      if(i===5)await wait("$('media-browser').value==='edge' && !$('media-browser-settings').classList.contains('hidden')");
      await screenshot(win,'tour-'+width+'-'+zoom+'-'+i);
      const result = await run(`(()=>{
        const r=document.querySelector('.tour-focus').getBoundingClientRect();
        const c=document.querySelector('.tour-card').getBoundingClientRect();
        const a=document.querySelector('.tour-controls button:last-child').getBoundingClientRect();
        const node=document.querySelector(sovonTour.pages[${i}][0]);
        const t=node.getBoundingClientRect();
        const pane=node.closest('.set-body,#sovon-form')?.getBoundingClientRect();
        const inPane=!pane || (r.top>=pane.top-1 && r.bottom<=pane.bottom+1);
        const visible=c.top>=0 && c.bottom<=innerHeight+1 && c.left>=0 && c.right<=innerWidth+1;
        const buttons=a.top>=0 && a.bottom<=innerHeight+1;
        const clear=c.left>=r.right || c.right<=r.left || c.top>=r.bottom || c.bottom<=r.top;
        const focus=inPane && node.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
          r.width>12 && r.height>12 && r.left<t.right && r.right>t.left && r.top<t.bottom && r.bottom>t.top;
        const bounds=b=>[b.left,b.top,b.width,b.height].map(Math.round);
        return {visible,buttons,clear,focus,screen:[innerWidth,innerHeight],r:bounds(r),c:bounds(c),t:bounds(t)};
      })()`);
      if (!result.clear || !result.focus || !result.visible || !result.buttons) errors.push({width,zoom,i,...result});
      await run("$('owl-tour').querySelector('.tour-controls button:last-child').click();true");
    }
    await wait("!$('owl-tour').open && document.querySelector('#set-nav .active').dataset.tab==='training'");
  }
  assert.deepEqual(errors,[]);
  await run("document.querySelector('.set-body').scrollTop=72;true");
  const scroll = await run("document.querySelector('.set-body').scrollTop");
  await run("$('tour-topics').children[3].click();true");
  await wait("$('owl-tour').open && $('owl-tour').querySelector('h2').textContent==='Плеер и очередь'");
  await run("$('owl-tour').close();true");
  assert.equal(await run("document.querySelector('.set-body').scrollTop"),scroll);
  await run("closeSettings();$('sovon-nav').click();true");
  await wait("state.sovonOpen && !$('sovon-input').disabled");
  await run("$('sovon-input').value='Кто ты?';$('sovon-form').requestSubmit();true");
  await wait("$('sovon-feed').textContent.includes('Я Совон') && !$('sovon-input').disabled");
  await run("$('sovon-music').click();true");
  await wait("$('personal-player').offsetWidth>0");
  for(const [width,height,zoom] of [[820,540,1.5],[1440,900,1]]) {
    win.setContentSize(width,height);
    win.webContents.setZoomFactor(zoom);
    await sleep(220);
    assert.ok(await run(`(()=>{
      const buttons=[...document.querySelectorAll('#personal-player .owl-actions button')].filter(n=>n.offsetWidth);
      const send=$('sovon-send').getBoundingClientRect();
      const form=$('sovon-form').getBoundingClientRect();
      return send.bottom<=form.bottom && $('sovon-scroll').clientHeight>=42 &&
        buttons.length>=3 && buttons.every(b=>{
        const r=b.getBoundingClientRect();
        return r.left>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1;
      });
    })()`),'Личный плеер '+width);
    await screenshot(win,'sovon-personal-'+width);
  }
  for(const [text,pose] of [['Спасибо!','thanks'],['Мне грустно','comfort'],['Ахаха','joy'],['Слушаем музыку','music']]){
    assert.equal(await run(`SovonCompanion.begin(${JSON.stringify(text)},false);SovonCompanion.finish(true);$('sovon-dialog').dataset.pose`),pose);
  }
  console.log('35 tour views, topic return, Sovon chat, personal player and poses passed');
});
