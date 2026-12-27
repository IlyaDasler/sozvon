'use strict';

const musicLinks = require('./renderer/music-links');

function musicPageUrl(raw) {
  const page = musicLinks.parse(raw);
  return page?.service && page.url === raw ? raw : null;
}

// Only the service's own page plays audio. No preload, shared cookies or access to the voice stream.
function createMusicPage({ BrowserWindow, session }) {
  let player;
  function close() {
    if (player && !player.isDestroyed()) player.destroy();
    player = null;
  }
  async function open(raw, parent) {
    const url = musicPageUrl(raw);
    if (!url || !parent || parent.isDestroyed()) return false;
    if (player && !player.isDestroyed() && player.webContents.getURL() === url) {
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
      if (request.resourceType !== 'mainFrame') return done({});
      let allowed = false;
      try {
        const target=new URL(request.url);
        allowed=target.protocol==='https:' && !target.username && !target.password && allowedOrigins.has(target.origin);
      } catch {}
      done({cancel: !allowed});
    });
    const child = new BrowserWindow({
      parent, width: 900, height: 660, show: false, title: musicLinks.parse(url).service+' · Только у тебя',
      backgroundColor: '#171622', autoHideMenuBar: true,
      webPreferences: {
        session: isolated, nodeIntegration: false, sandbox: true, contextIsolation: true,
        webSecurity: true, webviewTag: false, devTools: false,
      },
    });
    player = child;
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
  return { open, close };
}

module.exports = { createMusicPage, musicPageUrl };
