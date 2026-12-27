'use strict';

const musicLinks = require('./renderer/music-links');

function musicPageUrl(raw) {
  const page = musicLinks.parse(raw);
  return page?.service && page.url === raw ? raw : null;
}

// The site renders inside an unprivileged native view. Its cookies never enter
// the chat renderer. Known providers reuse one in-memory session until sign-out.
function createMusicPage({ WebContentsView, session }) {
  const sessions=new Map();
  let player;
  function release(bucket) {
    bucket.session.clearStorageData().catch(()=>{});
    bucket.session.closeAllConnections?.().catch(()=>{});
  }
  function close(id) {
    const p=player;
    if (!p || (typeof id==='string' && id!==p.id)) return;
    player=null;
    p.parent.removeListener('closed',p.dispose);
    if (p.popup && !p.popup.isDestroyed()) p.popup.destroy();
    if (!p.parent.isDestroyed()) p.parent.contentView.removeChildView(p.view);
    if (!p.wc.isDestroyed()) p.wc.close({waitForBeforeUnload:false});
    if (p.ephemeral) release(p.bucket);
  }
  function reset() {
    close();
    for (const bucket of sessions.values()) release(bucket);
    sessions.clear();
  }
  function place(id,rect) {
    const p=player;
    if (!p || p.id!==id || p.parent.isDestroyed() || p.wc.isDestroyed()) return;
    const [maxW,maxH]=p.parent.getContentSize();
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
  }
  function bucketFor(info,url) {
    const origin=new URL(url).origin;
    const group=info.website ? '' : info.vkVideo ? 'vkv' : info.service;
    const key=group+':'+origin;
    if (group && sessions.has(key)) return sessions.get(key);
    const origins=new Set([origin]);
    const auth=new Set();
    if (origin==='https://vk.ru' || origin==='https://vkvideo.ru') {
      if (!info.vkVideo) for (const h of ['vk.com','www.vk.ru','m.vk.ru','www.vk.com','m.vk.com']) origins.add('https://'+h);
      auth.add('https://id.vk.com');auth.add('https://id.vk.ru');
      auth.add('https://login.vk.com');auth.add('https://login.vk.ru');
    } else if (origin.startsWith('https://music.yandex.')) {
      for (const h of ['passport.yandex.ru','passport.yandex.com','id.yandex.ru','sso.passport.yandex.ru']) auth.add('https://'+h);
      origins.add('https://music.yandex.ru');
    } else if (origin==='https://zvuk.com') {
      auth.add('https://id.sber.ru');auth.add('https://online.sberbank.ru');
    }
    const isolated=session.fromPartition('music-'+require('node:crypto').randomUUID(),{cache:false});
    const bucket={session:isolated,origins,auth};
    isolated.setPermissionCheckHandler(()=>false);
    isolated.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
    isolated.on('will-download',event=>event.preventDefault());
    isolated.webRequest.onBeforeRequest((request,done)=>{
      let target;
      try {target=new URL(request.url);} catch {return done({cancel:true});}
      if (target.protocol!=='https:' || target.port || target.username || target.password) return done({cancel:true});
      const main=request.resourceType==='mainFrame';
      if (info.website) {
        const {previewableUrl,hostIsPublic}=require('./link-preview');
        if ((main && target.origin!==origin) || !previewableUrl(target.href)) return done({cancel:true});
        hostIsPublic(target).then(ok=>done({cancel:!ok}),()=>done({cancel:true}));
        return;
      }
      done({cancel:main && !origins.has(target.origin) && !auth.has(target.origin)});
    });
    if (group) sessions.set(key,bucket);
    return bucket;
  }
  async function open(raw,parent,config) {
    const info=musicLinks.parse(raw) || musicLinks.publicPage(raw);
    const id=config?.id;
    const sync=config && !config.personal;
    if (!info || !parent || parent.isDestroyed() || typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id)) return false;
    if (sync && (typeof config.viewer!=='boolean' || !config.resource ||
        config.resource!==(info.resource || (!config.viewer && info.publicCopy)) ||
        !/^(?:ya|zv|vk|vkv|web):/.test(config.resource))) return false;
    const url=info.vkVideo ? info.embed : info.website && info.url===raw ? info.url : musicPageUrl(raw);
    if (!url) return false;
    close();
    const bucket=bucketFor(info,url);
    const webPreferences={session:bucket.session,nodeIntegration:false,sandbox:true,contextIsolation:true,
      webSecurity:true,webviewTag:false,devTools:false,backgroundThrottling:false};
    const view=new WebContentsView({webPreferences});
    const wc=view.webContents;
    const p=player={id,parent,view,wc,bucket,viewer:!!config.viewer,ephemeral:!!info.website,dispose:()=>close(id)};
    parent.once('closed',p.dispose);
    view.setVisible(false);
    view.setBorderRadius?.(12);
    parent.contentView.addChildView(view);
    wc.on('will-navigate',(event,target)=>{
      let origin;
      try {origin=new URL(typeof target==='string'?target:event.url).origin;} catch {}
      if (!bucket.origins.has(origin) && !bucket.auth.has(origin)) event.preventDefault();
    });
    wc.setWindowOpenHandler(({url:next})=>{
      // Only a provider's sign-in window may leave the embedded surface.
      try {
        const dest=new URL(next);
        if (p===player && !dest.username && !dest.password && bucket.auth.has(dest.origin) && !p.popup)
          return {action:'allow',overrideBrowserWindowOptions:{parent,autoHideMenuBar:true,width:540,height:720,webPreferences}};
      } catch {}
      return {action:'deny'};
    });
    wc.on('did-create-window',popup=>{
      if (p!==player || p.popup) return popup.destroy();
      p.popup=popup;
      popup.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      popup.once('closed',()=>{p.popup=null;});
    });
    wc.once('render-process-gone',p.dispose);
    wc.once('destroyed',p.dispose);
    const timer=setTimeout(()=>{if (p===player && !wc.getURL()) close(id);},25000);
    try {
      await wc.loadURL(url);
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
      wc.setAudioMuted(command?.muted===true);
      if (!bucket.origins.has(new URL(wc.getURL()).origin)) return {waiting:true,auth:true};
      let target=null;
      if (p.viewer) {
        if (typeof command?.playing!=='boolean' || !Number.isSafeInteger(command.position) ||
            command.position<0 || command.position>86500000) return null;
        target={playing:command.playing,position:command.position};
      } else if (command?.action==='toggle') target={toggle:true};
      const code='('+pageClock.toString()+')('+JSON.stringify(target)+')';
      const value=await wc.executeJavaScriptInIsolatedWorld(997,[{code}]);
      if (player!==p) return null;
      if (!value || typeof value.playing!=='boolean' || !Number.isSafeInteger(value.position) ||
          value.position<0 || value.position>86400000) return {waiting:true};
      return {playing:value.playing,position:value.position,blocked:value.blocked===true};
    } catch {return player===p?{waiting:true}:null;}
  }
  return {open,close,reset,clock,place};
}

