// Запуск как у Discord: окошко загрузки сначала проверяет обновления. Есть новая версия — качаем её
// и ставим (приложение перезапустится уже новым); нет её, нет сети или проверка затянулась — открываем приложение.
// updater — autoUpdater из electron-updater (события и checkForUpdates/downloadUpdate), onStatus — что показать в окошке:
// { state: 'checking' | 'downloading' | 'installing' | 'starting', version?, percent? }

const CHECK_TIMEOUT_MS = 8000;
const DOWNLOAD_STALL_TIMEOUT_MS = 60_000;
const WINDOW_LOAD_TIMEOUT_MS = 12_000;

/** Show the main window after load, or reveal it after a bounded wait if loading hangs. */
function revealWindowWithWatchdog(win, splash, { timeoutMs = WINDOW_LOAD_TIMEOUT_MS, onLoadFailure } = {}) {
  return new Promise((resolve) => {
    // Keep the original EventEmitter reference. BrowserWindow.webContents can
    // throw after a concurrent close, including while removing listeners.
    let contents = null;
    try { contents = win?.webContents || null; } catch {}
    let settled = false;
    let timer;
    const removeListener = (event, listener) => {
      try {
        if (contents.isDestroyed?.()) return;
        contents.removeListener(event, listener);
      } catch (error) {
        // Electron may destroy WebContents between the liveness check and
        // removeListener(). The destroyed event is terminal, so its listeners
        // can be left for the native object to release with itself.
        if (error?.message === 'Object has been destroyed') return;
        try {
          if (contents.isDestroyed?.()) return;
        } catch (destroyError) {
          if (destroyError?.message === 'Object has been destroyed') return;
          throw destroyError;
        }
        throw error;
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      if (!contents) return;
      removeListener('did-finish-load', onLoaded);
      removeListener('did-fail-load', onFailed);
      removeListener('render-process-gone', onRendererGone);
      removeListener('destroyed', onDestroyed);
    };
    const finish = (reason) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (reason === 'timeout' || reason === 'failed' || reason === 'renderer-gone') {
        try { onLoadFailure?.(reason); } catch {}
      }
      if (reason !== 'destroyed' && !win.isDestroyed?.()) win.show();
      try {
        if (!splash?.isDestroyed?.()) splash?.close();
      } catch (error) {
        if (error?.message !== 'Object has been destroyed') throw error;
      }
      resolve(reason);
    };
    let waitingForScreen = false;
    const onLoaded = () => {
      if (!win.startupScreen) return finish('loaded');
      if (waitingForScreen) return;
      waitingForScreen = true;
      // An offline or slow login must still expose the retry UI.
      clearTimeout(timer);
      timer = setTimeout(()=>finish('loaded'), Math.min(timeoutMs,4500));
      win.startupScreen.then(()=>finish('loaded'),()=>finish('failed'));
    };
    const onFailed = (_event, errorCode, _description, _url, isMainFrame) => {
      if (isMainFrame === false || errorCode === -3) return;
      finish('failed');
    };
    const onRendererGone = () => finish('renderer-gone');
    const onDestroyed = () => finish('destroyed');
    timer = setTimeout(() => finish('timeout'), timeoutMs);
    if (!contents || win.isDestroyed?.() || contents.isDestroyed?.()) return finish('destroyed');
    // Avoid EventEmitter.once here: Electron's once wrapper calls
    // removeListener before our callback, and can throw if destruction races
    // the event dispatch. We remove these handlers explicitly while alive.
    contents.on('did-finish-load', onLoaded);
    contents.on('did-fail-load', onFailed);
    contents.on('render-process-gone', onRendererGone);
    contents.on('destroyed', onDestroyed);
    try {
      if (win.isDestroyed?.() || contents.isDestroyed?.()) finish('destroyed');
      else if (!contents.isLoading()) onLoaded();
    } catch (error) {
      if (error?.message === 'Object has been destroyed' || contents.isDestroyed?.()) finish('destroyed');
      else finish('failed');
    }
  });
}

