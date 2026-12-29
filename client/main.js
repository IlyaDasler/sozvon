const {
  guardConsoleStream,
  guardConsoleMethods,
  guardUncaughtConsoleEpipe,
  writeMainError,
  writeUpdateStatus,
  writeStartupReady,
} = require('./main-log');

// Attach one EPIPE-safe listener before Electron or application modules can log.
guardConsoleStream(process.stdout);
guardConsoleStream(process.stderr);
guardConsoleMethods(console);
guardUncaughtConsoleEpipe(process);

const { execFile, spawn } = require('node:child_process');
const { app, BrowserWindow, WebContentsView, Menu, Tray, desktopCapturer, dialog, globalShortcut, ipcMain, nativeTheme, powerMonitor, protocol, screen, session, shell, systemPreferences } = require('electron');
const { applyRuntimeSecurityPolicy } = require('./runtime-security-policy');
applyRuntimeSecurityPolicy(process.env, app.isPackaged);
require('./windows-app-id').applyWindowsAppId(app);
const path = require('node:path');
const fs = require('node:fs');
const { openExternalSafely } = require('./external-open');
const { profileUserDataPath } = require('./profile-path');
const { getLiveWebContents, safeWebContentsExecute, safeWebContentsOnce, safeWindowSend } = require('./webcontents-send');

// Electron can route console.warn/error through a launcher pipe that is already closed.
// Install the guards before loading app modules so a harmless EPIPE cannot trigger a modal.
const { isTrustedIpcEvent, trustedIpcMain } = require('./ipc-policy');
let win;
let mainRendererLoadFailed = false;
const rendererEntry = path.join(__dirname, 'renderer', 'index.html');
const startupErrorEntry = path.join(__dirname, 'renderer', 'startup-error.html');
const pipEntry = path.join(__dirname, 'renderer', 'pip.html');
const isTrustedMainIpc = (event) => isTrustedIpcEvent(event, getLiveWebContents(win), rendererEntry);
const mainIpc = trustedIpcMain(ipcMain, isTrustedMainIpc);
const musicPage = require('./music-window').createMusicPage({ WebContentsView, session, BrowserWindow,
  browser:require('./media-browser').createMediaBrowser({root:()=>app.getPath('userData')}),
  startBrowserTab: (offer,stop,url,owner,engine='builtin') => engine==='builtin'
    ? require('./browser-tab-server').start(offer,local=>shell.openExternal(local),stop)
    : require('./browser-video').start({offer,stop,url,owner,engine,root:app.getPath('userData')}),
  async confirmPresentation(parent) {
    const result=await dialog.showMessageBox(parent,{
      type:'question',title:'Показ вкладки Mover',buttons:['Отмена','Начать показ'],defaultId:0,cancelId:0,
      message:'Показать вкладку Mover со звуком участникам голосовой комнаты?',
      detail:'Участники увидят всё внутри этой вкладки, включая меню и уведомления сайта. Рабочий стол и звук других приложений останутся приватными. Показывай только материалы, которыми можно делиться.'
    });
    return result.response===1;
  }
});
mainIpc.handle('music-page:connect', (_event, code) => musicPage.connect(code, win));
mainIpc.handle('music-page:last', () => musicPage.lastPlaylist());
mainIpc.handle('music-page:library', (_event, change) => musicPage.library(change));
mainIpc.handle('music-page:status', () => musicPage.status());
mainIpc.handle('music-page:browsers', () => musicPage.browserProfiles());
mainIpc.handle('music-page:select-browser', (_event,key) => musicPage.selectBrowser(key));
mainIpc.handle('music-page:browser-audio', (event,id,offer) => musicPage.browserMusicSource(id,event.sender,offer));
mainIpc.handle('music-page:clear-cache', () => musicPage.clearCache());
mainIpc.handle('music-page:forget', (_event, code) => musicPage.forget(code));
mainIpc.on('music-page:bounds', (_event,id,rect) => musicPage.place(id,rect));
mainIpc.handle('music-page:open', (_event, url, sync) => musicPage.open(url, win, sync));
mainIpc.on('music-page:close', (_event, id, handoff) => musicPage.close(id, handoff));
mainIpc.handle('music-page:clock', (_event,id,state) => musicPage.clock(id,state));
mainIpc.handle('music-page:audio', (event,id) => musicPage.audioSource(id,event.sender));
mainIpc.handle('music-page:video', (event,id,session,offer) => musicPage.videoSource(id,event.sender,session,offer));
mainIpc.handle('music-page:present', (event,id,key) => musicPage.presentVideo(id,event.sender,key));
mainIpc.handle('music-page:browser', (event,id,key,offer) => musicPage.browserSource(id,event.sender,key,offer));
mainIpc.handle('music-page:browser-playing', (event,id,key,playing) => musicPage.browserPlaying(id,event.sender,key,playing));
mainIpc.on('music-page:stop-browser', (event,id,key) => musicPage.stopBrowser(id,event.sender,key));
mainIpc.on('music-page:stop-video', (event,id,session) => musicPage.stopVideo(id,event.sender,session));
mainIpc.handle('music-page:linked', (_event,code) => musicPage.linked(code));
// Бета живёт в отдельном профиле и не мешает установленной версии: их можно держать открытыми
// одновременно, настройки и сессии не пересекаются
const IS_BETA = /beta/i.test(app.getVersion());
if (IS_BETA) {
  try {
    app.setPath('userData', path.join(app.getPath('appData'), 'Sozvon Beta'));
  } catch {}
}
// userData may be changed below for beta or --profile launches. Resolve it
// when logging so early EPIPE diagnostics stay inside the active profile.
const reportEarlyMainError = (context, error) =>
  writeMainError(path.join(app.getPath('userData'), 'main.log'), context, error);
guardConsoleMethods(console, undefined, (error, method) => reportEarlyMainError(`console.${method} EPIPE`, error));
const { autoUpdater } = require('electron-updater');
const { findTelegramDesktop, webTelegramUrl } = require('./telegram-open');
const { listenForOAuth, openOAuthWindow, opensInApp } = require('./oauth-loopback');
const { parseBinding } = require('./renderer/ptt-keys');
const { offerRemoveOldCopy, repairShortcuts } = require('./install-repair');
const { applyPermissions } = require('./permissions');
const { fetchPreview, fetchPreviewAsset } = require('./link-preview');
const { restoreBounds, readState, trackWindow } = require('./window-state');
const { runStartup, CHECK_TIMEOUT_MS, WINDOW_LOAD_TIMEOUT_MS, revealWindowWithWatchdog, canAutoInstall, createRendererRecovery } = require('./startup');
const rendererRecovery = createRendererRecovery(() => {
  if (!win || win.isDestroyed()) return;
  return win.loadFile(startupErrorEntry);
});
const { registerNativeScreen, stopNativeScreen } = require('./screen-native');
const { registerVault } = require('./vault');
const { registerIdentityVault } = require('./identity-vault');
const { registerDeviceKey } = require('./device-key');
const { registerClipboardImage } = require('./clipboard-image');
const { applyChromiumFlags } = require('./chromium-flags');
const { UPDATE_EVERY_MS, checkDue } = require('./update-schedule');
const { fetchSignedManifest, manifestHashForFile, updateInfoMatchesSignedManifest, fileSha512Base64, verifyKeyHistorySignature, PUBLIC_KEY } = require('./update-signature');
const { createDownloadVerifier, snapshotDownload, deleteDownloadedPayloadIfUnchanged, isCurrentDownloadVersion } = require('./download-verifier');
const { configureWindowsUpdater, signedReleaseNotes, shareCandidateCheck, canCheckForUpdates, startWindowsInstaller, updaterErrorAction } = require('./update-state');
const { activeDisplaySource, canGrantDisplayCapture, canGrantDisplayAudio, shouldClearDisplayChoiceAfterNativeCapture } = require('./display-media-policy');
const { isTrustedLocalNavigation } = require('./navigation-policy');
const { canOpenPip, canSendPipFrame, canClosePip, isSafePipFrameData } = require('./pip-bridge-policy');
const { validateTelegramBotLink } = require('./renderer/telegram-link');

