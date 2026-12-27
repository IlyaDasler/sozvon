'use strict';
// Run with Electron. No external media or credentials, even when testing the embedded view.
const {app,session,WebContentsView,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createMusicPage}=require(process.env.SOZVON_TEST_ASAR?path.join(process.env.SOZVON_TEST_ASAR,'music-window.js'):'../music-window');
const {fromResource}=require('../renderer/music-links');
app.setPath('userData',fs.mkdtempSync(path.join(app.getPath('temp'),'sovon-player-')));
app.commandLine.appendSwitch('mute-audio');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function silentWav() {
  const data=Buffer.alloc(44+8000*30,128);
  data.fill(0,0,44);
  data.write('RIFF');data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);
  data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);
  data.writeUInt32LE(8000,24);data.writeUInt32LE(8000,28);data.writeUInt16LE(1,32);
  data.writeUInt16LE(8,34);data.write('data',36);data.writeUInt32LE(data.length-44,40);
  return 'data:audio/wav;base64,'+data.toString('base64');
}
function fixture(service,viewer) {
  const rows=(viewer?[3,1,2]:[1,2,3]).map(id=>{
    const ref=service==='vk'?'class="audio_row" data-full-id="-10_'+id+'"':'data-testid="track"';
    const link=service==='vk'?'/audio-10_'+id+'_private':(service==='ya'?'/album/56':'')+'/track/'+id+'?private=yes';
    return '<li '+ref+'><a href="'+link+'">Song '+id+'</a><button aria-label="Play">'+id+'</button></li>';
  });
  return '<!doctype html><audio preload="auto" src="'+silentWav()+'"></audio><ul>'+rows.join('')+'</ul>'+
    '<script>const a=document.querySelector("audio");for(const b of document.querySelectorAll("button"))b.onclick=()=>{document.querySelector("[data-playing]")?.removeAttribute("data-playing");b.parentNode.dataset.playing="true";a.currentTime=0;a.play()};</script>';
}
async function create(parent,resource,viewer,personal=false) {
  let view;
  class LocalView extends WebContentsView {constructor(opts){super(opts);view=this;}}
  const instance=createMusicPage({session:{fromPartition(id,options){
    const s=session.fromPartition(id,options);
    s.protocol.handle('https',()=>new Response(fixture(resource.slice(0,2),viewer),{headers:{'content-type':'text/html'}}));
    return s;
  }},WebContentsView:LocalView});
  const id=randomUUID();
  assert.ok(await instance.open(fromResource(resource).url,parent,personal?{id,personal}:{id,viewer,resource}));
  assert.ok(!view.getVisible());
  const run=code=>view.webContents.executeJavaScript(code,true);
  for(let i=0;i<60&&!await run('a.readyState>=3');i++) await delay(50);
  assert.ok(await run('a.readyState>=3 && !window.desktop && !window.require'));
  return {run,clock:cmd=>instance.clock(id,cmd),close:instance.reset,muted:()=>view.webContents.isAudioMuted()};
}
async function verify(parent,resource) {
  const host=await create(parent,resource,false),viewer=await create(parent,resource,true);
  const number=n=>resource.startsWith('vk:')?'-10_'+n:String(n);
  const before=await host.clock({});
  assert.equal(before.queue[0].title,'Song 1');
  assert.equal(before.duration,30000);
  assert.ok(!JSON.stringify(before).includes('private'));
  assert.equal(await host.clock({action:'pick',track:'invalid'}),null);
  assert.equal(await viewer.clock({action:'pick',track:number(1)}),null);
  assert.ok((await host.clock({action:'pick',track:number(1)})).changed);
  await host.clock({action:'seek',position:10000,volume:0.4});
  assert.equal(await host.run('a.volume'),0.4);
  await delay(100);
  let sample=await host.clock({});
  assert.equal(sample.track,number(1));
  assert.ok(sample.playing && sample.position>=10000);
  assert.equal((await viewer.clock(sample)).selecting,true);
  await delay(100);
  await viewer.clock(sample);
  assert.ok(await viewer.run('a.currentTime>=10 && !a.paused'));
  assert.equal(viewer.muted(),false);
  assert.equal(await viewer.clock({action:'next'}),null);
  for (const [action,id] of [['next',2],['previous',1]]) {
    assert.ok((await host.clock({action})).changed);
    await delay(90);
    sample=await host.clock({});
    assert.equal(sample.track,number(id));
    assert.ok((await viewer.clock(sample)).selecting);
    await delay(90);
    assert.equal((await viewer.clock(sample)).track,sample.track);
    assert.ok(await viewer.run('a.currentTime<2 && !a.paused'));
  }
  // The listener's own player can advance early. Restore the host's track.
  await viewer.run('document.querySelector("button").click()');
  assert.ok((await viewer.clock(sample)).selecting);
  assert.ok(viewer.muted());
  await delay(80);
  assert.equal((await viewer.clock(sample)).track,sample.track);
  assert.equal(viewer.muted(),false);
  await host.clock({action:'toggle'});
  await host.run('a.currentTime=15');await delay(80);
  sample=await host.clock({});
  await viewer.clock(sample);
  assert.ok(await viewer.run('a.paused && Math.abs(a.currentTime-15)<0.2'));
  await viewer.clock({...sample,position:15200});
  assert.ok(await viewer.run('a.paused && Math.abs(a.currentTime-15.2)<0.1'));
  assert.ok((await viewer.clock({...sample,playing:true,track:number(4)})).waiting);
  assert.ok(viewer.muted());
  assert.equal(await viewer.clock({...sample,track:'1?key=private'}),null);
  assert.ok((await viewer.clock({...sample,track:''})).unmatched);
  host.close();viewer.close();
  console.log(resource.slice(0,2)+' OK');
}
async function verifyVideo(parent,url='https://mover.uz/watch/Mcjx7eaI',expected='https://mover.uz/video/embed/Mcjx7eaI/') {
  let view, loads=0;
  const dns=require('node:dns').promises;
  const lookup=dns.lookup;
  dns.lookup=async host=>{assert.equal(host,new URL(url).hostname);return [{address:'93.184.216.34',family:4}];};
  class LocalView extends WebContentsView {constructor(opts){super(opts);view=this;}}
  const instance=createMusicPage({session:{fromPartition(id,options){
    const s=session.fromPartition(id,options);
    s.protocol.handle('https',req=>{
      assert.equal(req.url,expected);
      loads++;
      const html=loads===1?'<div id="captcha">Проверка</div><script>sessionStorage.setItem("challenge","manual")</script>':
        '<button onclick="document.documentElement.requestFullscreen()">Full</button><video controls></video>';
      return new Response(html,{headers:{'content-type':'text/html;charset=UTF-8'}});
    });
    return s;
  }},WebContentsView:LocalView});
  const id=randomUUID();
  assert.ok(await instance.open(url,parent,{id,viewer:false,resource:'web:'+url}));
  instance.place(id,{x:40,y:90,width:540,height:230});
  const wc=view.webContents;
  assert.ok((await instance.clock(id,{})).challenge);
  console.log('challenge');
  const loaded=new Promise(resolve=>wc.on('did-finish-load',()=>{if (loads===2) resolve();}));
  await instance.clock(id,{action:'reload'});
  await loaded;
  console.log('reloaded');
  wc.on('enter-html-full-screen',()=>console.log('entered'));
  wc.on('leave-html-full-screen',()=>console.log('left'));
  assert.equal(await wc.executeJavaScript('sessionStorage.getItem("challenge")'),'manual');
  assert.equal(loads,2);
  await wc.executeJavaScript('document.documentElement.requestFullscreen();true',true);
  await delay(350);
  assert.ok(await wc.executeJavaScript('!!document.fullscreenElement'));
  assert.equal(view.getBounds().width,parent.getContentSize()[0]);
  await wc.executeJavaScript('document.exitFullscreen();true');
  await delay(300);
  assert.equal(view.getBounds().width,540);
  dns.lookup=lookup;
  instance.close(); console.log('video fullscreen + manual check reload OK');
}
app.whenReady().then(async()=>{
  setTimeout(()=>{console.error('Timed out');app.exit(1);},18000).unref();
  const parent=new BrowserWindow({show:false});
  for (const resource of ['ya:playlists/123','vk:music/playlist/-10_6','zv:artist/77/tracks']) await verify(parent,resource);
  const personal=await create(parent,'vk:music/playlist/-10_6',false,true);
  assert.equal((await personal.clock({})).queue.length,3);
  assert.ok((await personal.clock({action:'pick',track:'-10_2'})).changed);
  await delay(100);
  assert.equal((await personal.clock({})).track,'-10_2');
  personal.close();
  await verifyVideo(parent);
  const clip='7716bd3e665725c3c008ae7ab4ff02e2';
  await verifyVideo(parent,'https://rutube.ru/video/'+clip+'/','https://rutube.ru/play/embed/'+clip);
  parent.destroy();app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
