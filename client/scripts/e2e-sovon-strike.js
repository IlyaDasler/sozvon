'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BrowserWindow, app } = require('electron');
const { runTest, js, sleep, screenshot } = require('./e2e-lib');
const { clientRoot } = require('./e2e-client-root');

// Exercise actual CSS, hit-testing and transforms without ever closing a real
// client. Native coordinates here model the configured Mac traffic lights.
runTest(async () => {
  const renderer = path.join(clientRoot,'renderer');
  const css = fs.readFileSync(path.join(renderer,'index.html'),'utf8').match(/<link rel="stylesheet"[^>]+>/g);
  const fixture = path.join(app.getPath('userData'),'strike.html');
  fs.writeFileSync(fixture,`<!doctype html><html class="new-year">
    <base href="${pathToFileURL(renderer+path.sep).href}">${css.join('')}
    <body><dialog id="owl-tour"><div class="tour-card" style="top:30%;left:25%">
      <div id="auth-mascot"></div></div></dialog>
    <script src="mascot.js"></script>
    <script>
      document.getElementById('owl-tour').showModal();
      let hits=0,taps=0,time=1000,frame;
      window.desktop={platform:'darwin',closeButtonCenter:()=>({x:20/1.25,y:20/1.25}),
        sovonTap:async()=>++taps,sovonPunch:async()=>++hits};
      performance.now=()=>time;
      requestAnimationFrame=callback=>{frame=callback;return 1};
    </script><script src="studio/sovon-temper.js"></script></body></html>`);
  const win = new BrowserWindow({width:980,height:660,show:false,useContentSize:true,
    webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true}});
  win.webContents.on('paint',()=>{});
  await win.loadFile(fixture);
  const run = script => js(win,script);
  win.webContents.setZoomFactor(1.25);
  await sleep(120);
  const point=await run(`(()=>{
    const r=document.querySelector('.sovon').getBoundingClientRect();
    return {x:Math.round((r.left+r.width/2)*1.25),y:Math.round((r.top+r.height/2)*1.25)};
  })()`);
  async function tap(count) {
    for(let i=0;i<count;i++) {
      for(const type of ['mouseDown','mouseUp'])win.webContents.sendInputEvent({type,button:'left',clickCount:1,...point});
      if(i%10===0)await sleep(4);
    }
    await sleep(60);
  }
  await tap(99);
  assert.equal(await run('taps'),99);
  await run('frame(time+300);frame(time+4300);true');
  assert.deepEqual(await run('[hits,!!document.querySelector(".sovon-temper")]'),[0,false]);
  await run('taps=0;time+=5000');
  await tap(100);
  assert.equal(await run('taps'),100);
  await run('frame(time+700);true');
  await screenshot(win,'sovon-rise');
  await run('document.querySelector("dialog").close();frame(time+2280);true');
  await screenshot(win,'sovon-run');
  assert.equal(await run('document.querySelector(".st-actor").checkVisibility()'),true);
  await run('frame(time+3700);true');
  await screenshot(win,'sovon-strike');
  const impact=await run(`['.st-burst','.st-fist'].map(key=>{
    const r=document.querySelector(key).getBoundingClientRect();
    return [r.left+r.width/2,r.top+r.height/2].map(n=>Math.round(n*1.25));
  })`);
  assert.deepEqual(impact,[[20,20],[20,20]]);
  assert.equal(await run('hits'),0);
  assert.equal(await run('frame(time+4100);frame(time+4600);hits'),1);
  assert.equal(await run('!!document.querySelector(".sovon-temper")'),false);
});