/** Чем кончился запуск: 'install' — обновление скачано, ставим; 'start' — открываем приложение */
function runStartup(updater, { onStatus, timeoutMs = CHECK_TIMEOUT_MS, downloadTimeoutMs = DOWNLOAD_STALL_TIMEOUT_MS, platform = process.platform, verifyCandidate, verifyDownloaded, downloadMacUpdate, recovered = false }) {
  return new Promise((resolve) => {
    let version = null;
    let timer = null;
    let settled = false;
    let candidateGeneration = 0;
    let preparingMac = false;
    const providerFailed = () => {
      if (!preparingMac) finish('start');
    };
    const handlers = {
      'update-available': async (info) => {
        if (preparingMac) return;
        const generation = ++candidateGeneration;
        version = info.version;
        try {
          if (verifyCandidate) await verifyCandidate(info);
        } catch {
          if (!settled && generation === candidateGeneration) finish('start');
          return;
        }
        if (settled || generation !== candidateGeneration) return;
        clearTimeout(timer);
        // macOS uses the verified ZIP swapper because Squirrel.Mac requires an Apple signature.
        // Do not finish startup until our updater has prepared the complete, verified app bundle.
        if (platform === 'darwin') {
          // A rollback must reopen the previous app without immediately repeating
          // the failed install. The normal verified manual update remains available.
          if (recovered || typeof downloadMacUpdate !== 'function') return finish('start');
          // Once handed to our ZIP downloader, only its own result and stall
          // timer can finish startup. Native updater events can arrive late.
          preparingMac = true;
          onStatus({ state: 'downloading', version, percent: 0 });
          timer = setTimeout(() => finish('start'), downloadTimeoutMs);
          try {
            await downloadMacUpdate(info, (percent) => {
              if (settled || generation !== candidateGeneration) return;
              onStatus({ state: 'downloading', version, percent: Math.round(percent) });
              clearTimeout(timer);
              timer = setTimeout(() => finish('start'), downloadTimeoutMs);
            });
            if (!settled && generation === candidateGeneration) finish('install');
          } catch {
            if (generation === candidateGeneration) finish('start');
          }
          return;
        }
        onStatus({ state: 'downloading', version, percent: 0 });
        timer = setTimeout(() => finish('start'), downloadTimeoutMs);
        updater.downloadUpdate().catch(() => {}); // ошибка придёт событием 'error'
      },
      'download-progress': (p) => {
        if (platform === 'darwin') return;
        onStatus({ state: 'downloading', version, percent: Math.round(p.percent) });
        clearTimeout(timer);
        timer = setTimeout(() => finish('start'), downloadTimeoutMs);
      },
      'update-downloaded': async (info) => {
        if (platform === 'darwin') return;
        try {
          // The cached payload can outlive a newer update-available event. Never
          // install bytes for a version other than the one this startup chose.
          if (!version || String(info?.version || '') !== String(version)) return finish('start');
          if (verifyDownloaded) await verifyDownloaded(info);
          if (settled || String(info?.version || '') !== String(version)) return;
          finish('install');
        } catch {
          finish('start');
        }
      },
      'update-not-available': providerFailed,
      error: providerFailed,
    };
    function finish(result) {
      if (settled) return;
      settled = true;
      candidateGeneration++;
      clearTimeout(timer);
      for (const [event, fn] of Object.entries(handlers)) updater.removeListener(event, fn);
      onStatus(result === 'install' ? { state: 'installing', version } : { state: 'starting' });
      resolve(result);
    }
    for (const [event, fn] of Object.entries(handlers)) updater.on(event, fn);
    onStatus({ state: 'checking' });
    timer = setTimeout(() => finish('start'), timeoutMs);
    // Some providers reject before emitting an error (for example during
    // initialisation). Do not leave an otherwise usable app on the splash.
    try {
      Promise.resolve(updater.checkForUpdates()).catch(providerFailed);
    } catch {
      providerFailed();
    }
  });
}

// Startup auto-install is supported on Windows (electron-updater) and macOS (verified ZIP swap).
const canAutoInstall = (platform, result) => result === 'install' && (platform === 'darwin' || platform === 'win32');

function createRendererRecovery(loadFallback) {
  let loadingFallback = false;
  return {
    loadIfFailed(failed) {
      if (!failed || loadingFallback) return false;
      loadingFallback = true;
      try {
        Promise.resolve(loadFallback()).catch(() => { loadingFallback = false; });
      } catch {
        loadingFallback = false;
        return false;
      }
      return true;
    },
    didFinishLoad() {
      loadingFallback = false;
    },
  };
}

module.exports = {
  runStartup,
  CHECK_TIMEOUT_MS,
  DOWNLOAD_STALL_TIMEOUT_MS,
  WINDOW_LOAD_TIMEOUT_MS,
  revealWindowWithWatchdog,
  canAutoInstall,
  createRendererRecovery,
};