protocol.registerSchemesAsPrivileged([{
  scheme: 'sozvon-preview',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

applyChromiumFlags(app);

// --profile=имя запускает отдельный экземпляр со своим входом (удобно, чтобы проверить звонок на одном ПК)
const profileArg = process.argv.find((a) => a.startsWith('--profile='));
const profilePath = profileUserDataPath(app.getPath('appData'), profileArg);
if (profilePath) app.setPath('userData', profilePath);
else if (profileArg) console.warn('Ignoring invalid --profile argument');

const mainLogFile = path.join(app.getPath('userData'), 'main.log');
const reportMainError = (context, error) => writeMainError(mainLogFile, context, error);
guardConsoleStream(process.stdout, (error) => reportMainError('stdout stream', error));
guardConsoleStream(process.stderr, (error) => reportMainError('stderr stream', error));
guardUncaughtConsoleEpipe(process, (error) => reportMainError('Electron console EPIPE', error));

// Одна копия приложения: повторный запуск ярлыка показывает уже открытое (или спрятанное в трей) окно.
// В бете блокировку не берём: бета и установленная версия — разные копии и должны работать вместе
const primary = IS_BETA || app.requestSingleInstanceLock();
if (!primary) app.quit();
app.on('second-instance', () => showWindow());
if (primary) require('./sticker-catalog').registerPacks(app, mainIpc, slug => {
  if (!slug && app.isReady()) showWindow();
  toPage('stickers:link', slug);
});

let tray = null;
// Выходим по-настоящему (меню трея, установка обновления, завершение Windows): крестик тогда не прячет окно,
// иначе обработчик close заблокирует выход и тихая установка обновления сломается
let quitting = false;

// Сообщение странице. Окно могло быть уже закрыто (например, перед установкой обновления) — тогда молчим
function toPage(channel, ...args) {
  safeWindowSend(win, channel, ...args);
}

const TITLEBAR_H = 32; // как .titlebar в styles.css
// Отступы системных кнопок от левого верхнего угла в точках macOS.
const MAC_TRAFFIC_LIGHTS = { x: 14, y: 14 };

const WINDOW_MIN = { width: 820, height: 540 };
// Экран входа: компактное фиксированное окно
const AUTH_SIZE = { width: 1020, height: 700 };
// macOS: приложение запущено прямо из DMG — система держит его в случайной папке (App Translocation).
// Обновление подменить такую копию не может, а после перезагрузки она исчезает
const macUpdate = require('./mac-update');
const READ_ONLY_INSTALL = process.platform === 'darwin' && macUpdate.readOnlyInstall(process.execPath);

// Серия действует только в видимом главном окне. Счётчик и время задаёт
// главный процесс, а из страницы приходят только отдельные события.
function registerSovonGesture(canRun) {
  let taps = 0;
  let lastTap = 0;
  const reset = () => {
    taps = 0;
    lastTap = 0;
  };
  const available = () => !quitting && canRun() && !win.isDestroyed() &&
    win.isVisible() && !win.isMinimized();

  win.on('hide', reset);
  win.on('minimize', reset);
  mainIpc.handle('sovon:tap', (_event, ...args) => {
    if (args.length || !available() || !win.isFocused()) return 0;
    const now = performance.now();
    // Во время финальной анимации повторные клики не продлевают окно удара.
    if (taps === 100 && now - lastTap <= 12000) return 0;
    if (now - lastTap >= 4000) reset();
    lastTap = now;
    return ++taps;
  });
  mainIpc.handle('sovon:punch', (_event, ...args) => {
    if (args.length || !available() || taps !== 100) return false;
    const elapsed = performance.now() - lastTap;
    if (elapsed < 2500) return false;
    reset();
    if (elapsed > 12000) return false;
    quitApp();
    return true;
  });
  return reset;
}

/** show: false — окно грузится за окошком загрузки и показывается, когда запуск закончен */
function createWindow({ show = true } = {}) {
  // Окно открывается там и такого размера, каким его оставили (если тот экран ещё подключён)
  const stateFile = path.join(app.getPath('userData'), 'window.json');
  const saved = restoreBounds(readState(stateFile), screen.getAllDisplays().map((d) => d.workArea), WINDOW_MIN);
  // На экране входа окно принудительно компактное. Этот размер нельзя записывать
  // в window.json, иначе после каждого обновления/выхода теряется привычный размер.
  let authLocked = false;
  let preferredState = null;
  win = new BrowserWindow({
    icon: path.join(__dirname, 'renderer', 'app-icon.png'),
    ...(saved ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : { width: 1100, height: 720 }),
    minWidth: WINDOW_MIN.width,
    minHeight: WINDOW_MIN.height,
    title: 'Созвон',
    show,
    backgroundColor: '#17181c',
    autoHideMenuBar: true,
    // macOS: hiddenInset оставляет системные «светофоры» поверх страницы, отступ делаем в CSS.
    // Windows: системные кнопки окна поверх полосы — у них работают Snap Layouts Windows 11.
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: MAC_TRAFFIC_LIGHTS } : {}),
    ...(process.platform === 'win32' ? { titleBarOverlay: { color: '#00000000', symbolColor: '#ffffff', height: TITLEBAR_H } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [
        `--sozvon-app-version=${app.getVersion()}`,
        ...(process.platform === 'darwin' ? [`--sozvon-close-center=${MAC_TRAFFIC_LIGHTS.x + 6},${MAC_TRAFFIC_LIGHTS.y + 6}`] : []),
      ],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Звонок не должен замирать, когда окно свёрнуто и ты в игре
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  if (saved?.maximized) show ? win.maximize() : win.once('show', () => win.maximize());
  trackWindow(win, stateFile, { enabled: () => !authLocked });
  // A live process or a loaded splash alone does not confirm a usable update.
  let recoveryNoticePending = process.platform === 'darwin' && process.argv.includes('--sozvon-update-recovered');
  let interactive = false;
  let reported = false;
  function confirmStartup() {
    if (!interactive || reported || mainRendererLoadFailed || win.isDestroyed() || !win.isVisible()) return;
    reported = writeStartupReady(path.join(app.getPath('userData'), 'update.log'), app.getVersion());
    if (recoveryNoticePending) {
      recoveryNoticePending = false;
      toPage('update', { ...updateStatus, recovered: true, current: app.getVersion() });
    }
    if (reported && app.isPackaged && process.platform === 'win32' && !IS_BETA) {
      // Give NSIS time to release the file. A locked copy is retried on the next launch.
      setTimeout(() => {
        if (quitting || !canCheckForUpdates(updateStatus)) return;
        require('./windows-update-cache').removeInstalledDownload(process.env.LOCALAPPDATA, app.getVersion())
          .catch(error => reportMainError('update cache cleanup', error));
      }, 3000).unref();
    }
  }
  // Do not reveal an intermediate resized login layout while restoring the session.
  if (!show) win.startupScreen = new Promise(resolve => {
    win.once('startup-screen',resolve);
  });
  mainIpc.on('window:started', () => {
    interactive = true;
    win.emit('startup-screen');
    confirmStartup();
  });
  win.on('show', confirmStartup);
  win.loadFile(rendererEntry);
  const resetSovonGesture = registerSovonGesture(() => (interactive || authLocked) && !mainRendererLoadFailed);
  win.webContents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
    if (isMainFrame !== false && errorCode !== -3) mainRendererLoadFailed = true;
  });
  win.webContents.on('render-process-gone', () => {
    resetSovonGesture();
    mainRendererLoadFailed = true;
    interactive = false;
    clearScreenCapture();
  });
  win.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) {
      resetSovonGesture();
      musicPage.reset();
      interactive = false;
      clearScreenCapture();
    }
  });
  win.webContents.once('destroyed', clearScreenCapture);
  win.webContents.on('did-finish-load', () => {
    mainRendererLoadFailed = false;
    confirmStartup();
    rendererRecovery.didFinishLoad();
  });
  mainIpc.on('window:minimize', () => win.minimize());
  mainIpc.on('window:toggle-maximize', () => {
    // На экране входа разворачивать нельзя
    if (!win.isResizable()) return;
    win.isMaximized() ? win.unmaximize() : win.maximize();
  });
  mainIpc.on('window:close', () => win.close());
  // До входа окно фиксированное: размер «как при запуске», без растягивания и во весь экран.
  // После входа — обычное окно: тянется за край, разворачивается, работает полный экран
  mainIpc.on('window:auth-mode', (_event, locked, server, uid) => {
    if (!win) return;
    if (authLocked !== Boolean(locked)) resetSovonGesture();
    if (locked) {
      musicPage.reset();
      if (!authLocked) {
        preferredState = { ...win.getNormalBounds(), maximized: win.isMaximized() };
        authLocked = true;
      }
      if (win.isFullScreen()) win.setFullScreen(false);
      if (win.isMaximized()) win.unmaximize();
      win.setFullScreenable(false);
      win.setMaximizable(false);
      win.setResizable(false);
      // размер ставим после разблокировки: на Windows setSize у неменяемого окна игнорируется
      win.setResizable(true);
      win.setSize(AUTH_SIZE.width, AUTH_SIZE.height, false);
      win.center();
      win.setResizable(false);
    } else {
      musicPage.account(server, uid);
      const wasLocked = authLocked;
      authLocked = false;
      win.setResizable(true);
      win.setMaximizable(true);
      win.setFullScreenable(true);
      if (wasLocked && preferredState) {
        const restored = restoreBounds(preferredState, screen.getAllDisplays().map((d) => d.workArea), WINDOW_MIN);
        if (restored) {
          win.setBounds({ x: restored.x, y: restored.y, width: restored.width, height: restored.height }, false);
          if (restored.maximized) win.maximize();
          else if (win.isMaximized()) win.unmaximize();
        }
        preferredState = null;
      }
    }
    sendWindowState();
  });
  const sendWindowState = () => {
    if (!win || win.isDestroyed()) return;
    safeWindowSend(win, 'window:state', { maximized: win.isMaximized() });
  };
  win.on('maximize', sendWindowState);
  win.on('unmaximize', sendWindowState);
  safeWebContentsOnce(win.webContents, 'did-finish-load', sendWindowState);
  win.on('focus', () => win.flashFrame(false));
  win.webContents.on('render-process-gone', musicPage.reset);
  // Крестик прячет окно в трей: звонки, голос и уведомления продолжают работать
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  // Ссылки из чата открываются в обычном браузере, а само окно никуда не уходит со своей страницы
  win.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isTrustedLocalNavigation(url, rendererEntry) || isTrustedLocalNavigation(url, startupErrorEntry)) return;
    event.preventDefault();
    openOutside(url);
  });
}

