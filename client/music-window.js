'use strict';

const {AlbumTransfers}=require('./album-transfers');
const musicLinks = require('./renderer/music-links');
const videoBridge = require('./room-video-bridge');

// Only a host's canonical YouTube URL may create this anonymous view.
// Neither a catalogue nor a generic website can claim the same partition.
function youtubeVideo(raw,config) {
  const list=typeof raw==='string' && /^https:\/\/www\.youtube\.com\/playlist\?list=([\w-]{5,128})$/.exec(raw)?.[1];
  if (list && typeof config?.resource==='string' && /^ytlist:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(config.resource) &&
      config.viewer===false && !config.personal && config.roomVideo===true && !config.roomAudio) {
    const seed=/^RD([\w-]{11})$/.exec(list)?.[1] || 'videoseries';
    return {youtube:true,resource:config.resource,
      embed:'https://www.youtube-nocookie.com/embed/'+seed+'?controls=1&playsinline=1&autoplay=0&listType=playlist&list='+list};
  }
  const id=typeof raw==='string' && /^https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})$/.exec(raw)?.[1];
  if (!id || config?.resource!=='yt:'+id || config.viewer!==false || config.personal ||
      config.roomVideo!==true || config.roomAudio) return;
  return {youtube:true,resource:'yt:'+id,
    embed:'https://www.youtube-nocookie.com/embed/'+id+'?controls=1&playsinline=1&autoplay=0'};
}

function musicPageUrl(raw) {
  const page = musicLinks.parse(raw);
  return page?.service && page.url === raw ? raw : null;
}

