'use strict';
const {BrowserWindow,screen}=require('electron');
const path=require('node:path');
const {restoreBounds}=require('./window-state');
const {isTrustedLocalNavigation}=require('./navigation-policy');

function createPipWindow(win,saved,show=true) {
  const pipEntry=path.join(__dirname,'renderer','pip.html');
  const main = win && !win.isDestroyed() ? win.getBounds() : { x: 100, y: 100, width: 1100, height: 720 };
  const bounds = restoreBounds(saved, screen.getAllDisplays().map(d => d.workArea), { width:240, height:150 }) || {};
  const pipWin = new BrowserWindow({
    show,
    icon: path.join(__dirname, 'renderer', 'app-icon.png'),
    width: Math.max(240, Math.round(bounds.width || 480)),
    height: Math.max(150, Math.round(bounds.height || 300)),
    x: Number.isFinite(bounds.x) ? Math.round(bounds.x) : main.x + 60,
    y: Number.isFinite(bounds.y) ? Math.round(bounds.y) : main.y + 60,
    minWidth: 240,
    minHeight: 150,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    backgroundColor: '#07080c',
    title: 'Созвон — трансляция',
    webPreferences: {
      preload: path.join(__dirname, 'preload-pip.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  // Windows may drop the topmost flag while the owner exits fullscreen.
  pipWin.on('show', () => {
    if (!pipWin.isDestroyed()) pipWin.setAlwaysOnTop(true, 'screen-saver');
  });
  pipWin.once('ready-to-show', () => {
    if (!show || pipWin.isDestroyed()) return;
    if (!pipWin.isVisible()) pipWin.showInactive();
    pipWin.setAlwaysOnTop(true, 'screen-saver');
  });
  pipWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  pipWin.webContents.on('will-navigate', (event, url) => {
    if (isTrustedLocalNavigation(url, pipEntry)) return;
    event.preventDefault();
  });
  return pipWin;
}
module.exports={createPipWindow};