const openOutside = (url) => openExternalSafely(shell, url, {
  onError: (error) => console.warn('Не удалось открыть внешнюю ссылку:', error?.message || error),
});

/** Показать и развернуть окно — из трея, второго запуска, щелчка по уведомлению */
function showWindow() {
  if (!win || win.isDestroyed()) return;
  // A renderer crash after startup otherwise leaves a blank window when the
  // user later reopens the app from the tray or via a second instance.
  rendererRecovery.loadIfFailed(mainRendererLoadFailed);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function quitApp() {
  quitting = true;
  app.quit();
}

// ---------- Значок в трее ----------
// Есть всегда, с самого запуска: щелчок — открыть окно, меню — «Открыть Созвон» и «Выйти» (без вопросов)

function createTray() {
  tray = new Tray(process.platform === 'darwin'
    ? path.join(__dirname, 'assets', 'tray-mac.png')
    : path.join(__dirname, 'assets', 'tray.png'));
  tray.setToolTip('Созвон');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Открыть Созвон', click: showWindow },
      { type: 'separator' },
      { label: 'Выйти', click: quitApp },
    ])
  );
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

app.whenReady().then(() => {
  if (!primary) return;
  if (app.isPackaged && process.platform === 'win32' && !IS_BETA) {
    try {
      if (!app.getApplicationNameForProtocol('sozvon-stickers://addstickers')) {
        app.setAsDefaultProtocolClient('sozvon-stickers');
      }
    } catch (error) { reportMainError('sticker links', error); }
  }
  protocol.handle('sozvon-preview', (request) => {
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
    let parsed;
    try { parsed = new URL(request.url); } catch { return new Response(null, { status: 400 }); }
    if (parsed.hostname !== 'media' || parsed.pathname !== '/') return new Response(null, { status: 404 });
    const target = parsed.searchParams.get('url');
    const kind = parsed.searchParams.get('kind');
    return fetchPreviewAsset(target, kind, request.headers.get('range'));
  });
  // Запустили из образа: просим перетащить в «Программы», иначе обновления не заработают
  if (READ_ONLY_INSTALL) {
    dialog
      .showMessageBox({
        type: 'info',
        message: 'Созвон запущен из образа',
        detail:
          'Перетащите «Созвон» в папку «Программы» и запустите оттуда. Иначе обновления не смогут установиться, а после перезагрузки приложение придётся открывать заново.',
        buttons: ['Открыть «Программы»', 'Продолжить'],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response === 0) shell.openPath('/Applications');
      })
      .catch(() => {});
  }
  applyPermissions(session.defaultSession);
  // Встроенные плееры (YouTube, Vimeo): у страницы из file:// нет Referer, и YouTube отвечает
  // «Ошибка настройки 153». Подставляем адрес сайта приложения — для плееров это обычное встраивание
  const SITE_REFERER = 'https://sozvon.sslip.io/';
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*', '*://*.vimeo.com/*', '*://*.instagram.com/*', '*://*.tiktok.com/*'] },
    (details, callback) => {
      if (!details.requestHeaders.Referer) details.requestHeaders.Referer = SITE_REFERER;
      callback({ requestHeaders: details.requestHeaders });
    }
  );
  // Демонстрация экрана: что показывать, человек выбирает в окне приложения, а сюда приходит готовый выбор
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const choice = screenChoice;
    // A display source is a one-use capability. Consume it even when the request
    // is rejected so it cannot be replayed by a later media request.
    screenChoice = null;
    if (!canGrantDisplayCapture(request, getLiveWebContents(win)?.mainFrame, choice)) return callback({});
    callback({ video: choice.source, ...(canGrantDisplayAudio(request, choice) && { audio: 'loopback' }) });
  });

  // Собранное приложение открывается через окошко загрузки (SOZVON_SPLASH=1 — посмотреть его при разработке)
  const useSplash = app.isPackaged || process.env.SOZVON_SPLASH === '1';
  if (useSplash) openSplash();
  createWindow({ show: !useSplash });
  createTray();
  setupUpdater({ checkNow: !useSplash });
  if (useSplash) startWithSplash();
  if (app.isPackaged && process.platform === 'win32') {
    repairShortcuts();
    const targetWindow = win;
    safeWebContentsOnce(getLiveWebContents(targetWindow), 'did-finish-load', () => {
      setTimeout(() => {
        if (targetWindow.isDestroyed()) return;
        offerRemoveOldCopy(targetWindow).catch(() => {});
      }, 3000);
    });
  }

  watchIdle();

  // Глобальные клавиши работают, даже когда в фокусе игра
  globalShortcut.register('CommandOrControl+Shift+M', () => toPage('hotkey', 'toggle-mute'));
  globalShortcut.register('CommandOrControl+Shift+D', () => toPage('hotkey', 'toggle-deafen'));
});

