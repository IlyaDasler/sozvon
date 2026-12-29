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
// A launcher can close its console while the hidden probe is running.
for (const stream of [process.stdout,process.stderr]) stream.on('error',error=>{
  if (error.code!=='EPIPE') throw error;
});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const {silentWav,fixture}=require('./music-probe');
async function create(parent,resource,viewer,personal=false) {
  let view;
  class LocalView extends WebContentsView {constructor(opts){super(opts);view=this;}}
  const instance=createMusicPage({session:{fromPartition(id,options){
    const s=session.fromPartition(id,options);
    s.preconnect=()=>{};
    s.protocol.handle('https',()=>new Response(fixture(resource.slice(0,2),viewer),{headers:{'content-type':'text/html'}}));
    return s;
  }},WebContentsView:LocalView});
  const id=randomUUID();
  assert.ok(await instance.open(fromResource(resource).url,parent,personal?{id,personal}:{id,viewer,resource}));
  assert.ok(!view.getVisible());
  const run=code=>view.webContents.executeJavaScript(code,true);
  for(let i=0;i<60&&!await run('a.readyState>=3');i++) await delay(50);
  assert.ok(await run('a.readyState>=3 && !window.desktop && !window.require'));
  return {run,clock:cmd=>instance.clock(id,cmd),close:instance.reset,muted:()=>view.webContents.isAudioMuted(),
    isolated:code=>view.webContents.executeJavaScriptInIsolatedWorld(997,[{code}]),
    coverStarted:()=>view.webContents.emit('media-started-playing')};
}
async function verifySignal(parent,resource) {
  const device=await create(parent,resource,false,true);
  try{
    // Intentionally start before the very first poll, as on autoplay pages.
    await device.run(`const ctx=new AudioContext({sinkId:{type:'none'}});
      const meter=ctx.createAnalyser(), guard=ctx.createGain();
      meter.fftSize=4096;
      guard.gain.value=0;
      const probe=new Audio(${JSON.stringify(silentWav(12,true))});a.remove();
      document.querySelector('li').dataset.playing='true';
      ctx.createMediaElementSource(probe).connect(meter).connect(guard).connect(ctx.destination);
      const rms=()=>{
        const samples=new Float32Array(meter.fftSize);
        meter.getFloatTimeDomainData(samples);
        return Math.sqrt(samples.reduce((sum,n)=>sum+n*n,0)/samples.length);
      };
      ctx.resume().then(()=>probe.play()).then(()=>true)`);
    await device.clock({volume:0.07});
    assert.equal(await device.run('probe.volume'),0.07,'early autoplay captured');
    let baseline;
    for(const level of [1,0.5,0.1,0.01,0,0.1]){
      assert.ok((await device.clock({action:'level',volume:level})).changed);
      await delay(350);
      assert.equal(await device.run('probe.volume'),level);
      const signal=await device.run('rms()');
      if(level===1)baseline=signal;
      console.log(resource, 'gain',level, 'RMS',signal.toFixed(6));
      assert.ok(baseline>0.01,'No probe signal');
      assert.ok(Math.abs(signal/baseline-level)<=level*0.15+0.00001,'Signal does not match volume');
    }
    await device.run('ctx.close().then(()=>true)');
  }finally{device.close();}
}
async function verify(parent,resource) {
  const host=await create(parent,resource,false),viewer=await create(parent,resource,true);
  const number=n=>resource.startsWith('vk:')?'-10_'+n:String(n);
  if (resource.startsWith('vk:')) for (const device of [host,viewer]) {
    await device.run(`for(const n of document.querySelectorAll('li')){
      n.removeAttribute('data-full-id');n.className='';n.dataset.testid='MusicTrackRow';
      n.querySelector('a').dataset.testid='MusicTrackRow_Title';
      const tap=n.querySelector('button');tap.removeAttribute('aria-label');tap.dataset.testid='audiorow-tappable';
    }`);
  }
  if (resource.startsWith('ya:')) await host.run(`for(const b of document.querySelectorAll('button')){
    const wrap=document.createElement('div');wrap.className='PlayButtonWithCover_root__xyz';
    b.before(wrap);wrap.append(b);
    b.style.visibility='hidden';b.setAttribute('aria-label','Воспроизведение трека');
  }`);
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
  if (resource.startsWith('zv:')) {
    // No OS volume changes or external requests. Simulate a provider dropping
    // the transport at minimize and replacing a paused element with a preload.
    parent.emit('minimize');
    await host.run('a.pause();a.currentTime=0;true');
    await host.clock({});
    await delay(180);
    const recovered=await host.clock({});
    assert.ok(recovered.playing && recovered.position>=10000,'background position was restored');
    parent.emit('hide');
    await host.clock({action:'transport',track:number(1),playing:false});
    assert.equal((await host.clock({})).playing,false,'explicit pause wins');
    await host.run('a.currentTime=0;true');
    await host.clock({action:'toggle',track:number(1),playing:true});
    await delay(150);
    assert.ok((await host.clock({})).playing,'resume selected row after background reset');
    await host.clock({action:'seek',position:10000});
    // Compare against the explicit second seek, not the pre-minimize time.
    await host.run("a.seeking ? new Promise(resolve=>a.addEventListener('seeked',()=>resolve(true),{once:true})) : true");
    sample=await host.clock({});
    assert.ok(sample.playing && sample.position>=10000);
  }
  await host.clock({action:'transport',track:number(2),playing:false});
  assert.equal((await host.clock({})).playing,true);
  for (const playing of [false,false,true]) {
    await host.clock({action:'transport',track:number(1),playing});
    await delay(80);
    assert.equal((await host.clock({})).playing,playing);
  }
  await host.clock({action:'return'});
  await delay(120);
  const resumed=await host.clock({});
  assert.equal(resumed.track,sample.track);
  assert.ok(resumed.playing && resumed.position>=sample.position,resource+' resumed at '+resumed.position+' after '+sample.position);
  assert.equal((await viewer.clock(sample)).selecting,true);
  await delay(100);
  await viewer.clock(sample);
  assert.ok(await viewer.run('a.currentTime>=10 && !a.paused'));
  assert.equal(viewer.muted(),false);
  const listener=await create(parent,resource,true);
  await viewer.clock({...sample,volume:0.12});
  await listener.clock({...sample,volume:0.23});
  await delay(120);
  await listener.clock({...sample,volume:0.23});
  assert.equal(await host.run('a.volume'),0.4);
  assert.equal(await viewer.run('a.volume'),0.12);
  assert.ok(await listener.run('a.volume===0.23 && !a.paused'));
  listener.close();
  await viewer.clock({action:'return'});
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
    s.preconnect=()=>{};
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
  // open resolves at DOM ready. Don't inspect a provisional navigation.
  const sampleVideo=async()=>{
    for(let i=0;i<80;i++){
      const sample=await instance.clock(id,{});
      if(!sample?.loading)return sample;
      await delay(50);
    }
    throw Error('Video document is still loading');
  };
  assert.ok((await sampleVideo()).challenge);
  instance.place(id,{x:10,y:40,width:760,height:480});
  assert.equal(view.getBounds().width,760);
  instance.place(id,{x:40,y:90,width:540,height:230});
  assert.equal(wc,view.webContents);
  assert.equal(loads,1);
  console.log('challenge');
  const loaded=new Promise(resolve=>wc.on('did-finish-load',()=>{if (loads===2) resolve();}));
  await instance.clock(id,{action:'reload'});
  await loaded;
  const result=await sampleVideo();
  assert.ok(result.returned);
  instance.place(id,{x:40,y:90,width:540,height:230});
  assert.ok(parent.contentView.children.includes(view));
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
async function verifyAccount(parent) {
  const sessions=new Set();
  const profile='<nav><button aria-label="Профиль"><img alt="Аватар пользователя"></button><a href="/notifications">Уведомления</a></nav>';
  let zvukPage='',zvukLoads=0;
  const slowImage='https://zvuk.com/login-decoration.gif';
  let holdImage;
  const savedPages=new Map();
  let login;
  class LocalLogin extends BrowserWindow {constructor(opts){super({...opts,show:false});login=this;}}
  const instance=createMusicPage({WebContentsView,BrowserWindow:LocalLogin,session:{fromPartition(name,options){
    assert.match(name,/^persist:music-v1-[a-f0-9]{64}-(ya|vk|zv|sp)$/);
    const s=session.fromPartition(name,options);
    s.preconnect=()=>{};
    if (!sessions.has(s)) {
      sessions.add(s);
      s.protocol.handle('https',req=>{
        if(req.url===slowImage && holdImage)return holdImage();
        if(savedPages.has(req.url))return new Response(savedPages.get(req.url),{headers:{'content-type':'text/html;charset=utf-8'}});
        if(req.url==='https://zvuk.com/' && zvukPage){
          zvukLoads++;
          return new Response(zvukPage,{headers:{'content-type':'text/html;charset=utf-8'}});
        }
        const body=req.url.includes('passport.yandex.ru')?'<input type="password">':fixture('ya',false);
        return new Response(body,{headers:{'content-type':'text/html'}});
      });
    }
    return s;
  }}});
  const artist='https://music.yandex.ru/artist/431935',url=artist;
  const base='https://app.example.org',id=randomUUID(),config={id,personal:true};
  const open=async(server,uid,link=artist)=>{
    instance.account(server,uid);
    assert.ok(await instance.open(link,parent,config));
    // A linked provider can create an unrelated background probe after open.
    // Only the real player is attached to the parent's content view.
    const view=parent.contentView.children.at(-1);
    assert.ok(view?.webContents);
    await view.webContents.executeJavaScript('true');
    return view.webContents;
  };
  instance.account(base,14);
  assert.equal(await instance.lastPlaylist(),null);
  const first=await open(base,14);
  assert.equal(await instance.lastPlaylist(),null,'a page without a queue is not saved');
  assert.equal((await instance.status()).ya,'offline');
  await first.executeJavaScript(`document.body.insertAdjacentHTML('beforeend','<header>Войти с Яндексом</header><div role="dialog">Настройки</div>');true`);
  assert.equal((await instance.clock(id,{})).queue.length,3,'unrelated dialog does not block the catalogue');
  assert.equal(await instance.lastPlaylist(),artist);
  const saved=()=>fs.readdirSync(app.getPath('userData')).find(f=>/^music-last-.*\.bin$/.test(f));
  for(let i=0;i<60 && !saved();i++) await delay(50);
  assert.ok(saved());
  assert.ok(!fs.readFileSync(path.join(app.getPath('userData'),saved())).includes(artist));
  await first.executeJavaScript(`document.querySelector('[role=dialog]').innerText='Войдите в аккаунт';true`);
  assert.ok((await instance.clock(id,{})).auth);
  await first.executeJavaScript(`document.querySelector('[role=dialog]').remove();document.querySelector('header').remove();true`);
  await instance.clock(id,{});
  const local=first.session;
  assert.ok(local.isPersistent());
  await first.executeJavaScript("document.body.insertAdjacentHTML('beforeend','<header><button aria-label=Войти>Войти</button></header>')");
  assert.equal((await instance.clock(id,{})).queue.length,3);
  assert.equal((await instance.status()).ya,'guest');
  assert.equal(first.getURL(),url);
  assert.equal(instance.connect('invalid',parent),false);
  assert.ok(instance.connect('ya',parent));
  assert.equal(login.webContents.session,local);
  assert.equal((await instance.status()).ya,'checking');
  await login.webContents.executeJavaScript("document.body.insertAdjacentHTML('beforeend','<header><button aria-label=\"Мой профиль\">profile</button></header>')");
  login.webContents.emit('did-finish-load');
  await delay(200);
  assert.ok(!login.isDestroyed(),'Yandex guest menu is not confirmation of sign-in');
  assert.equal((await instance.status()).ya,'signingIn');
  await local.cookies.set({url:'https://passport.yandex.ru/',name:'Session_id',value:'fixture',secure:true});
  login.webContents.emit('did-finish-load');
  await delay(720);
  assert.ok(!login.isDestroyed(),'a Passport-only session does not authenticate Music');
  await login.webContents.executeJavaScript(`document.body.insertAdjacentHTML('beforeend','<div role="dialog">Войдите в аккаунт</div>');true`);
  await local.cookies.set({url:'https://music.yandex.ru/',name:'Session_id',value:'fixture',secure:true});
  login.webContents.emit('did-finish-load');
  await delay(720);
  assert.ok(!login.isDestroyed(),'a visible login dialog overrides profile and cookie');
  await login.webContents.executeJavaScript(`document.querySelector('[role=dialog]').remove();true`);
  login.webContents.emit('did-finish-load');
  for(let i=0;i<60 && !login.isDestroyed();i++) await delay(50);
  assert.ok(login.isDestroyed());
  assert.equal((await instance.status()).ya,'connected');
  await first.executeJavaScript('true');
  await first.executeJavaScript("document.body.insertAdjacentHTML('beforeend','<header><button>profile</button></header>')");
  await first.executeJavaScript("document.querySelector('header button').setAttribute('aria-label','Мой профиль')");
  await instance.clock(id,{});
  assert.equal((await instance.status()).ya,'connected');
  await first.executeJavaScript("localStorage.setItem('test','same-profile')");
  await first.loadURL('https://passport.yandex.ru/auth');
  assert.ok((await instance.clock(id,{})).auth);
  await first.loadURL('https://music.yandex.ru/');
  assert.ok((await instance.clock(id,{})).restoring || first.getURL()===url);
  for (let i=0;i<60 && (first.isLoading() || first.getURL()!==url);i++) await delay(40);
  assert.equal(first.getURL(),url);
  assert.ok((await instance.clock(id,{})).returned);
  instance.reset();
  const album=await open(base,14,'https://music.yandex.ru/album/7320869');
  assert.equal(album.session,local);
  assert.equal(await album.executeJavaScript("localStorage.getItem('test')"),'same-profile');
  assert.notEqual((await open(base,15)).session,local);
  assert.notEqual((await open('https://other.example.org',14)).session,local);
  for (const link of ['https://vk.ru/music/playlist/-500_12','https://zvuk.com/track/1','https://open.spotify.com/album/0123456789012345678901'])
    assert.notEqual((await open(base,14,link)).session,local);
  // Login probes check three isolated partitions per server/profile.
  // Only the original profile also opened Spotify.
  assert.equal(sessions.size,3*3+1);
  assert.ok(instance.connect('zv',parent));
  await login.webContents.executeJavaScript("document.body.innerText='Разверните картинку горизонтально';true");
  for(let i=0;i<50 && (await instance.status()).zv!=='challenge';i++) await delay(50);
  assert.equal((await instance.status()).zv,'challenge');
  assert.equal(login.contentView.children.length,0);
  await login.webContents.executeJavaScript("document.body.innerHTML='<header><button>Войти</button></header>';true");
  for(let i=0;i<50 && (await instance.status()).zv!=='zvukHome';i++) await delay(50);
  assert.equal((await instance.status()).zv,'zvukHome');
  await login.webContents.loadURL('https://id.zvuk.com/login');
  for(let i=0;i<50 && (await instance.status()).zv!=='zvukId';i++) await delay(50);
  assert.equal((await instance.status()).zv,'zvukId');
  assert.equal(login.contentView.children.length,0);
  await login.webContents.loadURL('https://zvuk.com/');
  await login.webContents.executeJavaScript("document.body.innerHTML="+JSON.stringify(profile)+";true");
  for(let i=0;i<60 && !login.isDestroyed();i++) await delay(50);
  assert.ok(login.isDestroyed());
  assert.equal((await instance.status()).zv,'connected');
  // Restore a confirmed web profile without relying on a particular cookie name.
  instance.reset();
  zvukPage='<div><button><span role="img" aria-label="Аватар пользователя">●</span></button></div>'+
    '<nav><a href="https://zvuk.com/notifications">Уведомления</a></nav>';
  instance.account(base,14);
  assert.equal((await instance.status()).zv,'checking');
  for(let i=0;i<60 && (await instance.status()).zv==='checking';i++) await delay(50);
  assert.equal((await instance.status()).zv,'connected');
  assert.equal(zvukLoads,1);
  const track=await open(base,14,'https://zvuk.com/track/1');
  await track.executeJavaScript("document.body.insertAdjacentHTML('beforeend',"+JSON.stringify(profile)+");true");
  assert.equal((await instance.clock(id,{})).linked,true);
  assert.equal(await instance.clearCache(),true);
  assert.equal((await instance.clock(id,{})).linked,true);
  await track.executeJavaScript("document.querySelector('nav').innerHTML='<button>Войти</button>';true");
  assert.equal((await instance.clock(id,{})).linked,false);
  assert.equal((await instance.status()).zv,'guest');
  instance.account(base,15);
  assert.equal(await instance.lastPlaylist(),null);
  assert.notEqual((await instance.status()).zv,'connected');
  instance.account(base,14);
  zvukPage='<nav><button>Войти</button></nav>'+profile;
  for(let i=0;i<100 && (await instance.status()).zv==='checking';i++) await delay(50);
  assert.equal((await instance.status()).zv,'guest');
  instance.reset();
  instance.account(base,14);
  zvukPage='<main>Разверните картинку горизонтально</main>'+profile;
  for(let i=0;i<60 && (await instance.status()).zv==='checking';i++) await delay(50);
  assert.equal((await instance.status()).zv,'verifyZvuk');
  assert.ok(await instance.forget('zv'));
  assert.equal((await instance.status()).zv,'offline');
  console.log('Zvuk ID profile, restart, guest and logout OK');
  assert.equal(await (await open(base,14)).executeJavaScript("localStorage.getItem('test')"),'same-profile');
  assert.equal(await instance.forget('invalid'),false);
  assert.equal(await instance.lastPlaylist(),artist,'the collection survived restart and single tracks');
  assert.ok(await instance.forget('ya'));
  assert.equal(await instance.lastPlaylist(),null);
  assert.equal(saved(),undefined);
  assert.equal((await instance.status()).ya,'offline');
  assert.equal(await (await open(base,14)).executeJavaScript("localStorage.getItem('test')"),null);
  instance.reset();
  console.log('account isolation + return + clear OK');
  instance.account(base,16);
  assert.equal((await instance.status()).sp,'offline');
  const providers=[
    ['ya','https://music.yandex.ru/','Session_id','<button aria-label="Меню пользователя">●</button>'],
    ['vk','https://vk.ru/music','remixsid','<ul id="page_header"><li><a aria-label="Настройки профиля"><img alt="●"></a></li></ul><nav><li id="l_pr"><a href="/id1">Профиль</a></li></nav>'],
    ['sp','https://open.spotify.com/','sp_dc','<button data-testid="user-widget-link">●</button>']
  ];
  for(const [code,url,name,html] of providers){
    savedPages.set(url,html);
    const s=[...sessions].reverse().find(s=>s.storagePath.endsWith('-'+code));
    assert.ok(s);
    await s.cookies.set({url,name,value:'fixture',secure:true});
  }
  const waitForStatus=async()=>{
    for(let i=0;i<120;i++){
      const state=await instance.status();
      if(!Object.values(state).includes('checking'))return state;
      await delay(50);
    }
    throw Error('Timed out waiting for music profiles');
  };
  assert.deepEqual(await waitForStatus(),{ya:'connected',vk:'connected',sp:'connected',zv:'offline'});
  instance.reset();
  instance.account(base,16);
  for(const [,url,,html] of providers)savedPages.set(url,html+'<button>Войти</button>');
  assert.deepEqual(await waitForStatus(),{ya:'guest',vk:'guest',sp:'guest',zv:'offline'});
  instance.reset();
  instance.account(base,16);
  for(const [,url,,html] of providers)savedPages.set(url,html+'<div data-testid="captcha">Проверка</div>');
  assert.deepEqual(await waitForStatus(),{ya:'verifyService',vk:'verifyService',sp:'verifyService',zv:'offline'});
  for (const [code,url,,html] of [...providers,['zv','https://zvuk.com/','',
      '<button aria-label="Профиль">●</button><button aria-label="Уведомления">●</button>']]) {
    savedPages.set(url,'<button>Войти</button>');
    assert.ok(instance.connect(code,parent));
    const active=login;
    for(let i=0;i<80 && (active.webContents.getURL()!==url || active.webContents.isLoadingMainFrame());i++) await delay(50);
    await delay(650);
    assert.ok(!active.isDestroyed(),code+' closed on guest page');
    await active.webContents.executeJavaScript("document.body.innerHTML="+JSON.stringify(html)+";true");
    for(let i=0;i<60 && !active.isDestroyed();i++) await delay(50);
    assert.ok(active.isDestroyed(),code+' did not close after login');
    assert.equal((await instance.status())[code],'connected');
  }
  console.log('Login windows closed after confirmed profile only: ya vk sp zv');
  await instance.forget('zv');
  for(const [code] of providers)assert.ok(await instance.forget(code));
  assert.deepEqual(await waitForStatus(),{ya:'offline',vk:'offline',sp:'offline',zv:'offline'});
  instance.reset();
  console.log('Restored Yandex, VK and Spotify profiles, guest, challenge and logout OK');

  // Keep the actual service document loading. A missing login preload in
  // app.asar would defer the isolated profile check until did-finish-load.
  instance.account(base,17);
  const home='https://zvuk.com/';
  savedPages.set(home,profile+'<img alt="" src="'+slowImage+'">');
  let release,timeout,requested=false,loaded=false;
  const gate=new Promise(resolve=>{release=resolve;});
  holdImage=async()=>{
    requested=true;
    await gate;
    const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64');
    return new Response(gif,{headers:{'content-type':'image/gif'}});
  };
  try {
    assert.ok(instance.connect('zv',parent));
    const active=login;
    active.webContents.once('did-finish-load',()=>{loaded=true;});
    await new Promise((resolve,reject)=>{
      timeout=setTimeout(()=>reject(Error('Zvuk login blocked on decoration; check preload-login.js')),8000);
      active.once('closed',resolve);
    });
    assert.ok(requested && !loaded,'profile must be confirmed while the decorative image is pending');
    assert.equal((await instance.status()).zv,'connected');
    console.log('Zvuk profile confirmed and login closed before image load OK');
  } finally {
    clearTimeout(timeout);
    release();
    holdImage=undefined;
    savedPages.delete(home);
    instance.reset();
  }
}
async function verifyVKRows(parent) {
  const personal=await create(parent,'vk:music/playlist/-10_6',false,true);
  assert.equal((await personal.clock({})).queue.length,3);
  assert.ok((await personal.clock({action:'pick',track:'-10_2'})).changed);
  await delay(100);
  assert.equal((await personal.clock({})).track,'-10_2');
  await personal.clock({action:'toggle'});
  await personal.clock({action:'seek',position:6000});
  await personal.clock({action:'return'});
  await delay(120);
  const paused=await personal.clock({});
  assert.equal(paused.track,'-10_2');
  assert.equal(paused.playing,false);
  assert.equal(paused.position,6000);
  await personal.run(`document.body.innerHTML='<div data-testid="MusicPlaylistPage_Fallback_AccessDenied">Нет доступа</div>'`);
  assert.equal((await personal.clock({})).denied,true);
  await personal.run(`document.body.innerHTML='<li data-testid="MusicTrackRow"><a href="https://vk.com/music?z=audio-10_9">Label</a><button aria-label="Play"></button></li><li data-owner-id="-11" data-audio-id="12"><button aria-label="Play"></button></li>'`);
  assert.deepEqual((await personal.clock({})).queue.map(row=>row.id),['-10_9','-11_12']);
  await personal.run(`document.body.insertAdjacentHTML('beforeend','<div role="button" data-testid="audiolistitems-expandbutton">Показать все</div>');
    document.querySelector('[role=button]').onclick=()=>document.body.dataset.count=String(Number(document.body.dataset.count||0)+1);true`);
  await personal.clock({});
  await personal.clock({});
  assert.equal(await personal.run("document.body.dataset.count"),'1');
  await personal.run(`document.body.innerHTML='<div data-audio-id="91_10"><div data-testid="MusicTrackRow"><a data-testid="MusicTrackRow_Title" href="/audio-10_9">Label</a><div role="button" data-testid="audiorow-tappable">Start</div></div></div>'`);
  assert.deepEqual((await personal.clock({})).queue.map(row=>row.id),['-10_9']);
  assert.ok((await personal.clock({action:'pick',track:'-10_9'})).changed);
  await personal.run(`document.body.insertAdjacentHTML('beforeend','<footer><a href="/audio-10_42">Old</a><button aria-label="Пауза">Pause</button></footer>');
    document.querySelector('[data-testid="MusicTrackRow"]').setAttribute('data-playing','true');true`);
  assert.equal((await personal.clock({})).track,'-10_9','VK active row beats stale header');
  await personal.run(`document.querySelector('[data-testid="MusicTrackRow_Title"]').removeAttribute('href');
    document.querySelector('[data-testid="MusicTrackRow"]').removeAttribute('data-playing');
    document.querySelector('footer a').href='/audio91_10';true`);
  const pausedVK=await personal.clock({});
  assert.equal(pausedVK.track,'-10_9','VK pause must retain recording instead of playlist copy');
  assert.equal(pausedVK.queue[0].id,'-10_9');
  await personal.run(`document.querySelector('[data-audio-id]').dataset.audioId='55_2';
    document.querySelector('[data-testid="MusicTrackRow_Title"]').href='/audio55_2';
    document.querySelector('footer a').href='/audio55_2';true`);
  assert.equal((await personal.clock({})).track,'-10_9','VK replaced the row wrapper while paused');
  await personal.run(`document.querySelector('[data-testid="MusicTrackRow_Title"]').textContent='Different recording';true`);
  assert.equal((await personal.clock({})).track,'55_2','a real replacement gets its own ID');
  await personal.run(`document.body.innerHTML='<li data-full-id="-10_8"><span class="audio_row__title">First</span><button aria-label="Play"></button></li><li data-full-id="-10_7"><span class="audio_row__title">Second</span><span class="audio_row__duration">3:20</span><button aria-label="Play"></button></li>';
    const pickedRow=document.querySelectorAll('li')[1];
    pickedRow.querySelector('button').onclick=()=>{
      pickedRow.dataset.fullId='45_67';pickedRow.dataset.playing='true';
      pickedRow.querySelector('.audio_row__duration').textContent='0:01';
      document.body.insertAdjacentHTML('beforeend','<li data-full-id="-10_6"><button aria-label="Play"></button></li>');
    };true`);
  assert.equal((await personal.clock({})).queue[1].duration,200000);
  assert.ok((await personal.clock({action:'pick',track:'-10_7',index:1})).changed);
  const expanded=await personal.clock({});
  assert.equal(expanded.track,'-10_7','keep the requested identity when VK expands and replaces the selected row');
  assert.equal(expanded.queue[1].duration,200000);
  personal.close();
  const vkTime=await create(parent,'vk:music/playlist/-10_6',false,true);
  await vkTime.run(`document.querySelector('audio').remove();
    const row=document.querySelector('li');
    row.insertAdjacentHTML('beforeend','<span data-testid="MusicTrackRow_Duration">3:20</span>');
    const stamp=row.querySelector('span');true`);
  await vkTime.clock({});
  await vkTime.run(`row.dataset.playing='true';stamp.textContent='0:19';
    row.querySelector('button').ariaLabel='Пауза';true`);
  const elapsed=await vkTime.clock({});
  assert.equal(elapsed.duration,200000);
  assert.equal(elapsed.position,19000);
  await vkTime.run("stamp.textContent='0:30';true");
  const later=await vkTime.clock({});
  assert.equal(later.duration,200000);
  assert.equal(later.position,30000);
  vkTime.close();
  const vkSwitch=await create(parent,'vk:music/playlist/-10_6',false,true);
  await vkSwitch.run(`const songs=document.querySelectorAll('li');
    songs[0].dataset.playing='true';
    songs[1].insertAdjacentHTML('beforeend','<span data-testid="MusicTrackRow_Duration">3:37</span>');
    a.currentTime=12;true`);
  assert.equal((await vkSwitch.clock({})).position,12000);
  await vkSwitch.run("delete songs[0].dataset.playing;songs[1].dataset.playing='true';true");
  const changedVK=await vkSwitch.clock({});
  assert.equal(changedVK.position,0);
  assert.equal(changedVK.duration,217000);
  assert.ok(changedVK.selecting);
  vkSwitch.close();
}
async function verifyVKComposite(parent) {
  const vk=await create(parent,'vk:music/playlist/-10_6',false,true);
  try {
    await vk.run(`document.body.innerHTML='<section><div><div id="rows"></div></div><div role="button" label="Показать все">Показать все</div></section>';
      const rows=document.getElementById('rows');
      const expand=document.querySelector('[label]');
      let expansions=0;
      function populate(count) {
        rows.innerHTML=Array.from({length:count},(_,i)=>
          '<div data-testentitytag="audio" data-audio-id="-10_'+(i+1)+'"><a href="/title">Title '+(i+1)+'</a><a href="/artist">Artist</a><span>3:20</span><div role="button" aria-label="Начать прослушивание">Play</div></div>').join('');
        rows.querySelectorAll('[role=button]').forEach(button=>button.onclick=()=>{
          const wasPlaying=button.ariaLabel.startsWith('Поставить');
          rows.querySelectorAll('[role=button]').forEach(b=>b.ariaLabel='Начать прослушивание');
          if(!wasPlaying)button.ariaLabel='Поставить на\\u00a0паузу';
        });
      }
      populate(5);
      expand.onclick=()=>{expansions++;populate(20)};
      true`);
    assert.equal((await vk.clock({})).queue.length,5);
    assert.equal((await vk.clock({})).queue.length,20);
    assert.equal(await vk.run('expansions'),1);
    for (const index of [16,1,19,0]) {
      const track='-10_'+(index+1);
      assert.ok((await vk.clock({action:'pick',track,index})).changed);
      await vk.run(`rows.children[${index}].querySelector('span').textContent='0:14';true`);
      const transition=await vk.clock({});
      assert.equal(transition.queue.length,20);
      assert.equal(transition.track,track);
      assert.equal(transition.position,0);
      assert.ok(transition.selecting);
      await vk.run(`rows.children[${index}].querySelector('span').textContent='0:00';true`);
      const selected=await vk.clock({});
      assert.equal(selected.duration,200000);
      assert.equal(selected.position,0);
      assert.equal(selected.queue[index].title,'Title '+(index+1));
      assert.equal(selected.queue[index].artist,'Artist');
      await vk.clock({action:'toggle'});
      const paused=await vk.clock({});
      assert.equal(paused.track,track);
      assert.equal(paused.playing,false);
    }
    console.log('VK composite row, expansion, transition clock and pause OK');
  } finally { vk.close(); }
}
async function verifyYandexResumeClock(parent) {
  const album=await create(parent,'ya:album/823',false,true);
  try {
    await album.run(`document.querySelector('li').dataset.playing='true';
      a.currentTime=7.65;a.play().then(()=>true)`);
    assert.ok((await album.clock({})).playing);
    await album.run('a.pause();a.currentTime=8;true');
    assert.equal((await album.clock({})).position,8000);
    await album.run('a.currentTime=7.4;a.play().then(()=>true)');
    const resumed=await album.clock({});
    assert.ok(resumed.playing);
    assert.equal(resumed.position,8000);
    assert.ok(await album.run('a.currentTime<8'),'resume must not seek the audio');
    await album.clock({action:'seek',position:7300});
    assert.ok((await album.clock({})).position<8000,'manual subsecond rewind must remain possible');
    console.log('Yandex pause rounding and explicit rewind OK');
  } finally { album.close(); }
}
app.whenReady().then(async()=>{
  setTimeout(()=>{console.error('Timed out');app.exit(1);},135000).unref();
  const parent=new BrowserWindow({show:false});
  if (!process.argv.includes('--vk-only')) await verifyYandexResumeClock(parent);
  if (process.argv.includes('--yandex-only')) {
    await verifySignal(parent,'ya:playlists/123');
    await verify(parent,'ya:playlists/123');
    parent.destroy();app.exit(0);return;
  }
  await verifyVKComposite(parent);
  if (process.argv.includes('--vk-only')) {
    await verifySignal(parent,'vk:music/playlist/-10_6');
    await verify(parent,'vk:music/playlist/-10_6');
    await verifyVKRows(parent);
    parent.destroy();app.exit(0);return;
  }
  for(const resource of ['ya:playlists/123','vk:music/playlist/-10_6','zv:artist/77/tracks']){
    await verifySignal(parent,resource);
  }
  async function checkClock(resource) {
    const device=await create(parent,resource,false,true);
    try {
      await device.clock({volume:0.1});
      await device.run(`const separate=new Audio(${JSON.stringify(silentWav(75))});a.remove();
        document.querySelector('li').dataset.playing='true';separate.play().then(()=>true)`);
      const start=performance.now();
      for (const seconds of [5,15,30,60]) {
        await delay(Math.max(0,seconds*1000-(performance.now()-start)));
        const sample=await device.clock({});
        const diff=Math.abs(sample.position-(performance.now()-start));
        assert.ok(sample.playing && diff<650,resource+' time '+seconds+' drift '+diff);
        assert.equal(sample.duration,75000);
      }
      await device.clock({action:'toggle'});
      const paused=await device.clock({});
      await delay(1100);
      assert.equal((await device.clock({})).position,paused.position);
      await device.clock({action:'seek',position:3100});
      await device.clock({action:'toggle'});
      for(const position of [54000,26000,35000,6000,13000]) await device.clock({action:'seek',position});
      await delay(600);
      const final=await device.clock({});
      assert.ok(final.playing && final.position>=13000 && final.position<14500);
      assert.equal(await device.run('separate.volume'),0.1);
      console.log(resource.slice(0,2)+' 5/15/30/60 clock, pause, rapid seeks OK');
    } finally {device.close();}
  }
  for (const resource of ['ya:playlists/123','vk:music/playlist/-10_6','zv:artist/77/tracks']) await verify(parent,resource);
  for (const resource of ['vk:music/playlist/-10_6','ya:album/154487','zv:artist/77/tracks']) {
    const device=await create(parent,resource,false,true);
    await device.run(`const hiddenAudio=new Audio(a.src);a.remove();
      const first=document.querySelector('li');first.dataset.playing='true';true`);
    await device.clock({volume:0.1});
    await device.run("hiddenAudio.play().then(()=>true)");
    await delay(120);
    const started=await device.clock({});

    assert.equal(started.duration,30000,resource+' detached duration');
    assert.equal(started.playing,true);
    assert.equal(await device.run("hiddenAudio.volume"),0.1);
    for(const level of [0,0.01,0.1,0.5,1,0.1]){
      await device.clock({volume:level});
      assert.equal(await device.run("hiddenAudio.volume"),level);
      assert.equal(device.muted(),level===0);
      if(level===0) {
        const before=(await device.clock({})).position;
        await delay(240);
        assert.ok((await device.clock({})).position>before);
      }
    }
    await device.clock({action:'toggle'});
    await device.clock({volume:0.07});
    assert.ok(await device.run('hiddenAudio.volume===0.07 && hiddenAudio.paused'));
    for(const position of [7500,22500,1200,0]){
      await device.clock({action:'seek',position});
      await delay(80);
      const now=await device.clock({});
      assert.equal(now.position,position);
      assert.equal(now.playing,false);
    }
    await device.clock({action:'toggle'});
    await delay(140);
    assert.ok((await device.clock({})).position>0);
    assert.ok(await device.run('!hiddenAudio.paused && hiddenAudio.volume===0.07'));
    await device.run("hiddenAudio.pause();hiddenAudio.removeAttribute('src');true");
    for(const count of [0,1,2,17,199,200,201,1001,257,5,0]){
      const keys=Array.from({length:count},(_,i)=>(resource.startsWith('vk:')?'-45_':'')+String(9000-(count===257 ? i*19%257 : i)));
      await device.run(`document.body.innerHTML=${JSON.stringify(keys.map(k=>'<li data-track-id="'+k+'"><button aria-label="Play"></button></li>').join(''))};true`);
      const state=await device.clock({});
      assert.deepEqual(state.queue.map(r=>r.id),keys);
    }
    const repeated=(resource.startsWith('vk:')?'-45_':'')+'73';
    const order=[repeated,repeated+'8',repeated];
    await device.run(`document.body.innerHTML=${JSON.stringify(order.map((k,i)=>'<li data-track-id="'+k+'"><a href="/track/'+k+'">Same</a><button aria-label="Play" onclick="document.body.dataset.play='+i+'"></button></li>').join(''))};true`);
    assert.deepEqual((await device.clock({})).queue.map(r=>r.id),order);
    await device.clock({action:'pick',track:repeated,index:2});
    assert.equal(await device.run("document.body.dataset.play"),'2');
    if(resource.startsWith('zv:')){
      await device.run(`document.querySelectorAll('li')[2].outerHTML='<li data-track-id="91"><button aria-label="Play" onclick="document.body.dataset.play=91"></button></li>';true`);
      await device.clock({action:'pick',track:repeated,index:2});
      assert.equal(await device.run("document.body.dataset.play"),'0');
    }
    device.close();
    console.log(resource.slice(0,2)+' detached play, seek, level and 0..1001 rows OK');
  }
  await verifyVKRows(parent);
  const zv=await create(parent,'zv:artist/77/tracks',false,true);
  await zv.run(`document.body.innerHTML='<div class="ContentItem_wrapper__123"><a href="/track/17">Track</a><button class="Cover_playButton__123" style="visibility:hidden">Start</button></div>'`);
  assert.deepEqual((await zv.clock({})).queue.map(row=>row.id),['17']);
  assert.ok((await zv.clock({action:'pick',track:'17'})).changed);
  // The detached player can keep running while the service primes the next
  // Audio. A failed play() on that preload must not replace the live clock.
  await zv.run(`const live=new Audio(a.src),prime=new Audio(a.src);
    document.querySelector('.ContentItem_wrapper__123').dataset.playing='true';
    live.play().then(()=>prime.play()).then(()=>{prime.pause();prime.currentTime=0;return true})`);
  await delay(240);
  const liveClock=await zv.clock({});
  assert.ok(liveClock.playing && liveClock.position>100 && liveClock.track==='17','Zvuk must retain the playing audio');
  await zv.isolated('Object.defineProperty(activeAudio,"readyState",{configurable:true,value:2});Object.defineProperty(activeAudio,"networkState",{configurable:true,value:2});true');
  zv.coverStarted();
  const stalled=await zv.clock({});
  assert.ok(stalled.buffering && !stalled.playing && stalled.track==='17' && stalled.position>=liveClock.position);
  await zv.isolated('delete activeAudio.readyState;delete activeAudio.networkState;true');
  assert.ok((await zv.clock({})).playing);
  await zv.clock({action:'toggle',track:'17',playing:false});
  assert.ok(await zv.run('live.paused && prime.paused'));
  await zv.clock({action:'toggle',track:'17',playing:true});
  assert.ok(await zv.run('!live.paused && prime.paused'));
  await zv.run('live.pause();live.removeAttribute("src");live.load();prime.removeAttribute("src");prime.load();true');
  await zv.run("document.body.innerText='Разверните картинку горизонтально'");
  assert.ok((await zv.clock({})).challenge);
  zv.close();
  for (const [resource,id,link] of [['vk:music/playlist/-10_6','-10_1','/audio-10_1'],['zv:artist/77/tracks','1','/track/1']]) {
    const device=await create(parent,resource,false,true);
    await device.run(`document.querySelector('audio').remove();
      document.querySelector('li').insertAdjacentHTML('beforeend','<time>3:00</time><span data-testid="track-album">Sun</span>');
      const footer=document.createElement('footer');
      footer.innerHTML='<a href="${link}">Song 1</a><button aria-label="Пауза"></button><input type="range" aria-label="Перемотка" step="0.001" max="1" value=".25">';
      document.body.append(footer);
      footer.querySelector('button').onclick=e=>{e.target.ariaLabel=e.target.ariaLabel==='Пауза'?'Play':'Пауза'};true`);
    const status=await device.clock({volume:0});
    assert.equal(device.muted(),true);
    assert.equal(status.queue[0].album,'Sun');
    assert.equal(status.duration,180000);
    assert.equal(status.position,45000);
    await device.clock({action:'transport',track:id,playing:false});
    assert.equal((await device.clock({})).playing,false);
    await device.clock({action:'seek',position:90000});
    assert.equal((await device.clock({})).position,90000);
    await device.clock({action:'transport',track:id,playing:true});
    assert.equal((await device.clock({})).playing,true);
    device.close();
  }
  const bar=await create(parent,'ya:playlists/123',false,true);
  await bar.run(`document.querySelector('audio').remove();
    const footer=document.createElement('footer');
    footer.innerHTML='<a href="/track/1">Track 1</a><button aria-label="Пауза"></button><input type="range" aria-label="Перемотка" max="190" value="15">';
    document.body.append(footer);
    footer.querySelector('button').onclick=e=>{e.target.ariaLabel=e.target.ariaLabel==='Пауза'?'Play':'Пауза'};true`);
  assert.ok((await bar.clock({})).playing);
  await bar.clock({action:'toggle'});
  assert.equal((await bar.clock({})).playing,false);
  await bar.clock({action:'seek',position:24000});
  assert.equal((await bar.clock({})).position,24000);
  await bar.run(`const seek=document.querySelector('footer input');seek.ariaLabel='Управление таймкодом';seek.max='55';true`);
  await bar.clock({action:'seek',position:17000});
  assert.equal((await bar.clock({})).position,17000);
  assert.equal((await bar.clock({})).duration,55000);
  await bar.run(`seek.max='0';seek.value='0';
    document.querySelector('footer button').ariaLabel='Пауза';
    document.querySelector('li').insertAdjacentHTML('beforeend','<span class="CommonControlsBar_duration__x">1:01</span>');true`);
  const loading=await bar.clock({});
  assert.equal(loading.playing,false);
  assert.equal(loading.seekable,false);
  assert.equal(loading.duration,61000);
  await bar.run(`document.querySelector('footer button').ariaLabel='Play';true`);
  await bar.clock({action:'resume',track:'2'});
  assert.equal(await bar.run("document.querySelector('footer button').ariaLabel"),'Play');
  await bar.clock({action:'resume',track:'1'});
  assert.equal(await bar.run("document.querySelector('footer button').ariaLabel"),'Пауза');
  await bar.clock({action:'resume',track:'1'});
  assert.equal(await bar.run("document.querySelector('footer button').ariaLabel"),'Пауза');
  bar.close();
  const album=await create(parent,'ya:album/7320869',false,true);
  await album.run(`a.remove();const row=document.querySelector('li');row.dataset.active='true';
    const b=row.querySelector('button');b.ariaLabel='Воспроизведение трека';
    b.onclick=()=>{b.ariaLabel='Пауза';window.clicks=(window.clicks||0)+1};
    document.body.insertAdjacentHTML('beforeend','<footer><input type="range" aria-label="Управление таймкодом" max="236" value="0"></footer>');true`);
  await album.clock({action:'resume',track:'1'});
  assert.equal((await album.clock({})).playing,true);
  await album.clock({action:'resume',track:'1'});
  assert.equal(await album.run('window.clicks'),1);
  album.close();
  // A paused, preloaded audio element must not steal Play from the album.
  const preloaded=await create(parent,'ya:album/10974683',false,false);
  await preloaded.run(`document.querySelector('ul').innerHTML=Array.from({length:5},(_,i)=>
    '<li data-track-id="'+(i+1)+'"><button aria-label="Воспроизведение">▶</button></li>').join('');
    window.starts=[];
    for(const row of document.querySelectorAll('li')){
      const b=row.querySelector('button');
      b.onpointerdown=e=>{if(e.isPrimary && e.clientX>0) b.dataset.ready='1'};
      b.onclick=()=>{
        document.querySelector('[data-active]')?.removeAttribute('data-active');
        row.dataset.active='true';
        if(b.dataset.ready)starts.push(row.dataset.trackId);
        delete b.dataset.ready;
      };
    }
    true`);
  for(const [index,track] of [[0,'1'],[4,'5'],[2,'3']]){
    assert.ok((await preloaded.clock({action:'pick',track,index})).changed);
    assert.equal((await preloaded.clock({})).track,track);
    await preloaded.clock({action:'resume',track});
    assert.ok(await preloaded.run('a.paused'),'no stale media playback');
  }
  assert.deepEqual(await preloaded.run('starts'),['1','1','5','5','3','3']);
  await preloaded.clock({action:'transport',track:'3',playing:true});
  assert.equal(await preloaded.run('starts.pop()'),'3','guest Play must reach the selected row');
  assert.ok(await preloaded.run('a.paused'),'guest Play must not start a preload');
  preloaded.coverStarted();
  await preloaded.clock({action:'resume',track:'3'});
  assert.equal(await preloaded.run('starts.length'),7,'animated cover must not swallow Play');
  assert.ok(await preloaded.run('a.paused'),'no playback of stale audio under the cover');
  await preloaded.run(`document.querySelector('[data-active] button').ariaLabel='Пауза';
    document.body.insertAdjacentHTML('beforeend','<footer><input type="range" aria-label="Управление таймкодом" max="198" value="12"></footer>');true`);
  const playingAlbum=await preloaded.clock({});
  assert.equal(playingAlbum.playing,true);
  assert.equal(playingAlbum.position,12000);
  assert.equal(playingAlbum.duration,198000);
  await preloaded.clock({action:'resume',track:'3'});
  assert.equal(await preloaded.run('starts.length'),7,'do not toggle a playing album');
  assert.ok(await preloaded.run('a.paused'));
  preloaded.close();
  const switching=await create(parent,'ya:album/823',false,true);
  await switching.run(`document.body.insertAdjacentHTML('beforeend','<section aria-labelledby="player-region"><a href="/album/823/track/777">Other</a></section>');
    window.meta=document.querySelector('section a');a.currentTime=12;true`);
  const unrelated=await switching.clock({});
  assert.ok(unrelated.waiting && !unrelated.track && unrelated.queue.length===3);
  await switching.run("meta.href='/album/823/track/1';true");
  assert.equal((await switching.clock({})).position,12000);
  await switching.run("meta.href='/album/823/track/2';true");
  assert.ok((await switching.clock({})).selecting);
  await switching.run('a.currentTime=0;true');
  const nextRow=await switching.clock({});
  assert.equal(nextRow.track,'2');
  assert.equal(nextRow.position,0);
  switching.close();
  // Metadata, timecode and the media element can change in different polls.
  // A static Play label is not a request to click again during a switch.
  for (const resource of ['ya:album/823','ya:artist/431935','ya:playlists/123']) {
    const device=await create(parent,resource,false);
    await device.run(`a.remove();
      const rows=[...document.querySelectorAll('li')];
      document.body.insertAdjacentHTML('beforeend','<section aria-labelledby="player-region"><a href="/track/1">Current</a><button aria-label="Воспроизведение">Play</button><input type="range" aria-label="Управление таймкодом" max="197" value="0"></section>');
      const label=document.querySelector('section a'), progress=document.querySelector('input');
      window.presses=[];
      document.querySelector('section button').onclick=()=>presses.push('bar');
      for (const [index,row] of rows.entries()) row.querySelector('button').onclick=()=>{
        label.href='/track/'+(index+1);progress.value=0;presses.push(index+1);
      };true`);
    for (const index of [2,0,1,0,2,1]) {
      const track=String(index+1);
      assert.ok((await device.clock({action:'pick',track,index})).changed);
      assert.equal((await device.clock({})).track,track);
      await device.run('progress.step="0.01";progress.value="0.2";true');
      const start=await device.clock({});
      assert.ok(start.playing && start.track===track && start.position===200,resource+' advancing service timecode');
      await device.clock({action:'resume',track});
    }
    assert.deepEqual(await device.run('presses'),[3,1,2,1,3,2],resource+' no accidental second activation');
    device.close();
  }
  console.log('Yandex queue switches with a moving timecode and static Play label OK');
  console.log('service bar + VK rows OK');
  await verifyVideo(parent);
  const clip='7716bd3e665725c3c008ae7ab4ff02e2';
  await verifyVideo(parent,'https://rutube.ru/video/'+clip+'/','https://rutube.ru/play/embed/'+clip);
  await verifyAccount(parent);
  await Promise.all(['vk:music/playlist/-15_2','ya:album/823','zv:artist/27/tracks'].map(checkClock));
  parent.destroy();app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
