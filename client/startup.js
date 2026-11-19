// Запуск как у Discord: окошко загрузки сначала проверяет обновления. Есть новая версия — качаем её
// и ставим (приложение перезапустится уже новым); нет её, нет сети или проверка затянулась — открываем приложение.
// updater — autoUpdater из electron-updater (события и checkForUpdates/downloadUpdate), onStatus — что показать в окошке:
// { state: 'checking' | 'downloading' | 'installing' | 'starting', version?, percent? }

const CHECK_TIMEOUT_MS = 8000;

/** Чем кончился запуск: 'install' — обновление скачано, ставим; 'start' — открываем приложение */
function runStartup(updater, { onStatus, timeoutMs = CHECK_TIMEOUT_MS, platform = process.platform, verifyDownloaded }) {
  return new Promise((resolve) => {
    let version = null;
    let timer = null;
    let settled = false;
    const handlers = {
      'update-available': (info) => {
        clearTimeout(timer);
        version = info.version;
        // На macOS Squirrel.Mac без подписи не ставит обновление и может
        // оставить приложение на заставке. Не качаем им — обновление делает mac-update.
        if (platform === 'darwin') return finish('start');
        onStatus({ state: 'downloading', version, percent: 0 });
        updater.downloadUpdate().catch(() => {}); // ошибка придёт событием 'error'
      },
      'download-progress': (p) => onStatus({ state: 'downloading', version, percent: Math.round(p.percent) }),
      'update-downloaded': async (info) => {
        try {
          if (verifyDownloaded) await verifyDownloaded(info);
          finish('install');
        } catch {
          finish('start');
        }
      },
      'update-not-available': () => finish('start'),
      error: () => finish('start'),
    };
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const [event, fn] of Object.entries(handlers)) updater.removeListener(event, fn);
      onStatus(result === 'install' ? { state: 'installing', version } : { state: 'starting' });
      resolve(result);
    }
    for (const [event, fn] of Object.entries(handlers)) updater.on(event, fn);
    onStatus({ state: 'checking' });
    timer = setTimeout(() => finish('start'), timeoutMs);
    updater.checkForUpdates().catch(() => {});
  });
}

// Ставим ли обновление при запуске этим путём (Squirrel/NSIS). На macOS нельзя: Squirrel.Mac
// ставит только подписанное приложение и на неподписанном зависает на заставке «Устанавливаем…»
const canAutoInstall = (platform, result) => result === 'install' && platform !== 'darwin';

module.exports = { runStartup, CHECK_TIMEOUT_MS, canAutoInstall };
