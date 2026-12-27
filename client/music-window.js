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
    const isolated = session.fromPartition('music-' + require('node:crypto').randomUUID(), { cache: false });
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.on('will-download', event => event.preventDefault());
    isolated.webRequest.onBeforeRequest((request, done) => {
      if (request.resourceType !== 'mainFrame') return done({});
      let allowed = false;
      try { allowed = new URL(request.url).origin === origin; } catch {}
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
      try { await child.loadURL(url); } finally { clearTimeout(timer); }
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