// ---------- Рация (push-to-talk) ----------
// Модуль перехвата грузим, только когда рацию включили: если он почему-то не загрузится,
// приложение всё равно работает — просто без рации
let ptt = null;
function loadPtt() {
  if (!ptt) ptt = require('./ptt');
  return ptt;
}

mainIpc.handle('ptt:set', (_event, value) => {
  const binding = parseBinding(value);
  if (!binding && !ptt) return true;
  try {
    loadPtt().configure(binding, (down) => toPage('ptt', down));
    return true;
  } catch (err) {
    console.error('Рация недоступна:', err);
    return false;
  }
});
mainIpc.handle('ptt:capture', () => loadPtt().capture());
mainIpc.handle('ptt:names', () => loadPtt().KEY_NAMES);

// ---------- Статус «Неактивен» ----------
// 10 минут без мыши и клавиатуры или заблокированный экран — сообщаем странице, она передаст серверу

const IDLE_AFTER_SEC = 10 * 60;
let idleNow = false;

function setIdle(idle) {
  if (idle === idleNow) return;
  idleNow = idle;
  toPage('idle', idle);
}

function watchIdle() {
  setInterval(() => setIdle(powerMonitor.getSystemIdleTime() >= IDLE_AFTER_SEC), 30_000);
  powerMonitor.on('lock-screen', () => setIdle(true));
  powerMonitor.on('unlock-screen', () => setIdle(false));
}

// ---------- Автообновление ----------
// При запуске обновляемся автоматически. После запуска установку подтверждает пользователь.

// Обновления проверяем при запуске и дальше сами (update-schedule.js); кнопка «Проверить обновления» — в любой момент
let updateStatus = { state: 'idle' };
let lastUpdateCheck = 0;

function setUpdateStatus(status) {
  updateStatus = { ...updateStatus, installFailed: false, ...status };
  toPage('update', updateStatus);
  try {
    writeUpdateStatus(path.join(app.getPath('userData'), 'update.log'), updateStatus);
  } catch {}
}

let updateRetried = false;
let updateFeedVerified = false;
let updateDownloadVerified = null;
let updateCandidateGeneration = 0;

async function verifyUpdateFeed() {
  if (process.env.SOZVON_UPDATE_TEST === '1') return;
  const name = process.platform === 'darwin' ? 'latest-mac.yml' : 'latest.yml';
  const dir = process.platform === 'darwin' ? 'mac' : 'win';
  return fetchSignedManifest(`${UPDATE_SERVER}/updates/${dir}`, name);
}

const verifyUpdateCandidate = shareCandidateCheck(async (info) => {
  if (process.env.SOZVON_UPDATE_TEST === '1') return '';
  const signedManifest = await verifyUpdateFeed();
  if (!updateInfoMatchesSignedManifest(info, signedManifest)) {
    throw new Error('Кандидат обновления не совпал с подписанным манифестом');
  }
  return signedReleaseNotes(signedManifest);
});

const verifyDownloadedUpdate = createDownloadVerifier(async (snapshot, info) => {
  if (process.env.SOZVON_UPDATE_TEST === '1') return;
  const text = await verifyUpdateFeed();
  const signedVersion = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(text)?.[1];
  const fileName = path.basename(snapshot.file);
  const expected = manifestHashForFile(text, fileName);
  if (!signedVersion || signedVersion !== snapshot.version || snapshot.version !== String(info?.version) || !fileName || !expected || snapshot.digest !== expected) {
    throw new Error('Скачанное обновление не совпало с подписанным манифестом');
  }
});

function checkForUpdates() {
  if (!app.isPackaged) {
    setUpdateStatus({ state: 'unsupported' });
    return;
  }
  // Из образа обновление поставить нельзя — не предлагаем и не висим
  if (READ_ONLY_INSTALL) {
    setUpdateStatus({ state: 'unsupported' });
    return;
  }
  // Пока качаем или уже скачали, повторно не проверяем
  if (!canCheckForUpdates(updateStatus)) return;
  updateFeedVerified = false;
  updateDownloadVerified = null;
  updateCandidateGeneration++;
  autoUpdater.checkForUpdates().catch(() => {}); // ошибка придёт через событие 'error'
}

// Для macOS используем архив из подписанной ленты и собственную замену .app.
const manualUpdate = () => process.platform === 'darwin';
let macUpdateApp = null;
let macDownload = null;

// The installed version can be newer than the live feed, e.g. after a rollback.
function installedReleaseNotes() {
  try {
    return fs.readFileSync(path.join(__dirname, 'assets', 'release-notes.md'), 'utf8').trim();
  } catch {
    return '';
  }
}

// The updater config file is not guaranteed to exist in older or repaired installs.
// Use the public production feed explicitly so checking updates never depends on it.
const UPDATE_SERVER = 'https://135-106-226-12.sslip.io';
function configureUpdateFeed() {
  if (process.platform === 'win32') configureWindowsUpdater(autoUpdater, process.resourcesPath, `${UPDATE_SERVER}/updates/win`);
  if (process.platform === 'darwin') autoUpdater.setFeedURL({ provider: 'generic', url: `${UPDATE_SERVER}/updates/mac` });
}

