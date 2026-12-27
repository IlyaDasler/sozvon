'use strict';

const musicLinks = require('./renderer/music-links');

function musicPageUrl(raw) {
  const page = musicLinks.parse(raw);
  return page?.service && page.url === raw ? raw : null;
}

// The site renders inside an unprivileged native view. Its cookies never enter
// the chat renderer. Only known providers may persist data for a signed-in profile.
const services=new Map([['Яндекс Музыка','ya'],['VK Музыка','vk'],['Звук','zv'],['Spotify','sp']]);
const homes=new Map([['ya','https://music.yandex.ru/'],['vk','https://vk.ru/music'],['zv','https://zvuk.com/'],['sp','https://open.spotify.com/']]);
function createMusicPage({ WebContentsView, session, BrowserWindow }) {
  const sessions=new Map();
  let player,owner;
  const clearing=new Set();
  const partition=code=>'persist:music-v1-'+owner+'-'+code;
  function account(base,uid) {
    if (Number.isSafeInteger(uid) && uid>0) uid=String(uid);
    let origin;
    try { origin=require('./renderer/server-url').normalizeServerUrl(base); } catch {}
    const next=origin && typeof uid==='string' && uid.length>0 && uid.length<=128
      ? require('node:crypto').createHash('sha256').update(JSON.stringify([origin,uid])).digest('hex') : undefined;
    if (owner!==next) reset();
    owner=next;
  }
  // Only test for a saved sign-in in our own account-scoped partition.
  // Guest cookies, cache entries and a loaded playlist are not evidence of login.
  async function savedLogin(storage,code) {
    const markers={ya:['Session_id'],vk:['remixsid','remixsid6'],zv:['zvuk_session_id'],sp:['sp_dc']};
    const domains={ya:['yandex.ru','yandex.com','yandex.kz','yandex.by','yandex.uz'],vk:['vk.ru','vk.com'],zv:['zvuk.com'],sp:['spotify.com']};
    for (const key of markers[code]) {
      const saved=await storage.cookies.get({name:key,secure:true});
      if (saved.some(c=>domains[code].some(d=>c.domain===d || c.domain.endsWith('.'+d)))) return true;
    }
    return false;
  }
  async function status() {
    if (!owner) return {};
    const profile=owner;
    const entries=await Promise.all([...services.values()].map(async code=>{
      const name=partition(code);
      const bucket=sessions.get(name);
      if (clearing.has(name)) return [code,'checking'];
      if (bucket?.login) return [code,'checking'];
      if (bucket?.state && bucket.state!=='saved') return [code,bucket.state];
      try {
        const storage=bucket?.session || session.fromPartition(name,{cache:code==='zv'});
        return [code,await savedLogin(storage,code)?'saved':'offline'];
      } catch {return [code,'unknown'];}
    }));
    return profile===owner ? Object.fromEntries(entries) : {};
  }
  function connect(code,parent) {
    const home=homes.get(code);
    if (!home || !owner || !parent || parent.isDestroyed() || !BrowserWindow) return false;
    const service=[...services].find(([,id])=>id===code)[0];
    const bucket=bucketFor({service},home);
    if (!bucket) return false;
    if (bucket.login) {bucket.login.focus();return true;}
    const webPreferences={session:bucket.session,nodeIntegration:false,sandbox:true,contextIsolation:true,
      webSecurity:true,webviewTag:false,devTools:false};
    const login=bucket.login=new BrowserWindow({parent,width:900,height:720,autoHideMenuBar:true,title:service,webPreferences});
    const wc=login.webContents;
    let popup,busy=false;
    const check=async()=>{
      if (busy || bucket.login!==login || popup) return;
      busy=true;
      try {
        const here=wc.getURL();
        if (!bucket.origins.has(new URL(here).origin)) return;
        const confirmed=await wc.executeJavaScriptInIsolatedWorld(997,[{code:'('+profileVisible.toString()+')()'}]);
        if (confirmed!==true || bucket.login!==login || popup || wc.getURL()!==here) return;
        bucket.state='connected';
        // Persist the provider's own session before disposing of the sign-in view.
        bucket.session.flushStorageData();
        await bucket.session.cookies.flushStore().catch(()=>{});
        if (bucket.login!==login) return;
        login.destroy();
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
    const timer=setInterval(check,1100);
    wc.on('did-finish-load',check);
    login.once('closed',()=>{
      clearInterval(timer);
      bucket.login=null;
      if (bucket.state!=='connected') bucket.state=undefined;
      if (popup && !popup.isDestroyed()) popup.destroy();
    });
    wc.loadURL(home).catch(err=>{if (err.code!=='ERR_ABORTED' && bucket.login===login) login.destroy();});
    return true;
  }
  async function forget(code) {
    if (!owner || ![...services.values()].includes(code)) return false;
    const name=partition(code);
    if (clearing.has(name)) return false;
    clearing.add(name);
    try {
      if (player?.bucket.name===name || (player?.ephemeral && player.catalogueResource?.startsWith(code+':'))) close();
      sessions.get(name)?.login?.destroy();
      const storage=session.fromPartition(name,{cache:code==='zv'});
      await storage.closeAllConnections();
      await storage.clearData();
      const bucket=sessions.get(name);
      if (bucket) bucket.state=undefined;
      await storage.clearAuthCache();
      await storage.cookies.flushStore();
      return true;
    } catch {return false;}
    finally {clearing.delete(name);}
  }
  function release(bucket) {
    bucket.login?.destroy();
    if (!bucket.name) bucket.session.clearStorageData().catch(()=>{});
    else {
      bucket.session.flushStorageData();
      bucket.session.cookies.flushStore().catch(()=>{});
      bucket.session.removeListener('will-download',bucket.preventDownload);
    }
    bucket.session.closeAllConnections?.().catch(()=>{});
  }
  function close(id) {
    const p=player;
    if (!p || (typeof id==='string' && id!==p.id)) return;
    player=null;
    if (p.bucket.state==='auth') p.bucket.state=undefined;
    p.parent.removeListener('closed',p.dispose);
    if (p.resize) p.parent.removeListener('resize',p.resize);
    if (p.full && !p.wasFull && !p.parent.isDestroyed()) p.parent.setFullScreen(false);
    if (p.popup && !p.popup.isDestroyed()) p.popup.destroy();
    if (!p.parent.isDestroyed()) p.parent.contentView.removeChildView(p.view);
    if (!p.wc.isDestroyed()) p.wc.close({waitForBeforeUnload:false});
    if (p.ephemeral) release(p.bucket);
  }
  function reset() {
    close();
    for (const bucket of sessions.values()) release(bucket);
    sessions.clear();
    owner=undefined;
  }
  function place(id,rect) {
    const p=player;
    if (!p || p.id!==id || p.parent.isDestroyed() || p.wc.isDestroyed()) return;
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
        return;
      }
    }
    p.view.setVisible(false);
    if (p.catalogueResource) p.view.setBounds(catalogueBounds(p.catalogueResource));
  }
  // Yandex mounts album controls only for rows inside the viewport. Keep
  // enough height for a normal album, also after dismissing a challenge.
  function catalogueBounds(resource) {
    return {x:0,y:0,width:1100,height:resource.startsWith('ya:album/')?1820:700};
  }
  function startLoading(p) {
    p.failed=false;
    p.loadingSince=Date.now();
    p.vkEmptySince=null;
    p.emptySince=null;
    p.cdnError=false;
    p.nativePlaying=false;
    p.playing=false;
    p.probe=null;
    if (p.bucket.state!=='connected' && p.bucket.state!=='saved') p.bucket.state=undefined;
  }
  function returnToItem(p) {
    if (player!==p || p.wc.isDestroyed() || p.restoring) return;
    p.signingIn=false;
    p.restoring=true;
    p.restoreReady=true;
    if (p.catalogueResource) startLoading(p);
    p.wc.loadURL(p.url).catch(err=>{if (!p.catalogueResource || err.code!=='ERR_ABORTED') p.failed=true;}).finally(()=>{p.restoring=false;});
  }
  function bucketFor(info,url,temporary=false) {
    const origin=new URL(url).origin;
    const group=info.website ? '' : info.vkVideo ? 'vkv' : info.resource?.startsWith('sp:')?'Spotify':info.service;
    const service=services.get(group);
    const name=!temporary && owner && service ? partition(service) : null;
    if (name && clearing.has(name)) return null;
    const key=name || group+':'+origin;
    if (!temporary && group && sessions.has(key)) return sessions.get(key);
    const origins=new Set([origin]);
    const auth=new Set();
    if (origin==='https://vk.ru' || origin==='https://vkvideo.ru') {
      if (!info.vkVideo) for (const h of ['vk.com','www.vk.ru','m.vk.ru','www.vk.com','m.vk.com']) origins.add('https://'+h);
      auth.add('https://id.vk.com');auth.add('https://id.vk.ru');
      auth.add('https://login.vk.com');auth.add('https://login.vk.ru');
    } else if (origin.startsWith('https://music.yandex.')) {
      for (const h of ['passport.yandex.ru','passport.yandex.com','id.yandex.ru','sso.passport.yandex.ru']) auth.add('https://'+h);
      for (const zone of ['ru','by','kz','com','uz']) origins.add('https://music.yandex.'+zone);
    } else if (origin==='https://open.spotify.com') {
      auth.add('https://accounts.spotify.com');
    } else if (origin==='https://zvuk.com') {
      auth.add('https://id.sber.ru');auth.add('https://online.sberbank.ru');
    }
    const isolated=session.fromPartition(name || 'music-'+require('node:crypto').randomUUID(),{cache:service==='zv'});
    const bucket={session:isolated,origins,auth,name,preventDownload:event=>event.preventDefault()};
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
    isolated.setPermissionRequestHandler((wc,perm,callback,details)=>callback(fullscreen(wc,perm,details?.requestingUrl,details)));
    isolated.on('will-download',bucket.preventDownload);
    if (service==='zv') isolated.webRequest.onErrorOccurred?.(request=>{
      if (player?.bucket===bucket && request.resourceType==='script' && request.error!=='net::ERR_ABORTED' &&
          request.url.startsWith('https://cdn-new.zvuk.com/')) player.cdnError=true;
    });
    isolated.webRequest.onBeforeRequest((request,done)=>{
      let target;
      try {target=new URL(request.url);} catch {return done({cancel:true});}
      if (info.website && request.resourceType!=='mainFrame' && (target.protocol==='data:' ||
          (target.protocol==='blob:' && target.origin===origin))) return done({cancel:false});
      if (service && !['mainFrame','subFrame'].includes(request.resourceType)) {
        if (target.protocol==='blob:' && origins.has(target.origin)) return done({cancel:false});
        if (target.protocol==='data:' && ['image','font','media'].includes(request.resourceType)) return done({cancel:false});
        if (target.protocol==='wss:' && !target.port && !target.username && !target.password &&
            origins.has('https://'+target.hostname)) return done({cancel:false});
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
      done({cancel:main && !origins.has(target.origin) && !auth.has(target.origin)});
    });
    if (group && !temporary) sessions.set(key,bucket);
    return bucket;
  }
  async function open(raw,parent,config,temporary=false) {
    const info=musicLinks.parse(raw) || musicLinks.publicPage(raw);
    const id=config?.id;
    const sync=config && !config.personal;
    if (!info || !parent || parent.isDestroyed() || typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id)) return false;
    if (sync && (typeof config.viewer!=='boolean' || !config.resource ||
        config.resource!==(info.resource || (!config.viewer && info.publicCopy)) ||
        !/^(?:ya|zv|vk|vkv|web):/.test(config.resource))) return false;
    const spotify=info.resource?.startsWith('sp:') && raw===info.url;
    const url=spotify || info.vkVideo ? info.embed : info.website && info.url===raw ? (info.playerUrl || info.url) : musicPageUrl(raw);
    if (!url) return false;
    close();
    const bucket=bucketFor(info,url,temporary);
    if (!bucket) return false;
    const webPreferences={session:bucket.session,nodeIntegration:false,sandbox:true,contextIsolation:true,
      webSecurity:true,webviewTag:false,devTools:false,backgroundThrottling:false};
    const view=new WebContentsView({webPreferences});
    const wc=view.webContents;
    const catalogueResource=info.service ? info.resource || info.publicCopy ||
      ({'VK Музыка':'vk:','Яндекс Музыка':'ya:','Звук':'zv:'})[info.service] : null;
    // Keep a desktop layout for public catalogue rows even when the sign-in surface is closed.
    if (catalogueResource) {
      view.setBounds(catalogueBounds(catalogueResource));
      wc.on('media-started-playing',()=>{p.nativePlaying=true;});
      wc.on('media-paused',()=>{p.nativePlaying=false;});
    }
    if (catalogueResource && config.viewer) wc.setAudioMuted(true);
    const p=player={id,url,catalogueResource,parent,view,wc,bucket,config,viewer:!!config.viewer,ephemeral:temporary || !!info.website,dispose:()=>{if(player===p)close(id);}};
    parent.once('closed',p.dispose);
    view.setVisible(false);
    view.setBorderRadius?.(12);
    parent.contentView.addChildView(view);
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
      if (p.catalogueResource && (details?.isMainFrame ?? _event.isMainFrame) && !(details?.isSameDocument ?? _event.isSameDocument))
        startLoading(p);
      if (p.viewer && p.catalogueResource && details?.isMainFrame!==false) wc.setAudioMuted(true);
    });
    wc.on('did-navigate',()=>{
      if (p!==player || (!bucket.name && !catalogueResource)) return;
      const current=new URL(wc.getURL());
      if (bucket.auth.has(current.origin)) p.signingIn=true;
      else if (p.catalogueResource?.startsWith('zv:') && current.href===p.url) p.signingIn=false;
    });
    wc.on('did-fail-load',(_e,code,_desc,_url,main)=>{
      if (main && code!==-3) {
        p.failed=true;
        if (catalogueResource) {p.restoring=false;p.loadingSince=0;}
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
      if (p!==player || p.popup) return popup.destroy();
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
      if (catalogueResource.startsWith('zv:')) bucket.session.preconnect?.({url:'https://cdn-new.zvuk.com/',numSockets:2});
      // Return the deck immediately. An auth redirect or stalled CDN must not
      // block the renderer's polling loop or make retry inaccessible.
      startLoading(p);
      wc.loadURL(url).catch(err=>{if (err.code!=='ERR_ABORTED') p.failed=true;});
      return true;
    }
    const timer=setTimeout(()=>{if (p===player && !wc.getURL()) close(id);},25000);
    try {
      // A slow analytics frame must not keep the controls locked after DOM ready.
      const ready=new Promise(resolve=>wc.once('dom-ready',resolve));
      await Promise.race([wc.loadURL(url),ready]);
    } catch (error) {
      if (p!==player || error.code!=='ERR_ABORTED' || !wc.getURL()) {close(id);return false;}
    } finally {clearTimeout(timer);}
    return player===p;
  }
  async function clock(id,command) {
    const p=player;
    if (!p || p.id!==id || p.wc.isDestroyed()) return null;
    const {wc,bucket}=p;
    try {
      const resource=p.catalogueResource;
      const follow=resource && p.viewer;
      if (resource && command?.action==='return') {
        // Closing the service panel is a layout change. Keep the current
        // document, playback position and viewer mute state intact.
        const origin=new URL(wc.getURL()).origin;
        if (bucket.auth.has(origin) && !p.popup) returnToItem(p);
        return {waiting:!!p.restoring};
      }
      const muted=command?.muted===true;
      if (!follow || muted || p.audible!==command?.track) wc.setAudioMuted(!!follow || muted);
      if (command?.action==='return') {
        returnToItem(p);
        return {waiting:true};
      }
      if (command?.action==='reload' && (p.ephemeral || resource || p.waiting)) {
        p.failed=false;
        if (resource) returnToItem(p);
        else wc.reload();
        return {waiting:true};
      }
      if (resource && p.loadingSince && !p.failed) {
        const zv=resource.startsWith('zv:');
        if (Date.now()-p.loadingSince<(zv?30000:18000)) return {waiting:true,loading:true};
        p.failed=true;
        p.restoring=false;
      }
      // A stalled Zvuk script can leave a rendered list without a working player.
      // Retry only once, on the original page and never during login or playback.
      if (p.failed && p.cdnError && !p.retried && !p.signingIn && !p.challenge &&
          !p.nativePlaying && !p.playing && !p.popup && wc.getURL()===p.url) {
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
      } else if (command?.action==='toggle') target={toggle:true};
      else if (resource?.startsWith('ya:') && command?.action==='resume' && musicLinks.validTrack(resource,command.track))
        target={resumeId:command.track};
      else if (resource && ['previous','next'].includes(command?.action)) target={move:command.action};
      else if (resource && command?.action==='pick' && musicLinks.validTrack(resource,command.track)) target={move:'pick',track:command.track};
      else if (resource && command?.action==='seek' && Number.isSafeInteger(command.position) &&
          command.position>=0 && command.position<=86400000) target={seek:command.position};
      else if (command?.action) return null;
      if (resource && Number.isFinite(command?.volume) && command.volume>=0 && command.volume<=1) p.volume=command.volume;
      const code='('+pageClock.toString()+')('+JSON.stringify(target)+','+
        (resource ? JSON.stringify(resource.slice(0,2))+',('+catalogue.toString()+')' : 'null,null')+','+JSON.stringify(p.volume??null)+','+(resource?'('+profileVisible.toString()+'),'+Boolean(p.nativePlaying):'null')+')';
      let value;
      if (resource) {
        if (p.probe && !command?.action) return {waiting:true,loading:true};
        const gesture=!!(target?.move || target?.toggle || target?.resumeId);
        const probe=wc.executeJavaScriptInIsolatedWorld(997,[{code}],gesture);
        p.probe=probe;
        let timer;
        try {
          value=await Promise.race([probe,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),4000);})]);
          if (p.probe!==probe) return {waiting:true,loading:true};
          if (!value) {
            p.failed=true;
            probe.then(late=>{if (late && player===p && !wc.isDestroyed() && wc.getURL()===current.href) p.failed=false;},()=>{});
            return {waiting:true,failed:true,cdnError:!!p.cdnError};
          }
        } finally {
          clearTimeout(timer);
          if (p.probe===probe) p.probe=null;
        }
      } else value=await wc.executeJavaScriptInIsolatedWorld(997,[{code}]);
      if (player!==p) return null;
      if (resource && typeof value?.playing==='boolean') p.playing=value.playing;
      if (resource && (value?.auth || value?.challenge)) p.playing=false;
      if (resource && value?.connection) bucket.state=value.connection;
      else if (resource && bucket.state==='auth' && !value?.auth) bucket.state=undefined;
      if (target?.move) return {changed:value?.changed===true,auth:!!value?.auth,challenge:!!value?.challenge};
      p.waiting=!!value?.waiting;
      if (value?.challenge) p.challenge=true;
      if (value?.auth) p.signingIn=true;
      if (p.signingIn && !value?.auth && !value?.challenge && current.pathname!==new URL(p.url).pathname &&
          !wc.isLoadingMainFrame() && !/^\/(?:auth|login|oauth|passport|signin|challenge)(?:\/|$)/i.test(current.pathname)) {
        returnToItem(p);
        return {waiting:true,restoring:true};
      }
      // A signed-in VK layout can return an empty shell for a shared playlist.
      // Try the same link once in memory without touching the saved session.
      // Never retry access denials, sign-in or challenge pages as a guest.
      if (resource?.startsWith('vk:music/playlist/') && bucket.name && !bucket.login &&
          !p.viewer && !target && value?.waiting && !value.denied && !value.auth && !value.challenge &&
          !p.challenge && !p.signingIn && !p.playing && !p.nativePlaying && !value.queue?.length &&
          current.href===p.url && !wc.isLoadingMainFrame()) {
        p.vkEmptySince ??= Date.now();
        if (Date.now()-p.vkEmptySince>=6000) {
          const opened=await open(p.url,p.parent,p.config,true);
          return opened ? {waiting:true,loading:true} : null;
        }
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
      const ready=!value?.challenge && !value?.auth && !wc.isLoadingMainFrame() &&
        (value?.queue?.length || typeof value?.playing==='boolean' || (p.challenge && !resource && value?.hasPlayer));
      const returned=!!(ready && (p.challenge || p.signingIn || p.restoreReady));
      if (returned) {
        p.challenge=p.signingIn=p.restoreReady=false;
      }
      if (follow) {
        p.audible=value?.track && value.track===target.track && !value.waiting ? target.track : '';
        wc.setAudioMuted(muted || !p.audible || !target.playing);
      }
      // Only local display metadata crosses IPC. The room transport sends numeric IDs.
      const label=s=>typeof s==='string' && !/https?:|@|[\\/?=]|[\w-]{28,}|[\u202a-\u202e\u2066-\u2069]/i.test(s)
        ? s.replace(/\s+/g,' ').trim().slice(0,96) : '';
      const details=resource ? {returned,denied:!!value?.denied,cdnError:!!p.cdnError,auth:!!value?.auth,guest:bucket.state==='guest',
        queue:Array.isArray(value?.queue)?value.queue.slice(0,200).filter(r=>musicLinks.validTrack(resource,r?.id))
          .map(r=>({id:r.id,title:label(r.title),artist:label(r.artist)})):[],
        ...(value?.seekable===false?{seekable:false}:{}),
        duration:Number.isSafeInteger(value?.duration) && value.duration>0 && value.duration<=86400000?value.duration:0
      } : {returned};
      if (value?.waiting) return {...details,waiting:true,challenge:!!value.challenge,selecting:!!value.selecting,unmatched:!!value.unmatched};
      if (!value || typeof value.playing!=='boolean' || !Number.isSafeInteger(value.position) ||
          value.position<0 || value.position>86400000) return {waiting:true};
      const track=resource && musicLinks.validTrack(resource,value.track) ? value.track : '';
      return {...details,playing:value.playing,position:value.position,blocked:value.blocked===true,...(track?{track}:{})};
    } catch {
      if (p===player && p.viewer && p.catalogueResource && !wc.isDestroyed()) wc.setAudioMuted(true);
      return player===p?{waiting:true}:null;
    }
  }
  return {open,close,reset,clock,place,account,forget,status,connect};
}