// Evaluated only in a dedicated isolated world, without a bridge or user activation.
function pageClock(target) {
  const candidates=Array.from(document.querySelectorAll('audio,video')).filter(m=>m.readyState>=1 && !m.error && !m.mediaKeys);
  const media=candidates.find(m=>!m.paused && !m.ended) || candidates.find(m=>!m.ended);
  if (!media) return null;
  let blocked=false;
  if (target?.toggle) {
    if (media.paused) media.play().catch(()=>{});
    else media.pause();
  } else if (target) {
    if (!target.playing && !media.paused) media.pause();
    const t=target.position/1000;
    if (!media.seeking && Number.isFinite(media.duration) && t<media.duration &&
        Math.abs(media.currentTime-t)>1.2 && media.seekable.length &&
        t>=media.seekable.start(0) && t<=media.seekable.end(media.seekable.length-1)) media.currentTime=t;
    if (target.playing && media.paused) {
      if (!globalThis.pendingPlay) {
        globalThis.pendingPlay=true;
        media.play().catch(()=>{}).finally(()=>{globalThis.pendingPlay=false;});
      }
      blocked=media.paused;
    }
  }
  return {position:Number.isFinite(media.duration)?Math.round(media.currentTime*1000):0,
    playing:!media.paused && !media.ended && media.readyState>=3,blocked};
}

module.exports = { createMusicPage, musicPageUrl };