function setupUpdater({ checkNow = true } = {}) {
  if (READ_ONLY_INSTALL) {
    setUpdateStatus({ state: 'unsupported' });
    return;
  }
  configureUpdateFeed();
  // Загрузку запускает клиент только после проверки подписанной ленты.
  autoUpdater.autoDownload = false;
  // Установку при выходе не разрешаем: сначала hash установщика должен
  // совпасть с подписанным манифестом. Иначе update:install сам её запустит.
  autoUpdater.autoInstallOnAppQuit = false;
  // The macOS ZIP installer owns the UI until it finishes or discards the bundle.
  // Late provider events must not reset its progress or consume a retry.
  const ignoreProvider = () => quitting || updateStatus.state === 'installing' ||
    (manualUpdate() && Boolean(macDownload || macUpdateApp));
  autoUpdater.on('checking-for-update', () => {
    if (ignoreProvider()) return;
    lastUpdateCheck = Date.now();
    setUpdateStatus({ state: 'checking', message: '' });
  });
  autoUpdater.on('update-available', async (info) => {
    if (ignoreProvider()) return;
    const generation = ++updateCandidateGeneration;
    // Invalidate previously verified bytes as soon as the expected release changes.
    updateDownloadVerified = null;
    updateFeedVerified = false;
    updateStatus = { ...updateStatus, state: 'checking', version: String(info?.version || '') };
    let notes;
    try {
      notes = await verifyUpdateCandidate(info);
      if (generation !== updateCandidateGeneration || updateStatus.version !== String(info?.version || '')) return;
      updateFeedVerified = true;
      updateRetried = false;
    } catch (err) {
      if (generation !== updateCandidateGeneration || updateStatus.version !== String(info?.version || '')) return;
      updateFeedVerified = false;
      setUpdateStatus({ state: 'error', message: err.message, checkedAt: Date.now() });
      return;
    }
    if (ignoreProvider()) return;
    setUpdateStatus({
      state: 'available',
      version: info.version,
      // На macOS ставим сами: предупреждаем, что система заново спросит разрешения
      notes: manualUpdate()
        ? `${notes}\n\nПосле обновления macOS может снова запросить доступ к микрофону, камере и экрану.`
        : notes,
      percent: 0,
      checkedAt: Date.now(),
    });
  });
  autoUpdater.on('download-progress', (p) => {
    if (manualUpdate() || quitting || ['installing', 'ready'].includes(updateStatus.state)) return;
    setUpdateStatus({ state: 'downloading', percent: Math.round(p.percent) });
  });
  // Последняя версия — вместе с её описанием: в окне проверки видно, что нового
  autoUpdater.on('update-not-available', () => {
    if (ignoreProvider()) return;
    updateCandidateGeneration++;
    updateRetried = false;
    updateFeedVerified = false;
    updateDownloadVerified = null;
    setUpdateStatus({ state: 'latest', notes: installedReleaseNotes(), checkedAt: Date.now() });
  });
  autoUpdater.on('update-downloaded', async (info) => {
    // macOS ставит обновление только через mac-update; Squirrel здесь не источник ready.
    if (process.platform === 'darwin' || quitting || updateStatus.state === 'installing') return;
    const expectedVersion = String(updateStatus.version || '');
    let attemptedPayload;
    try {
      attemptedPayload = snapshotDownload(info, fileSha512Base64);
      const verified = await verifyDownloadedUpdate(info, attemptedPayload);
      if (quitting || updateStatus.state === 'installing') return;
      if (!isCurrentDownloadVersion(info?.version, expectedVersion, updateStatus.version)) {
        deleteDownloadedPayloadIfUnchanged(verified);
        return;
      }
      updateDownloadVerified = verified;
      setUpdateStatus({ state: 'ready', version: expectedVersion });
    } catch (err) {
      if (quitting || updateStatus.state === 'installing') return;
      // Don't unlink a replacement that appeared at the same temp path while verification awaited I/O.
      if (attemptedPayload) deleteDownloadedPayloadIfUnchanged(attemptedPayload, fs.unlinkSync, fileSha512Base64);
      if (isCurrentDownloadVersion(info?.version, expectedVersion, updateStatus.version)) {
        updateDownloadVerified = null;
        setUpdateStatus({ state: 'error', message: err.message, checkedAt: Date.now() });
      }
    }
  });
  autoUpdater.on('error', (err) => {
    if (ignoreProvider()) return;
    const generation = ++updateCandidateGeneration;
    const message = String(err?.message || '');
    const action = updaterErrorAction(message, updateRetried);
    // Leave downloading before scheduling the retry; checkForUpdates blocks while a download is active.
    updateRetried = action.retried;
    updateDownloadVerified = null;
    setUpdateStatus({ state: 'error', message, checkedAt: Date.now() });
    if (action.retry) {
      setTimeout(() => {
        if (generation === updateCandidateGeneration && updateStatus.state === 'error' && !quitting) checkForUpdates();
      }, 1500);
      return;
    }
  });

  if (checkNow) checkForUpdates();
  // И дальше сами: каждые 10 минут, при возврате в окно и после сна — Созвон неделями живёт в трее
  setInterval(checkForUpdates, UPDATE_EVERY_MS);
  win.on('focus', () => checkDue('focus', lastUpdateCheck, Date.now()) && checkForUpdates());
  powerMonitor.on('resume', checkForUpdates);
}

// ---------- Окошко загрузки ----------
// Как у Discord: при запуске видно, что приложение проверяет обновления, качает новую версию или запускается

let splash = null;
let splashStatus = null;

