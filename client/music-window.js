'use strict';

const musicLinks = require('./renderer/music-links');

function musicPageUrl(raw) {
  const page = musicLinks.parse(raw);
  return page?.service && page.url === raw ? raw : null;
}

// Only the service's own page plays audio. No preload, shared cookies or access to the voice stream.
function createMusicPage({ BrowserWindow, session }) {
  let player, transport;
  // Only a bounded play state crosses the sandbox. Never read a media URL,
  // account data, document text or storage from a remote page.
  async function clock(id,command) {
    const child=player, binding=transport;
    if (!child || child.isDestroyed() || !binding || binding.id!==id) return null;
    const wc=child.webContents;
    try {
      if (!binding.origins.has(new URL(wc.getURL()).origin)) return null;
      let target=null;
      if (binding.viewer) {
        if (!command || typeof command.playing!=='boolean' || !Number.isSafeInteger(command.position) ||
            command.position<0 || command.position>86500000) return null;
        target={playing:command.playing,position:command.position};
      }
      wc.setAudioMuted(command?.muted===true);
      const code='('+pageClock.toString()+')('+JSON.stringify(target)+')';
      const value=await wc.executeJavaScriptInIsolatedWorld(997,[{code}]);
      if (child!==player || binding!==transport) return null;
      if (!value || typeof value.playing!=='boolean' || !Number.isSafeInteger(value.position) ||
          value.position<0 || value.position>86400000) return {waiting:true};
      return {playing:value.playing,position:value.position,blocked:value.blocked===true};
    } catch {return child===player?{waiting:true}:null;}
  }
  function close(id) {
    if (typeof id==='string' && id!==transport?.id) return;
    transport=null;
    if (player && !player.isDestroyed()) player.destroy();
    player = null;
  }
  async function open(raw, parent, sync) {
    const info=sync?.resource?.startsWith('web:')?musicLinks.publicPage(raw):musicLinks.parse(raw);
    if (sync && (!/^[a-f0-9-]{36}$/.test(sync.id) || typeof sync.viewer!=='boolean' ||
        !info?.resource || info.resource!==sync.resource || !/^(?:ya|zv|vk|vkv|web):/.test(info.resource))) return false;
    const url = sync && info.vkVideo ? info.embed : info?.website ? info.url : musicPageUrl(raw);
    if (!url || !parent || parent.isDestroyed()) return false;
    if (!sync && !transport && player && !player.isDestroyed() && player.webContents.getURL() === url) {
      player.show();
      return true;
    }
    close();
    const origin=new URL(url).origin;
    // The VK music site redirects between its regional hosts. Keep sign-in and
    // external redirect targets outside this temporary, unprivileged session.
    const allowedOrigins=new Set([origin]);
    if (origin==='https://vk.com') {
      for (const host of ['vk.ru','www.vk.ru','m.vk.ru','www.vk.com','m.vk.com']) allowedOrigins.add('https://'+host);
    }
    const isolated = session.fromPartition('music-' + require('node:crypto').randomUUID(), { cache: false });
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.on('will-download', event => event.preventDefault());
    isolated.webRequest.onBeforeRequest((request, done) => {
      if (info.website) {
        const {previewableUrl,hostIsPublic}=require('./link-preview');
        const target=previewableUrl(request.url);
        if (!target || target.protocol!=='https:' || target.port ||
            (request.resourceType==='mainFrame' && target.href!==url)) return done({cancel:true});
        hostIsPublic(target).then(ok=>done({cancel:!ok}),()=>done({cancel:true}));
        return;
      }
      if (request.resourceType !== 'mainFrame') return done({});
      let allowed = false;
      try {
        const target=new URL(request.url);
        allowed=target.protocol==='https:' && !target.username && !target.password && allowedOrigins.has(target.origin);
      } catch {}
      done({cancel: !allowed});
    });
    const child = new BrowserWindow({
      parent, width: 900, height: 660, show: false, title: info.site+(sync?(sync.viewer?' · Вслед за ведущим':' · Вы ведущий'):' · Только у тебя'),
      backgroundColor: '#171622', autoHideMenuBar: true,
      webPreferences: {
        session: isolated, nodeIntegration: false, sandbox: true, contextIsolation: true,
        webSecurity: true, webviewTag: false, devTools: false,
      },
    });
    player = child;
    if (sync) transport={id:sync.id,viewer:sync.viewer,origins:allowedOrigins};
    if (info.website) {
      child.webContents.on('will-navigate',e=>e.preventDefault());
      child.webContents.on('will-redirect',e=>e.preventDefault());
    }
    child.setMenu(null);
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.on('page-title-updated', event => event.preventDefault());
    child.once('closed', () => {
      if (player === child) player = null;
      isolated.clearStorageData().catch(() => {});
    });
    child.webContents.once('render-process-gone', () => { if (player === child) close(); });
    try {
      const timer=setTimeout(()=>{if(player===child) close();},20000);
      try {
        await child.loadURL(url);
      } catch (error) {
        // A same-service redirect can replace the pending navigation.
        if (error.code!=='ERR_ABORTED' || player!==child || child.isDestroyed() ||
            !allowedOrigins.has(new URL(child.webContents.getURL()).origin)) throw error;
      } finally { clearTimeout(timer); }
      if (player !== child || child.isDestroyed()) return false;
      child.show();
      return true;
    } catch {
      if (player === child) close();
      return false;
    }
  }
  return { open, close, clock };
}

// Evaluated only in a dedicated isolated world, without a bridge or user activation.
function pageClock(target) {
  const candidates=Array.from(document.querySelectorAll('audio,video')).filter(m=>m.readyState>=1 && !m.error && !m.mediaKeys);
  const media=candidates.find(m=>!m.paused && !m.ended) || candidates.find(m=>!m.ended);
  if (!media) return null;
  let blocked=false;
  if (target) {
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