function profileVisible() {
  const visible=s=>Array.from(document.querySelectorAll(s)).some(n=>n.getClientRects().length && getComputedStyle(n).visibility!=='hidden');
  return !visible('input[type="password"],[data-testid="left_menu_login_button"],button[aria-label="Войти"]') &&
    visible('#top_profile_link,[data-testid="top_profile_link"],[data-testid="user-widget-link"],[data-test-id="USER_PROFILE"],[data-testid="profile-button"],header [aria-label="Мой профиль"],[aria-label="Выйти"],[data-testid="user-widget-avatar"],[data-test-id="USER_AVATAR"],[data-testid="HeaderProfileButton"],button[aria-label="Профиль пользователя"]');
}

// Only explicit music transport clicks receive activation. Polls and followers never do.
function pageClock(target,service,identify,level,profile,nativePlaying) {
  const documents=[document];
  if (!service) for (const frame of document.querySelectorAll('iframe')) {
    if (frame.contentDocument && frame.clientWidth>=200 && frame.clientHeight>=100) documents.push(frame.contentDocument);
  }
  const candidates=documents.flatMap(doc=>Array.from(doc.querySelectorAll('audio,video'))).filter(m=>m.readyState>=1 && !m.error && !m.mediaKeys);
  const visible=selector=>Array.from(document.querySelectorAll(selector)).some(n=>n.getClientRects().length && getComputedStyle(n).visibility!=='hidden');
  if (!candidates.length && (visible('iframe[src*="captcha"],[class*="captcha"],[id*="captcha"]') ||
      /я не робот|подтвердите,? что вы человек|verify you are human/i.test(document.body?.innerText?.slice(0,1200)))) {
    return {waiting:true,challenge:true};
  }
  let connection;
  if (service) {
    if (service==='vk' && visible('[data-testid="MusicPlaylistPage_Fallback_AccessDenied"]'))
      return {waiting:true,denied:true};
    const login=service==='ya' && /войдите в аккаунт|войти в аккаунт|войти с яндекс/i.test(document.body?.innerText?.slice(0,800));
    if ((login && visible('[role="dialog"],[aria-modal="true"]')) || visible('input[type="password"],[data-testid="login-form"],[role="dialog"] form[action*="/login"],[role="dialog"] a[href*="passport.yandex."]'))
      return {waiting:true,auth:true,connection:'auth'};
    if (login || visible('[data-testid="left_menu_login_button"],[data-testid="login-button"],[data-test-id="LOGIN_BUTTON"],header a[href*="passport.yandex."],button[aria-label="Войти"]'))
      connection='guest';
    else if (profile())
      connection='connected';
  }
  // Animated covers on music pages are not the audio transport.
  const available=service ? candidates.filter(m=>m.tagName==='AUDIO') : candidates;
  const media=available.find(m=>!m.paused && !m.ended) || available.find(m=>!m.ended);
  let track,queue;
  if (service) {
    const following=typeof target?.playing==='boolean';
    if (following && !target.track) return {waiting:true,unmatched:true,connection};
    const result=identify(service,media,target?.track,target?.move,nativePlaying,target,level);
    if (target?.move || result.waiting || typeof result.playing==='boolean') return {...result,connection};
    track=result.track;
    queue=result.queue;
    if (media && typeof level==='number' && media.volume!==level) media.volume=level;
    if (target?.resumeId) {
      if (target.resumeId===track && media?.paused && !nativePlaying) media.play().catch(()=>{});
      target=null;
    }
  }
  if (!media) return {waiting:true,queue,connection,hasPlayer:!!document.querySelector('video,audio,iframe[allowfullscreen]')};
  let blocked=false;
  if (service && target?.track && Number.isFinite(media.duration) && target.position>=media.duration*1000) {
    if (!media.paused) media.pause();
    return {waiting:true};
  }
  if (target?.seek!=null) {
    const t=target.seek/1000;
    for (let i=0;i<media.seekable.length;i++) {
      if (t>=media.seekable.start(i) && t<=media.seekable.end(i)) {media.currentTime=t;break;}
    }
  } else if (target?.toggle) {
    if (media.paused) media.play().catch(()=>{});
    else media.pause();
  } else if (target) {
    if (!target.playing && !media.paused) media.pause();
    const t=target.position/1000;
    if (!media.seeking && Number.isFinite(media.duration) && t<media.duration &&
        Math.abs(media.currentTime-t)>(service?(target.playing?0.65:0.12):1.2) && media.seekable.length &&
        t>=media.seekable.start(0) && t<=media.seekable.end(media.seekable.length-1)) media.currentTime=t;
    if (target.playing && media.paused) {
      if (!globalThis.pendingPlay) {
        globalThis.pendingPlay=true;
        media.play().catch(()=>{}).finally(()=>{globalThis.pendingPlay=false;});
      }
      blocked=media.paused;
    }
  }
  return {track,queue,connection,duration:Math.round(media.duration*1000),position:Number.isFinite(media.duration)?Math.round(media.currentTime*1000):0,
    playing:!media.paused && !media.ended && media.readyState>=3,blocked};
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
    return (title && number(title)) || (wrapper && number(wrapper)) || undefined;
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
  const bar='[data-testid="MusicPlayer"],[data-testid="MusicPlayerDesktop"],[data-testid="player"],[data-test-id="player"],[class*="PlayerBar"],[class*="PlayerBarDesktop"],[class*="PlayerControls_root"],[class*="PlayerTrackMeta"],[class*="PlayerDesktop"],[class*="PlayerTrack"],.top_audio_player,.audio_page_player,footer';
  const play='[data-testid="audiorow-tappable"],[data-testid="audio_row_play_button"],[data-testid="MusicTrackRow_PlaybackControls"],button[aria-label*="лушать"],button[aria-label*="оспроизвести"],button[aria-label="Play" i],button[title="Play" i],button[title*="лушать"],[data-testid="play"],[data-test-id="play"],.audio_row__play_btn,.audio_row__play,button[class*="PlayButton"],[role="button"][class*="PlayButton"],button[aria-label*="грать"],button[aria-label*="ключить трек"],button[aria-label="Включить"],button[aria-label^="Воспроизведение"],button[aria-label^="Play " i],button[title*="оспроизвести"]'+(service==='zv'?',button[class*="Cover_playButton"]':'');
  function control(node, selector) {
    if (!node) return;
    return Array.from(node.querySelectorAll(selector)).find(b=>!b.disabled && b.getAttribute('aria-disabled')!=='true' &&
      !b.closest('a,form,[inert],[disabled],[aria-disabled="true"]') && b.getClientRects().length &&
      (getComputedStyle(b).visibility==='visible' || (selector===play && node.getClientRects().length &&
        b.matches('button[class*="Cover_playButton"],button[aria-label^="Воспроизведение"],.audio_row__play_btn,[data-testid="MusicTrackRow_PlaybackControls"]'))));
  }
  const player=Array.from(document.querySelectorAll(bar));
  const move=dir=>player.map(b=>control(b,dir==='next'
    ? 'button[aria-label*="Следующ" i],button[title*="Следующ" i],button[aria-label*="next" i],.top_audio_player_next,[data-testid="next"]'
    : 'button[aria-label*="Предыдущ" i],button[title*="Предыдущ" i],button[aria-label*="prev" i],.top_audio_player_prev,[data-testid="previous"]')).find(Boolean);
  let id=media && number(media);
  if (!id) id=player.map(inside).find(Boolean);
  if (!id) for (const mark of document.querySelectorAll(current)) {
    id=inside(mark) || inside(mark.closest(row));
    if (id) break;
  }
  let entries;
  const rows=()=>{
    if (entries) return entries;
    entries=new Map();
    for (const n of document.querySelectorAll(ids)) {
      const key=vkTrack(n) || number(n);
      if (!key || entries.has(key) || n.closest(bar)) continue;
      let container=n.closest(row) || n.parentElement?.closest('[class*="Track"],[class*="track"]');
      // A title link can sit inside a nested component, with Play on a sibling.
      for (let depth=0;container && depth<4;depth++,container=container.parentElement) {
        if (inside(container)!==key) break;
        if (container.querySelector(play)) {entries.set(key,container);break;}
      }
    }
    return entries;
  };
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
    const more=control(document,'[data-testid="audiolistitems-expandbutton"]');
    if (more && /^(Показать все|Показать ещё)$/i.test(more.innerText?.trim())) {
      globalThis.expandedTracks=true;
      more.click();
    }
  }
  const button=key=>control(rows().get(key),play);
  function press(b) {
    // Some music controls start on pointerdown, others on click.
    for (const type of ['pointerdown','mousedown','pointerup','mouseup']) {
      const EventType=type.startsWith('pointer')?PointerEvent:MouseEvent;
      b.dispatchEvent(new EventType(type,{bubbles:true,cancelable:true,buttons:type.endsWith('down')?1:0,pointerType:'mouse'}));
      if (!b.isConnected) return;
    }
    b.click();
  }
  if (action) {
    let b=action==='pick'?button(wanted):move(action);
    if (!b && id && action!=='pick') {
      const list=Array.from(rows().keys()),index=list.indexOf(id);
      if (index!==-1) b=button(list[index+(action==='next'?1:-1)]);
    }
    if (b) press(b);
    return {changed:!!b};
  }
  const queue=[];
  for (const [key,node] of rows()) {
    const title=node.querySelector('[data-testid="MusicTrackRow_Title"],.audio_row__title_inner,.audio_row__title,[data-testid="track-title"],[class*="Track_title"],a[href*="/track/"],a[href^="/audio"]');
    const artist=node.querySelector('[data-testid="MusicTrackRow_Authors"],.audio_row__performers,[data-testid="track-artist"],[class*="Track_artist"],a[href*="/artist/"]');
    queue.push({id:key,title:title?.textContent?.trim().slice(0,96),artist:artist?.textContent?.trim().slice(0,96)});
    if (queue.length===200) break;
  }
  // A provider can play a detached Audio object. Only trust the provider's
  // current track and transport, never infer success from a click alone.
  if (!media && id && (!wanted || id===wanted)) {
    const find=selector=>player.map(b=>control(b,selector)).find(Boolean);
    const pause=find('button[aria-label^="Пауза"],button[aria-label^="Pause" i],button[title^="Пауза"],[data-testid="pause"]');
    const resume=find(play);
    const state=globalThis.sovonBar;
    if (pause || nativePlaying || resume || state?.id===id) {
      const now=performance.now();
      const elapsed=state?.id===id ? state.time+(state.playing ? now-state.at : 0) : 0;
      const timeline=find('input[type="range"][aria-label*="таймкод"],input[type="range"][aria-label*="еремот"],input[type="range"][aria-label*="озици"],input[type="range"][aria-label*="seek" i]') ||
        (service==='ya' ? document.querySelector('input[type="range"][aria-label*="таймкод"]') : null);
      const change=(slider,value)=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,String(value));
        for (const type of ['input','change']) slider.dispatchEvent(new Event(type,{bubbles:true}));
      };
      const max=Number(timeline?.max);
      const scale=max>86400 ? 1 : 1000;
      const range=max>100 || (max>1 && timeline.ariaLabel?.includes('таймкод')) ? max*scale : 0;
      const stamp=service==='ya' && rows().get(id)?.querySelector('[class*="CommonControlsBar_duration"]')?.textContent?.trim();
      const parts=stamp && /^(\d{1,3}):([0-5]\d)$/.exec(stamp);
      const duration=range || (parts ? (+parts[1]*60 + +parts[2])*1000 : 0);
      // A buffering album row already has a Pause icon at 0:00. Do not start
      // the room clock until playback or a usable transport confirms it.
      const playing=!!(pause && range || nativePlaying && (pause || !resume));
      const time=range ? +timeline.value*scale : Math.min(duration || Infinity,elapsed);
      globalThis.sovonBar={id,time,playing,at:now};
      const pos=target?.seek ?? target?.position;
      if (range && pos>=0 && pos<=duration && Math.abs(time-pos)>650) change(timeline,pos/scale);
      const volume=find('input[type="range"][aria-label*="ромк"],input[type="range"][aria-label*="volume" i]');
      if (volume && typeof level==='number' && +volume.max>0 && Math.abs(+volume.value/+volume.max-level)>.01)
        change(volume,level*volume.max);
      if (target?.resumeId===id && resume && !pause && !nativePlaying) press(resume);
      if (target?.toggle || (typeof target?.playing==='boolean' && target.playing!==playing)) {
        const b=playing ? pause : !pause && resume;
        if (b && (target.toggle || !globalThis.barPress || now-globalThis.barPress>1400)) {
          globalThis.barPress=now;
          press(b);
        }
      }
      return {track:id,queue,playing,position:Math.round(time),duration,seekable:!!range,blocked:!!target?.playing && !playing};
    }
  }
  if (wanted && (id!==wanted || !media)) {
    if (media && !media.paused) media.pause();
    const b=button(wanted);
    const now=performance.now(), prev=globalThis.lastSelection;
    if (b && (prev?.id!==wanted || (now-prev.time>3000 && prev.tries<2))) {
      globalThis.lastSelection={id:wanted,time:now,tries:prev?.id===wanted?prev.tries+1:1};
      press(b);
    }
    return {queue,waiting:true,selecting:!!b && now-globalThis.lastSelection.time<2800};
  }
  if (wanted) globalThis.lastSelection=null;
  return {track:id,queue};
}

module.exports = { createMusicPage, musicPageUrl };