function openSplash() {
  if (splash && !splash.isDestroyed()) return;
  const splashWindow = new BrowserWindow({
    icon: path.join(__dirname, 'renderer', 'app-icon.png'),
    width: 344, height: 388, frame: false, resizable: false, maximizable: false, center: true, show: false,
    title: 'Созвон', backgroundColor: '#191827',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  splash = splashWindow;
  splashWindow.loadFile(path.join(__dirname, 'renderer', 'splash.html'), { query: { v: app.getVersion() } }).catch(error=>reportMainError('splash',error));
  splashWindow.once('ready-to-show', () => {
    if (!splashWindow.isDestroyed()) splashWindow.show();
  });
  splashWindow.webContents.on('did-finish-load', () => {
    if (splashStatus) showSplashStatus(splashStatus, splashWindow);
  });
  splashWindow.on('closed', () => {
    if (splash === splashWindow) splash = null;
  });
}

function showSplashStatus(status, target = splash) {
  splashStatus = status;
  const contents = getLiveWebContents(target);
  if (!contents) return;
  try {
    if (contents.isLoading()) return;
  } catch (error) {
    if (error?.message === 'Object has been destroyed' || contents.isDestroyed()) return;
    throw error;
  }
  safeWebContentsExecute(contents, `showStatus(${JSON.stringify(status)})`).catch(() => {});
}

async function startWithSplash() {
  if (READ_ONLY_INSTALL) {
    showSplashStatus({ state: 'starting' });
    rendererRecovery.loadIfFailed(mainRendererLoadFailed);
    await revealWindowWithWatchdog(win, splash, {
      timeoutMs: WINDOW_LOAD_TIMEOUT_MS,
      onLoadFailure: () => {
        mainRendererLoadFailed = true;
        rendererRecovery.loadIfFailed(mainRendererLoadFailed);
      },
    });
    return;
  }
  let startupVerifiedPayload = null;
  const result = await runStartup(autoUpdater, {
    onStatus: showSplashStatus,
    recovered: process.argv.includes('--sozvon-update-recovered'),
    timeoutMs: app.isPackaged ? CHECK_TIMEOUT_MS : 1500,
    platform: process.platform,
    verifyDownloaded: process.platform === 'darwin' ? undefined : async (info) => {
      const verified = await verifyDownloadedUpdate(info);
      startupVerifiedPayload = verified;
      return verified;
    },
    verifyCandidate: verifyUpdateCandidate,
    downloadMacUpdate: process.platform === 'darwin' ? async (info, onProgress) => {
      return prepareMacUpdate(String(info?.version || ''), '', onProgress);
    } : undefined,
  });
  // Страховка: что бы ни случилось с обновлением, приложение обязано открыться
  // На macOS обновление ставим своим механизмом, а не Squirrel: quitAndInstall здесь
  // не отвечает и оставляет человека на заставке навсегда
  if (canAutoInstall(process.platform, result)) {
    // Reserve the installation before the splash delay so a simultaneous click cannot start it again.
    if (quitting) return;
    if (updateStatus.state === 'installing') {
      // Manual installation already owns the bundle. Keep the UI usable if authorization is cancelled.
      return revealWindowWithWatchdog(win, splash, { timeoutMs: WINDOW_LOAD_TIMEOUT_MS });
    }
    setUpdateStatus({ state: 'installing' });
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (quitting) return;
    if (process.platform === 'darwin') {
      return installMacUpdate(() => {
        if (!quitting) revealWindowWithWatchdog(win, splash, { timeoutMs: WINDOW_LOAD_TIMEOUT_MS });
      });
    }
    if (await installWindowsUpdate(startupVerifiedPayload)) return;
  }
  // The main renderer can fail before the startup/update checks finish. Keep
  // that failure latched so the splash path still presents the retry page.
  rendererRecovery.loadIfFailed(mainRendererLoadFailed);
  // Usually wait for did-finish-load; after a bounded timeout reveal the main
  // window anyway so a stuck renderer cannot leave the splash permanently up.
  await revealWindowWithWatchdog(win, splash, {
    timeoutMs: WINDOW_LOAD_TIMEOUT_MS,
    onLoadFailure: () => {
      mainRendererLoadFailed = true;
      rendererRecovery.loadIfFailed(mainRendererLoadFailed);
    },
  });
}

async function installMacUpdate(onDeferred = () => {}) {
  const bundle = macUpdate.bundlePath();
  const prepared = macUpdateApp;
  function failed(message) {
    macUpdate.discard(prepared);
    macUpdateApp = null;
    setUpdateStatus({ state: 'error', installFailed: true, message, checkedAt: Date.now() });
    onDeferred();
  }
  function defer(message = '') {
    if (quitting) return macUpdate.discard(prepared);
    setUpdateStatus({ state: 'ready', message, checkedAt: Date.now() });
    onDeferred();
  }
  if (!bundle || !prepared) return failed('Проверенный архив обновления не подготовлен');
  try {
    const reason = await macUpdate.checkOtherProfiles(bundle);
    if (quitting || macUpdateApp !== prepared || updateStatus.state !== 'installing') return;
    if (reason) return defer(reason);
    const result = macUpdate.apply({
      newApp: prepared,
      app: bundle,
      profileArg: profilePath ? profileArg : undefined,
      onQuit: quitForUpdate,
      onAuthorizationDenied: defer,
      onError: failed,
    });
    if (!result.ok) failed(result.reason);
  } catch (error) {
    failed(error.message);
  }
}

async function installWindowsUpdate(snapshot) {
  let child;
  try {
    child = await startWindowsInstaller(snapshot, updateStatus.version);
  } catch (error) {
    if (quitting) return true;
    const missing = ['INVALID_INSTALLER', 'ENOENT'].includes(error.code);
    updateDownloadVerified = missing ? null : snapshot;
    setUpdateStatus({
      state: missing ? 'error' : 'ready',
      installFailed: missing,
      message: missing
        ? 'Установщик недоступен или изменился. Повторите проверку обновлений.'
        : 'Не удалось запустить установщик Windows. Проверьте права на запуск и повторите установку.',
      checkedAt: Date.now(),
    });
    return false;
  }
  child.unref();
  quitForUpdate();
  return true;
}

function quitForUpdate() {
  if (quitting) return;
  quitting = true;
  app.removeAllListeners('window-all-closed');
  for (const target of [splash, win]) {
    try {
      if (target && !target.isDestroyed()) target.destroy();
    } catch (error) {
      if (error?.message !== 'Object has been destroyed') console.error('Ошибка закрытия окна при обновлении:', error);
    }
  }
  app.quit();
}

mainIpc.handle('update:status', () => ({ ...updateStatus, current: app.getVersion() }));
mainIpc.handle('update:verify-key-history', (_event, entryHash, signature) => verifyKeyHistorySignature(entryHash, signature));
mainIpc.handle('update:public-key', () => PUBLIC_KEY);
mainIpc.on('update:check', checkForUpdates);
mainIpc.on('update:download', (_event, clientBase) => {
  // Встроенную установку Squirrel на macOS не используем.
  if (manualUpdate()) {
    if (!['available', 'error'].includes(updateStatus.state) || !updateStatus.version) return;
    prepareMacUpdate(updateStatus.version, clientBase).catch(() => {});
    return;
  }
  if (updateStatus.state !== 'available' && updateStatus.state !== 'error') return;
  if (!updateFeedVerified) {
    setUpdateStatus({ state: 'error', message: 'Подпись обновления не проверена — загрузка отменена', checkedAt: Date.now() });
    return;
  }
  setUpdateStatus({ state: 'downloading', percent: 0 });
  autoUpdater.downloadUpdate().catch(() => {}); // ошибка придёт через событие 'error'
});

// Один и тот же архив может запросить и заставка, и открывшееся по таймауту окно.
async function prepareMacUpdate(version, clientBase, reportProgress) {
  if (macDownload?.version === version) return macDownload.task;
  const job = { version };
  macDownload = job;
  macUpdate.discard(macUpdateApp);
  macUpdateApp = null;
  setUpdateStatus({ state: 'downloading', version, percent: 0, message: '' });
  job.task = macUpdate.prepare({
    version,
    base: clientBase,
    onProgress: (percent) => {
      if (macDownload !== job || percent === updateStatus.percent) return;
      reportProgress?.(percent);
      setUpdateStatus({ state: 'downloading', percent });
    },
    onStage: () => {
      if (macDownload !== job) return;
      reportProgress?.(100);
      setUpdateStatus({ state: 'unpacking', percent: 100 });
    },
  }).then((bundle) => {
    if (macDownload !== job || version !== updateStatus.version) {
      macUpdate.discard(bundle);
      throw new Error('Вышла другая версия. Повторите проверку обновлений.');
    }
    macUpdateApp = bundle;
    setUpdateStatus({ state: 'ready', version });
    return bundle;
  }).catch((err) => {
    if (macDownload === job) setUpdateStatus({ state: 'error', message: err.message, checkedAt: Date.now() });
    throw err;
  }).finally(() => {
    if (macDownload === job) macDownload = null;
  });
  return job.task;
}

mainIpc.on('update:install', () => {
  if (quitting || updateStatus.state !== 'ready') return;
  setUpdateStatus({ state: 'installing', message: '' });
  if (manualUpdate()) return installMacUpdate();
  return installWindowsUpdate(updateDownloadVerified);
});

// Вход через Яндекс: страница входа открывается в окне приложения, присылает ответ на localhost
// и окно закрывается само
let pendingOAuth = null;
// ---------- Цвета из системы: акцент и тёмная/светлая тема ----------
// Приложение подстраивается под ОС: акцент берём из системных настроек, чтобы интерфейс
// не выбивался из остальных окон на Mac и Windows
function systemThemeInfo() {
  let accent = '';
  try {
    const raw = systemPreferences.getAccentColor?.();
    if (raw && /^[0-9a-f]{6,8}$/i.test(String(raw))) accent = `#${String(raw).slice(0, 6)}`;
  } catch {}
  return { accent, dark: nativeTheme.shouldUseDarkColors };
}

let lastSystemTheme = '';
function broadcastSystemTheme() {
  const info = systemThemeInfo();
  const key = `${info.accent}|${info.dark}`;
  if (key === lastSystemTheme) return;
  lastSystemTheme = key;
  for (const window of BrowserWindow.getAllWindows()) safeWindowSend(window, 'system:theme', info);
}


// ---------- Запущенные игры ----------
// Каталог процессов популярных игр: имя процесса → как показывать в профиле
const GAME_PROCESSES = {
  'cs2.exe': 'Counter-Strike 2',
  'csgo.exe': 'CS:GO',
  'valorant.exe': 'VALORANT',
  'valorant-win64-shipping.exe': 'VALORANT',
  'dota2.exe': 'Dota 2',
  'league of legends.exe': 'League of Legends',
  'gta5.exe': 'GTA V',
  'gta5_enhanced.exe': 'GTA V',
  'rdr2.exe': 'Red Dead Redemption 2',
  'minecraft.exe': 'Minecraft',
  'javaw.exe': 'Minecraft',
  'fortniteclient-win64-shipping.exe': 'Fortnite',
  'r5apex.exe': 'Apex Legends',
  'rustclient.exe': 'Rust',
  'escapefromtarkov.exe': 'Escape from Tarkov',
  'tslgame.exe': 'PUBG',
  'cod.exe': 'Call of Duty',
  'warzone.exe': 'Warzone',
  'cyberpunk2077.exe': 'Cyberpunk 2077',
  'witcher3.exe': 'The Witcher 3',
  'eldenring.exe': 'Elden Ring',
  'bg3.exe': "Baldur's Gate 3",
  'overwatch.exe': 'Overwatch 2',
  'rocketleague.exe': 'Rocket League',
  'destiny2.exe': 'Destiny 2',
  'rainbowsix.exe': 'Rainbow Six Siege',
  'rainbowsix_dx11.exe': 'Rainbow Six Siege',
  'payday3.exe': 'Payday 3',
  'helldivers2.exe': 'Helldivers 2',
  'starfield.exe': 'Starfield',
  'palworld.exe': 'Palworld',
};

/** Список запущенных игр: читаем список процессов Windows и сопоставляем с каталогом */
function detectGames() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    execFile(
      'tasklist',
      ['/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 4000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error || !stdout) return resolve([]);
        const found = new Set();
        for (const line of String(stdout).split(/\r?\n/)) {
          const name = line.split('","')[0]?.replace(/^"/, '').trim().toLowerCase();
          if (name && GAME_PROCESSES[name]) found.add(GAME_PROCESSES[name]);
        }
        resolve([...found]);
      }
    );
  });
}