// The site renders inside an unprivileged native view. Its cookies never enter
// the chat renderer. Only known providers may persist data for a signed-in profile.
const services=new Map([['Яндекс Музыка','ya'],['VK Музыка','vk'],['Звук','zv'],['Spotify','sp']]);
const homes=new Map([['ya','https://music.yandex.ru/'],['vk','https://vk.ru/music'],['zv','https://zvuk.com/'],['sp','https://open.spotify.com/']]);
// Connect to origins only. The provider owns playback, buffering and cache policy.
const serviceOrigins={
  zv:['https://zvuk.com/','https://cdn-new.zvuk.com/'],
  ya:['https://music.yandex.ru/','https://api.music.yandex.ru/']
};
function warmMusic(bucket,code) {
  if (!homes.has(code) || !bucket.session.preconnect) return;
  const now=Date.now();
  if (bucket.warmedAt && now-bucket.warmedAt<30000) return;
  bucket.warmedAt=now;
  const urls=serviceOrigins[code] || [homes.get(code)];
  for (const url of urls) {
    try {bucket.session.preconnect({url,numSockets:url==='https://cdn-new.zvuk.com/'?2:1});} catch { /* Optional connection hint. */ }
  }
}
// Only retain origins observed in this session. No signed paths, media or
// credentials. Preconnect establishes sockets without requesting a song.
function warmTransport(bucket,service) {
  if (!bucket.session.preconnect || !['ya','zv'].includes(service)) return;
  const now=Date.now();
  if (bucket.transportAt && now-bucket.transportAt<12000) return;
  const urls=new Set(bucket.transports);
  if (service==='zv') urls.add('https://cdn-hls-slicer.zvuk.com/');
  if (!urls.size) return;
  bucket.transportAt=now;
  for (const url of urls) {
    try {bucket.session.preconnect({url,numSockets:1});} catch { /* Optional. */ }
  }
}
// WebContents defers script evaluation until load, including unrelated
// images, ads and subframes. During that gap talk to this document's
// sandboxed preload over a private port. No renderer-facing IPC handler.
function bindCatalogueClock(wc,bucket,channel='catalogue:clock') {
  if (!wc.postMessage) return;
  let port,serial=0;
  const pending=new Map();
  function reset() {
    const old=port;
    port=null;
    old?.close();
    for (const complete of pending.values()) complete(null);
    pending.clear();
  }
  wc.on('did-start-navigation',(event,d)=>{
    if ((d?.isMainFrame ?? event.isMainFrame) && !(d?.isSameDocument ?? event.isSameDocument)) reset();
  });
  wc.once('destroyed',reset);
  wc.on('dom-ready',()=>{
    reset();
    if (wc.isDestroyed() || !URL.canParse(wc.getURL()) || !bucket.origins.has(new URL(wc.getURL()).origin)) return;
    const {MessageChannelMain}=require('electron');
    const {port1,port2}=new MessageChannelMain();
    port=port1;
    port1.on('message',({data})=>{
      if (port===port1) pending.get(data?.id)?.(data.value);
    });
    port1.once('close',()=>{if (port===port1) reset();});
    port1.start();
    try {wc.postMessage(channel,null,[port2]);}
    catch {reset();}
  });
  return (code,gesture)=>{
    // A login poll can run before dom-ready. Don't occupy the single check
    // slot with a WebContents call that would wait for all subresources.
    if (!port && channel==='login:profile' && wc.isLoadingMainFrame()) return Promise.resolve(null);
    if (!port || !wc.isLoadingMainFrame()) return wc.executeJavaScriptInIsolatedWorld(997,[{code}],gesture);
    const id=++serial;
    return new Promise(resolve=>{
      const finish=value=>{clearTimeout(timer);pending.delete(id);resolve(value);};
      const timer=setTimeout(()=>finish(null),4000);
      pending.set(id,finish);
      try {port.postMessage({id,code,gesture});}
      catch {finish(null);}
    });
  };
}
function createMusicPage({ WebContentsView, session, BrowserWindow, confirmPresentation, startBrowserTab, browser }) {
  const browserProfiles=()=>browser?.choices() || {engine:'builtin',available:[]};
  function selectBrowser(key) {
    if (!owner || player || standby || clearing.size || [...sessions.values()].some(s=>s.login)) return false;
    return browser?.select(key) || false;
  }
  const sessions=new Map();
  const caches=new Map(),pendingClears=new Map();
  function musicSession(name,code) {
    const storage=session.fromPartition(name,{cache:homes.has(code)});
    if (homes.has(code)) caches.set(storage,owner);
    return storage;
  }
  function clearStorageCache(storage) {
    if (!pendingClears.has(storage)) {
      const task=Promise.resolve().then(()=>storage.clearCache()).then(()=>true,()=>false)
        .finally(()=>pendingClears.delete(storage));
      pendingClears.set(storage,task);
    }
    return pendingClears.get(storage);
  }
  let warmGeneration=0;
  async function clearCache() {
    forgetSite();
    if (!owner) return false;
    warmGeneration++;
    const profile=owner;
    discardStandby();
    for (const bucket of sessions.values()) {
      bucket.transports?.clear();
      bucket.transportAt=bucket.warmedAt=0;
      bucket.stopProbe?.();
    }
    // Include a previous run's HTTP cache even if no catalogue was reopened.
    for (const code of homes.keys()) musicSession(partition(code),code);
    const results=await Promise.all([...caches].filter(([,id])=>id===profile)
      .map(([storage])=>clearStorageCache(storage)));
    return results.every(Boolean);
  }
  function shutdown() {
    reset();
    return Promise.all([...pendingClears.values(),browser?.reset()]);
  }
  let player,owner,standby,verifiedSite;
  function forgetSite() {
    if (verifiedSite && verifiedSite!==player?.bucket) release(verifiedSite);
    verifiedSite=null;
  }
  let lists;
  function library(change) {
    lists ??= require('./music-lists').createLibrary(()=>owner,
      ()=>require('electron').app.getPath('userData'),require('./safe-storage'));
    return lists(change);
  }
  const clearing=new Set();
  const partition=code=>'persist:music-v1-'+owner+'-'+code;
  function account(base,uid) {
    if (Number.isSafeInteger(uid) && uid>0) uid=String(uid);
    let origin;
    try { origin=require('./renderer/server-url').normalizeServerUrl(base); } catch {}
    const next=origin && typeof uid==='string' && uid.length>0 && uid.length<=128
      ? require('node:crypto').createHash('sha256').update(JSON.stringify([origin,uid])).digest('hex') : undefined;
    if (owner===next) return;
    reset();
    owner=next;
    browser?.account(owner);
    if (owner && WebContentsView) {
      // Start the existing muted, media-blocked login check early for linked
      // accounts. Cache the provider's application shell in its own partition.
      for (const code of ['ya','zv','vk']) void primeLinked(next,code);
    }
  }
  async function primeLinked(profile,code) {
    if (browser?.active(code)) return;
    const generation=warmGeneration,name=partition(code);
    if (clearing.has(name)) return;
    try {
      const storage=musicSession(name,code);
      if (!storage.cookies?.get) return;
      const saved=await savedLogin(storage,code);
      if (generation!==warmGeneration || profile!==owner || clearing.has(name) || pendingClears.has(storage) ||
          (!saved && !(code==='zv' && zvukHint(storage)))) return;
      const service=[...services].find(([,id])=>id===code)[0];
      const bucket=bucketFor({service},homes.get(code));
      if (bucket && player?.bucket!==bucket && standby?.bucket!==bucket) checkSession(bucket,code,saved);
    } catch { /* A missing saved session never prevents a manual open. */ }
  }
  // A playlist address may include a private VK suffix. Never store it in
  // renderer preferences or send it to the room on restore.
  let recent;
  const recentPath=profile=>require('node:path').join(require('electron').app.getPath('userData'),'music-last-'+profile+'.bin');
  function collection(url) {
    if (!musicPageUrl(url)) return false;
    return /^\/(?:music\/)?(?:playlists?|album|artist|release|compilation|users\/[^/]+\/playlists)\//.test(new URL(url).pathname)
      && !/\/track\/\d+$/.test(new URL(url).pathname);
  }
  async function remember(url) {
    const record=recent={profile:owner,url};
    try {
      const storage=require('./safe-storage');
      if(!await storage.isSecureEncryptionAvailable())return;
      const data=await storage.encryptString(JSON.stringify(record));
      if(recent===record && owner===record.profile) require('./atomic-file').atomicReplaceFile(recentPath(owner),data);
    } catch { /* Keep this selection in memory only when secure storage is unavailable. */ }
  }
  async function lastPlaylist() {
    const profile=owner;
    if(!profile)return null;
    if(recent)return recent.url;
    try {
      const data=require('node:fs').readFileSync(recentPath(profile));
      const record=JSON.parse((await require('./safe-storage').decryptString(data)).result);
      if(owner!==profile)return null;
      if(recent)return recent.url;
      if(record.profile===profile && collection(record.url))return record.url;
    } catch { /* First use, invalid file or unavailable device encryption. */ }
    return null;
  }
  // Only test for a saved sign-in in our own account-scoped partition.
  // Guest cookies, cache entries and a loaded playlist are not evidence of login.
  async function savedLogin(storage,code,page=homes.get(code)) {
    const markers={ya:['Session_id'],vk:['remixsid','remixsid6'],zv:['zvuk_session_id'],sp:['sp_dc']};
    const domains={ya:['yandex.ru','yandex.com','yandex.kz','yandex.by','yandex.uz'],vk:['vk.ru','vk.com'],zv:['zvuk.com'],sp:['spotify.com']};
    for (const key of markers[code]) {
      const saved=await storage.cookies.get({name:key,secure:true,...(code==='ya'?{url:page}:{})});
      if (saved.some(c=>domains[code].some(d=>c.domain===d || c.domain.endsWith('.'+d)))) return true;
    }
    return false;
  }
  // Persist only a hint to recheck this specific partition, never credentials
  // or a positive login result. The hint is not used to authorize playback.
  function zvukHint(storage,remember) {
    if(!storage.storagePath)return false;
    const fs=require('node:fs');
    const file=require('node:path').join(storage.storagePath,'sozvon-zvuk-recheck');
    try{
      if(remember===true && !fs.existsSync(file))fs.writeFileSync(file,'1',{flag:'wx'});
      if(remember===false)fs.rmSync(file,{force:true});
      return fs.existsSync(file);
    }catch{return false;}
  }
  // A saved login triggers verification. Only the service's own account UI
  // can confirm it, including after a restart without an open player.
  function checkSession(bucket,service,saved) {
    if (bucket.probe || bucket.login || bucket.state || clearing.has(bucket.name)) return;
    const view=new WebContentsView({webPreferences:{session:bucket.session,sandbox:true,backgroundThrottling:false,
      contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false,devTools:false}});
    const wc=view.webContents;
    const home=homes.get(service);
    const zv=service==='zv';
    const unavailable=saved && !zv?'saved':'unknown';
    let timer,deadline,guestSince,busy=false;
    // Let Chromium finish loading the site's JS in the same partition.
    // Keep the status actionable while waiting for the real profile UI.
    const pendingScripts=zv?new Set():null;
    bucket.probeScripts=pendingScripts;
    const finish=state=>{
      if(bucket.probe!==wc)return;
      clearTimeout(deadline);
      clearInterval(timer);
      bucket.probe=bucket.probeView=bucket.stopProbe=null;
      bucket.probeScripts=null;
      bucket.slowProbe=false;
      if(state && !bucket.login && !bucket.state){
        bucket.state=state;
        if(state==='unknown' || state==='saved' || state==='verifyZvuk')bucket.retryAt=Date.now()+60000;
        if(zv && state==='connected')zvukHint(bucket.session,true);
      }
      if(!wc.isDestroyed())wc.close();
    };
    bucket.probe=wc;
    bucket.probeView=view;
    bucket.stopProbe=()=>finish();
    const check=async()=>{
      if(busy || bucket.probe!==wc)return;
      if(bucket.state || bucket.login)return finish();
      busy=true;
      try{
        const url=wc.getURL();
        if(!bucket.origins.has(new URL(url).origin))return;
        const code='('+(zv?zvukLoginState:serviceLoginState).toString()+')(('+profileVisible.toString()+'))';
        const state=await wc.executeJavaScriptInIsolatedWorld(997,[{code}]);
        if(bucket.probe!==wc || wc.getURL()!==url)return;
        if(state==='connected'){
          if(service!=='ya')return finish('connected');
          const valid=await savedLogin(bucket.session,service,url);
          if(bucket.probe===wc && wc.getURL()===url && !wc.isLoadingMainFrame())finish(valid?'connected':'guest');
        }
        else if(state==='challenge')finish(zv?'verifyZvuk':'verifyService');
        else if((state==='zvukHome' || state==='guest') && !wc.isLoadingMainFrame()){
          // Give the service time to restore a signed-in profile after hydration.
          guestSince??=Date.now();
          if(Date.now()-guestSince>=3000)finish('guest');
        }else guestSince=null;
      }catch{}finally{busy=false;}
    };
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    view.setBounds({x:0,y:0,width:1050,height:720});
    view.setVisible(false);
    wc.on('dom-ready',check);
    wc.on('did-finish-load',check);
    wc.on('render-process-gone',()=>finish(unavailable));
    timer=setInterval(check,600);
    deadline=setTimeout(()=>{
      if (bucket.probe!==wc) return;
      if (!pendingScripts?.size) return finish(unavailable);
      bucket.slowProbe=true;
      deadline=setTimeout(()=>finish(unavailable),24000);
    },18000);
    warmMusic(bucket,service);
    wc.loadURL(home).catch(e=>{if(e.code!=='ERR_ABORTED')finish(unavailable);});
  }
  async function status() {
    if (!owner) return {};
    const profile=owner;
    const entries=await Promise.all([...services.values()].map(async code=>{
      if (browser?.active(code)) return [code,browser.status(code)];
      const name=partition(code);
      const bucket=sessions.get(name);
      if (clearing.has(name)) return [code,'checking'];
      if (bucket?.login) return [code,bucket.loginStatus || 'checking'];
      if (bucket?.retryAt && Date.now()>=bucket.retryAt) {
        // A challenge belongs to the document that displayed it. Don't keep
        // claiming it is present or send repeated automatic challenge requests.
        if (bucket.state==='verifyZvuk') {
          bucket.state='unknown';
          bucket.retryAt=0;
        } else if (['unknown','saved'].includes(bucket.state)) bucket.state=undefined;
      }
      if (bucket?.state) return [code,bucket.state];
      if (bucket?.probe) return [code,bucket.slowProbe?'unknown':'checking'];
      try {
        const storage=bucket?.session || musicSession(name,code);
        const saved=await savedLogin(storage,code);
        // Cache presence is only a migration hint for profiles from test.113.
        if(WebContentsView && (saved || (code==='zv' && (zvukHint(storage) || (await storage.getCacheSize?.())>0)))){
          if(profile!==owner || clearing.has(name))return [code,'checking'];
          const service=[...services].find(([,id])=>id===code)[0];
          const current=bucketFor({service},homes.get(code));
          if(!current)return [code,'checking'];
          if(!current.login && !current.state)checkSession(current,code,saved);
          return [code,current.loginStatus || current.state || 'checking'];
        }
        return [code,saved?'saved':'offline'];
      } catch {return [code,'unknown'];}
    }));
    return profile===owner ? Object.fromEntries(entries) : {};
  }
  function connect(code,parent) {
    // Re-check the actual Music page that requested sign-in, in its own partition.
    const retry=code==='ya' && player?.signingIn && player.catalogueResource?.startsWith('ya:') && !player.viewer;
    const home=retry ? player.url : homes.get(code);
    if (!home || !owner || !parent || parent.isDestroyed() || !BrowserWindow) return false;
    const service=[...services].find(([,id])=>id===code)[0];
    const bucket=bucketFor({service},home);
    if (!bucket) return false;
    if (browser?.active(code)) {
      if (player?.external && player.serviceCode===code) close();
      const probe='('+(code==='zv'?zvukLoginState:serviceLoginState).toString()+')(('+profileVisible.toString()+'))';
      return browser.connect(code,bucket,homes.get(code),probe,()=>{
        if (!parent.isDestroyed() && !parent.webContents.isDestroyed()) parent.webContents.send('music-page:connected');
      });
    }
    bucket.stopProbe?.();
    if (bucket.login) {
      if (bucket.login.isMinimized?.()) bucket.login.restore();
      if (bucket.login.isVisible?.()===false) bucket.login.show();
      bucket.login.focus();
      if (['loginFailed','zvukAssets'].includes(bucket.loginStatus)) bucket.retryLogin?.();
      return true;
    }
    const webPreferences={session:bucket.session,nodeIntegration:false,sandbox:true,contextIsolation:true,
      webSecurity:true,webviewTag:false,devTools:false};
    const zv=code==='zv';
    const login=bucket.login=new BrowserWindow({parent,width:900,height:720,autoHideMenuBar:true,title:service,
      webPreferences:zv?{...webPreferences,preload:require('node:path').join(__dirname,'preload-login.js')}:webPreferences});
    const wc=login.webContents;
    // Login popups use the unmodified preferences. Don't let an unrelated
    // image hold a ready profile behind the window's load event.
    const readProfile=zv && bindCatalogueClock(wc,bucket,'login:profile');
    bucket.loginStatus='checking';
    let popup,busy=false,cover,deadline,attempt=0,documentId=0;
    // Keep an empty navigation behind a local, script-free loading card. The
    // real provider (including its manual check) always runs in the same session.
    const resize=()=>{
      if (!cover || login.isDestroyed()) return;
      const [width,height]=login.getContentSize();
      cover.setBounds({x:0,y:0,width,height});
    };
    const reveal=()=>{
      clearTimeout(deadline);
      if (!cover) return;
      if (!login.isDestroyed()) login.contentView.removeChildView(cover);
      if (!cover.webContents.isDestroyed()) cover.webContents.close();
      cover=null;
    };
    const showLoading=(failed,reason='')=>{
      if (!zv || bucket.login!==login) return;
      documentId++;
      clearTimeout(deadline);
      bucket.loginStatus=failed?'loginFailed':'checking';
      if (!cover) {
        cover=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false}});
        login.contentView.addChildView(cover);
        cover.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        cover.webContents.on('will-navigate',event=>{
          event.preventDefault();
          if (bucket.login===login && bucket.loginStatus==='loginFailed') load();
        });
        resize();
      }
      const text=failed ? reason || 'Страница входа не загрузилась. Попробуй ещё раз.' :
        'Открываю Звук. Нажми «Войти» и следуй инструкциям сервиса.';
      const html=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
        <style>body{background:#1b1c2a;color:#fff;font:16px/1.5 system-ui;display:grid;place-items:center;margin:0;height:100vh}main{text-align:center;max-width:420px;padding:24px}p{color:#c6c5dc}a{display:inline-block;background:#8ee4d4;border-radius:20px;padding:8px 20px;color:#172331;text-decoration:none}</style>
        <main><h2>Вход в Звук</h2><p>${text}</p>${failed?'<a href="https://zvuk.com/">Повторить</a>':''}</main>`;
      cover.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).catch(()=>{});
      if (!failed) deadline=setTimeout(()=>showLoading(true,'Звук не ответил за 30 секунд. Повтори загрузку.'),30000);
    };
    const load=()=>{
      const currentAttempt=++attempt;
      if (zv) {
        showLoading(false);
      }
      warmMusic(bucket,code);
      wc.loadURL(home).catch(err=>{
        if (currentAttempt===attempt && err.code!=='ERR_ABORTED' && bucket.login===login) {
          if (!zv) login.destroy();
          else if (bucket.loginStatus!=='loginFailed') showLoading(true);
        }
      });
    };
    if (zv) {
      bucket.retryLogin=load;
      // Reveal a committed main document independently of profile detection.
      // A challenge may have its own markup (and even a 403 response).
      const revealDocument=(url,status)=>{
        if (bucket.login!==login || !URL.canParse(url)) return;
        const target=new URL(url);
        if (target.protocol!=='https:' || target.username || target.password ||
            !(bucket.origins.has(target.origin) || bucket.auth.has(target.origin))) return;
        if (status>=500) return showLoading(true);
        documentId++;
        reveal();
        bucket.loginStatus=target.origin==='https://id.zvuk.com'?'zvukId':'signingIn';
      };
      wc.on('did-navigate',(_e,url,status)=>revealDocument(url,status));
      wc.on('dom-ready',()=>{
        if (bucket.login!==login) return;
        if (cover && bucket.loginStatus==='checking') revealDocument(wc.getURL());
        check();
      });
      login.on('resize',resize);
      wc.on('did-fail-load',(_e,n,_description,_url,main)=>{
        if (!main || n===-3) return;
        showLoading(true,n===-20?'Созвон заблокировал переход на неизвестный адрес входа.':
          n<=-200 && n>=-299?'Не удалось проверить сертификат страницы входа.':
          'Не удалось открыть страницу Звука. Код ошибки '+Number(n)+'.');
      });
      wc.on('render-process-gone',()=>showLoading(true));
    }
    // Login may finish in a child window while the main page has already
    // switched to the profile. Check that page, never the identity provider.
    const check=async()=>{
      if (busy || bucket.login!==login || cover || (code==='ya' && (popup || wc.isLoadingMainFrame()))) return;
      busy=true;
      try {
        const here=wc.getURL();
        const origin=new URL(here).origin;
        if (bucket.auth.has(origin)) {
          // A failed navigation can leave the attempted HTTPS URL in getURL().
          if (bucket.loginStatus==='loginFailed') return;
          reveal();
          bucket.loginStatus=origin==='https://id.zvuk.com'?'zvukId':'signingIn';
          return;
        }
        if (!bucket.origins.has(origin)) return;
        const currentDocument=documentId;
        const current=()=>bucket.login===login && !login.isDestroyed() && !cover &&
          wc.getURL()===here && documentId===currentDocument &&
          (code!=='ya' || (!popup && !wc.isLoadingMainFrame()));
        const probe='('+(zv?zvukLoginState:serviceLoginState).toString()+')(('+profileVisible.toString()+'))';
        const confirmed=async()=>{
          const state=readProfile ? await readProfile(probe,false) :
            await wc.executeJavaScriptInIsolatedWorld(997,[{code:probe}]);
          if (!current()) return false;
          if (state==='connected') return true;
          bucket.loginStatus=zv ? state || 'signingIn' : state==='challenge'?'verifyService':'signingIn';
          return false;
        };
        if (!await confirmed() || !current()) return;
        bucket.loginStatus='signingIn';
        // The guest header on Yandex also has a user menu.
        if (code==='ya' && (!await savedLogin(bucket.session,code,here) || !current())) return;
        // Persist the provider's own session before disposing of the sign-in view.
        try {
          bucket.session.flushStorageData();
          await bucket.session.cookies.flushStore();
        } catch {
          if (current()) bucket.loginStatus='unknown';
          return;
        }
        if (!current()) return;
        // A SPA can display a challenge without changing the URL or document
        // while storage is flushing. Don't close a newly actionable prompt.
        if (code==='ya' && (!await savedLogin(bucket.session,code,here) || !current())) return;
        if ((zv || code==='ya') && (!await confirmed() || !current())) return;
        bucket.state='connected';
        if(zv)zvukHint(bucket.session,true);
        login.destroy();
        if (!parent.isDestroyed() && !parent.webContents?.isDestroyed?.()) parent.webContents?.send?.('music-page:connected');
        if (player?.bucket===bucket && !player.playing) returnToItem(player);
      } catch {} finally {busy=false;}
    };
    wc.setWindowOpenHandler(({url})=>{
      try {
        const dest=new URL(url);
        if (!popup && !dest.username && !dest.password && bucket.auth.has(dest.origin))
          return {action:'allow',overrideBrowserWindowOptions:{parent:login,autoHideMenuBar:true,webPreferences}};
      } catch {}
      return {action:'deny'};
    });
    wc.on('did-create-window',child=>{
      if (popup) return child.destroy();
      popup=child;
      child.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      child.once('closed',()=>{popup=null;check();});
    });
    wc.on('did-start-navigation',(_e,d)=>{
      if (d?.isMainFrame!==false && !d?.isSameDocument) documentId++;
    });
    if (!zv) wc.on('dom-ready',check);
    wc.on('did-navigate-in-page',check);
    const timer=setInterval(check,500);
    wc.on('did-finish-load',check);
    login.once('closed',()=>{
      clearInterval(timer);
      reveal();
      bucket.retryLogin=undefined;
      bucket.loginStatus=undefined;
      bucket.login=null;
      if (bucket.state!=='connected') {
        bucket.state=undefined;
        if (zv && !clearing.has(bucket.name)) zvukHint(bucket.session,true);
      }
      if (popup && !popup.isDestroyed()) popup.destroy();
    });
    load();
    return true;
  }
  async function forget(code) {
    if (!owner || ![...services.values()].includes(code)) return false;
    const profile=owner,name=partition(code);
    if (clearing.has(name)) return false;
    warmGeneration++;
    clearing.add(name);
    try {
      if (player?.bucket.name===name || (player?.external && player.serviceCode===code) ||
          (code==='vk' && player?.vkVideo) || (player?.ephemeral && player.catalogueResource?.startsWith(code+':'))) close();
      // Sign out only in the selected browser. Other engines and the embedded
      // player have independent sessions, including on the same VK account.
      if (browser?.active(code)) return await browser.forget(code);
      if (standby?.bucket.name===name || (code==='vk' && standby?.temporary)) discardStandby();
      sessions.get(name)?.stopProbe?.();
      sessions.get(name)?.login?.destroy();
      const storage=musicSession(name,code);
      const last=await lastPlaylist();
      if(profile===owner && last && services.get(musicLinks.parse(last)?.service)===code){
        recent={profile,url:null};
        require('node:fs').rmSync(recentPath(profile),{force:true});
      }
      await storage.closeAllConnections();
      await storage.clearData();
      if(code==='zv')zvukHint(storage,false);
      const bucket=sessions.get(name);
      if (bucket) bucket.state=code==='zv'?'offline':undefined;
      await storage.clearAuthCache();
      await storage.cookies.flushStore();
      return true;
    } catch {return false;}
    finally {clearing.delete(name);}
  }
  function release(bucket) {
    bucket.stopProbe?.();
    bucket.login?.destroy();
    if (!bucket.name) {
      bucket.session.clearStorageData().catch(()=>{});
      if (caches.delete(bucket.session)) void clearStorageCache(bucket.session);
    }
    else {
      bucket.session.flushStorageData();
      bucket.session.cookies.flushStore().catch(()=>{});
      bucket.session.removeListener('will-download',bucket.preventDownload);
    }
    bucket.session.closeAllConnections?.().catch(()=>{});
  }
  function discardStandby() {
    const next=standby;
    if (!next) return;
    standby=null;
    clearTimeout(next.expiry);
    clearTimeout(next.checkEmpty);
    next.parent.removeListener('closed',next.discard);
    if (!next.parent.isDestroyed()) next.parent.contentView.removeChildView(next.view);
    if (!next.wc.isDestroyed()) next.wc.close({waitForBeforeUnload:false});
    if (next.temporary) release(next.bucket);
  }
  function close(id,handoff=false) {
    const p=player;
    if (typeof id==='string' && id!==p?.id) return;
    if (handoff===true && standby && p) {
      // Only the immediately following open may claim the prepared view.
      clearTimeout(standby.expiry);
      standby.expiry=setTimeout(discardStandby,1500);
    } else discardStandby();
    if (!p) return;
    revokeBrowser(p);
    revokeVideo(p);
    player=null;
    clearTimeout(p.wake);
    p.cancelRead?.();

    if (p.bucket.state==='auth') p.bucket.state=undefined;
    p.parent.removeListener('closed',p.dispose);
    if (p.resize) p.parent.removeListener('resize',p.resize);
    if (p.background) for (const event of ['minimize','hide']) p.parent.removeListener(event,p.background);
    if (p.full && !p.wasFull && !p.parent.isDestroyed()) p.parent.setFullScreen(false);
    if (p.popup && !p.popup.isDestroyed()) p.popup.destroy();
    if (p.external) {p.wc.close();return;}
    if (!p.parent.isDestroyed()) p.parent.contentView.removeChildView(p.view);
    if (!p.wc.isDestroyed()) p.wc.close({waitForBeforeUnload:false});
    if (p.ephemeral && p.bucket!==verifiedSite) release(p.bucket);
  }
  function reset() {
    warmGeneration++;
    close();
    browser?.reset();
    forgetSite();
    for (const bucket of sessions.values()) release(bucket);
    sessions.clear();
    for (const storage of caches.keys()) void clearStorageCache(storage);
    caches.clear();
    recent=undefined;
    owner=undefined;
  }
  function place(id,rect) {
    const p=player;
    if (!p || p.id!==id || p.parent.isDestroyed() || p.wc.isDestroyed()) return;
    if (p.browserTab || p.external) return;
    const [maxW,maxH]=p.parent.getContentSize();
    if (p.full) {
      p.view.setBounds({x:0,y:0,width:maxW,height:maxH});
      p.view.setVisible(true);
      return;
    }
    p.rect=rect;
    const zoom=p.parent.webContents.getZoomFactor();
    if (rect && [rect.x,rect.y,rect.width,rect.height].every(Number.isFinite)) {
      const [x,y,width,height]=[rect.x,rect.y,rect.width,rect.height].map(v=>Math.round(v*zoom));
      if (x>=0 && y>=28 && width>=120 && height>=72 && x+width<=maxW+1 && y+height<=maxH+1) {
        p.view.setBounds({x,y,width,height});
        p.view.setVisible(true);
        p.startVisiblePage?.();
        return;
      }
    }
    p.view.setVisible(false);
    revokeVideo(p);
    if (p.catalogueResource) p.view.setBounds(catalogueBounds(p.catalogueResource));
  }
  // Yandex mounts album controls only for rows inside the viewport. Keep
  // enough height for a normal album, also after dismissing a challenge.
  function catalogueBounds(resource) {
    return {x:0,y:0,width:1100,height:resource.startsWith('ya:album/')?1820:700};
  }
  function startLoading(p) {
    p.profileChecked=false;
    p.failed=false;
    p.loadInterrupted=false;
    p.firstReadAt=0;
    p.loadingSince=Date.now();
    p.vkEmptySince=null;
    p.emptySince=null;
    p.cdnError=false;
    p.scriptTimeouts=0;
    p.streamTimeout=false;
    p.streamRequests=new Map();
    p.albumTransfers=new AlbumTransfers();
    p.retryCandidate=null;
    if (p.catalogueResource?.startsWith('ya:')) p.albumStarts=new Set();
    // A renderer reload is not a new selection. Personal pause belongs to
    // this player, which open() replaces when another resource is chosen.
    if (!p.config.personal) p.pausedAlbumTrack=null;
    p.lastRangeResponse=0;
    p.requestedTrack=null;
    p.albumPick=null;
    p.nativePlaying=false;
    p.interruption=p.lastTrack=p.userCommand=p.albumClock=null;
    p.playing=false;
    p.cancelRead?.();
    if (p.bucket.state!=='connected' && p.bucket.state!=='saved') p.bucket.state=undefined;
  }
  function returnToItem(p) {
    if (player!==p || p.wc.isDestroyed() || p.restoring) return;
    p.signingIn=false;
    p.restoring=true;
    p.restoreReady=true;
    if (p.catalogueResource) startLoading(p);
    if (p.catalogueResource?.startsWith('zv:')) warmMusic(p.bucket,'zv');
    p.wc.loadURL(p.url).catch(err=>{if (!p.catalogueResource || err.code!=='ERR_ABORTED') p.failed=true;}).finally(()=>{p.restoring=false;});
  }
  function bucketFor(info,url,temporary=false) {
    const origin=new URL(url).origin;
    // Keep only the last manually verified website, in memory. Never share
    // a partition across origins, user accounts or temporary service views.
    if (info.website && !temporary && owner && verifiedSite?.origins.has(origin)) return verifiedSite;
    const group=info.website ? '' : info.vkVideo ? 'VK Музыка' : info.resource?.startsWith('sp:')?'Spotify':info.service;
    const service=services.get(group);
    const name=!temporary && owner && service ? partition(service) : null;
    if (name && clearing.has(name)) return null;
    const key=name || group+':'+origin;
    if (!temporary && group && sessions.has(key)) return sessions.get(key);
    const origins=new Set([origin]);
    const auth=new Set();
    if (origin==='https://vk.ru' || origin==='https://vkvideo.ru') {
      // One VK partition for this account, regardless of which surface opens first.
      // Cookies stay scoped to the issuer. VK ID handles any cross-site sign-in.
      for (const h of ['vkvideo.ru','vk.ru','vk.com','www.vk.ru','m.vk.ru','www.vk.com','m.vk.com']) origins.add('https://'+h);
      auth.add('https://id.vk.com');auth.add('https://id.vk.ru');
      auth.add('https://login.vk.com');auth.add('https://login.vk.ru');
    } else if (origin.startsWith('https://music.yandex.')) {
      for (const h of ['passport.yandex.ru','passport.yandex.com','id.yandex.ru','sso.passport.yandex.ru']) auth.add('https://'+h);
      for (const zone of ['ru','by','kz','com','uz']) origins.add('https://music.yandex.'+zone);
    } else if (origin==='https://open.spotify.com') {
      auth.add('https://accounts.spotify.com');
    } else if (origin==='https://zvuk.com') {
      // "Войти" uses Zvuk ID as a top-level redirect, not the catalogue origin.
      auth.add('https://id.zvuk.com');
      auth.add('https://id.sber.ru');auth.add('https://online.sberbank.ru');
    }
    const isolated=musicSession(name || 'music-'+require('node:crypto').randomUUID(),service);
    const bucket={session:isolated,origins,auth,name,transports:new Set(),preventDownload:event=>event.preventDefault()};
    // Chromium still requires a user gesture. Never grant automatic-fullscreen,
    // popup/login permissions or access to the user's camera, mic or desktop.
    function fullscreen(contents,permission,requester,details) {
      if (permission!=='fullscreen' || !player || player.wc!==contents || player.bucket!==bucket ||
          !player.view.getVisible() || details?.isMainFrame===false) return false;
      try {
        const top=new URL(contents.getURL()).origin;
        return origins.has(top) && (!requester || new URL(requester).origin===top);
      } catch {return false;}
    }
    isolated.setPermissionCheckHandler((wc,perm,requester,details)=>fullscreen(wc,perm,requester,details));
    isolated.setPermissionRequestHandler((wc,perm,callback,details)=>{
      // Chromium checks tab audio on the *source* session. Only the trusted
      // file renderer can redeem this short-lived, audio-only tab request.
      if (perm==='display-capture' && player?.bucket===bucket && player.wc===wc &&
          player.roomAudio && player.audioUntil>Date.now() && details?.isMainFrame===true &&
          details.securityOrigin==='file:///' && details.requestingUrl===wc.getURL() &&
          origins.has(new URL(details.requestingUrl).origin) &&
          details.mediaTypes?.length===1 && details.mediaTypes[0]==='audio') {
        player.audioUntil=0;
        return callback(true);
      }
      const p=player;
      if (perm==='display-capture' && p?.bucket===bucket && p.wc===wc && p.presentation &&
          p.presentUntil>Date.now() && details?.isMainFrame===true && details.securityOrigin==='file:///' &&
          details.requestingUrl===p.url &&
          details.mediaTypes?.length===2 && details.mediaTypes.includes('audio') && details.mediaTypes.includes('video')) {
        if (!(p.videoReadyUntil>Date.now()) || !videoAllowed(p,p.parent.webContents) ||
            !p.parent.isVisible() || !presentationFrames(wc)) {
          revokeVideo(p);
          return callback(false);
        }
        p.presentUntil=0;
        return callback(true);
      }
      callback(fullscreen(wc,perm,details?.requestingUrl,details));
    });
    isolated.on('will-download',bucket.preventDownload);
    if (info.youtube) {
      // Same application origin as the official embeds in main.js. Never
      // forward a user's watch URL, cookies or HTTP credentials to the view.
      isolated.webRequest.onBeforeSendHeaders((request,done)=>{
        const headers=request.requestHeaders;
        for (const key of Object.keys(headers)) {
          if (/^(cookie|authorization)$/i.test(key) ||
              (request.resourceType==='mainFrame' && /^referer$/i.test(key))) delete headers[key];
        }
        if (request.resourceType==='mainFrame' && request.url===url)
          headers.Referer='https://sozvon.sslip.io/';
        done({requestHeaders:headers});
      });
      isolated.webRequest.onHeadersReceived((request,done)=>{
        const headers=request.responseHeaders || {};
        for (const key of Object.keys(headers)) if (/^set-cookie$/i.test(key)) delete headers[key];
        if (request.resourceType==='mainFrame') {
          const name=Object.keys(headers).find(k=>/^permissions-policy$/i.test(k)) || 'Permissions-Policy';
          headers[name]=[...(headers[name] || []),'encrypted-media=()'];
        }
        done({responseHeaders:headers});
      });
    }
    const streamDone=(request,failed=false,ignore=false,headersOnly=false)=>{
      if (player?.bucket!==bucket || request.webContentsId!==player.wc.id) return;
      player.albumStarts?.delete(request.id);
      const transfer=player.streamRequests?.get(request.id);
      if (service==='ya' && request.statusCode>=400) failed=true;
      // Electron can populate the error field even on a completed range.
      const success=!ignore && !failed && (!request.error || request.error==='net::OK') &&
        (request.statusCode===200 || request.statusCode===206);
      if (service==='ya') player.albumTransfers?.response(request,transfer,Date.now(),success && !headersOnly);
      if (!transfer) return;
      if (service==='ya' && headersOnly && success) {
        // onResponseStarted means headers, not completion of the body.
        // Keep this request until onCompleted or onErrorOccurred.
        transfer.headers=true;
        transfer.at=Date.now();
      } else player.streamRequests.delete(request.id);
      // Zvuk cancels its own XHR after ten seconds without headers. A quick
      // cancellation during a selection change is normal and must be ignored.
      if (service==='zv' && request.error==='net::ERR_ABORTED' &&
          transfer.track===player.requestedTrack && Date.now()-transfer.at>=9500) failed=true;
      if (success) {
        // A successful parallel range is progress even while another request
        // is still waiting for its headers. Give the decoder time to start.
        if (service==='ya' && !headersOnly &&
            (transfer.track===player.requestedTrack || transfer.track===player.pausedAlbumTrack))
          player.lastRangeResponse=Date.now();
        bucket.transports.delete(transfer.origin);
        bucket.transports.add(transfer.origin);
        if (bucket.transports.size>4) bucket.transports.delete(bucket.transports.values().next().value);
      }
      if (failed) player.streamTimeout=true;
      // A parallel 206 may belong to a different song. Protect the body
      // and decoder above without treating it as proof of playback.
      else if (success) player.streamTimeout=service==='ya' && player.albumTransfers.hadReset;
    };
    if (service==='ya' || service==='zv') {
      isolated.webRequest.onResponseStarted?.(r=>streamDone(r,false,false,true));
      isolated.webRequest.onCompleted?.(r=>{
        bucket.probeScripts?.delete(r.id);
        streamDone(r);
      });
      // Yandex also measures CDN latency with small, unrelated GETs.
      // Only a byte-range transfer is evidence of this album buffering.
      if (service==='ya') isolated.webRequest.onBeforeSendHeaders?.((r,done)=>{
        const key=Object.keys(r.requestHeaders || {}).find(k=>k.toLowerCase()==='range');
        if (!key) streamDone(r,false,true);
        else if (player?.bucket===bucket && r.webContentsId===player.wc.id) {
          const transfer=player.streamRequests?.get(r.id);
          // A reload keeps the webContents ID. Only a request begun in
          // this document can count as a preload for the next selection.
          if (player.albumStarts?.delete(r.id) || transfer)
            player.albumTransfers?.sent(r,r.requestHeaders[key],transfer,player.albumPick,Date.now());
        }
        done({cancel:false});
      });
    }
    if (service==='zv' || service==='ya') isolated.webRequest.onErrorOccurred?.(request=>{
      bucket.probeScripts?.delete(request.id);
      streamDone(request,/^net::ERR_(?:CONNECTION_(?:TIMED_OUT|RESET|CLOSED|FAILED)|TIMED_OUT|NETWORK_CHANGED|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED)$/.test(request.error));
      if (service!=='zv' || request.resourceType!=='script' || request.error==='net::ERR_ABORTED' ||
          !request.url.startsWith('https://cdn-new.zvuk.com/')) return;
      const timeout=/^net::ERR_(?:CONNECTION_TIMED_OUT|TIMED_OUT)$/.test(request.error);
      if (timeout) bucket.warmedAt=0;
      if (standby?.bucket===bucket && request.webContentsId===standby.wc.id) {
        if (timeout) standby.scriptFailure();
        return;
      }
      if (player?.bucket===bucket && request.webContentsId===player.wc.id) {
        player.cdnError=true;
        if (timeout) player.scriptTimeouts++;
      }
    });
    isolated.webRequest.onBeforeRequest((request,done)=>{
      let target;
      try {target=new URL(request.url);} catch {return done({cancel:true});}
      if (info.youtube) {
        if (request.resourceType==='mainFrame') return done({cancel:request.url!==url || request.method!=='GET'});
        if (request.resourceType==='subFrame') return done({cancel:true});
        if (target.protocol==='blob:' && target.origin===origin) return done({cancel:false});
        if (target.protocol==='data:' && ['image','font'].includes(request.resourceType)) return done({cancel:false});
        // The player handles its own public resources. Never open login pages,
        // credentials-bearing URLs or non-HTTPS destinations.
        return done({cancel:target.protocol!=='https:' || !!target.username || !!target.password || !!target.port ||
          /^(?:accounts|myaccount|signin)\./.test(target.hostname) ||
          !/(^|\.)(?:youtube-nocookie\.com|youtube\.com|ytimg\.com|googlevideo\.com|ggpht\.com|gstatic\.com|google\.com|googleapis\.com|doubleclick\.net|googlesyndication\.com)$/.test(target.hostname)});
      }
      const preparing=standby?.bucket===bucket && request.webContentsId===standby.wc.id;
      if (bucket.probeScripts && bucket.probe?.id===request.webContentsId &&
          request.resourceType==='script' && target.origin==='https://cdn-new.zvuk.com' &&
          bucket.probeScripts.size<256) bucket.probeScripts.add(request.id);
      if ((preparing || bucket.probe && request.webContentsId===bucket.probe.id) &&
          (request.resourceType==='media' || /^cdn(?:-hls-slicer|\d+)\.zvuk\.com$/.test(target.hostname) ||
           /^(?:[a-z0-9-]+\.)+strm\.yandex\.net$/.test(target.hostname) ||
           (request.resourceType==='mainFrame' && !origins.has(target.origin) &&
             !(preparing && service==='zv' && auth.has(target.origin))) ||
           /\.(?:m3u8|aac|ogg|mp3|wav|mp4|flac|m4a|ts|opus|m4s|mpd|webm)$|audio_stream|playback-token|\/stream\/|playback-info|audio-cdn|\/streaming\/|\/get-mp3\/|musicstorage|music-stor|audio\.vk|useraudio/i.test(target.hostname+target.pathname))) {
        // A cancelled audio initialization can leave the catalogue
        // readable but its transport unusable. Keep the session, not that page.
        if (preparing && (service==='ya' || service==='zv') && request.resourceType!=='mainFrame' &&
            !/\.(?:mp4|webm)$/i.test(target.pathname))
          standby.audioInterrupted=true;
        return done({cancel:true});
      }
      if (info.website && request.resourceType!=='mainFrame' && (target.protocol==='data:' ||
          (target.protocol==='blob:' && target.origin===origin))) return done({cancel:false});
      if (service && !['mainFrame','subFrame'].includes(request.resourceType)) {
        if (target.protocol==='blob:' && origins.has(target.origin)) return done({cancel:false});
        if (target.protocol==='data:' && ['image','font','media'].includes(request.resourceType)) return done({cancel:false});
        if (target.protocol==='wss:' && !target.port && !target.username && !target.password &&
            (origins.has('https://'+target.hostname) ||
              (service==='ya' && request.resourceType==='webSocket' &&
               /^(?:[a-z0-9-]+\.)+music\.yandex\.(?:ru|net|com)$/.test(target.hostname)))) return done({cancel:false});
      }
      if (target.protocol!=='https:' || target.port || target.username || target.password) return done({cancel:true});
      const main=request.resourceType==='mainFrame';
      if (info.website) {
        const {previewableUrl,hostIsPublic}=require('./link-preview');
        // Link previews have a small URL budget. Browser checks can carry longer query strings.
        if (target.href.length>32768 || (main && target.origin!==origin) || !previewableUrl(target.origin+'/')) return done({cancel:true});
        hostIsPublic(target).then(ok=>done({cancel:!ok}),()=>done({cancel:true}));
        return;
      }
      // Observe the provider's own transport, never store a signed URL.
      // Pings and preflight requests are not evidence of audio being buffered.
      if (player?.bucket===bucket && player.wc.id===request.webContentsId && !player.viewer &&
          ['xhr','media'].includes(request.resourceType) && (!request.method || request.method==='GET') &&
          (service==='ya' && /^(?:[a-z0-9-]+\.)*strm\.yandex\.(?:net|ru)$/.test(target.hostname) ||
           service==='zv' && /^cdn(?:-hls-slicer|\d+)\.zvuk\.com$/.test(target.hostname))) {
        const track=player.requestedTrack || (service==='zv' && player.lastTrack);
        const requests=player.streamRequests ??= new Map();
        if (service==='ya' && player.albumStarts) {
          const starts=player.albumStarts;
          if (starts.size>=32) starts.delete(starts.values().next().value);
          starts.add(request.id);
        }
        if (track && requests.size<32) {
          requests.set(request.id,{track,at:Date.now(),origin:target.origin+'/'});
        }
      }
      done({cancel:main && !origins.has(target.origin) && !auth.has(target.origin)});
    });
    if (group && !temporary) sessions.set(key,bucket);
    return bucket;
  }
  function pagePreferences(bucket) {
    return {session:bucket.session,nodeIntegration:false,sandbox:true,contextIsolation:true,
      webSecurity:true,webviewTag:false,devTools:false,backgroundThrottling:false};
  }
  function makeView(bucket,music) {
    const webPreferences=pagePreferences(bucket);
    if (music) webPreferences.preload=require('node:path').join(__dirname,'preload-catalogue.js');
    const view=new WebContentsView({webPreferences});
    if (music) view.readCatalogue=bindCatalogueClock(view.webContents,bucket);
    return view;
  }
  // One catalogue ahead, in the same profile. No media, login popups or
  // playback commands until the view is promoted to the active player.
  function prepare(p,raw,temporary=false,retry=false) {
    if (p.external || browser?.active(services.get(musicLinks.parse(raw)?.service))) return false;
    if (!p.catalogueResource || p.viewer || p.profile!==owner || !musicPageUrl(raw)) return false;
    if (!retry && !temporary && standby?.url===raw) {
      standby.expiry.refresh();
      return true;
    }
    const info=musicLinks.parse(raw);
    if (!p.config.personal && !(info.resource || info.publicCopy)) return false;
    const bucket=bucketFor(info,raw,temporary);
    if (!bucket || bucket.login) return false;
    if (!bucket.probeScripts?.size) bucket.stopProbe?.();
    discardStandby();
    const view=makeView(bucket,true),wc=view.webContents;
    const next=standby={url:raw,parent:p.parent,profile:owner,bucket,view,wc,temporary,
      discard:()=>{if (standby===next) discardStandby();}};
    next.lostScripts=0;
    next.scriptFailure=()=>{
      if (standby!==next || ++next.lostScripts!==2 || next.ready || next.playing ||
          wc.isDestroyed() || wc.getURL()!==raw || bucket.login) return;
      // Discard the failed document before its errors can be reset by open().
      // A replacement has a new webContents ID, so late failures are ignored.
      next.discard();
      if (!retry && player===p && !p.parent.isDestroyed()) prepare(p,raw,false,true);
    };
    wc.setAudioMuted(true);
    view.setVisible(false);
    view.setBounds(catalogueBounds(info.resource || info.publicCopy || services.get(info.service)+':'));
    p.parent.contentView.addChildView(view);
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    p.parent.once('closed',next.discard);
    wc.once('render-process-gone',next.discard);
    wc.once('destroyed',next.discard);
    // Animated covers and silent initialization clips also fire this event.
    // The muted page cannot fetch media. Never promote an active transport.
    next.start=()=>{next.playing=true;};
    next.pause=()=>{next.playing=false;};
    wc.on('media-started-playing',next.start);
    wc.on('media-paused',next.pause);
    next.expiry=setTimeout(next.discard,120000);
    next.navigate=(event,d)=>{
      if ((d?.isMainFrame ?? event.isMainFrame) && !(d?.isSameDocument ?? event.isSameDocument)) next.ready=false;
    };
    next.loaded=()=>{
      next.ready=true;
      clearTimeout(next.checkEmpty);
      // Run the same empty VK catalogue fallback during the previous song.
      // Do not play anything, forward the private link or retry access gates.
      if (!bucket.name || !(info.resource || info.publicCopy)?.startsWith('vk:music/playlist/')) return;
      const current=()=>standby===next && player===p && !bucket.login && !next.playing &&
        next.ready && !wc.isDestroyed() && wc.getURL()===raw;
      next.checkEmpty=setTimeout(async()=>{
        if (!current()) return;
        try {
          const code='('+pageClock.toString()+')(null,"vk",('+catalogue.toString()+'),null,('+profileVisible.toString()+'),false)';
          const sample=await (view.readCatalogue ? view.readCatalogue(code,false) :
            wc.executeJavaScriptInIsolatedWorld(997,[{code}]));
          if (current() && emptyVK(sample) && !wc.isLoadingMainFrame()) prepare(p,raw,true);
        } catch { /* Recheck in the foreground on handoff. */ }
      },3000);
    };
    next.failed=(_e,code,_desc,_url,main)=>{if (main && code!==-3) next.discard();};
    wc.on('did-start-navigation',next.navigate);
    wc.on('dom-ready',next.loaded);
    wc.on('did-fail-load',next.failed);
    warmMusic(bucket,services.get(info.service));
    warmTransport(bucket,services.get(info.service));
    wc.loadURL(raw).catch(e=>{if(e.code!=='ERR_ABORTED') next.discard();});
    return true;
  }
  function emptyVK(value) {
    return value?.waiting && !value.denied && !value.auth && !value.challenge &&
      !value.playing && !value.selecting && !value.queue?.length;
  }
  async function openBrowserPlayer({id,url,raw,parent,bucket,info,config,serviceCode}) {
    const p={id,url,originalLink:raw,profile:owner,parent,config,serviceCode,external:true,
      viewer:false,roomAudio:!config.personal && config.roomAudio===true,
      catalogueResource:info.resource || info.publicCopy || serviceCode+':',
      bucket:{...bucket,name:undefined,state:browser.status(serviceCode)},
      wc:{isDestroyed:()=>true,close:()=>browser.cancelPlayer(serviceCode)},
      dispose:()=>{if(player===p)close(id);}};
    player=p;
    parent.once('closed',p.dispose);
    const view=await browser.player(serviceCode,bucket,url,p.dispose);
    if (player!==p || !view || p.profile!==owner || parent.isDestroyed()) {
      view?.webContents.close();
      p.dispose();
      return false;
    }
    p.view=view;
    p.wc=view.webContents;
    startLoading(p);
    view.observeAlbum?.(p);
    p.wc.on('dom-ready',()=>{p.loadingSince=0;p.restoring=false;p.failed=false;});
    p.wc.loadURL(url).catch(()=>{p.failed=true;});
    return {roomAudio:p.roomAudio,browserAudio:true};
  }
  async function browserMusicSource(id,requester,offer) {
    const p=player;
    const valid=()=>p && player===p && p.external && p.profile===owner && p.id===id &&
      p.parent.webContents===requester && !requester.isDestroyed() && !p.wc.isDestroyed() &&
      !p.signingIn && !p.challenge && !p.failed && p.playing && !p.viewer &&
      p.bucket.origins.has(new URL(p.wc.getURL()).origin);
    if (!valid() || typeof offer!=='string' || offer.length>65536 || !offer.startsWith('v=0\r\n') ||
        (offer.match(/^m=/gm)||[]).length!==1 || !/^m=audio /m.test(offer) || !/^a=recvonly\r?$/m.test(offer)) return null;
    const code='('+require('./browser-audio').send.toString()+')('+JSON.stringify(offer)+')';
    const answer=await p.view.readCatalogue(code,false).catch(()=>null);
    return valid() && typeof answer==='string' && answer.startsWith('v=0\r\n') && answer.length<=65536 ? answer : null;
  }
  async function open(raw,parent,config,temporary=false) {
    const info=youtubeVideo(raw,config) || musicLinks.parse(raw) || musicLinks.publicPage(raw);
    const id=config?.id;
    const sync=config && !config.personal;
    if (!info || !parent || parent.isDestroyed() || typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id)) return false;
    if (sync && (typeof config.viewer!=='boolean' || !config.resource ||
        config.resource!==(info.resource || (!config.viewer && info.publicCopy)) ||
        !(info.youtube || /^(?:ya|zv|vk|vkv|web):/.test(config.resource)))) return false;
    if (info.website && /(^|\.)youtube-nocookie\.com$/.test(new URL(raw).hostname)) return false;
    const spotify=info.resource?.startsWith('sp:') && raw===info.url;
    const url=info.vkVideo && sync && config.roomVideo && !config.viewer ? info.embed+'&autoplay=1' :
      spotify || info.vkVideo || info.youtube ? info.embed : info.website && info.url===raw ? (info.playerUrl || info.url) : musicPageUrl(raw);
    if (!url) return false;
    const roomVideo=!!(sync && config.viewer===false && owner && (info.website || info.vkVideo || info.youtube) &&
      config.roomVideo===true && !config.roomAudio && !temporary);
    if (config?.roomVideo===true && !roomVideo) return false;
    const next=standby;
    const reuse=next && !temporary && !config.viewer && next.url===url && next.profile===owner &&
      next.parent===parent && !next.playing && !next.audioInterrupted && !next.wc.isDestroyed() &&
      (!next.wc.getURL() || next.wc.getURL()===url);
    if (reuse) {
      clearTimeout(next.expiry);
      clearTimeout(next.checkEmpty);
      temporary=!!next.temporary;
      parent.removeListener('closed',next.discard);
      for (const event of ['render-process-gone','destroyed']) next.wc.removeListener(event,next.discard);
      next.wc.removeListener('media-started-playing',next.start);
      next.wc.removeListener('media-paused',next.pause);
      next.wc.removeListener('did-start-navigation',next.navigate);
      next.wc.removeListener('dom-ready',next.loaded);
      next.wc.removeListener('did-fail-load',next.failed);
      standby=null;
    }
    close();
    const guestVideo=!!(info.vkVideo && (config.viewer || browser?.active('vk')));
    const bucket=reuse ? next.bucket : bucketFor(info,url,temporary || !!info.youtube || guestVideo);
    if (!bucket) return false;
    if (!bucket.probeScripts?.size) bucket.stopProbe?.();
    const serviceCode=services.get(info.service);
    if (!temporary && !config.viewer && (config.personal || config.roomAudio) && browser?.active(serviceCode)) {
      return openBrowserPlayer({id,url,raw,parent,bucket,info,config,serviceCode});
    }
    const webPreferences=pagePreferences(bucket);
    const view=reuse ? next.view : makeView(bucket,info.service);
    const wc=view.webContents;
    const catalogueResource=info.service ? info.resource || info.publicCopy ||
      ({'VK Музыка':'vk:','Яндекс Музыка':'ya:','Звук':'zv:'})[info.service] : null;
    // Keep a desktop layout for public catalogue rows even when the sign-in surface is closed.
    if (catalogueResource) {
      view.setBounds(catalogueBounds(catalogueResource));
      // Events wake the clock, but cannot select a track or grant access.
      // The next isolated sample still checks the audio and the row ID.
      const wake=()=>{
        if (p!==player || p.viewer || p.wake || parent.isDestroyed()) return;
        p.wake=setTimeout(()=>{
          p.wake=null;
          if (player===p && !parent.isDestroyed() && !wc.isDestroyed() &&
              !parent.webContents.isDestroyed?.()) parent.webContents.send?.('music-page:wake',id);
        },16);
      };
      wc.on('media-started-playing',()=>{p.nativePlaying=true;wake();});
      wc.on('media-paused',()=>{p.nativePlaying=false;wake();});
      wc.on('dom-ready',wake);
    }
    if (catalogueResource) wc.setAudioMuted(true);
    const p=player={id,url,catalogueResource,originalLink:raw,profile:owner,parent,view,wc,bucket,config,viewer:!!config.viewer,ephemeral:temporary || !!info.website,website:!!info.website && !temporary,dispose:()=>{if(player===p)close(id);}};
    p.roomAudio=!!(sync && !p.viewer && catalogueResource && config.roomAudio===true);
    p.roomVideo=roomVideo;
    if (guestVideo) p.ephemeral=true;
    if (info.vkVideo) p.vkVideo=info.url;
    if (!p.viewer && !catalogueResource && (roomVideo || info.vkVideo || info.website) &&
        Number.isFinite(config.videoLevel) && config.videoLevel>=0 && config.videoLevel<=1) {
      p.videoLevel=config.videoLevel;
      p.levelRevision=0;
      wc.setAudioMuted(true);
    }
    if (info.youtube) {
      p.ephemeral=true;
      const block=event=>event.preventDefault();
      wc.on('login',(event,_details,_auth,cancel)=>{event.preventDefault();cancel();});
      wc.on('will-redirect',block);
      wc.on('will-frame-navigate',block);
      wc.on('did-navigate-in-page',(_event,current,main)=>{
        if (main && current!==url) p.dispose();
      });
    }
    parent.once('closed',p.dispose);
    if (catalogueResource && !p.viewer) {
      // Only a playing host may recover from an interruption at the instant
      // the window disappears. A later manual pause always wins.
      p.background=()=>{
        if (p.playing && p.lastTrack && !p.userCommand)
          p.interruption={track:p.lastTrack,position:p.lastPosition,until:Date.now()+3200};
      };
      for (const event of ['minimize','hide']) parent.on(event,p.background);
    }
    view.setVisible(false);
    view.setBorderRadius?.(12);
    if (!reuse) parent.contentView.addChildView(view);
    p.wasFull=!!parent.isFullScreen?.();
    p.resize=()=>{if (p.full && p===player) place(id,p.rect);};
    parent.on('resize',p.resize);
    wc.on('enter-html-full-screen',()=>{
      if (p!==player || !view.getVisible()) return;
      p.full=true;
      view.setBorderRadius?.(0);
      if (!parent.isFullScreen()) parent.setFullScreen(true);
      p.resize();
    });
    wc.on('leave-html-full-screen',()=>{
      if (p!==player || !p.full) return;
      p.full=false;
      view.setBorderRadius?.(12);
      if (!p.wasFull && parent.isFullScreen()) parent.setFullScreen(false);
      place(id,p.rect);
    });
    wc.on('before-input-event',(event,input)=>{
      if (p.full && input.type==='keyDown' && input.key==='Escape') {
        event.preventDefault();
        wc.executeJavaScriptInIsolatedWorld(997,[{code:'document.fullscreenElement && document.exitFullscreen()'}]).catch(()=>{});
      }
    });
    wc.on('did-start-navigation',(_event,details)=>{
      if (p.videoLevel!=null && (details?.isMainFrame ?? _event.isMainFrame) &&
          !(details?.isSameDocument ?? _event.isSameDocument)) {
        p.levelRevision++;
        p.levelReady=false;
        wc.setAudioMuted(true);
      }
      if (p.roomVideo && (p.presentation || p.prompt || (details?.isMainFrame ?? _event.isMainFrame))) revokeVideo(p);
      if (p.website && (details?.isMainFrame ?? _event.isMainFrame) && !(details?.isSameDocument ?? _event.isSameDocument))
        p.cancelRead?.();
      if (p.catalogueResource && (details?.isMainFrame ?? _event.isMainFrame) && !(details?.isSameDocument ?? _event.isSameDocument))
        startLoading(p);
      if (p.viewer && p.catalogueResource && details?.isMainFrame!==false) wc.setAudioMuted(true);
    });
    wc.on('did-navigate',(_event,destination,status)=>{
      if (p!==player) return;
      // Mover embeds use both forms. Only accept this exact public ID after
      // the main-frame commit. Keep the room resource and host unchanged.
      if (p.roomVideo && info.playerUrl?.startsWith('https://mover.uz/video/embed/')) {
        const committed=wc.getURL();
        if (committed===url || committed===url.replace(/\/$/,'')) p.url=committed;
      }
      if (p.website) {
        p.checkDocument=(p.checkDocument || 0)+1;
        p.challengeLoading=p.challengeRepeated=p.promptSeen=false;
        p.checkReloadAt=null;
        // Only a new main document at the exact public URL counts. An
        // anti-bot widget's own HTTP 200 response is not a navigation.
        const original=destination===p.url && wc.getURL()===p.url;
        // Verification can visit intermediate same-site documents. Keep
        // the original denial separate from this document's HTTP status.
        // A widget response or history change cannot complete the chain.
        p.checkRedirect=p.challenge && !original;
        p.siteReturn=!!(original && status===200 && p.checkFromDenied && p.challenge);
        if (original) p.checkFromDenied=false;
        p.siteDenied=original && status===403;
        // A widget can submit several successful XHRs while the top-level
        // document is still an error page. Only a new successful commit
        // clears that error, even if a same-site redirect changed the URL.
        if (status>=400) p.siteBlocked=true;
        else if (status>=200 && status<300) p.siteBlocked=false;
      }
      if (!bucket.name && !catalogueResource) return;
      const current=new URL(wc.getURL());
      if (bucket.auth.has(current.origin)) p.signingIn=true;
      else if (p.catalogueResource?.startsWith('zv:') && current.href===p.url) p.signingIn=false;
    });
    wc.on('did-fail-load',(_e,code,_desc,_url,main)=>{
      if (main && code!==-3) {
        if (p.website) p.checkReloadAt=null;
        p.failed=true;
        if (catalogueResource) {
          // Only transient failures of the initial public page. Never retry
          // an auth redirect, a certificate error or a media request.
          p.loadInterrupted=_url===p.url && [-7,-21,-100,-101,-118,-324,-337].includes(code);
          p.restoring=false;
          p.loadingSince=0;
        }
      }
    });
    if (catalogueResource) wc.on('did-finish-load',()=>{
      if (p===player && bucket.origins.has(new URL(wc.getURL()).origin)) {
        p.failed=false;
        p.loadingSince=0;
      }
    });
    wc.on('dom-ready',()=>{
      if (!catalogueResource) p.failed=false;
      else {
        if (p.loadingSince && !wc.getURL().startsWith('chrome-error:')) p.failed=false;
        p.loadingSince=0;p.restoring=false;
      }
    });
    wc.on('will-navigate',(event,target)=>{
      if (info.youtube) return event.preventDefault();
      let origin;
      try {origin=new URL(typeof target==='string'?target:event.url).origin;} catch {}
      if (!bucket.origins.has(origin) && !bucket.auth.has(origin)) event.preventDefault();
    });
    wc.setWindowOpenHandler(({url:next})=>{
      // A provider can request a sign-in popup from the visible surface.
      try {
        const dest=new URL(next);
        if (p===player && view.getVisible() && !dest.username && !dest.password && bucket.auth.has(dest.origin) && !p.popup)
          return {action:'allow',overrideBrowserWindowOptions:{parent,autoHideMenuBar:true,width:540,height:720,webPreferences}};
      } catch {}
      return {action:'deny'};
    });
    wc.on('did-create-window',popup=>{
      if (info.youtube || p!==player || p.popup) return popup.destroy();
      revokeVideo(p);
      p.popup=popup;
      popup.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      popup.webContents.on('did-finish-load',()=>{
        if (p!==player || popup.isDestroyed()) return;
        const dest=new URL(popup.webContents.getURL());
        if (bucket.origins.has(dest.origin) && dest.pathname===new URL(p.url).pathname) popup.close();
      });
      popup.once('closed',()=>{
        p.popup=null;
        if (p===player) returnToItem(p);
      });
    });
    wc.once('render-process-gone',p.dispose);
    wc.once('destroyed',p.dispose);
    if (catalogueResource) {
      warmMusic(bucket,services.get(info.service));
      if (!p.viewer) warmTransport(bucket,services.get(info.service));
      // Return the deck immediately. An auth redirect or stalled CDN must not
      // block the renderer's polling loop or make retry inaccessible.
      startLoading(p);
      if (reuse) {
        if (next.ready || (wc.getURL() && !wc.isLoadingMainFrame())) p.loadingSince=0;
        p.scriptTimeouts=next.lostScripts;
        p.cdnError=next.lostScripts>=2;
      } else wc.loadURL(url).catch(err=>{if (err.code!=='ERR_ABORTED') p.failed=true;});
      return p.roomAudio ? {roomAudio:true} : true;
    }
    // A site may lay out a verification widget in its very first script.
    // Mount the real player before navigating, including when a dialog hides it.
    if (p.website && config.waitForViewport===true) {
      p.startVisiblePage=()=>{
        p.startVisiblePage=null;
        p.opening=true;
        wc.loadURL(url).catch(err=>{
          if (err.code!=='ERR_ABORTED' || !wc.getURL()) p.failed=true;
        }).finally(()=>{p.opening=false;});
      };
      return roomVideo ? {roomVideo:true} : true;
    }
    const timer=setTimeout(()=>{if (p===player && !wc.getURL()) close(id);},25000);
    try {
      // A slow analytics frame must not keep the controls locked after DOM ready.
      const ready=new Promise(resolve=>wc.once('dom-ready',resolve));
      await Promise.race([wc.loadURL(url),ready]);
    } catch (error) {
      if (p!==player || error.code!=='ERR_ABORTED' || !wc.getURL()) {close(id);return false;}
    } finally {clearTimeout(timer);}
    return player===p && (roomVideo ? {roomVideo:true} : true);
  }
  function manualAlbumRetry(p,track,now) {
    return !!track && p.requestedTrack===track && p.lastTrack===track && p.lastPosition===0 &&
      !p.playing && !p.nativePlaying && !p.pausedAlbumTrack && !p.probe && !p.userCommand &&
      !p.challenge && !p.signingIn && !p.popup && !p.bucket.login && !p.loadingSince &&
      !p.restoring && !p.failed && !p.wc.isLoadingMainFrame() && p.wc.getURL()===p.url &&
      p.albumTransfers.manualRetry(p,now);
  }
  async function clock(id,command) {
    const p=player;
    if (!p || p.id!==id || p.wc.isDestroyed()) return null;
    if (p.browserTab) return {superseded:true};
    const {wc,bucket}=p;
    try {
      const resource=p.catalogueResource;
      if (p.startVisiblePage || (p.opening && !wc.getURL())) return {waiting:true,loading:true};
      if (p.url.startsWith('https://www.youtube-nocookie.com/embed/') && wc.getURL()!==p.url) {
        revokeVideo(p);
        return {waiting:true,failed:true};
      }
      const follow=resource && p.viewer;
      const manualRetry=command?.action==='reload' && command.manualRetry===true;
      if (manualRetry && (!resource?.startsWith('ya:') || follow ||
          p.retryCandidate!==command.ifIdle || !manualAlbumRetry(p,command.ifIdle,Date.now())))
        return {superseded:true,receivingTrack:command.ifIdle};
      // Recheck at IPC delivery, before a stale click can mute or reload
      // a page that has just started submitting a manual verification.
      const submittingCheck=()=>p.website && !p.failed && p.checkReloadAt>Date.now();
      if (command?.action==='reload' && submittingCheck()) return {superseded:true};
      if (command?.action==='monitorLevel') {
        if (!p.presentation || !Number.isFinite(command.volume) || command.volume<0 || command.volume>1) return null;
        p.levelRevision=(p.levelRevision || 0)+1;
        p.restoreMonitor=true;
        p.videoLevel=command.volume;
        return {changed:true};
      }
      if (command?.action==='pick' && command.ifCurrent!=null &&
          (follow || !resource?.startsWith('ya:') || p.lastTrack!==command.ifCurrent ||
           (command.ifPaused===true ? p.playing || p.nativePlaying || p.lastPosition || p.albumPick?.rollbackTried : !p.playing) ||
           !musicLinks.validTrack(resource,command.ifCurrent) || command.track===command.ifCurrent ||
           p.albumPick?.track!==command.track || p.requestedTrack!==command.track)) return {superseded:true};
      // Re-check at IPC delivery. A new range or a new selection may have
      // arrived between the UI clock sample and an automatic recovery.
      // Check *before* cancelRead: even a rejected recovery must not abort
      // a newer manual pick while its row is still being mounted.
      if (resource?.startsWith('ya:') && !follow) {
        if (command?.action==='resume' && command.silentStart===true) {
          const now=Date.now();
          if (!p.streamTimeout || p.requestedTrack!==command.track || p.playing ||
              now>=p.albumTransfers.deadline || p.albumTransfers.inFlight(p,now))
            return {superseded:true};
        }
        if (command?.action==='pick' && command.retryAfterReload===true) {
          // A manual command consumes the pending restore, even for the
          // same row. Its late automatic click would toggle playback.
          if (!p.albumRetry) return {superseded:true};
          if (p.albumRetry.track===command.track && Date.now()>=p.albumRetry.deadline)
            return {superseded:true,expired:true};
        }
      }
      if (!manualRetry && resource?.startsWith('ya:') && command?.ifIdle &&
          (command.action==='reload' || command.action==='resume' ||
           command.action==='pick' && command.ifCurrent && command.ifPaused===true)) {
        if (p.requestedTrack!==command.ifIdle || p.playing) return {superseded:true};
        const now=Date.now();
        if (command.action!=='pick' && p.albumTransfers.deadline && now>=p.albumTransfers.deadline)
          return {superseded:true,expired:true};
        if (p.albumTransfers.inFlight(p,now)) return {superseded:true,receivingTrack:p.requestedTrack};
      }
      if (command?.action==='prepare') return {prepared:prepare(p,command.url)};
      if (resource && !follow && command?.action && command.action!=='level') {
        if (resource.startsWith('ya:')) p.cancelRead?.();
        p.interruption=null;
        p.userCommand=true;
      }
      if (resource && command?.action==='return') {
        // Closing the service panel is a layout change. Keep the current
        // document, playback position and viewer mute state intact.
        const origin=new URL(wc.getURL()).origin;
        if (bucket.auth.has(origin) && !p.popup) returnToItem(p);
        return {waiting:!!p.restoring};
      }
      if (p.roomAudio || p.external) p.volume=1; // The app monitors the muted source locally.
      else if (resource && Number.isFinite(command?.volume) && command.volume>=0 && command.volume<=1) p.volume=command.volume;
      // A fader change is strictly local. It must not issue a transport command,
      // change the host state or wait for the next catalogue refresh.
      if (resource && command?.action==='level') {
        if (p.roomAudio || p.external) return {changed:true};
        if (p.volume!==command.volume || !Number.isFinite(p.volume)) return null;
        if (p.volume===0) wc.setAudioMuted(true);
        if (!bucket.origins.has(new URL(wc.getURL()).origin)) return {waiting:true};
        const code='('+applyLevel.toString()+')('+JSON.stringify(p.volume)+')';
        if (p.view.readCatalogue) await p.view.readCatalogue(code,false);
        else await wc.executeJavaScriptInIsolatedWorld(997,[{code}]);
        // Only a regular clock sample can unmute a listener with a matching track.
        return {changed:true};
      }
      const muted=command?.muted===true || (!!resource && p.volume===0);
      const levelRevision=p.levelRevision;
      if (p.videoLevel!=null) {
        // Never open the local output on a stale clock, before the isolated
        // player has actually applied the level, or while the room is deafened.
        p.levelDeafened=muted;
        if (muted || !p.levelReady || p.videoLevel===0 || command?.action==='reload') wc.setAudioMuted(true);
      } else if (follow || !resource) {
        if (!follow || muted || p.audible!==command?.track) wc.setAudioMuted(!!follow || muted);
      } else if (muted) wc.setAudioMuted(true);
      if (command?.action==='return') {
        returnToItem(p);
        return {waiting:true};
      }
      if (command?.action==='reload' && (p.ephemeral || resource || p.waiting || p.roomVideo)) {
        revokeVideo(p);
        p.failed=false;
        // A guarded reload creates a new document and transfer observer.
        // Carry only the selection's deadline and reset, never open requests.
        p.albumRetry=!manualRetry && resource?.startsWith('ya:') && command.ifIdle && p.albumTransfers.deadline
          ? {track:command.ifIdle,deadline:p.albumTransfers.deadline,resetAt:p.albumTransfers.resetAt} : null;
        if (resource) returnToItem(p);
        else wc.reload();
        return {waiting:true};
      }
      if (resource && p.loadingSince && !p.failed) {
        const zv=resource.startsWith('zv:');
        const scriptsLost=zv && p.scriptTimeouts>=2 && wc.getURL()===p.url &&
          !p.nativePlaying && !p.playing && !p.signingIn && !p.challenge && !p.popup && !p.userCommand;
        // Chromium reports a connect timeout around 31 s. Let the script
        // errors reach the retry guard before declaring a cold start failed.
        if (Date.now()-p.loadingSince<(scriptsLost?2000:zv?34000:18000)) return {waiting:true,loading:true};
        if (resource.startsWith('ya:') && wc.getURL()===p.url) p.loadInterrupted=true;
        p.failed=true;
        p.restoring=false;
      }
      // A stalled Zvuk script can leave a rendered list without a working player.
      // Retry only once, on the original page and never during login or playback.
      const initialFailure=p.loadInterrupted && !p.remembered && !p.lastTrack && !p.userCommand;
      if (p.failed && (initialFailure || p.cdnError) && !p.retried && !p.signingIn && !p.challenge &&
          !p.nativePlaying && !p.playing && !p.popup && !p.restoring &&
          (wc.getURL()===p.url || (initialFailure && !wc.getURL()))) {
        p.retried=true;
        returnToItem(p);
        return {waiting:true,loading:true};
      }
      if (p.failed) return {waiting:true,failed:true,...(p.cdnError?{cdnError:true}:{})};
      if (p.restoring) return {waiting:true,restoring:true};
      const current=new URL(wc.getURL());
      if (p.popup || !bucket.origins.has(current.origin)) {
        if (bucket.auth.has(current.origin)) p.signingIn=true;
        if (resource) bucket.state='auth';
        if (follow) wc.setAudioMuted(true);
        return {waiting:true,auth:true};
      }
      let target=null;
      if (p.viewer) {
        if (typeof command?.playing!=='boolean' || !Number.isSafeInteger(command.position) ||
            command.position<0 || command.position>86500000) return null;
        if (follow && command.track && !musicLinks.validTrack(resource,command.track)) return null;
        target={playing:command.playing,position:command.position,track:command.track || ''};
      } else if (command?.action==='startInline' && p.website && !p.siteBlocked && !p.presentation &&
          videoAllowed(p,p.parent.webContents)) {
        target={startInline:true};
      } else if (command?.action==='transport' && typeof command.playing==='boolean' &&
          (!resource || musicLinks.validTrack(resource,command.track))) {
        target={desired:command.playing,expected:command.track};
        if (command.playing && Number.isSafeInteger(command.restorePosition) &&
            command.restorePosition>0 && command.restorePosition<=86400000) target.restore=command.restorePosition;
      } else if (resource && command?.action==='toggle' && typeof command.playing==='boolean' && musicLinks.validTrack(resource,command.track))
        target={desired:command.playing,expected:command.track,gesture:true};
      else if (command?.action==='toggle') target={toggle:true};
      else if (resource?.startsWith('ya:') && command?.action==='resume' && musicLinks.validTrack(resource,command.track)) {
        target={resumeId:command.track};
        if (command.silentStart===true) {
          target.silentStart=true;
          target.expiresAt=Date.now()+800;
        }
      }
      else if (resource && ['previous','next'].includes(command?.action)) target={move:command.action};
      else if (resource && command?.action==='pick' && musicLinks.validTrack(resource,command.track)) target={move:'pick',track:command.track,index:Number.isSafeInteger(command.index) && command.index>=0?command.index:null};
      else if ((resource || p.roomVideo) && command?.action==='seek' && Number.isSafeInteger(command.position) &&
          command.position>=0 && command.position<=86400000) target={seek:command.position};
      else if (command?.action) return null;
      const albumPick=resource?.startsWith('ya:') && target?.move==='pick';
      const correcting=albumPick && command.ifCurrent;
      if (!target?.silentStart && !correcting && /^(ya|zv):/.test(resource) && (target?.move || target?.resumeId || target?.desired!=null || target?.seek!=null)) {
        // A pause before the first byte can leave the provider's original
        // request running. The next click may reuse it without a new GET.
        // Keep watching that request, never treating a pause as buffering.
        const pauseAtZero=resource.startsWith('ya:') && target.desired===false &&
          (target.expected===p.pausedAlbumTrack ||
           target.expected===p.requestedTrack && p.albumPick?.track===target.expected && !p.playing);
        const requested=target.track || target.resumeId || (target.desired && target.expected) || null;
        if (p.config.personal && requested && requested===p.pausedAlbumTrack && !target.move) {
          target.heldResume=requested;
          target.index=Number.isSafeInteger(command.index) && command.index>=0 ? command.index : null;
        }
        // A repeated room pause is idempotent. Local Play, guest Play and a
        // row click can all reuse the body that began arriving during hold.
        if (pauseAtZero || requested && requested===p.pausedAlbumTrack) {
          p.albumTransfers.retainActive(p.streamRequests,pauseAtZero?target.expected:requested,Date.now());
        } else {
          p.streamRequests?.clear();
          // A response may finish on either side of Pause. Only the same
          // selection inherits the remaining decoder time, never a new 4 s.
          p.lastRangeResponse=0;
        }
        p.pausedAlbumTrack=pauseAtZero?target.expected:null;
        p.streamTimeout=false;
        p.requestedTrack=requested;
        if (resource.startsWith('ya:')) {
          const retry=albumPick && command.retryAfterReload===true && p.albumRetry?.track===target.track
            ? p.albumRetry : null;
          p.albumRetry=null;
          p.albumTransfers.select(p.requestedTrack,Date.now(),!!command?.ifIdle,retry?.resetAt);
          p.streamTimeout=p.albumTransfers.hadReset;
          if (retry) p.albumTransfers.deadline=Math.min(p.albumTransfers.deadline,retry.deadline);
        }
        if (target.move || target.seek!=null) p.albumClock=null;
      }
      if (resource?.startsWith('zv:') && (target?.move || target?.desired)) {
        p.streamTimeout=false;
        warmMusic(bucket,'zv');
      }
      if (albumPick) {
        target.expiresAt=Date.now()+(correcting?800:4000);
        if (correcting) target.ifCurrent=command.ifCurrent;
        else p.albumPick={track:target.track,at:Date.now()};
        if (correcting && command.ifPaused===true) {
          target.ifPaused=true;
          p.albumPick.rollbackTried=true;
        }
      }
      else if (target?.heldResume) {
        // The resumed request can still be paused before its first byte.
        p.albumPick={track:target.heldResume,at:Date.now(),heldResume:true};
      }
      else if (p.albumPick && target && target.resumeId!==p.albumPick.track) p.albumPick=null;
      // Pause can precede both the first byte and the provider's Pause
      // control. Silence the private tab immediately. A later clock may
      // stop that same song, but must never click the provider's Play.
      const heldAlbum=p.config.personal && p.pausedAlbumTrack;
      if (heldAlbum) {
        wc.setAudioMuted(true);
        target={expected:heldAlbum,desired:false,held:true,repeat:!target};
      }
      const presenting=p.presentation;
      const verifying=p.website && p.challenge;
      const clockCode=()=>'('+pageClock.toString()+')('+JSON.stringify(target)+','+
        (resource ? JSON.stringify(resource.slice(0,2))+',('+catalogue.toString()+')' : 'null,null')+','+JSON.stringify(p.videoLevel??p.volume??null)+','+(resource?'('+profileVisible.toString()+'),'+Boolean(p.nativePlaying):'null,false')+
        (p.roomVideo ? ','+videoBridge.eligibleCode(presenting)+','+JSON.stringify(p.url)+','+
          JSON.stringify(videoBridge.permittedFrames(wc))+','+(p.url.startsWith('https://mover.uz/video/embed/')?
            '('+videoBridge.presentationSafe.toString()+')':'null')+','+!!presenting+','+Boolean(p.restoreMonitor && !presenting)
          : verifying ? ',null,null,null,null,false,false' : '')+
        (p.roomVideo ? ','+!!verifying+','+!!(p.website && !p.siteBlocked && !p.signingIn &&
          !p.challenge && !p.popup && current.href===p.url && p.view.getVisible()) :
          verifying ? ',true' : '')+')';
      const observedKey=p.videoActive;
      let value;
      if (resource) {
        if (p.probe && !command?.action) return {superseded:true};
        p.retryCandidate=null;
        const gesture=!!(target?.move || target?.toggle || target?.gesture || target?.resumeId);
        const opening=!target && !command?.action && !p.signingIn && !p.challenge && !p.popup &&
          !p.playing && !p.nativePlaying && !p.userCommand && !p.lastTrack && !p.remembered && !p.cdnError && !p.failed;
        if ((opening || p.restoreReady) && !p.firstReadAt) p.firstReadAt=Date.now();
        p.cancelRead?.();
        const read=()=>{
          // A delayed preload-port message may reach the document after a
          // newer direct IPC command when the page finishes loading.
          if (target && !follow && resource.startsWith('ya:')) {
            p.transportSerial=(p.transportSerial || 0)+1;
            target.transportSerial=p.transportSerial;
          }
          const code=clockCode();
          return p.view.readCatalogue ? p.view.readCatalogue(code,gesture) :
            wc.executeJavaScriptInIsolatedWorld(997,[{code}],gesture);
        };
        const probe=read();
        p.probe=probe;
        let timer,delay;
        // A command invalidates the outstanding read even when the previous
        // document never settles its JS promise. Never replay a command.
        const cancelled=new Promise(resolve=>{
          p.cancelRead=()=>{
            if (p.probe!==probe) return;
            p.probe=p.cancelRead=null;
            resolve(null);
          };
        });
        try {
          const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),4000);});
          value=await Promise.race([probe,cancelled,timeout]);
          if (p.probe!==probe) return {superseded:true};
          // A Yandex row can be listed before its control is enabled. Only
          // a confirmed pre-click miss is safe to retry, never a lost reply.
          if (albumPick) for (const ms of [40,80,140,220,320]) {
            if (!value?.awaitingControl || value.changed!==false || value.auth || value.challenge) break;
            const ready=await Promise.race([new Promise(resolve=>{delay=setTimeout(()=>resolve(true),ms);}),cancelled,timeout]);
            if (p.probe!==probe || player!==p || wc.isDestroyed()) return {superseded:true};
            if (!ready || Date.now()>=target.expiresAt || p.loadingSince || p.failed || p.popup ||
                p.signingIn || p.challenge || p.restoring || wc.getURL()!==current.href) break;
            value=await Promise.race([read(),cancelled,timeout]);
            if (p.probe!==probe) return {superseded:true};
          }
          if (!value) {
            // Hydration can strand a read in an old renderer. Bound the
            // loading state by the catalogue deadline, never repeat commands.
            if ((opening || (p.restoreReady && !command?.action)) && p===player && !wc.isDestroyed() && !p.failed && !p.cdnError &&
                Date.now()-p.firstReadAt<(resource.startsWith('zv:')?30000:8000)) {
              return {waiting:true,loading:true};
            }
            // A missed IPC reply is not a failed navigation. Leave the next
            // read enabled and never let this probe mutate a newer document.
            if (!command?.action && !p.failed && (p.playing || p.nativePlaying) &&
                (!p.cdnError || (resource.startsWith('zv:') && p.playing && p.lastTrack)))
              return {superseded:true};
            return {waiting:true,failed:true,cdnError:!!p.cdnError};
          }
          p.firstReadAt=0;
        } catch (error) {
          if (p.probe!==probe) return {superseded:true};
          throw error;
        } finally {
          clearTimeout(timer);
          clearTimeout(delay);
          if (p.probe===probe) p.probe=p.cancelRead=null;
        }
      } else if (p.website) {
        // A verification redirect can hold executeJavaScript until the next
        // document loads. Do not lose the active session to the 8 s deck
        // watchdog, or accept a previous document's result after navigation.
        const loading=()=>({waiting:true,loading:true,challenge:!!p.challenge,
          ...(submittingCheck()?{checkSubmitting:true}:{})});
        if (wc.isLoadingMainFrame()) return loading();
        p.cancelRead?.();
        let cancel,timer;
        const cancelled=new Promise(resolve=>{
          cancel=()=>resolve(null);
          timer=setTimeout(cancel,4000);
        });
        p.cancelRead=cancel;
        try {
          const watch=p.siteDenied && current.href===p.url && !p.challengeRepeated && !p.challengeLoading;
          const code=watch ? '('+watchDeniedCheck.toString()+')('+clockCode()+','+p.checkDocument+')' : clockCode();
          value=await Promise.race([wc.executeJavaScriptInIsolatedWorld(997,[{code}],!!target?.startInline),cancelled]);
          if (player!==p) return null;
          if (!value || wc.isLoadingMainFrame() || current.href!==wc.getURL()) return loading();
          // Keep the manual prompt actionable, but never treat a video or
          // fullscreen iframe on a denied page as a verified player.
          if (p.siteBlocked) {
            if (value.challenge) p.promptSeen=true;
            const submitting=value.checkLoading && p.promptSeen;
            if (submitting) {
              p.challengeLoading=true;
              // Never extend this deadline just because the label is stuck.
              p.checkReloadAt??=Date.now()+8000;
            } else p.checkReloadAt=null;
            if (value.challenge && (p.challengeLoading || watch && value.briefLoading)) p.challengeRepeated=true;
            if (!value.challenge) value=submitting ? {waiting:true,checkLoading:true} : {waiting:true};
          } else if (p.challenge && (p.checkRedirect || current.href!==p.url) && !value.challenge) {
            // Intro videos and fullscreen frames on the verification page
            // must not dismiss the dialog or authorize reuse of its session.
            value={waiting:true};
          }
        } finally {
          clearTimeout(timer);
          if (p.cancelRead===cancel) p.cancelRead=null;
        }
      } else value=await wc.executeJavaScriptInIsolatedWorld(997,[{code:clockCode()}]);
      if (player!==p) return null;
      // The service may already have switched by the time the command
      // arrives. Leave the existing selection and its transfers intact.
      if (target?.ifCurrent && !value?.changed && !value?.auth && !value?.challenge)
        return {superseded:true,receivingTrack:p.requestedTrack};
      // The service can update the album label first, then expose the old
      // song's clock (even playing=true) before its new media loads. Filter
      // this before acknowledging a pick or retiring outstanding transfers.
      const observedZero=value?.position===0;
      const pick=p.albumPick;
      if (pick && (value?.challenge || value?.auth || value?.ended===pick.track ||
          albumPick && !value?.changed)) p.albumPick=null;
      if (pick && !target && pick.track===value?.track && !value.waiting &&
          !value.auth && !value.challenge && value.ended!==pick.track && Number.isFinite(value.position)) {
        const elapsed=Date.now()-pick.at;
        // The mini-player can show a frozen whole-second label and Pause
        // even on the first *late* poll. media-started-playing may be a cover
        // animation. Wait for a change in the bar, not a particular poll time.
        // A real media clock or a fractional tick need no extra poll.
        if (value.barClock && value.position>0 && value.position%1000===0)
          pick.firstLabel ??= value.position;
        const earlyLabel=value.position>0 && value.position%1000===0 &&
          value.position>elapsed+400 && !p.nativePlaying;
        if (value.position>elapsed+1100 || earlyLabel) pick.stale=value.position;
        if (value.barClock && pick.firstLabel===value.position ||
            pick.stale && (!value.position || Math.abs(value.position-pick.stale)<Math.min(1000,pick.stale/2))) {
          const duration=value.queue?.find(row=>row.id===pick.track)?.duration;
          value={...value,playing:false,position:0,duration:duration || 0,seekable:false};
        } else if (value.playing && value.position>0) p.albumPick=null;
      }
      // The service can flip its button to Pause even before the first
      // request. Acknowledge a pick only once the clock actually advances.
      if (resource?.startsWith('ya:') && p.requestedTrack && p.requestedTrack===value?.track &&
          value.playing && value.position===0 &&
          (p.albumPick?.track===value.track || p.streamRequests.size || p.streamTimeout || p.lastRangeResponse))
        value={...value,playing:false};
      // The old bar may still be playing after a reselect. Do not publish
      // its clock or let it consume a second pause for the requested song.
      const outgoing=pick?.heldResume && value?.track!==pick.track;
      if (outgoing) wc.setAudioMuted(true);
      const silentTrack=heldAlbum || outgoing && pick.track;
      if (silentTrack && value && !value.waiting && !value.auth && !value.challenge) {
        value={...value,track:silentTrack,playing:false,position:0,seekable:false,buffering:false,ended:undefined};
      }
      if (resource && !silentTrack && !p.roomAudio && !follow && !muted && p.volume!==0 && value && !value.auth && !value.challenge) wc.setAudioMuted(false);
      if (resource && typeof value?.playing==='boolean') {
        p.playing=value.playing;
        if (value.playing) {
          // A successful Zvuk playback clock supersedes errors from optional
          // page chunks. Keep transport timeouts independent of script errors.
          if (resource.startsWith('zv:') && !target && value.position>0 && musicLinks.validTrack(resource,value.track)) {
            p.cdnError=false;
            p.scriptTimeouts=0;
          }
          if (!p.viewer && !p.external) warmTransport(bucket,resource.slice(0,2));
          if (!p.requestedTrack || p.requestedTrack===value.track) p.streamTimeout=false;
          if (p.requestedTrack===value.track) {
            p.requestedTrack=null;
            p.albumTransfers.select(null,Date.now());
            p.streamRequests?.clear();
          }
        }
        if(!target) p.userCommand=false;
      }
      if (resource && (value?.auth || value?.challenge)) p.playing=false;
      if (p.external) {
        const state=value?.auth?'auth':value?.connection;
        if (['guest','connected','auth'].includes(state)) {
          p.bucket.state=state;
          browser.mark(p.serviceCode,state);
        }
      } else if (resource && value?.connection) {
        if (resource.startsWith('zv:') && bucket.name && value.connection==='connected' && bucket.state!=='connected')
          zvukHint(bucket.session,true);
        if (resource.startsWith('ya:') && value.connection==='connected' && bucket.state!=='connected') {
          // Don't read cookies on every playback tick. A manual sign-in
          // uses its own check and can still complete on the current page.
          if (!p.profileChecked && !bucket.login && !p.viewer) {
            p.profileChecked=true;
            const state=bucket.state;
            void savedLogin(bucket.session,'ya',current.href).then(saved=>{
              if (p===player && !wc.isDestroyed() && wc.getURL()===current.href && !bucket.login && bucket.state===state &&
                  !p.signingIn && !p.challenge && saved) bucket.state='connected';
            }).catch(()=>{});
          }
        } else {
          if(value.connection!=='connected')p.profileChecked=false;
          bucket.state=value.connection;
        }
      }
      else if (resource && bucket.state==='auth' && !value?.auth) bucket.state=undefined;
      if (target?.move) return {changed:value?.changed===true,auth:!!value?.auth,challenge:!!value?.challenge};
      p.waiting=!!value?.waiting;
      if (value?.challenge) {
        p.challenge=true;
        if (p.website) {
          if (p.siteDenied) p.checkFromDenied=true;
          p.lastChallenge=Date.now();
          // A new challenge, including one served with HTTP 200, invalidates
          // the previous grant. Keep this window's storage through redirects
          // but never carry an unfinished check into another window.
          if (p.bucket===verifiedSite) forgetSite();
        }
      }
      if (value?.auth) p.signingIn=true;
      // A server-rendered queue can appear even if the player scripts timed
      // out. Do not let the list consume its first autoplay on an inert page.
      if (resource?.startsWith('zv:') && p.scriptTimeouts>=2 && current.href===p.url &&
          !target && !p.viewer && !p.popup && !p.challenge && !p.signingIn && !p.nativePlaying &&
          !p.playing && !p.lastTrack && !p.requestedTrack && !p.remembered && !p.userCommand &&
          !value?.track && !value?.position && !value?.buffering && !value?.selecting &&
          !value?.denied && !p.streamRequests?.size &&
          (!value?.queue?.length || (value.waiting && !value.hasPlayer))) {
        if (p.retried) return {waiting:true,failed:true,cdnError:true};
        p.retried=true;
        returnToItem(p);
        return {waiting:true,loading:true};
      }
      if (p.signingIn && !value?.auth && !value?.challenge && current.pathname!==new URL(p.url).pathname &&
          !wc.isLoadingMainFrame() && !/^\/(?:auth|login|oauth|passport|signin|challenge)(?:\/|$)/i.test(current.pathname)) {
        returnToItem(p);
        return {waiting:true,restoring:true};
      }
      // A signed-in VK layout can return an empty shell for a shared playlist.
      // Try the same link once in memory without touching the saved session.
      // Never retry access denials, sign-in or challenge pages as a guest.
      if (resource?.startsWith('vk:music/playlist/') && bucket.name && !bucket.login &&
          !p.viewer && !target && !p.lastTrack && !p.remembered && emptyVK(value) &&
          !p.challenge && !p.signingIn && !p.popup && !p.playing && !p.nativePlaying &&
          current.href===p.url) {
        p.vkEmptySince ??= Date.now();
        // Start measuring at the first readable empty DOM. A slow image must
        // not start a second timer, nor may the deck announce an empty list
        // while the page is still hydrating.
        if (Date.now()-p.vkEmptySince>=3000 && (!wc.isLoadingMainFrame() || Date.now()-p.vkEmptySince>=10000)) {
          const opened=await open(p.url,p.parent,p.config,true);
          return opened ? {waiting:true,loading:true} : null;
        }
        return {waiting:true,loading:true};
      } else p.vkEmptySince=null;
      // Some artist tabs render an empty shell while the public artist page
      // still has playable rows. Try that page once, without changing room IDs.
      if (/^ya:artist\/\d+\/tracks$/.test(resource) && p.url.endsWith('/tracks') &&
          current.href===p.url && !p.signingIn && !p.challenge && !p.nativePlaying &&
          !value?.playing && !value?.queue?.length && !value?.selecting && !wc.isLoadingMainFrame()) {
        p.emptySince ??= Date.now();
        if (Date.now()-p.emptySince>=4000) {
          p.url=p.url.slice(0,-'/tracks'.length);
          returnToItem(p);
          return {waiting:true,restoring:true};
        }
      } else p.emptySince=null;
      const restoredQueue=p.restoreReady && !p.signingIn && !p.challenge && current.href===p.url && value?.queue?.length;
      const ready=!value?.challenge && !value?.auth && (restoredQueue || !wc.isLoadingMainFrame()) &&
        (value?.queue?.length || typeof value?.playing==='boolean' || (p.challenge && !resource && value?.hasPlayer));
      const returned=!!(ready && (p.challenge || p.signingIn || p.restoreReady));
      // The next episode can be selected before the site creates its player.
      // Keep that same in-memory partition after a 403 -> 200 and a clean
      // page sample. This does not mark the player ready or allow capture.
      if (p.website && p.challenge) {
        const keepSite=p.siteReturn && current.href===p.url && value?.cleanDocument;
        p.siteReturn=false;
        if ((returned || keepSite) && owner && p.profile===owner &&
            p.bucket.origins.size===1 && p.bucket.origins.has(current.origin) && !p.bucket.name) {
          forgetSite();
          verifiedSite=p.bucket;
        }
      }
      if (returned) {
        p.challenge=p.signingIn=p.restoreReady=false;
        if (p.website) p.checkFromDenied=p.checkRedirect=false;
      }
      if (follow) {
        p.audible=value?.track && value.track===target.track && !value.waiting ? target.track : '';
        wc.setAudioMuted(muted || !p.audible || !target.playing);
      }
      // Expose text labels only. The player supplies its own mascot.
      const label=s=>typeof s==='string' && !/https?:|@|[\\/?=]|[\w-]{28,}|[\u202a-\u202e\u2066-\u2069]/i.test(s)
        ? s.replace(/\s+/g,' ').trim().slice(0,96) : '';
      const now=Date.now();
      const album=resource?.startsWith('ya:') && !follow && p.requestedTrack && !value?.auth && !value?.challenge;
      const inFlight=album && p.albumTransfers.inFlight(p,now);
      const expired=album && p.albumTransfers.deadline && now>=p.albumTransfers.deadline && !value?.playing;
      // Speculative loads for the next song must not hide a stalled request.
      const delayed=inFlight && !value?.playing && !value?.position &&
        [...p.streamRequests.values()].some(r=>r.track===p.requestedTrack && p.albumTransfers.phaseAge(r,now)>=4000);
      if (delayed && !p.external) warmTransport(bucket,'ya');
      let awaiting=false,late=false;
      if (album && value?.track===p.requestedTrack && !value.playing) {
        awaiting=!!inFlight;
        late=!awaiting && !value.selecting && !value.waiting && value.position===0 &&
          !!(p.lastRangeResponse || p.streamRequests.size);
      }
      if (p.streamRequests?.size) for (const [key,transfer] of p.streamRequests) {
        // The album can still have a live request after 22 s. Let the
        // bounded UI wait expire before retiring orphaned network events.
        if (now-transfer.at>(resource?.startsWith('ya:')?60000:22000)) p.streamRequests.delete(key);
        else if (!album && transfer.track===value?.track && !value.playing && !value.auth && !value.challenge &&
            (p.requestedTrack===value.track || value.buffering)) {
          // Zvuk removes requests on receipt of headers.
          if (p.requestedTrack===value.track && value.position===0 && value.playing===false &&
              !value.selecting && !value.waiting && now-Math.max(transfer.at,p.lastRangeResponse)>=4000) late=true;
          else awaiting=true;
        }
      }
      if (late && !awaiting && !p.streamTimeout) {
        p.streamTimeout=true;
        bucket.transportAt=0;
        if (!p.external) warmTransport(bucket,resource.slice(0,2));
      }
      const details=resource ? {returned,
        ...(expired ? {expiredTrack:p.requestedTrack}:{}),
        ...(inFlight ? {receivingTrack:p.requestedTrack}:{}),
        ...(delayed ? {streamDelayed:true}:{}),
        ...(value?.canResume && p.streamTimeout && !awaiting && p.requestedTrack===value.track ? {canResume:true}:{}),
        // A late album request is still open. Keep the buffering display
        // until recovery, but distinguish it from a healthy parallel load.
        ...(value?.buffering || awaiting || late && resource.startsWith('ya:') ? {buffering:true}:{}),
        ...(p.streamTimeout?{streamTimeout:true}:{}),...(awaiting || late?{receiving:awaiting}:{}),
        ...(musicLinks.validTrack(resource,value?.ended)?{ended:value.ended}:{}),denied:!!value?.denied,cdnError:!!p.cdnError,auth:!!value?.auth,guest:bucket.state==='guest',
        linked:!!(bucket.name || p.external) && bucket.state==='connected' && !value?.auth && !value?.challenge,
        queue:Array.isArray(value?.queue)?value.queue.filter(r=>musicLinks.validTrack(resource,r?.id))
          .map(r=>({id:r.id,...(r.current?{current:true}:{}),...(Number.isSafeInteger(r.duration) && r.duration>0 && r.duration<=86400000?{duration:r.duration}:{}),title:label(r.title),artist:label(r.artist),album:label(r.album)})):[],
        ...(value?.seekable===false?{seekable:false}:{}),
        duration:Number.isSafeInteger(value?.duration) && value.duration>0 && value.duration<=86400000?value.duration:0
      } : {returned,...(p.website && p.challengeRepeated ? {challengeRepeated:true} : {})};
      if (p.roomVideo && presenting!==p.presentation) return {superseded:true};
      if (p.videoLevel!=null) {
        // The monitor owns local volume during a presentation. A late page
        // sample is still required for safety checks, but cannot move the fader.
        if (!presenting && levelRevision!==p.levelRevision) return {waiting:true,loading:true};
        const applied=Number.isFinite(value?.videoLevel) && value.videoLevel>=0 && value.videoLevel<=1;
        if (applied && !presenting) {
          p.restoreMonitor=false;
          if (p.videoLevel!==value.videoLevel) details.videoLevel=p.videoLevel=value.videoLevel;
        }
        // A personal cross-origin player owns its own slider. A click inside
        // that player is required before using its audio. Never relay it.
        p.levelReady=applied || (!!p.config.personal && !p.roomVideo && value?.nativeFrame===true);
        wc.setAudioMuted(!!p.browserTab || !!presenting || !p.levelReady || p.levelDeafened || p.videoLevel===0);
      }
      if (p.roomVideo) {
        if (value?.startPoster===true) details.startPoster=true;
        if (value?.inlinePoster && !p.siteBlocked && videoAllowed(p,p.parent.webContents)) {
          details.inlinePoster=true;
          if (value.canStartInline) details.canStartInline=true;
        }
        if (value?.externalPlayer && !p.siteBlocked && videoAllowed(p,p.parent.webContents)) details.externalPlayer=true;
        details.videoReady=!!(value?.videoReady && !value.waiting && videoAllowed(p,p.parent.webContents));
        if (details.videoReady && value.playing && value.presentationSafe && !presenting && presentationFrames(wc))
          details.canPresent=true;
        if (!details.videoReady || (presenting && (!value?.presentationSafe || !presentationFrames(wc))) ||
            (!presenting && observedKey && observedKey===p.videoKey && value.videoActive!==observedKey)) revokeVideo(p);
        if (details.videoReady) p.videoReadyUntil=Date.now()+2500;
        if (Number.isSafeInteger(value?.duration) && value.duration>0 && value.duration<=86400000)
          details.duration=value.duration;
      }
      if (details.queue?.length && !p.viewer && !p.remembered && owner && p.profile===owner &&
          !details.denied && !details.auth && !value?.challenge) {
        p.remembered=true;
        if(collection(p.originalLink))void remember(p.originalLink);
      }
      // Zvuk can restore an unrelated paused mini-player while mounting a
      // fresh catalogue. Do not block playlist startup or publish that row.
      // A real selection can still be in flight, so only filter this sample.
      if (resource?.startsWith('zv:') && !follow && !target && value?.track && !value.playing &&
          details.queue.length && !details.queue.some(row=>row.id===value.track)) {
        value={...value,track:'',position:0};
        details.duration=0;
        details.seekable=false;
        delete details.buffering;
        delete details.receiving;
        delete details.streamTimeout;
      }
      if (value?.waiting) {
        // A widget can briefly disappear while the next challenge renders.
        // Keep the manual prompt stable, but don't label a missing player
        // as a challenge indefinitely or extend the session on this basis.
        const redraw=p.website && p.challenge && !value.auth && Date.now()-p.lastChallenge<1500;
        // An explicit loading label after a check on this same denied document
        // keeps the controls visible without renewing the last prompt time.
        const unresolved=p.website && ((p.siteBlocked && p.promptSeen) ||
          (p.challenge && !value.auth && (p.checkRedirect || current.href!==p.url)));
        const checking=unresolved && value.checkLoading;
        // A widget can disappear without a successful main-frame navigation.
        // Keep manual options available without claiming the prompt is visible.
        const pending=unresolved && !checking && !value.challenge && !redraw;
        return {...details,waiting:true,challenge:!!(value.challenge || redraw || checking),
          ...(pending?{checkPending:true}:{}),
          ...(submittingCheck()?{checkSubmitting:true}:{}),
          ...(checking?{checkLoading:true}:{}),selecting:!!value.selecting,unmatched:!!value.unmatched};
      }
      if (!value || typeof value.playing!=='boolean' || !Number.isSafeInteger(value.position) ||
          value.position<0 || value.position>86400000) return {waiting:true};
      let track=resource && musicLinks.validTrack(resource,value.track) ? value.track : '';
      // The service restores its previous mini player while opening an album.
      // Never publish that paused row as part of this album.
      if (resource?.startsWith('ya:album/') && !follow && track && !target && !value.playing &&
          details.queue.length && !details.queue.some(row=>row.id===track)) {
        track='';
        value.position=0;
        details.duration=0;
        details.seekable=false;
      }
      if (resource?.startsWith('ya:') && !follow && track && !target) {
        // The album can expose a paused primer instead of its actual audio
        // between pause and resume. Preserve only this row's confirmed clock.
        const row=details.queue.find(r=>r.id===track && r.current) || details.queue.find(r=>r.id===track);
        if (!value.playing && row?.duration && (!value.position || details.buffering)) details.duration=row.duration;
        const saved=p.albumClock;
        if (saved && (saved.track!==track || value.ended)) p.albumClock=null;
        // The paused service bar rounds to seconds. The media clock can
        // resume just below that mark. Keep the published position steady
        // until it catches up, without seeking or changing playback.
        // Explicit seeks and picks already clear albumClock above.
        const hold=saved?.paused && saved.track===track && !value.ended &&
          value.position>0 && value.position<saved.position && saved.position-value.position<1000 &&
          (!details.duration || saved.position<details.duration);
        if (hold) value.position=saved.position;
        if (value.playing && value.position>0 && !value.ended) {
          p.albumClock={track,position:value.position,duration:details.duration,paused:!!hold};
        } else if (saved?.track===track && !value.playing && !value.ended && value.seekable===false && !value.position &&
            !value.buffering && !value.auth && !value.challenge && !p.requestedTrack) {
          value.position=saved.position;
          details.duration=row?.duration || saved.duration;
        }
        if (saved?.track===track && !value.playing && value.position>0 && !value.ended && !value.buffering && !value.selecting &&
            !value.auth && !value.challenge && !p.requestedTrack) {
          p.albumClock={track,position:value.position,duration:details.duration,paused:true};
        }
      }
      if (resource && !follow && !target) {
        const lost=p.interruption;
        if (lost && (Date.now()>lost.until || lost.track!==track || !value.playing)) {
          p.interruption=null;
          if (!p.userCommand && !value.playing && lost.track===track && Date.now()<=lost.until &&
              !value.ended && (!details.duration || lost.position<details.duration-1500) &&
              (value.position<500 || Math.abs(value.position-lost.position)<1500)) {
            const recovery={action:'transport',track,playing:true,muted};
            if (value.position<500 && lost.position>1500) recovery.restorePosition=lost.position;
            return clock(id,recovery);
          }
        }
        p.lastTrack=track;
        p.lastPosition=value.position;
        if (delayed && observedZero && !value.selecting && !value.denied && !value.ended && !value.blocked &&
            !value.buffering && manualAlbumRetry(p,track,now)) {
          p.retryCandidate=track;
          details.manualRetry=true;
        }
      }
      return {...details,playing:value.playing,position:value.position,blocked:value.blocked===true,
        ...(value.selecting?{selecting:true}:{}),
        ...(!resource && p.viewer && typeof value.viewerRequest==='boolean'?{viewerRequest:value.viewerRequest}:{}),
        ...(track?{track}:{})};
    } catch {
      if (p===player && p.viewer && p.catalogueResource && !wc.isDestroyed()) wc.setAudioMuted(true);
      return player===p?{waiting:true}:null;
    }
  }
  function audioSource(id,requester) {
    const p=player;
    if (!p?.roomAudio || p.external || p.id!==id || p.profile!==owner || p.parent.webContents!==requester ||
        p.wc.isDestroyed() || !p.wc.isAudioMuted() || p.signingIn || p.challenge ||
        !p.bucket.origins.has(new URL(p.wc.getURL()).origin)) return null;
    const token=p.wc.getMediaSourceId(requester);
    p.audioUntil=Date.now()+5000;
    return token;
  }
  function videoAllowed(p,requester) {
    return player===p && p.roomVideo && !p.viewer && !p.browserTab && owner && p.profile===owner &&
      !p.parent.isDestroyed() && p.parent.webContents===requester && !requester.isDestroyed() &&
      !p.wc.isDestroyed() && p.view.getVisible() && !p.signingIn && !p.challenge &&
      !p.failed && !p.restoring && !p.popup && p.wc.getURL()===p.url &&
      p.bucket.origins.has(new URL(p.url).origin);
  }
  function revokeBrowser(p,reason) {
    const tab=p.browserTab;
    if (!tab) return;
    p.browserTab=null;
    tab.server?.close();
    if (!tab.requester.isDestroyed()) tab.requester.send('music-page:browser-ended',p.id,tab.key,
      ...(reason==='video-timeout'?[reason]:[]));
  }
  function stopBrowser(id,requester,key,reason) {
    if (player?.id===id && player.browserTab?.key===key && player.browserTab?.requester===requester)
      revokeBrowser(player,reason);
  }
  async function browserPlaying(id,requester,key,playing) {
    const p=player, tab=p?.browserTab;
    const valid=()=>!!tab && player===p && p.browserTab===tab && p.profile===owner && p.id===id &&
      tab.key===key && tab.requester===requester && !requester.isDestroyed() && !p.viewer && p.roomVideo;
    if (!valid() || typeof playing!=='boolean' || !tab.server?.setPlaying || tab.pending) return false;
    tab.pending=true;
    try {return await tab.server.setPlaying(playing)===true && valid();}
    catch {return false;}
    finally {tab.pending=false;}
  }
  async function browserSource(id,requester,key,offer) {
    const p=player;
    // The local page never sees the provider URL, verification state, account or room.
    const vk=!!(p?.vkVideo && browser?.active('vk') && p.config.resource?.startsWith('vkv:'));
    if (!startBrowserTab || !p || p.id!==id || !p.roomVideo || !(vk || p.website) || p.viewer ||
        !owner || p.profile!==owner || p.parent.isDestroyed() || requester!==p.parent.webContents ||
        requester.isDestroyed() || p.wc.isDestroyed() || !p.view.getVisible() || p.full ||
        p.signingIn || p.popup || p.videoKey || p.browserTab || !(vk || p.config.resource?.startsWith('web:')) ||
        typeof key!=='string' || !/^[a-f0-9-]{36}$/.test(key)) return null;
    const tab=p.browserTab={key,requester};
    try {
      p.cancelRead?.();
      p.wc.setAudioMuted(true);
      p.view.setVisible(false);
      const {engine}=browserProfiles();
      const start=()=>p.browserTab===tab && p.profile===owner ?
        startBrowserTab(offer,reason=>stopBrowser(id,requester,key,reason),...(engine==='builtin'?[]:[vk?p.vkVideo:p.originalLink,p.profile,engine])) : null;
      const server=await (vk?browser.reserveVideo(start):start());
      if (!server) throw Error('Profile in use');
      if (p.browserTab!==tab) {server.close();return null;}
      tab.server=server;
      const answer=await server.answer;
      if (answer && player===p && p.browserTab===tab && p.profile===owner && !requester.isDestroyed())
        return answer;
    } catch { /* Do not report the pairing URL in logs or in the renderer. */ }
    if (p.browserTab===tab) revokeBrowser(p);
    return null;
  }
  function revokeVideo(p,notify=true) {
    p.videoReadyUntil=0;
    p.presentUntil=0;
    p.prompt=null;
    if (p.presentation) {
      p.presentation=null;
      clearInterval(p.presentationWatch);
      // Invalidate even a pre-grant clock that resolves after revocation.
      p.levelRevision=(p.levelRevision || 0)+1;
      p.levelReady=false;
    }
    const key=p.videoKey;
    p.videoActive=p.videoKey=null;
    if (notify && key && !p.parent.isDestroyed() && !p.parent.webContents.isDestroyed())
      p.parent.webContents.send?.('music-page:video-ended',p.id,key);
    if (key && !p.wc.isDestroyed())
      p.wc.executeJavaScriptInIsolatedWorld(997,[{code:videoBridge.captureCode(key,null,p.url,[])}]).catch(()=>{});
  }
  function stopVideo(id,requester,key) {
    if (player?.id===id && player.prompt===key && player.parent.webContents===requester) player.prompt=null;
    if (player?.id===id && player?.videoKey===key && player?.parent.webContents===requester)
      revokeVideo(player);
  }
  function presentationFrames(wc) {
    const root=wc.mainFrame;
    return root?.origin==='https://mover.uz' && root.frames.length<=1 &&
      root.frames.every(frame=>!frame.detached && frame.url==='about:blank' &&
        frame.origin===root.origin && frame.processId===root.processId && frame.frames.length===0);
  }
  // Presentation is a separate, explicitly approved tab share. Never issue
  // a tab token from videoSource or from an untrusted provider document.
  async function presentVideo(id,requester,key) {
    const p=player;
    const valid=()=>p && p.id===id && videoAllowed(p,requester) && p.videoReadyUntil>Date.now() &&
      p.parent.isVisible() && presentationFrames(p.wc) &&
      !p.videoKey && /^https:\/\/mover\.uz\/video\/embed\/[\w-]{4,64}\/?$/.test(p.url);
    if (!valid() || p.prompt || typeof confirmPresentation!=='function' ||
        typeof key!=='string' || !/^[a-f0-9-]{36}$/.test(key)) return null;
    const inspect=()=>p.wc.executeJavaScriptInIsolatedWorld(997,[{code:videoBridge.presentationCode(key,p.url)}]);
    p.prompt=key;
    try {
      if (!await inspect() || !valid() || p.prompt!==key ||
          await confirmPresentation(p.parent)!==true || !valid() || p.prompt!==key ||
          !await inspect() || !valid() || p.prompt!==key) return null;
      const token=p.wc.getMediaSourceId(requester);
      if (!token) return null;
      p.wc.setAudioMuted(true);
      p.presentation=p.videoKey=key;
      p.presentUntil=Date.now()+5000;
      p.presentationWatch=setInterval(()=>{
        if (p.presentation===key && (!videoAllowed(p,requester) || Date.now()>p.videoReadyUntil))
          revokeVideo(p);
      },350);
      return token;
    } catch {return null;}
    finally {
      if (p.prompt===key) p.prompt=null;
      if (p.presentation!==key && !p.wc.isDestroyed())
        p.wc.executeJavaScriptInIsolatedWorld(997,[{code:videoBridge.captureCode(key,null,p.url,[])}]).catch(()=>{});
    }
  }
  async function videoSource(id,requester,key,offer) {
    const p=player;
    if (!p || p.id!==id || !videoAllowed(p,requester) || !(p.videoReadyUntil>Date.now()) ||
        typeof key!=='string' || !/^[a-f0-9-]{36}$/.test(key) ||
        typeof offer!=='string' || !offer.startsWith('v=0\r\n') || offer.length>65536 ||
        (offer.match(/^m=/gm)||[]).length!==2 || !/^m=video /m.test(offer) || !/^m=audio /m.test(offer) ||
        (offer.match(/^a=recvonly\r?$/gm)||[]).length!==2) return null;
    if (p.videoKey) revokeVideo(p);
    p.videoKey=key;
    let error='video-source';
    try {
      const code=videoBridge.captureCode(key,offer,p.url,videoBridge.permittedFrames(p.wc));
      const answer=await p.wc.executeJavaScriptInIsolatedWorld(997,[{code}]);
      if (p.videoKey===key && videoAllowed(p,requester) && typeof answer==='string' &&
          answer.startsWith('v=0\r\n') && answer.length<=65536) {
        p.videoActive=key;
        return answer;
      }
      if (p.videoKey===key && videoAllowed(p,requester) &&
          ['video-restricted','video-missing-audio','video-missing-picture','video-tracks',
           'video-clock','video-negotiation'].includes(answer?.error)) error=answer.error;
    } catch { /* No fallback to tab, desktop or microphone. */ }
    // The failed invoke itself ends startup. A second video-ended IPC here
    // could arrive first and mask the reason with a generic disconnection.
    if (p.videoKey===key) revokeVideo(p,false);
    return {error};
  }
  function linked(code) {
    if (browser?.active(code)) return browser.status(code)==='connected';
    return !!owner && typeof code==='string' && sessions.get(partition(code))?.state==='connected';
  }
  return {open,close,reset,shutdown,clearCache,clock,place,account,forget,status,connect,lastPlaylist,library,audioSource,videoSource,presentVideo,stopVideo,browserSource,stopBrowser,browserPlaying,linked,browserProfiles,selectBrowser,browserMusicSource};
}

function serviceLoginState(profile) {
  const visible=n=>n.getClientRects().length && n.offsetHeight!==0 && n.offsetWidth!==0 && getComputedStyle(n).visibility!=='hidden';
  const any=s=>Array.from(document.querySelectorAll(s)).some(visible);
  if (any('iframe[src*="captcha"],[data-testid="captcha"]') ||
      /подтвердите, что вы не робот|пройдите проверку|я не робот/i.test(document.body?.innerText?.slice(0,600))) return 'challenge';
  if (location.hostname.startsWith('music.yandex.')) return profile('session');
  if (any('input[type="password"],[data-testid="left_menu_login_button"],[data-testid="login-button"],[data-test-id="LOGIN_BUTTON"]') ||
      Array.from(document.querySelectorAll('button,a,[role=button]')).some(n=>visible(n) &&
        /^(войти|войти в аккаунт|войти с яндексом|log in|sign in)$/i.test((n.innerText || n.getAttribute('aria-label'))?.trim()))) return 'guest';
  return profile()?'connected':'';
}

function zvukLoginState(profile) {
  const text=document.body?.innerText?.trim() || '';
  const visible=n=>n.getClientRects().length && n.offsetWidth>0;
  // A completed check can leave its iframe in the DOM. Only a visible
  // challenge takes precedence; login still requires the real profile UI.
  if (/пройдите проверку|разверните картинку|не с ботом|я не робот/i.test(text) ||
      Array.from(document.querySelectorAll('iframe[src*="captcha"]')).some(n=>
        visible(n) && n.offsetHeight>0 && getComputedStyle(n).visibility==='visible')) return 'challenge';
  if (Array.from(document.querySelectorAll('button,a,[role=button]')).some(n=>visible(n) && getComputedStyle(n).visibility!=='hidden' && /^войти$/i.test(n.innerText?.trim()))) return 'zvukHome';
  if (profile()) return 'connected';
  // A server-rendered placeholder is not necessarily interactive. Keep this
  // window visible so a late script, sign-in or challenge can still take over.
  if (document.readyState==='complete' &&
      document.querySelectorAll('button[aria-label="Профиль"],button[title="Профиль"]').length &&
      Array.from(document.querySelectorAll('link[rel~="stylesheet"][href^="https://cdn-new.zvuk.com/"]')).some(link=>!link.sheet))
    return 'zvukAssets';
  if (Array.from(document.querySelectorAll('input,button,iframe[src*="sber"],canvas,header a')).some(visible)) return 'signingIn';
  return '';
}

function profileVisible(check) {
  const visible=s=>Array.from(document.querySelectorAll(s)).some(n=>n.getClientRects().length && getComputedStyle(n).visibility!=='hidden');
  // This function is serialized into both isolated worlds. A guest shell
  // can keep its profile button underneath a blocking sign-in dialog.
  if (check==='session') {
    const prompt=/войдите в аккаунт|войти в аккаунт|войти с яндекс/i;
    const shown=n=>n.getClientRects().length && n.offsetHeight!==0 && n.offsetWidth!==0 && getComputedStyle(n).visibility!=='hidden';
    const any=s=>Array.from(document.querySelectorAll(s)).some(shown);
    if (any('input[type="password"],[data-testid="login-form"],[role="dialog"] form[action*="/login"],[role="dialog"] a[href*="passport.yandex."],[aria-modal="true"] a[href*="passport.yandex."]') ||
        Array.from(document.querySelectorAll('[role="dialog"],[aria-modal="true"]')).some(n=>shown(n) && prompt.test(n.innerText))) return 'auth';
    if (prompt.test(document.body?.innerText?.slice(0,800)) || any('[data-testid="login-button"],[data-test-id="LOGIN_BUTTON"],header a[href*="passport.yandex."],button[aria-label="Войти"]') ||
        Array.from(document.querySelectorAll('button,a,[role=button]')).some(n=>shown(n) &&
          /^(войти|log in|sign in)$/i.test((n.innerText || n.getAttribute('aria-label'))?.trim()))) return 'guest';
    return profileVisible()?'connected':'';
  }
  if (visible('input[type="password"],[data-testid="left_menu_login_button"],button[aria-label="Войти"]')) return false;
  if (location.origin==='https://zvuk.com') {
    const nav=':is(nav,[role="navigation"],header)';
    if (Array.from(document.querySelectorAll('button,a,[role=button]')).some(n=>n.getClientRects().length &&
        getComputedStyle(n).visibility!=='hidden' && /^войти$/i.test(n.innerText?.trim()))) return false;
    const button=nav+' :is(button,[role="button"])';
    if (visible(button+':is(:has(img[alt="Аватар пользователя"]),:has([aria-label="Аватар пользователя"]))')) return true;
    // Compact layouts can render the avatar and the button in separate containers.
    // Require the account-only notification link as a second independent signal.
    const notifications=visible('a:is([href="/notifications"],[href="/notifications/"],[href="https://zvuk.com/notifications"]),:is(button,a,[role="button"]):is([aria-label="Уведомления"],[title="Уведомления"])');
    // Compact home screen can put the avatar and bell outside the nav and
    // render the picture as a CSS background rather than an image.
    if (notifications && visible('button[aria-label="Профиль"],button[title="Профиль"],[role="button"][aria-label="Профиль"],[href="/profile"]')) return true;
    if (notifications && (visible('[alt="Аватар пользователя"],[aria-label="Аватар пользователя"],[aria-label="Профиль"],[title="Профиль"]') ||
        Array.from(document.querySelectorAll('button,[role="button"]')).some(n=>n.getClientRects().length &&
          getComputedStyle(n).visibility!=='hidden' && n.innerText?.trim()==='Профиль'))) return true;
  }
  if (location.hostname.startsWith('music.yandex.'))
    return visible('[class*="UserProfile_avatar"],[class*="UserProfile_userAvatar"],[data-test-id="USER_PROFILE_BUTTON"],button[aria-label="Меню пользователя"],button[aria-label="Мой профиль"],[data-test-id="USER_PROFILE"],[data-test-id="USER_AVATAR"],[aria-label="Выйти"]');
  if (['vk.ru','vk.com','www.vk.ru','www.vk.com'].includes(location.hostname) &&
      ((visible('#l_pr a[href]') && visible('#page_header a:has(img),#page_header [aria-label^="Настройки профиля"],#page_header [aria-label="Уведомления"]')) ||
      visible('#top_profile_link,.TopNavBtn__profileLink,.TopNavBtn__profileImg,[data-testid="top_profile_button"],[data-testid="top_profile_avatar"],[data-testid="top_profile_menu"],[data-testid="top_profile_link"]'))) return true;
  return visible('#top_profile_link,[data-testid="top_profile_link"],[data-testid="user-widget-link"],[data-test-id="USER_PROFILE"],[data-testid="profile-button"],header [aria-label="Мой профиль"],[aria-label="Выйти"],[data-testid="user-widget-avatar"],[data-test-id="USER_AVATAR"],[data-testid="HeaderProfileButton"],button[aria-label="Профиль пользователя"]');
}

function applyLevel(level) {
  globalThis.localLevel=level;
  const active=globalThis.activeAudio;
  const media=active && !active.isConnected && !active.ended && !active.error && !active.mediaKeys
    ? active : Array.from(document.querySelectorAll('audio')).find(a=>!a.paused && !a.ended && !a.mediaKeys);
  if(media && media.volume!==level) media.volume=level;
}

// Isolated world, only on the original public page after HTTP 403. The
// submission label may disappear before the next clock. Keep only a bit,
// never a form value or page text. Only a new prompt can consume the bit.
function watchDeniedCheck(sample,epoch) {
  const previous=globalThis.deniedCheck;
  if (previous && (previous.epoch!==epoch || sample?.checkLoading)) {
    previous.observer.disconnect();
    globalThis.deniedCheck=null;
  }
  if (!sample?.challenge || !document.body || typeof MutationObserver!=='function') return sample;
  if (globalThis.deniedCheck) {
    if (globalThis.deniedCheck.loading) sample.briefLoading=true;
    return sample;
  }
  const page=location.href;
  const state={epoch,loading:false};
  state.observer=new MutationObserver(()=>{
    if (location.href!==page || globalThis.deniedCheck!==state) {
      state.observer.disconnect();
      if (globalThis.deniedCheck===state) globalThis.deniedCheck=null;
      return;
    }
    if (/^\s*(?:ид[её]т загрузка|loading)(?:\.{3}|…)/i.test(document.body?.innerText?.slice(0,1200))) {
      state.loading=true;
      state.observer.disconnect();
    }
  });
  globalThis.deniedCheck=state;
  state.observer.observe(document.body,{childList:true,characterData:true,subtree:true});
  return sample;
}

// Only explicit music transport clicks receive activation. Polls and followers never do.
function pageClock(target,service,identify,level,profile,nativePlaying,eligible,expected,frames,canShare,presenting,restoreMonitor,verifying,locateVideo) {
  if (service==='ya' && target?.transportSerial) {
    if (target.transportSerial<=globalThis.lastTransportSerial ||
        (target.expiresAt && Date.now()>=target.expiresAt)) return {changed:false};
    globalThis.lastTransportSerial=target.transportSerial;
  }
  const documents=[document];
  if (!service) for (const frame of document.querySelectorAll('iframe')) {
    if (frame.contentDocument && frame.clientWidth>=200 && frame.clientHeight>=100 &&
        (!eligible || eligible.permittedDocument?.(frame,expected,frames))) documents.push(frame.contentDocument);
  }
  if (!service) {
    // The main VK video lives in an open shadow root. Its recommendation
    // thumbnails live in the light DOM and can play while the film is paused.
    const now=performance.now();
    const cache=globalThis.videoRoots;
    if (!cache || now-cache.at>1800 || cache.roots.some(r=>!r.host.isConnected)) {
      const roots=[];
      const pending=[...documents];
      for (const root of pending) {
        for (const node of root.querySelectorAll('*')) {
          if (!node.shadowRoot) continue;
          roots.push(node.shadowRoot);
          pending.push(node.shadowRoot);
          if (roots.length>=64) break;
        }
        if (roots.length>=64) break;
      }
      globalThis.videoRoots={roots,at:now};
    }
    documents.push(...globalThis.videoRoots.roots);
    if (typeof target?.playing==='boolean' || typeof level==='number') {
      globalThis.videoInputs ??= new WeakSet();
      for (const root of documents) {
        if (globalThis.videoInputs.has(root)) continue;
        globalThis.videoInputs.add(root);
        const gesture=event=>{
          if (!event.isTrusted) return;
          // A Play click can prompt the site to apply its autoplay presets.
          // Don't save those as the user's level. Native controls retarget
          // their pointer events to the video itself.
          const soundControl=event.composedPath?.().some(node=>node===globalThis.levelVideo && node.controls ||
            node?.tagName && /volume|mute|громк|звук/i.test([node.id,node.className,node.title,node.ariaLabel,
              node.getAttribute?.('data-testid')].join(' ')));
          if (event.type==='keydown' ? ['ArrowUp','ArrowDown','KeyM','AudioVolumeMute'].includes(event.code) : soundControl)
            globalThis.levelGesture=performance.now();
          if (event.type==='keydown' && !['Space','KeyK','Enter','MediaPlayPause'].includes(event.code)) return;
          globalThis.videoInputTime=performance.now();
        };
        for (const type of ['pointerdown','click','keydown','wheel','pointerup']) root.addEventListener(type,gesture,true);
      }
    }
  }
  if (service && typeof level==='number') globalThis.localLevel=level;
  if (service && !globalThis.audioWatch) {
    globalThis.audioWatch=true;
    document.addEventListener('sozvon-audio-play',event=>{
      const a=event.relatedTarget;
      if (!(a instanceof HTMLAudioElement) || a.ownerDocument!==document || a.mediaKeys) return;
      // The play hook fires before the promise resolves. Zvuk can prime a
      // second detached Audio and pause it without stopping the current one.
      if (service==='zv' && globalThis.activeAudio && globalThis.activeAudio!==a &&
          !globalThis.activeAudio.paused && !globalThis.activeAudio.ended)
        globalThis.previousAudio=new WeakRef(globalThis.activeAudio);
      globalThis.activeAudio=a;
      if (typeof globalThis.localLevel==='number') a.volume=globalThis.localLevel;
    });
    document.dispatchEvent(new Event('sozvon-audio-ready'));
  }
  // Hidden preload elements can already have metadata while a verification
  // widget redraws. They must not dismiss the prompt or retain the session.
  const visiblePlayer=node=>{
    const frame=node.ownerDocument?.defaultView?.frameElement;
    return node.clientWidth>=200 &&
      (node.tagName==='AUDIO' ? node.controls && node.clientHeight>=20 : node.clientHeight>=100) &&
      node.checkVisibility({opacityProperty:true,visibilityProperty:true}) && (!frame || visiblePlayer(frame));
  };
  const candidates=documents.flatMap(doc=>Array.from(doc.querySelectorAll('audio,video')))
    .filter(m=>m.readyState>=1 && !m.error && !m.mediaKeys && (!verifying || visiblePlayer(m)));
  const previousAudio=service==='zv' && globalThis.previousAudio?.deref();
  if (previousAudio && !previousAudio.paused && !previousAudio.ended && !previousAudio.error &&
      !previousAudio.mediaKeys && previousAudio.readyState>=2 &&
      (globalThis.activeAudio?.paused || globalThis.activeAudio?.error || globalThis.activeAudio?.ended)) {
    globalThis.activeAudio=previousAudio;
    globalThis.previousAudio=null;
  }
  const detached=service && globalThis.activeAudio;
  if (detached && !detached.isConnected && !detached.mediaKeys && !detached.error && detached.readyState>=1 && !detached.ended)
    candidates.unshift(detached);
  const visible=selector=>Array.from(document.querySelectorAll(selector)).some(n=>n.getClientRects().length && getComputedStyle(n).visibility!=='hidden');
  const checkSelector='iframe[src*="captcha"],[class*="captcha"],[id*="captcha"]';
  // Completed widgets can leave a zero-area iframe with a nonempty client rect.
  const visibleCheck=n=>n.getClientRects().length && n.offsetWidth!==0 && n.offsetHeight!==0 &&
    getComputedStyle(n).visibility!=='hidden';
  const checkVisible=service==='zv' ? Array.from(document.querySelectorAll(candidates.length?'iframe[src*="captcha"]':checkSelector)).some(n=>
    n.getClientRects().length && n.offsetWidth>0 && n.offsetHeight>0 && getComputedStyle(n).visibility==='visible') :
    !candidates.length && (service ? visible(checkSelector) : Array.from(document.querySelectorAll(checkSelector)).some(visibleCheck));
  const checkPrompt=/я не робот|подтвердите,? что вы человек|verify you are human|пройдите проверку, чтобы получить доступ|разверните картинку горизонтально/i;
  const promptText=!candidates.length && document.body?.innerText?.slice(0,1200);
  // Only surface a state change. Never submit the site's form or send its text to the renderer.
  if (verifying && promptText && /^\s*(?:ид[её]т загрузка|loading)(?:\.{3}|…)/i.test(promptText))
    return {waiting:true,checkLoading:true};
  if (checkVisible || (promptText && checkPrompt.test(promptText))) {
    return {waiting:true,challenge:true};
  }
  // Some pages mount the video only when the poster enters the viewport.
  // Reveal one unambiguous player once. Never click, play, or scroll back
  // after user interaction, including a manual verification.
  if (locateVideo && !verifying && !globalThis.playerLocated && !globalThis.roomVideoPeer &&
      !globalThis.videoInputTime && frames?.includes('about:blank') && location.href===expected &&
      document.readyState!=='loading' && document.defaultView?.scrollY===0 &&
      !document.defaultView.navigator?.userActivation?.hasBeenActive &&
      !visible('input[type="password"],input[autocomplete="one-time-code"],dialog[open],[aria-modal="true"]')) {
    const posters=Array.from(document.querySelectorAll('iframe')).filter(f=>
      f.clientWidth>=320 && f.clientHeight>=180 && f.hasAttribute('allowfullscreen') &&
      !f.hasAttribute('src') && !f.hasAttribute('srcdoc') && f.contentDocument &&
      (f.contentDocument.URL==='about:blank' || f.contentDocument.URL===expected) && visiblePlayer(f));
    if (posters.length===1 && !Array.from(document.querySelectorAll('video')).some(visiblePlayer)) {
      const f=posters[0], rect=f.getBoundingClientRect();
      globalThis.playerLocated=true;
      if (rect.bottom>document.defaultView.innerHeight)
        f.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    }
  }
  let connection;
  if (service) {
    if (service==='vk' && visible('[data-testid="MusicPlaylistPage_Fallback_AccessDenied"]'))
      return {waiting:true,denied:true};
    if (service==='ya') connection=profile('session');
    if (connection==='auth' || (service!=='ya' && visible('input[type="password"],[data-testid="login-form"],[role="dialog"] form[action*="/login"]')))
      return {waiting:true,auth:true,connection:'auth'};
    if (service!=='ya' && visible('[data-testid="left_menu_login_button"],[data-testid="login-button"],[data-test-id="LOGIN_BUTTON"],button[aria-label="Войти"]'))
      connection='guest';
    else if (service!=='ya' && profile())
      connection='connected';
    else if (service==='zv' && Array.from(document.querySelectorAll('button,a,[role=button]')).some(n=>n.getClientRects().length && getComputedStyle(n).visibility!=='hidden' && /^войти$/i.test(n.innerText?.trim())))
      connection='guest';
  }
  // Animated covers on music pages are not the audio transport.
  const available=service ? candidates.filter(m=>m.tagName==='AUDIO') : candidates;
  const videos=service ? [] : available.filter(m=>m.tagName==='VIDEO' && m.clientWidth>=200 && m.clientHeight>=100 &&
    (!eligible || !m.ownerDocument?.defaultView?.frameElement || visiblePlayer(m)));
  const primary=videos.find(m=>m.classList.contains('player-media')) ||
    videos.sort((a,b)=>b.clientWidth*b.clientHeight-a.clientWidth*a.clientHeight || Number(a.paused)-Number(b.paused))[0];
  // Metadata may arrive under a manual verification overlay. A footer
  // widget elsewhere on the site should not interrupt an accessible film.
  if (!service && candidates.length) {
    const checks=Array.from(document.querySelectorAll(checkSelector)).filter(visibleCheck);
    if (!primary) {
      if (checks.length || checkPrompt.test(document.body?.innerText?.slice(0,1200)))
        return {waiting:true,challenge:true};
    } else if (document.elementFromPoint && primary.getBoundingClientRect) {
      const surface=primary.ownerDocument?.defaultView?.frameElement || primary.getRootNode?.().host || primary;
      const {left,top,width,height}=surface.getBoundingClientRect();
      const center=document.elementFromPoint(left+width/2,top+height/2);
      if (checks.some(n=>n.contains(center) || n.closest('dialog[open],[aria-modal="true"]')?.contains(center)))
        return {waiting:true,challenge:true};
      // Some challenges render a canvas and instructions without captcha
      // classes. Only inspect the overlay, never the whole page around it.
      for (let n=center;n && n!==document.body && n!==document.documentElement &&
          n!==surface && !n.contains?.(surface);n=n.parentElement) {
        if (checkPrompt.test(n.innerText?.slice(0,1200))) return {waiting:true,challenge:true};
      }
    }
  }
  const media=primary || available.find(m=>!m.paused && !m.ended) || available.find(m=>!m.ended);
  if (service) globalThis.sozvonMusicElement=media || null;
  if (eligible && expected.startsWith('https://vkvideo.ru/video_ext.php?') && location.href===expected &&
      !globalThis.roomVideoPeer && !document.querySelector('input[type="password"],dialog[open],[aria-modal="true"]')) {
    // The VK poster can report a playing preview before the movie starts.
    for (const root of documents) {
      const poster=root.querySelector?.('[data-testid="unstarted-thumb"]');
      if (!poster?.getClientRects().length || !poster.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
      const play=[...root.querySelectorAll('button[aria-label="Смотреть"],[role="button"][aria-label="Смотреть"]')].find(button=>{
        const r=button.getBoundingClientRect();
        return r.width && r.height && !button.disabled && button.contains(root.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
      if (!play) continue;
      return {waiting:true,startPoster:true};
    }
  }
  if (eligible) {
    globalThis.roomVideoElement=eligible(primary,expected,frames) ? primary : null;
    // Keep source identity in the isolated world. A media element can be
    // reused for a different movie or adopted into another document.
    const video=globalThis.roomVideoElement;
    globalThis.roomVideoSample=video ? {video,doc:video.ownerDocument,src:video.currentSrc} : null;
    const peer=globalThis.roomVideoPeer;
    if (peer && (!video || peer.video!==video || peer.doc!==video.ownerDocument || peer.src!==video.currentSrc))
      peer.close();
    if (expected.startsWith('https://www.youtube-nocookie.com/embed/') && !globalThis.roomVideoElement)
      return {waiting:true};
  }
  let track,queue,listed,ended;
  if (service) {
    const following=typeof target?.playing==='boolean';
    if (following && !target.track) return {waiting:true,unmatched:true,connection};
    if (media && typeof level==='number' && media.volume!==level) media.volume=level;
    const result=identify(service,media,target?.track,target?.move,nativePlaying,target,level);
    // VK's composite rows can change immediately while the service bar still
    // reports the outgoing track's progress, scaled to the new duration.
    // Reject only impossible positions after an explicit selection. Release
    // this guard on a real seek, a different command, or the new clock.
    if (service==='vk' && !following) {
      if (target?.move==='pick' && result.changed) globalThis.vkStarting={id:target.track,at:performance.now()};
      else if (target) globalThis.vkStarting=null;
      const start=globalThis.vkStarting;
      if (!target && start) {
        const elapsed=performance.now()-start.at;
        if (elapsed>5000) globalThis.vkStarting=null;
        else if (result.track===start.id && !result.waiting) {
          const position=result.position ?? (media && media.currentTime*1000);
          if (position>elapsed+550) {
            if (globalThis.sovonBar?.id===start.id) globalThis.sovonBar=null;
            return {connection,track:start.id,queue:result.queue,position:0,playing:false,
              duration:result.listed || result.duration || 0,selecting:true,seekable:false};
          }
          if (position>0 && (result.playing || media && !media.paused)) globalThis.vkStarting=null;
        }
      }
    }
    // The mini player switches its label before the first audio bytes arrive.
    // Keep this distinct from pause and from an actual playback failure.
    const loadingAudio=service==='zv' && !target && (media || detached || document.querySelector('audio'));
    if (loadingAudio && !loadingAudio.error && !loadingAudio.mediaKeys &&
        loadingAudio.networkState===2 && loadingAudio.readyState<3 && !media?.seeking &&
        !loadingAudio.ended && result.track && !result.auth && !result.challenge &&
        (!loadingAudio.paused || (!nativePlaying && !loadingAudio.currentTime))) {
      return {connection,track:result.track,queue:result.queue,buffering:true,playing:false,
        position:Math.round((loadingAudio.currentTime || 0)*1000),seekable:false,
        duration:result.listed || result.queue?.find(r=>r.id===result.track)?.duration ||
          (Number.isFinite(loadingAudio.duration)?Math.round(loadingAudio.duration*1000):0)};
    }
    // Keep an explicit end signal even if the provider replaces the element
    // or starts another track between two clock samples.
    if (!target && globalThis.finishedTrack) {
      result.ended=globalThis.finishedTrack;
      globalThis.finishedTrack=null;
    }
    if (!target && media && !media.paused && result.track) {
      const prior=globalThis.trackedAudio;
      if (prior?.media!==media || prior.track!==result.track) {
        prior?.media.removeEventListener('ended',prior.done);
        const id=result.track;
        const done=()=>{
          globalThis.finishedTrack=id;
          globalThis.trackedAudio=null;
        };
        media.addEventListener('ended',done,{once:true});
        globalThis.trackedAudio={media,track:result.track,done};
      }
    }
    if (target?.move || result.waiting || typeof result.playing==='boolean') return {...result,connection};
    ended=result.ended;
    track=result.track;
    queue=result.queue;
    listed=result.listed;
    if (service==='ya' && !following && media) {
      // The service restores its previous player independently of the album.
      // Play must start the opened queue when that previous song isn't in it.
      if (media.paused && queue?.length) {
        if (track && !queue.some(row=>row.id===track)) return {connection,queue,ended,waiting:true};
        // A short priming element can appear before the real song is loaded.
        // Show the album's duration and prevent seeking into the primer.
        if (media.duration<0.5 && (listed || !track)) {
          return {connection,queue,ended,track,position:0,duration:listed || 0,playing:false,seekable:false};
        }
      }
    }
    if ((service==='ya' || service==='vk') && !following && media && !target) {
      // Metadata can switch before the element has loaded the new source.
      // Do not publish the old position as the new track's starting point.
      const last=globalThis.albumSample, now=performance.now();
      if (last && last.track!==track && media===last.media &&
          media.currentTime>0 && media.currentTime>=last.time-0.05 && media.duration===last.duration &&
          media.currentSrc===last.source && (last.time>0.25 || media.currentTime>0.5) &&
          (service==='ya' || now-last.at<1500)) {
        return {connection,queue,ended,track,position:0,duration:listed || 0,playing:false,seekable:false,selecting:now-last.at<1500};
      }
      if (track) globalThis.albumSample={track,media,source:media.currentSrc,at:now,time:media.currentTime,duration:media.duration};
    }
    if (target?.expected && track!==target.expected) target=null;
    if (service==='zv' && target?.desired && track && media?.paused && media.currentTime===0 &&
        !nativePlaying && !target.restore && queue?.some(r=>r.id===track)) {
      // A fresh preload can replace the active Audio when the service resumes.
      // Reactivate the selected row instead of playing an unrelated preload.
      const picked=identify(service,media,track,'pick',nativePlaying,{index:queue.findIndex(r=>r.id===track)},level);
      if (picked.changed) return {connection,queue,track,waiting:true,selecting:true};
    }
    if (target?.resumeId) {
      if (target.resumeId===track && media?.paused) media.play().catch(()=>{});
      target=null;
    }
  }
  // Metadata may arrive between rendering the start button and clicking it.
  // Re-check the exact video, its source and current visibility in either case.
  if (target?.startInline) {
    const previous=globalThis.inlineStart;
    globalThis.inlineStart=null;
    const v=previous?.video;
    if (locateVideo && !verifying && v && (!media || media===v) && v.paused &&
        previous.doc===v.ownerDocument && previous.src===v.currentSrc && performance.now()-previous.at<3000 &&
        !globalThis.roomVideoPeer && eligible(v,expected,frames,null,true) &&
        documents.flatMap(doc=>Array.from(doc.querySelectorAll('video'))).filter(visiblePlayer).length===1)
      v.play().catch(()=>{});
    return {waiting:true};
  }
  if (!media) {
    let nativeFrame=false;
    if (!service && !eligible && typeof level==='number') {
      const active=document.activeElement;
      const embedded=frame=>frame?.tagName==='IFRAME' && !frame.contentDocument &&
        frame.clientWidth>=200 && frame.clientHeight>=100 &&
        frame.matches('iframe[allowfullscreen],iframe[allow*="fullscreen" i]') &&
        frame.checkVisibility({opacityProperty:true,visibilityProperty:true});
      if (embedded(active) && document.defaultView.navigator?.userActivation?.isActive)
        globalThis.nativeFrame=active;
      nativeFrame=embedded(globalThis.nativeFrame);
    }
    // Modern embeds often use the fullscreen permissions policy instead of
    // allowfullscreen. A visible player ends the prompt, never grants capture.
    const hasPlayer=service ? !!document.querySelector('video,audio,iframe[allowfullscreen]') :
      Array.from(document.querySelectorAll('video,audio,iframe[allowfullscreen],iframe[allow*="fullscreen" i]')).some(visiblePlayer);
    const cleanDocument=!service && !!document.body && !document.querySelector(
      'input[type="password"],input[autocomplete="one-time-code"],form[action*="login"],[aria-modal="true"],dialog[open]');
    const inspectPlayer=locateVideo && !verifying &&
      !visible('input[type="password"],input[autocomplete="one-time-code"],dialog[open],[aria-modal="true"]');
    const posters=inspectPlayer && frames?.includes('about:blank') ?
      documents.filter(doc=>doc!==document && doc.URL===expected)
        .flatMap(doc=>Array.from(doc.querySelectorAll('video')).filter(v=>!v.mediaKeys && !v.error && visiblePlayer(v))) : [];
    const inlinePoster=posters.length>0;
    // The host can explicitly start a unique, visible inline movie even if
    // a third-party overlay intercepts the site's pointer events. Never
    // synthesize clicks. A poster alone cannot authorize capture.
    const poster=posters.length===1 && posters[0];
    const canStartInline=!!(poster && poster.paused && !globalThis.roomVideoPeer &&
      eligible(poster,expected,frames,null,true));
    globalThis.inlineStart=canStartInline ? {video:poster,doc:poster.ownerDocument,src:poster.currentSrc,at:performance.now()} : null;
    // A fullscreen-capable foreign frame is only a hint for the host.
    // Never inspect its contents or start capture from this signal.
    const externalPlayer=inspectPlayer && !inlinePoster && Array.from(document.querySelectorAll('iframe')).some(f=>{
      if (f.contentDocument || !f.matches?.('iframe[allowfullscreen],iframe[allow*="fullscreen" i]') ||
          f.clientWidth<320 || f.clientHeight<180 || !visiblePlayer(f)) return false;
      const r=f.getBoundingClientRect(), view=document.defaultView;
      return Math.min(r.right,view.innerWidth)-Math.max(r.left,0)>=200 &&
        Math.min(r.bottom,view.innerHeight)-Math.max(r.top,0)>=100;
    });
    return {waiting:true,track,queue,ended,connection,nativeFrame,hasPlayer,cleanDocument,inlinePoster,canStartInline,externalPlayer};
  }
  // Only persist changes made in this user's player. Do not copy the site's
  // default volume, mute on autoplay, or the voice session's deafen state.
  let videoLevel;
  if (presenting && eligible && globalThis.roomVideoElement===media) {
    // The muted tab feeds the room. The local monitor owns the host volume.
    media.volume=1;
    media.muted=false;
    globalThis.levelVideo=null;
    videoLevel=level;
  } else if (!service && typeof level==='number' && (primary===media || !eligible)) {
    const changed=media.volume!==globalThis.lastVideoVolume || media.muted!==globalThis.lastVideoMuted;
    if (restoreMonitor || globalThis.levelVideo!==media || globalThis.levelSource!==media.currentSrc) {
      globalThis.levelVideo=media;
      globalThis.levelSource=media.currentSrc;
      globalThis.levelGesture=undefined;
      // Muting AND setting the slider to zero makes a native unmute silent.
      // Keep a useful previous level underneath the mute, just like local files.
      if (restoreMonitor || level===0) media.muted=level===0;
      media.volume=level || globalThis.lastNonzeroLevel || .28;
    } else if (changed && performance.now()-globalThis.levelGesture<1600) {
      globalThis.levelGesture=undefined;
      if (media.muted && globalThis.lastVideoMuted && media.volume>0 && media.volume!==globalThis.lastVideoVolume)
        media.muted=false;
      if (!level && !media.muted && !media.volume) media.volume=globalThis.lastNonzeroLevel || .28;
      videoLevel=media.muted?0:media.volume;
    } else if (changed) {
      if (!level) media.muted=true;
      media.volume=level || globalThis.lastNonzeroLevel || .28;
    }
    if (media.volume>0) globalThis.lastNonzeroLevel=media.volume;
    globalThis.lastVideoVolume=media.volume;
    globalThis.lastVideoMuted=media.muted;
    videoLevel??=level;
  }
  let blocked=false;
  const measured=Math.round(media.duration*1000);
  const duration=Number.isFinite(measured) && measured>0 ? measured : listed || 0;
  if (service && target?.track && duration>0 && target.position>=duration) {
    if (!media.paused) media.pause();
    return {waiting:true};
  }
  if (!service && typeof target?.playing==='boolean') {
    // Let a viewer's own transport gesture reach the host before resyncing.
    // Buffering, autoplay failure, seeks and host commands are not requests.
    const now=performance.now(), prev=globalThis.videoFollow;
    const playing=!media.paused && !media.ended;
    const same=prev?.media===media && prev.source===media.currentSrc && prev.room===target.playing;
    const gesture=globalThis.videoInputTime;
    const request=same && prev.actual!==playing && target.playing!==playing &&
      !media.seeking && !media.ended && now-gesture<1100 && gesture>prev.consumed;
    const hold=request ? now+2200 : same ? prev.hold : 0;
    const state=globalThis.videoFollow={media,source:media.currentSrc,room:target.playing,actual:playing,
      consumed:request ? gesture : prev?.consumed || 0,hold};
    if (hold>now && playing!==target.playing)
      return {playing,position:Math.round(media.currentTime*1000),...(request?{viewerRequest:playing}:{})};
    state.hold=0;
  }
  // VK keeps its own start overlay and controls outside the media element.
  // Calling video.play() alone can leave a moving clock behind a static poster.
  function nativeVideoControl(play) {
    if (service || location.hostname!=='vkvideo.ru' || !media.classList.contains('player-media')) return false;
    const root=media.getRootNode();
    const label=play?'Смотреть':'Приостановить';
    const button=[...root.querySelectorAll('button[aria-label="'+label+'"],[role="button"][aria-label="'+label+'"]')]
      .find(node=>{
        const rect=node.getBoundingClientRect();
        return rect.width && rect.height && !node.disabled && getComputedStyle(node).visibility!=='hidden' &&
          (node.contains(root.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)) ||
            rect.width<=64 && !root.querySelector('[data-testid="unstarted-thumb"]'));
      });
    if (!button) return false;
    button.click();
    return true;
  }
  if (typeof target?.desired==='boolean') {
    if (target.desired && media.paused) {
      if (target.restore && target.restore<duration) media.currentTime=target.restore/1000;
      if (!nativeVideoControl(true)) media.play().catch(()=>{});
    }
    if (!target.desired && !media.paused && !nativeVideoControl(false)) media.pause();
  } else if (target?.seek!=null) {
    const t=target.seek/1000;
    if (service && !media.seekable.length && Number.isFinite(media.duration) && t<=media.duration) media.currentTime=t;
    for (let i=0;i<media.seekable.length;i++) {
      if (t>=media.seekable.start(i) && t<=media.seekable.end(i)) {media.currentTime=t;break;}
    }
  } else if (target?.toggle) {
    if (media.paused) media.play().catch(()=>{});
    else media.pause();
  } else if (target) {
    if (!target.playing && !media.paused && !nativeVideoControl(false)) media.pause();
    const t=target.position/1000;
    if (!media.seeking && Number.isFinite(media.duration) && t<media.duration &&
        Math.abs(media.currentTime-t)>(service?(target.playing?0.65:0.12):(target.playing?1.2:0.16)) && media.seekable.length &&
        t>=media.seekable.start(0) && t<=media.seekable.end(media.seekable.length-1)) media.currentTime=t;
    if (target.playing && media.paused) {
      if (!globalThis.pendingPlay && !nativeVideoControl(true)) {
        globalThis.pendingPlay=true;
        media.play().catch(()=>{}).finally(()=>{globalThis.pendingPlay=false;});
      }
      blocked=media.paused;
    }
  }
  if (!service && globalThis.videoFollow?.media===media)
    globalThis.videoFollow.actual=!media.paused && !media.ended;
  return {track,queue,ended,connection,duration,position:Number.isFinite(media.currentTime)?Math.round(media.currentTime*1000):0,
    ...(videoLevel!=null?{videoLevel}:{}),
    ...(canShare?{presentationSafe:canShare(globalThis.roomVideoElement,expected,eligible)}:{}),
    ...(eligible?{videoReady:!!globalThis.roomVideoElement,videoActive:globalThis.roomVideoPeer?.key}:{}),
    playing:!media.paused && !media.ended && (!service || media.readyState>=3),blocked,
    ...(service?{seekable:media.seekable.length>0 || Number.isFinite(media.duration) && media.duration>0}:{})};
}

// Runs in the same isolated world as pageClock. Read public catalogue rows
// for local controls. Never return media URLs or playlist keys.
function catalogue(service, media, wanted, action, nativePlaying, target, level) {
  const vk=service==='vk';
  const pattern=vk ? /^-?\d{1,20}_\d{1,20}$/ : /^\d{1,20}$/;
  function number(node) {
    for (const attr of ['data-track-id','data-audio-id','data-full-id']) {
      const id=node.getAttribute(attr);
      if (id && pattern.test(id)) return id;
    }
    if (vk) {
      const key=node.getAttribute('data-id');
      if (pattern.test(key)) return key;
      const owner=node.getAttribute('data-owner-id'),audio=node.getAttribute('data-audio-id');
      if (pattern.test(owner+'_'+audio)) return owner+'_'+audio;
      // Legacy VK rows sometimes expose the public pair only at the start of data-audio.
      const pair=/^\s*\[\s*(\d{1,20})\s*,\s*(-?\d{1,20})\s*[,\]]/.exec(node.getAttribute('data-audio')?.slice(0,64));
      if (pair) return pair[2]+'_'+pair[1];
    }
    const href=node.getAttribute('href');
    if (!href || href.length>2048) return;
    let u;
    try { u=new URL(href,location.href); } catch { return; }
    if (u.username || u.password || (u.origin!==location.origin &&
        !(vk && /^https:\/\/(?:(?:www|m)\.)?vk\.(ru|com)$/.test(u.origin)))) return;
    if (vk && /^\/(?:music|audios-?\d+)?\/?$/.test(u.pathname)) {
      const match=/^audio(-?\d{1,20}_\d{1,20})(?:_[\w-]+)?(?:\/|$)/.exec(u.searchParams.get('z'));
      if (match) return match[1];
    }
    // Yandex also links a recording through its playlist instead of its album.
    // As with pasted links, use only the recording ID, never the playlist slug.
    if (service==='ya') {
      const entry=/^\/playlists?\/[\w.-]{1,128}\/track\/(\d{1,20})\/?$/.exec(u.pathname);
      if (entry) return entry[1];
    }
    const match=vk ? /^\/(?:audio|music\/track\/)(-?\d{1,20}_\d{1,20})(?:_[\w-]+)?\/?$/.exec(u.pathname)
      : /^\/(?:album\/\d{1,20}\/)?track\/(\d{1,20})\/?$/.exec(u.pathname);
    return match?.[1];
  }
  const ids='[data-audio],[data-track-id],[data-audio-id],[data-full-id],a[href*="/track/"],a[href*="/audio"],a[href*="z=audio"]'+(vk?',[data-id*="_"]':'');
  // A VK playlist may assign a local copy ID to the wrapper while the
  // title points at the public recording. One rendered row = one track.
  function vkTrack(node) {
    if (!vk) return;
    const item=node.closest('[data-testid="MusicTrackRow"]') ||
      (node.hasAttribute('data-audio-id') && node.querySelector('[data-testid="MusicTrackRow"]'));
    if (!item) return;
    const title=item.querySelector('a[data-testid="MusicTrackRow_Title"],[data-testid="MusicTrackRow_Title"] a[href]');
    const wrapper=item.closest('[data-audio-id]');
    const recording=title && number(title);
    const copy=wrapper && number(wrapper);
    if (!copy) return recording || undefined;
    // VK can drop the title link while rendering the paused row. Its
    // playlist copy and public recording must keep one identity throughout.
    const aliases=globalThis.vkRecordings ??= new Map();
    if (recording && recording!==copy) aliases.set(copy,recording);
    return aliases.get(copy) || copy;
  }
  function inside(node) {
    if (!node) return;
    const direct=vkTrack(node) || number(node);
    if (direct) return direct;
    const records=new Set(Array.from(node.querySelectorAll(ids),number).filter(Boolean));
    if (records.size===1) return records.values().next().value;
  }
  const row='[data-testid="MusicPlaylistTracks_MusicTrackRow"],[data-testid="MusicTrackRow"],[data-testid="track-row"],[data-track-id],[data-audio-id],.audio_row,[data-full-id],[data-testid="track"],[data-test-id="track"],[class*="HorizontalCardContainer"],[class*="TrackCard_root"],[class*="TrackCardContainer"],[class*="TrackRow_root"],[class*="PlaylistTrack"],[class*="Track_root"],[class*="TrackRow"],[class*="TrackItem"],[class*="ContentItem_wrapper"],[class*="track-row"],[role="row"],li';
  const current='[data-testid="MusicTrackRow"] [aria-label^="Пауза"],[data-testid="MusicTrackRow_PlaybackControls"] [aria-label^="Пауза"],[aria-current="true"],[data-playing="true"],[data-active="true"],.audio_row_current,.audio_row_playing,.audio_row__playing,.audio_row__current_playing,[class*="TrackCard_playing"],[class*="HorizontalCardContainer_playing"],[class*="TrackCard_active"],[class*="HorizontalCardContainer_active"],.audio_row__current,[class*="Track_playing"],[class*="Track_active"]';
  const bar='[data-testid="MusicPlayer"],[data-testid="AudioPlayer"],[data-testid="MusicPlayerBar"],[data-testid="audio-player"],[class*="Player_root"],[class*="Player_wrapper"],[class*="PlayerContainer_root"],[class*="AudioPlayer_root"],[data-testid="MusicPlayerDesktop"],[data-testid="player"],[data-test-id="player"],[class*="PlayerBar"],[class*="PlayerBarDesktop"],[class*="PlayerControls_root"],[class*="PlayerTrackMeta"],[class*="PlayerDesktop"],[class*="PlayerTrack"],.top_audio_player,.audio_page_player,footer';
  const play=(vk?'[data-testentitytag="audio"][data-audio-id] [role="button"][aria-label="Начать прослушивание"],':'')+'[data-testid="audiorow-tappable"],[data-testid="audio_row_play_button"],[data-testid="MusicTrackRow_PlaybackControls"],button[aria-label*="лушать"],button[aria-label*="оспроизвести"],button[aria-label="Play" i],button[title="Play" i],button[title*="лушать"],[data-testid="play"],[data-test-id="play"],.audio_row__play_btn,.audio_row__play,button[class*="PlayButton"],[role="button"][class*="PlayButton"],button[aria-label*="грать"],button[aria-label*="ключить трек"],button[aria-label="Включить"],button[aria-label^="Воспроизведение"],button[aria-label^="Play " i],button[title*="оспроизвести"]'+(service==='zv'?',button[class*="Cover_playButton"]':'');
  const pauseSelector='[aria-label^="Пауза"],[aria-label^="Приостанов"],[aria-label^="Остановить воспроизведение"],[aria-label^="Pause" i],button[title^="Пауза"],[data-testid="pause"],[data-testid="player-pause"]'+(vk?', [role="button"][aria-label="Остановить прослушивание"],[role="button"][aria-label="Поставить на паузу"],[role="button"][aria-label="Поставить на\u00a0паузу"]':'');
  const composite='[data-testentitytag="audio"][data-audio-id]';
  const isCell=node=>vk && node.matches(composite);
  function control(node, selector) {
    if (!node) return;
    return Array.from(node.querySelectorAll(selector)).find(b=>!b.disabled && b.getAttribute('aria-disabled')!=='true' &&
      !b.closest('a,form,[inert],[disabled],[aria-disabled="true"]') && b.getClientRects().length &&
      (getComputedStyle(b).visibility==='visible' || (selector===play && node.getClientRects().length &&
        b.matches('button[class*="Cover_playButton"],button[aria-label^="Воспроизведение"],.audio_row__play_btn,[data-testid="MusicTrackRow_PlaybackControls"]'))));
  }
  const player=Array.from(document.querySelectorAll(bar));
  // The album's transport has a named region separate from its virtual list.
  // Its Play button and progress input can be siblings of the metadata.
  const region=service!=='ya' ? null : document.querySelector('[aria-labelledby~="player-region"],[role="region"][aria-label="Плеер"]');
  if (region) player.unshift(region);
  // Re-check the actual player in this document before either row lookup.
  // The intended recording may already have started since the last IPC.
  if (target?.ifCurrent) {
    if (!region || inside(region)!==target.ifCurrent) return {changed:false};
    if (target.ifPaused) {
      if (nativePlaying || media && (!media.paused || media.seeking || media.currentTime) ||
          navigator.mediaSession?.playbackState==='playing' || control(region,pauseSelector) ||
          region.querySelector('input[type="range"][aria-label*="таймкод"]')?.value!=='0' ||
          !control(region,play)) return {changed:false};
    } else if (!control(region,pauseSelector) || !nativePlaying) return {changed:false};
  }
  // Keep the row handle only in the current document. Revalidate it on
  // every press because a virtual list can recycle a node for another ID.
  if ((service==='zv' || service==='ya' || vk) && action==='pick' && Number.isSafeInteger(target.index)) {
    const cached=globalThis.catalogueRows?.[target.index];
    const node=cached?.[1];
    if (cached?.[0]===wanted && node.isConnected && !node.closest(bar) && inside(node)===wanted) {
      const b=control(node,play);
      if (b) {
        globalThis.chosenRow={id:wanted,index:target.index,at:performance.now()};
        selectControl(b);
        return {changed:true};
      }
    }
  }
  const move=dir=>player.map(b=>control(b,dir==='next'
    ? 'button[aria-label*="Следующ" i],button[title*="Следующ" i],button[aria-label*="next" i],.top_audio_player_next,[data-testid="next"]'
    : 'button[aria-label*="Предыдущ" i],button[title*="Предыдущ" i],button[aria-label*="prev" i],.top_audio_player_prev,[data-testid="previous"]')).find(Boolean);
  let id=media && number(media);
  if (!id) id=player.map(inside).find(Boolean);
  if (vk && id) {
    const entry=document.querySelector('[data-audio-id="'+id+'"],[data-full-id="'+id+'"]');
    if (entry) id=vkTrack(entry) || id;
  }
  if (!id) for (const mark of document.querySelectorAll(current)) {
    id=inside(mark) || inside(mark.closest(row));
    if (id) break;
  }
  // Many links within one row may expose the same ID. Conversely the same
  // recording can intentionally appear twice in a playlist.
  const ordered=[];
  const containers=new Set();
  let entries;
  const rows=()=>{
    if (entries) return entries;
    entries=new Map();
    for (const n of document.querySelectorAll(ids)) {
      const key=vkTrack(n) || number(n);
      if (!key || n.closest(bar)) continue;
      let container=n.closest(row) || n.parentElement?.closest('[class*="Track"],[class*="track"]');
      // A title link can sit inside a nested component, with Play on a sibling.
      for (let depth=0;container && depth<4;depth++,container=container.parentElement) {
        if (inside(container)!==key) break;
        if (container.querySelector(play) || container.querySelector(pauseSelector)) {
          // Nested VK wrappers and title links share a single transport.
          const transport=container.querySelector(play) || container.querySelector(pauseSelector);
          if (!containers.has(transport)) {
            containers.add(transport);
            ordered.push([key,container]);
            if (!entries.has(key) || container.matches(current)) entries.set(key,container);
          }
          break;
        }
      }
    }
    return entries;
  };
  // VK's header may still refer to the last recording or to a different
  // copy. A unique active row maps to the canonical ID from the same queue.
  if (vk) {
    rows();
    // VK also swaps the whole wrapper (including its ID) on pause. Keep
    // the original key only for a one-for-one replacement at the same
    // position. Never merge duplicates or remap a reordered playlist.
    const previous=globalThis.vkQueue;
    const keys=new Set(ordered.map(([key])=>key));
    const next=ordered.map(([key,node])=>{
      const read=selector=>node.querySelector(selector)?.textContent?.trim() || '';
      return {key,title:read('[data-testid="MusicTrackRow_Title"],.audio_row__title,[data-testid="track-title"],a[href^="/audio"]'),
        artist:read('[data-testid="MusicTrackRow_Authors"],.audio_row__performers,[data-testid="track-artist"]')};
    });
    if (previous) {
      // On activation VK can replace the selected copy's ID before playback
      // starts, including while expanding the preview to the full playlist.
      // Remap only the exact clicked slot if its labels and prefix still match.
      const pick=globalThis.chosenRow;
      const selected=pick && performance.now()-pick.at<5500 && previous[pick.index]?.key===pick.id &&
        previous.slice(0,pick.index).every((item,i)=>item.title===next[i]?.title && item.artist===next[i]?.artist)
        ? pick.index : -1;
      for (let i=0;i<Math.min(previous.length,next.length);i++) {
        const old=previous[i],row=next[i];
        const picked=i===selected && !previous.some((item,j)=>i!==j && item.key===row.key);
        if (previous.length!==next.length && !picked && old.raw!==row.key) continue;
        if (row.key===old.key || keys.has(old.key) || !row.title || row.title!==old.title ||
            row.artist!==old.artist || (!picked && old.key!==globalThis.currentRow && old.raw!==row.key)) continue;
        if (id===row.key) id=old.key;
        row.raw=row.key;
        row.key=ordered[i][0]=old.key;
      }
      entries.clear();
      for (const [key,node] of ordered) if (!entries.has(key) || node.matches(current)) entries.set(key,node);
    }
    globalThis.vkQueue=next;
    const activeKeys=new Set(ordered.filter(([,node])=>node.matches(current) || node.querySelector(current) ||
      control(node,pauseSelector)).map(([key])=>key));
    if(activeKeys.size===1)id=activeKeys.values().next().value;
    else if (media?.paused && !media.ended && !entries.has(id) && entries.has(globalThis.currentRow))
      id=globalThis.currentRow;
  }
  // Match a media-session title only locally, and only if a unique row matches.
  if (!id) {
    const meta=navigator.mediaSession?.metadata;
    const clean=t=>t?.trim().toLowerCase().replace(/\s+/g,' ');
    if (meta?.title) {
      const matches=[];
      for (const [key,node] of rows()) {
        const label=node.querySelector('a[href*="/track/"],.audio_row__title,[data-testid="MusicTrackRow_Title"],[data-testid="track-title"],[class*="Track_title"]');
        if (clean(label?.textContent)===clean(meta.title) && (!meta.artist || clean(node.textContent).includes(clean(meta.artist)))) matches.push(key);
      }
      if (matches.length===1) id=matches[0];
    }
  }
  // VK initially shows just the preview rows. Expand the public list once
  // per document. Never follow links or click arbitrary buttons by caption.
  if (vk && !globalThis.expandedTracks && !action) {
    let more=control(document,'[data-testid="audiolistitems-expandbutton"]');
    const first=ordered[0]?.[1];
    if (!more && first && isCell(first)) {
      const group=first.closest('[class*="AudioCellCompositeRowsLayout__root"]') || first.parentElement;
      if (group) {
        const selector='[role="button"][label="Показать все"],[role="button"][label="Показать ещё"]';
        // The composite playlist wraps the row group twice. Only accept
        // its own expand button, never one from another list or a track.
        for (const scope of [group,group.parentElement,group.parentElement?.parentElement]) {
          if (!scope || scope===document.body || scope===document.documentElement) break;
          if (scope.querySelectorAll(composite).length!==ordered.length || scope.querySelectorAll(selector).length!==1) continue;
          more=control(scope,selector);
          if (more && !more.closest(composite)) break;
          more=null;
        }
      }
    }
    if (more && /^(Показать все|Показать ещё)$/i.test(more.innerText?.trim())) {
      globalThis.expandedTracks={size:ordered.length,at:performance.now()};
      more.click();
    }
  }
  const button=(key,index)=>{
    const node=rows().get(key);
    return control(ordered[index]?.[0]===key ? ordered[index][1] : node,play);
  };
  function press(b,point) {
    // Some music controls start on pointerdown, others on click.
    for (const type of ['pointerdown','mousedown','pointerup','mouseup']) {
      const EventType=type.startsWith('pointer')?PointerEvent:MouseEvent;
      b.dispatchEvent(new EventType(type,{...point,bubbles:true,cancelable:true,buttons:type.endsWith('down')?1:0,pointerType:'mouse'}));
      if (!b.isConnected) return;
    }
    if (point) b.dispatchEvent(new MouseEvent('click',{...point,bubbles:true,cancelable:true}));
    else b.click();
  }
  function selectControl(b) {
    // Bring virtualized album rows into view and issue a single activation.
    if (service==='ya' || vk) b.scrollIntoView({block:'nearest'});
    if (vk || region?.contains(b)) b.click();
    else if(service==='ya'){
      const rect=b.getBoundingClientRect();
      press(b,{clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2,button:0,detail:1,isPrimary:true});
    } else press(b);
  }
  if (action) {
    let b=action==='pick'?button(wanted,target.index):move(action);
    if (!b && action==='pick' && service==='ya') return {changed:false,awaitingControl:true};
    if (!b && id && action!=='pick') {
      const list=Array.from(rows().keys()),index=list.indexOf(id);
      if (index!==-1) b=button(list[index+(action==='next'?1:-1)]);
    }
    if (b) {
      if (action==='pick') globalThis.chosenRow={id:wanted,index:target.index,at:performance.now()};
      else globalThis.chosenRow=null;
      selectControl(b);
    }
    return {changed:!!b};
  }
  const queue=[];
  const selected=globalThis.chosenRow;
  if (!id && selected && rows().has(selected.id) && (nativePlaying || media && !media.paused) &&
      performance.now()-selected.at<6000) id=selected.id;
  if (!id && (nativePlaying || media || globalThis.sovonBar) && rows().has(globalThis.currentRow)) id=globalThis.currentRow;
  if (id) globalThis.currentRow=id;
  const albumView=service==='ya' && location.pathname.startsWith('/album/');
  const header=albumView && document.querySelector('[class*="PageHeaderTitle_heading"],h1');
  const headerArtist=albumView && document.querySelector('[class*="PageHeaderAlbumMeta_artistLink"]');
  const text=n=>n?.textContent?.trim().slice(0,96);
  const stamp=/^(?:\d{1,2}:)?\d{1,3}:[0-5]\d$/;
  rows();
  if (service==='zv' || service==='ya' || vk) globalThis.catalogueRows=ordered;
  const activeIndex=id ? ordered.findIndex(([key,node])=>key===id && (node.matches(current) || node.querySelector(current))) : -1;
  const selectedIndex=activeIndex>=0 ? activeIndex : selected && selected.id===id ? selected.index : -1;
  for (const [key,node] of ordered) {
    const title=node.querySelector('[data-testid="MusicTrackRow_Title"],.audio_row__title_inner,.audio_row__title,[data-testid="track-title"],[class*="Track_title"],[class*="Info_titleRow"],[class*="Meta_albumLink"]') ||
      Array.from(node.querySelectorAll('a[href*="/track/"],a[href^="/audio"]')).find(n=>text(n) && !stamp.test(text(n)));
    const cellLinks=isCell(node) ? Array.from(node.querySelectorAll('a[href]')).filter(n=>text(n)) : [];
    const artists=node.querySelector('[data-testid="MusicTrackRow_Authors"],.audio_row__performers,[data-testid="track-artist"],[class*="Track_artist"]');
    const artist=text(artists) || [...new Set(Array.from(node.querySelectorAll('a[href*="/artist/"]'),text).filter(Boolean))].join(', ') || text(headerArtist || null);
    const album=text(header || null) || text(node.querySelector('a[href*="/release/"],a[href*="/album/"]:not([href*="/track/"]),[data-testid="track-album"]'));
    const meta=key===id ? navigator.mediaSession?.metadata : null;
    const name=text(title || cellLinks[0]);
    queue.push({id:key,...(id===key && queue.length===selectedIndex ? {current:true}:{}),title:name && !stamp.test(name)?name:meta?.title,artist:artist || cellLinks.slice(1).map(text).join(', ') || meta?.artist,album:album || meta?.album});
  }
  // VK replaces the static row duration with elapsed time while playing.
  // Cache only inactive rows. A live time label is never the track length.
  const durations=globalThis.rowLengths ??= new Map();
  const readTime=n=>{
    const value=text(n);
    return value && stamp.test(value)?value.split(':').reduce((n,x)=>n*60+Number(x),0)*1000:0;
  };
  let elapsedLabel=0;
  for (const [key,node] of rows()) {
    const stampNode=node.querySelector('[class*="CommonControlsBar_duration"],[data-testid="MusicTrackRow_Duration"],[class*="Controls_duration"],.audio_row__duration,time');
    const value=readTime(stampNode) || (isCell(node) && readTime(Array.from(node.querySelectorAll('span,div')).find(n=>!n.childElementCount && stamp.test(text(n)))));
    if (vk && key===id && (isCell(node) || node.querySelector('[data-testid="MusicTrackRow_Duration"],.audio_row__duration'))) {
      if (value && value<durations.get(key)) elapsedLabel=value;
      continue;
    }
    if (value && !durations.has(key)) durations.set(key,value);
  }
  for(const entry of queue) if(durations.has(entry.id)) entry.duration=durations.get(entry.id);
  for(const key of durations.keys()) if (key!==id && !entries.has(key)) durations.delete(key);
  const listed=durations.get(id) || 0;
  // The preview and full VK list may use entirely different row controls.
  // Don't send the first Play to a preview button about to be detached.
  if (vk && !target && !nativePlaying && !media?.currentTime && globalThis.expandedTracks) {
    const expansion=globalThis.expandedTracks;
    if (expansion.size===ordered.length && performance.now()-expansion.at<1200)
      return {waiting:true,selecting:true,queue};
    expansion.size=null;
  }
  // A provider can play a detached Audio object. Only trust the provider's
  // current track and transport, never infer success from a click alone.
  if (wanted && id===wanted && globalThis.lastSelection?.id===wanted && nativePlaying) globalThis.lastSelection=null;
  // A paused preloaded Audio can belong to the previous track. On an album,
  // use the provider's control for the selected row before touching that Audio.
  // Only an explicit idle Play in the exact player's region can recover a
  // failed start. Never toggle the generic row control or a paused preload.
  function idlePlay() {
    if (!region || !id || inside(region)!==id || nativePlaying || navigator.mediaSession?.playbackState==='playing' ||
        media && (!media.paused || media.currentTime || media.seeking) ||
        control(region,pauseSelector) || control(rows().get(id),pauseSelector)) return;
    const timecode=region.querySelector('input[type="range"][aria-label*="таймкод"]');
    if (!timecode || timecode.value!=='0') return;
    const start=control(region,play);
    if (start && /^(?:Play|Воспроизвести|Слушать)$/i.test((start.getAttribute('aria-label') || start.title || '').trim())) return start;
  }
  if (service==='ya' && target?.silentStart) {
    const start=target.resumeId===id && idlePlay();
    if (start) selectControl(start);
    return {track:id,queue,waiting:true,selecting:!!start};
  }
  // Pause may have arrived before the provider moved its bar to this row.
  // Only an explicit Play for that held selection may reselect it here.
  if (service==='ya' && target?.heldResume && target.heldResume!==id) {
    const start=button(target.heldResume,target.index);
    if (!start) return {waiting:true,changed:false,queue};
    globalThis.chosenRow={id:target.heldResume,index:target.index,at:performance.now()};
    selectControl(start);
    return {waiting:true,selecting:true,queue};
  }
  const resumeAlbum=target?.resumeId===id || target?.desired===true && target.expected===id && !target.restore &&
    (!media || media.duration<0.5 || !media.currentTime);
  if (service==='ya' && resumeAlbum && id && (!media || media.paused)) {
    const row=rows().get(id);
    const inBar=player.filter(n=>inside(n)===id);
    const start=inBar.map(n=>control(n,play)).find(Boolean) || button(id);
    const pausing=inBar.some(n=>control(n,pauseSelector)) || control(row,pauseSelector);
    // A looping cover video also fires Electron's media-started-playing.
    // It does not confirm that the selected song has started. Conversely,
    // never fall through to play() on an unrelated paused preload.
    const state=globalThis.sovonBar;
    const moving=state?.id===id && state.playing && performance.now()-state.advancedAt<1400;
    if(start && !pausing && !moving && (!nativePlaying || navigator.mediaSession?.playbackState!=='playing')){
      selectControl(start);
      return {track:id,queue,waiting:true,selecting:true};
    }
    if (start || pausing) return {track:id,queue,waiting:true};
  }
  // A paused preload must not mask a running album transport. The provider
  // can keep its active player outside the DOM while loading the next row.
  const albumTransport=service==='ya' && media?.paused && id && (nativePlaying ||
    (inside(region)===id && region.querySelector('input[type="range"][aria-label*="таймкод"]')?.max>0) ||
    control(rows().get(id),pauseSelector) || player.some(n=>inside(n)===id && control(n,pauseSelector)));
  if ((!media || albumTransport) && id && (!wanted || id===wanted)) {
    const find=selector=>player.map(b=>control(b,selector)).find(Boolean);
    const selectedRow=rows().get(id);
    const transport=region && inside(region)===id ? region : null;
    const pause=control(transport,pauseSelector) || find(pauseSelector) || control(selectedRow,pauseSelector);
    const resume=control(transport,play) || find(play) || button(id);
    const state=globalThis.sovonBar;
    if (pause || nativePlaying || resume || state?.id===id) {
      const now=performance.now();
      const elapsed=state?.id===id ? state.time+(state.playing ? now-state.at : 0) : 0;
      const timeline=find('input[type="range"][data-testid*="progress" i],input[type="range"][class*="progress" i],input[type="range"][aria-label*="ремя"],input[type="range"][aria-label*="рогресс"],input[type="range"][aria-label*="таймкод"],input[type="range"][aria-label*="еремот"],input[type="range"][aria-label*="озици"],input[type="range"][aria-label*="seek" i]') ||
        (service==='ya' ? document.querySelector('input[type="range"][aria-label*="таймкод"]') : null);
      const change=(slider,value)=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,String(value));
        for (const type of ['input','change']) slider.dispatchEvent(new Event(type,{bubbles:true}));
      };
      const progress=!timeline && find('[role="slider"][aria-label*="еремот"],[role="slider"][aria-label*="рогресс"],[role="slider"][aria-label*="seek" i],[role="slider"][aria-label*="озици"],[role="slider"][data-testid*="progress" i]');
      const max=Number(timeline?.max || progress?.getAttribute('aria-valuemax'));
      const normalized=listed && (max===1 || max===100 && Math.abs(listed-100000)>1000);
      const scale=normalized?listed/max:max>86400 || listed && Math.abs(max-listed)<1000 ? 1 : 1000;
      const range=max>0 && (max!==1 && max!==100 || normalized || timeline?.ariaLabel?.includes('таймкод')) ? max*scale : 0;
      const duration=vk && listed ? listed : range || listed;
      const value=Number(timeline?.value ?? progress?.getAttribute('aria-valuenow'));
      // Some Yandex album layouts keep the static label "Воспроизведение"
      // while playing. Use an advancing provider clock when no Audio is exposed.
      const moving=service==='ya' && range && state?.id===id && Number.isFinite(value) &&
        value*scale>state.time && value*scale-state.time<=now-state.at+400 && target?.seek==null;
      const advancedAt=moving?now:state?.id===id?state.advancedAt:undefined;
      const stalled=region && pause && !nativePlaying && !moving && !value;
      const playing=!!(moving || !stalled && pause && (range || nativePlaying || vk && elapsedLabel) ||
        nativePlaying && (service!=='ya' || !resume || now-advancedAt<1400 || navigator.mediaSession?.playbackState==='playing'));
      let measured=range && Number.isFinite(value) ? value*scale :
        elapsedLabel && Math.abs(elapsedLabel-elapsed)>1100 ? elapsedLabel : elapsed;
      // The timecode input can keep the previous song's value indefinitely
      // after the album label changes. Wait for a reset or an advancing clock.
      if (service==='ya' && target?.seek==null && measured>0 &&
          (state && state.id!==id && Math.abs(state.time-measured)<1000 && measured>1000 || state?.stale===measured)) {
        globalThis.sovonBar={id,time:0,playing:false,stale:measured,at:now};
        return {track:id,queue,position:0,duration:listed || duration,playing:false,seekable:false};
      }
      const time=Math.min(duration || Infinity,measured);
      globalThis.sovonBar={id,time,playing,at:now,advancedAt};
      const pos=target?.seek ?? target?.restore ?? target?.position;
      if (range && pos>=0 && pos<=duration && Math.abs(time-pos)>(target?.seek!=null ? 40 : target?.playing ? 650 : 120)) {
        if (timeline) change(timeline,pos/scale);
        else if (progress) {
          const rect=progress.getBoundingClientRect();
          if (rect.width>30) {
            const point={clientX:rect.left+rect.width*pos/duration,clientY:rect.top+rect.height/2};
            press(progress,point);
          }
        }
      }
      const volumeSelector='input[type="range"]:is([aria-label*="ромк"],[aria-label*="volume" i],[class*="volume" i],[data-testid*="volume" i]),[class*="Volume"] input[type="range"],[data-testid*="volume" i] input[type="range"]';
      const volume=find(volumeSelector) || document.querySelector(volumeSelector);
      if (volume && volume!==timeline && typeof level==='number' && !volume.disabled) {
        const max=Number(volume.max || 100);
        if (max>0 && Math.abs(+volume.value/max-level)>.0001) change(volume,level*max);
      }
      if (target?.resumeId===id && resume && !pause && !playing) selectControl(resume);
      const desired=target?.expected===id?target?.desired:target?.playing;
      // The provider can expose Pause while the first range is pending.
      // Only an explicit pause for this exact row can stop that request.
      if (service==='ya' && target?.held) {
        if (target.expected===id && pause && (playing || stalled) &&
            (!target.repeat || !globalThis.heldPauseAt || now-globalThis.heldPauseAt>=800)) {
          globalThis.heldPauseAt=now;
          selectControl(pause);
        }
      } else if (service==='ya' && stalled && target?.expected===id && target.desired===false) {
        selectControl(pause);
      } else if (target?.toggle || (typeof desired==='boolean' && desired!==playing)) {
        const b=playing ? pause || (service!=='ya' && button(id)) || (albumView && nativePlaying && resume) : !pause && resume;
        if (b && (target.toggle || target.desired!=null || !globalThis.barPress || now-globalThis.barPress>1400)) {
          globalThis.barPress=now;
          selectControl(b);
        }
      }
      return {track:id,queue,playing,position:Math.round(time),duration,seekable:!!range,blocked:!!target?.playing && !playing,
        ...(service==='ya' && range && Number.isFinite(value)?{barClock:true}:{}),
        ...(service==='ya' && !target && !playing && !time && idlePlay()?{canResume:true}:{})};
    }
  }
  if (wanted && (id!==wanted || !media)) {
    if (media && !media.paused) media.pause();
    const b=button(wanted);
    const now=performance.now(), prev=globalThis.lastSelection;
    const loading=service==='zv' && id===wanted && globalThis.activeAudio?.networkState===2;
    if (b && !loading && (prev?.id!==wanted || (now-prev.time>3000 && prev.tries<2))) {
      globalThis.lastSelection={id:wanted,time:now,tries:prev?.id===wanted?prev.tries+1:1};
      selectControl(b);
    }
    return {queue,waiting:true,selecting:loading || !!b && now-globalThis.lastSelection.time<2800};
  }
  if (wanted) globalThis.lastSelection=null;
  return {track:id,queue,listed};
}

module.exports = { createMusicPage, musicPageUrl };