mainIpc.handle('games:running', () => detectGames());
mainIpc.handle('system:theme', () => systemThemeInfo());
nativeTheme.on('updated', broadcastSystemTheme);
// На macOS смена акцента приходит отдельным уведомлением, на Windows — опрос раз в 20 секунд
try {
  systemPreferences.subscribeNotification('AppleColorPreferencesChangedNotification', broadcastSystemTheme);
} catch {}
setInterval(broadcastSystemTheme, 20_000).unref();
mainIpc.handle('open-external', async (_event, rawUrl) => {
  const url = String(rawUrl || '');
  if (!/^https:\/\/t\.me\//i.test(url) && !/^tg:\/\/resolve\?/i.test(url)) {
    return { ok: false, error: 'Ссылка не разрешена' };
  }
  try {
    await shell.openExternal(url);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

function focusTelegramWindow() {
  if (process.platform !== 'win32') return;
  const script = [
    "$sig = '[DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);'",
    "Add-Type -MemberDefinition $sig -Name Win -Namespace TgFocus",
    "$p = Get-Process Telegram -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1",
    "if ($p) { [TgFocus.Win]::ShowWindow($p.MainWindowHandle, 9) | Out-Null; [TgFocus.Win]::SetForegroundWindow($p.MainWindowHandle) | Out-Null }",
  ].join("\n");
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  try {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
      windowsHide: true,
    }, () => {});
  } catch {}
}

mainIpc.handle('open-telegram', async (_event, rawUrl) => {
  let url;
  try {
    const candidate = new URL(String(rawUrl || ''));
    const username = candidate.pathname.startsWith('/') ? candidate.pathname.slice(1) : '';
    const safeLink = validateTelegramBotLink(String(rawUrl || ''), username);
    if (!safeLink) return { ok: false, error: 'Ссылка не разрешена' };
    url = new URL(safeLink);
  } catch {
    return { ok: false, error: 'Некорректная ссылка Telegram' };
  }
  const username = url.pathname.slice(1);
  const start = url.searchParams.get('start');
  const tgUrl = `tg://resolve?domain=${encodeURIComponent(username)}${start ? `&start=${encodeURIComponent(start)}` : ''}`;
  const desktop = findTelegramDesktop();
  if (desktop) {
    try {
      if (desktop.kind === 'app') spawn('open', ['-a', desktop.path, tgUrl], { detached: true, stdio: 'ignore' }).unref();
      else spawn(desktop.path, [tgUrl], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(focusTelegramWindow, 700);
      setTimeout(focusTelegramWindow, 1600);
      return { ok: true, mode: 'desktop' };
    } catch {}
  }
  // Telegram не установлен: никакого tg:// и Microsoft Store.
  try {
    await shell.openExternal(webTelegramUrl(tgUrl));
    return { ok: true, mode: 'web' };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

mainIpc.handle('oauth', async (_event, authUrl) => {
  // Сервер этой версии объявляет только Яндекс. Не открываем произвольный HTTPS
  // адрес из ответа даже доверенного сервера: это превращает сбой/подмену ответа
  // в переход на фишинговую страницу авторизации.
  if (!opensInApp(authUrl)) throw new Error('Неподдерживаемый адрес входа');
  pendingOAuth?.close();
  const pending = await listenForOAuth(authUrl);
  pendingOAuth = pending;
  try {
    openOAuthWindow(authUrl, pending, win);
    return await pending.result;
  } finally {
    if (pendingOAuth === pending) pendingOAuth = null;
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  }
});

// ---------- Демонстрация экрана ----------

let screenSources = new Map();
let screenChoice = null;
let screenQuery = 0;

function clearScreenCapture() {
  screenQuery++;
  screenSources.clear();
  screenChoice = null;
  stopNativeScreen();
}

// Экраны и окна приложений. Свёрнутые окна приходят без картинки — их не прячем, показываем значок приложения
mainIpc.handle('screen:sources', async () => {
  // Список мониторов и окон раздельно: если WGC завис на окнах, сам выбор
  // экрана всё равно должен открыться. Раньше общий getSources ждал вечно.
  const query = ++screenQuery;
  screenSources.clear();
  screenChoice = null;
  const list = async (type, ms) => {
    let timer;
    try {
      return await Promise.race([
        desktopCapturer.getSources({ types: [type], thumbnailSize: { width: 400, height: 225 } }),
        new Promise((resolve) => { timer = setTimeout(() => resolve([]), ms); }),
      ]);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };
  const screens = await list('screen', 3000);
  if (query !== screenQuery) return [];
  const windows = await list('window', 2500);
  if (query !== screenQuery || !win || win.isDestroyed()) return [];
  const sources = [...screens, ...windows].filter((s) => s.name && (s.id.startsWith('screen:') || s.name !== win.getTitle()));
  screenSources = new Map(sources.map((s) => [s.id, s]));
  return sources.map((s) => ({
    id: s.id,
    name: s.name,
    screen: s.id.startsWith('screen:'),
    thumbnail: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL(),
    icon: null,
  }));
});

// audio — передавать и звук компьютера (Windows умеет захватывать весь системный звук)
registerNativeScreen(
  () => {
    if (!screenChoice || screenChoice.nativeAttempted) return null;
    screenChoice.nativeAttempted = true;
    return activeDisplaySource(screenChoice);
  },
  mainIpc,
  (result, source) => {
    // A successful native monitor capture does not call getDisplayMedia unless
    // desktop audio was requested. In the silent case, discard the unused pick.
    if (shouldClearDisplayChoiceAfterNativeCapture(result, source, screenChoice)) screenChoice = null;
  },
);

mainIpc.handle('screen:choose', (_event, id, audio) => {
  const source = screenSources.get(id);
  // Звук экрана умеют и Windows, и macOS 14.2+ (Chromium берёт его через CoreAudio Tap).
  // На более старых macOS система просто не даст дорожке звука данных — тогда показываем без звука
  screenChoice = source ? {
    source,
    audio: Boolean(audio) && (process.platform === 'win32' || process.platform === 'darwin'),
    expiresAt: Date.now() + 15_000,
  } : null;
  return Boolean(source);
});

mainIpc.on('attention', () => {
  if (win && !win.isFocused()) win.flashFrame(true);
});

mainIpc.on('focus', showWindow);

// Меню по правой кнопке: скопировать текст и команды правки в полях ввода
// Превью ссылки для зашифрованного сообщения — страницу грузит приложение отправителя, а не сервер
mainIpc.handle('preview:fetch', (_event, url) => fetchPreview(String(url)));
registerVault(mainIpc);
registerIdentityVault(mainIpc);
registerDeviceKey(mainIpc);
registerClipboardImage(mainIpc);

// ---------- Плавающее окно трансляции ----------
// Отдельное окно Windows: его можно растянуть за края, унести на другой монитор и оставить поверх остальных.
// Картинку шлём кадрами из главного окна — видео остаётся одно, звук идёт как обычно

let pipWin = null;

function closePip() {
  if (pipWin && !pipWin.isDestroyed()) pipWin.close();
}

function pipTitle(text) {
  safeWindowSend(pipWin, 'pip:title', String(text || ''));
}

ipcMain.handle('pip:open', (event, opts = {}) => {
  if (!isTrustedMainIpc(event)) throw new Error('Untrusted IPC sender');
  if (!canOpenPip(event.sender, getLiveWebContents(win))) throw new Error('Недостаточно прав для открытия PiP');
  if (pipWin && !pipWin.isDestroyed()) {
    pipTitle(opts.title);
    pipWin.focus();
    return { ok: true };
  }
  pipWin = require('./pip-window').createPipWindow(win,opts.bounds);
  const opened = pipWin;
  opened.on('close', () => {
    if (win && !win.isDestroyed()) safeWindowSend(win, 'pip:closed', opened.getBounds());
  });
  opened.on('closed', () => {
    if (pipWin === opened) pipWin = null;
  });
  return opened.loadFile(pipEntry).then(() => {
    if (opened.isDestroyed()) return { ok:false };
    safeWindowSend(opened,'pip:title',String(opts.title || ''));
    return { ok:true };
  }, () => {
    if (!opened.isDestroyed()) opened.close();
    return { ok:false };
  });
});

ipcMain.on('pip:frame', (event, dataUrl) => {
  if (!isTrustedMainIpc(event)) return;
  if (!canSendPipFrame(event.sender, getLiveWebContents(win))) return;
  if (!pipWin?.isDestroyed() && isSafePipFrameData(dataUrl)) safeWindowSend(pipWin, 'pip:frame', dataUrl);
});
ipcMain.on('pip:close', (event) => {
  const fromMain = isTrustedMainIpc(event);
  const pipContents = getLiveWebContents(pipWin);
  const fromPip = isTrustedIpcEvent(event, pipContents, pipEntry);
  if ((fromMain || fromPip) && canClosePip(event.sender, getLiveWebContents(win), pipContents)) closePip();
});

const EDIT_COMMANDS = new Set(['cut', 'copy', 'paste', 'selectAll']);
mainIpc.on('edit', (event, command) => {
  if (EDIT_COMMANDS.has(command)) event.sender[command]();
});

// Настоящий выход из приложения и завершение работы Windows
let cacheShutdown,cacheDone=false;
app.on('before-quit', event => {
  quitting = true;
  closePip();
  if (cacheDone) return;
  event.preventDefault();
  if (cacheShutdown) return;
  // Keep the session alive until Chromium finishes clearing its HTTP cache.
  // Do not block shutdown indefinitely if a renderer has crashed.
  let deadline;
  cacheShutdown=Promise.race([musicPage.shutdown(),
    new Promise(resolve=>{deadline=setTimeout(resolve,4000);})]).finally(()=>{
      clearTimeout(deadline);
      cacheDone=true;
      app.quit();
    });
});
app.on('session-end', () => {
  quitting = true;
});
app.on('will-quit', () => {
  if (manualUpdate()) {
    macUpdate.discardPendingDownloads();
    // The splash can say "installing" before the helper actually starts.
    // The updater protects bundles already in use by a running helper.
    macUpdate.discard(macUpdateApp);
  }
  globalShortcut.unregisterAll();
  ptt?.stop();
  tray?.destroy();
});
app.on('window-all-closed', () => app.quit());
