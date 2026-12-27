// Запуск как у Discord: окошко загрузки проверяет обновления; новая версия — скачать и поставить,
// нет её, нет сети или проверка затянулась — открыть приложение
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { runStartup, canAutoInstall, revealWindowWithWatchdog, createRendererRecovery } = require('../startup');

function fakeUpdater(script) {
  const u = new EventEmitter();
  u.downloads = 0;
  u.checkForUpdates = () => {
    setImmediate(() => script.check?.(u));
    return Promise.resolve();
  };
  u.downloadUpdate = () => {
    u.downloads++;
    setImmediate(() => script.download?.(u));
    return Promise.resolve();
  };
  return u;
}

const run = (updater, timeoutMs = 1000, platform = 'win32', downloadTimeoutMs = 1000) => {
  const shown = [];
  return runStartup(updater, { onStatus: (s) => shown.push(s), timeoutMs, downloadTimeoutMs, platform }).then((result) => ({ result, shown }));
};

test('новой версии нет — запускаем приложение', async () => {
  const u = fakeUpdater({ check: (u) => u.emit('update-not-available', {}) });
  const { result, shown } = await run(u);
  assert.equal(result, 'start');
  assert.deepEqual(shown.map((s) => s.state), ['checking', 'starting']);
  assert.equal(u.downloads, 0);
});

test('есть новая версия — качаем с процентами и ставим', async () => {
  const u = fakeUpdater({
    check: (u) => u.emit('update-available', { version: '2.4.2' }),
    download: (u) => {
      u.emit('download-progress', { percent: 41.6 });
      u.emit('update-downloaded', { version: '2.4.2' });
    },
  });
  const { result, shown } = await run(u);
  assert.equal(result, 'install');
  assert.deepEqual(shown, [
    { state: 'checking' },
    { state: 'downloading', version: '2.4.2', percent: 0 },
    { state: 'downloading', version: '2.4.2', percent: 42 },
    { state: 'installing', version: '2.4.2' },
  ]);
});

test('не начинает загрузку кандидата до проверки подписанного манифеста', async () => {
  const u = fakeUpdater({
    check: (u) => u.emit('update-available', { version: '3.9.0' }),
  });
  const result = await runStartup(u, {
    onStatus: () => {}, timeoutMs: 1000, downloadTimeoutMs: 1000, platform: 'win32',
    verifyCandidate: async () => { throw new Error('candidate mismatch'); },
  });
  assert.equal(result, 'start');
  assert.equal(u.downloads, 0);
});

test('устаревшая проверка кандидата не запускает загрузку после выбора новой версии', async () => {
  let releaseFirst;
  const firstCheck = new Promise((resolve) => { releaseFirst = resolve; });
  const u = fakeUpdater({
    check: (u) => {
      u.emit('update-available', { version: '3.9.0' });
      setImmediate(() => {
        u.emit('update-available', { version: '3.9.1' });
        releaseFirst();
      });
    },
    download: (u) => u.emit('update-not-available', {}),
  });
  const result = runStartup(u, {
    onStatus: () => {}, timeoutMs: 1000, downloadTimeoutMs: 1000, platform: 'win32',
    verifyCandidate: async (info) => { if (info.version === '3.9.0') await firstCheck; },
  });
  assert.equal(await result, 'start');
  assert.equal(u.downloads, 1);
});

test('зависшая проверка подписанного кандидата не удерживает заставку и не начинает позднюю загрузку', async () => {
  let releaseVerification;
  const verification = new Promise((resolve) => { releaseVerification = resolve; });
  const u = fakeUpdater({ check: (u) => u.emit('update-available', { version: '3.9.0' }) });
  const result = await runStartup(u, {
    onStatus: () => {}, timeoutMs: 15, downloadTimeoutMs: 1000, platform: 'win32',
    verifyCandidate: () => verification,
  });
  assert.equal(result, 'start');
  releaseVerification();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(u.downloads, 0);
});

test('старая проверка не завершает новую попытку установки вместо payload актуальной версии', async () => {
  let releaseVerification;
  const verification = new Promise((resolve) => { releaseVerification = resolve; });
  const u = fakeUpdater({
    check: (u) => {
      u.emit('update-available', { version: '3.9.0' });
      setImmediate(() => {
        u.emit('update-downloaded', { version: '3.9.0', downloadedFile: 'old.exe' });
        u.emit('update-available', { version: '3.9.1' });
        u.emit('update-downloaded', { version: '3.9.1', downloadedFile: 'current.exe' });
        releaseVerification();
      });
    },
  });
  const result = await runStartup(u, {
    onStatus: () => {}, timeoutMs: 1000, downloadTimeoutMs: 1000, platform: 'win32',
    verifyDownloaded: async (info) => {
      if (info.version === '3.9.0') await verification;
    },
  });
  assert.equal(result, 'install');
});

test('ошибка проверки скачанного payload никогда не возвращает install', async () => {
  const u = fakeUpdater({
    check: (u) => u.emit('update-available', { version: '3.9.0' }),
    download: (u) => u.emit('update-downloaded', { version: '3.9.0', downloadedFile: 'bad.exe' }),
  });
  const result = await runStartup(u, {
    onStatus: () => {}, timeoutMs: 1000, downloadTimeoutMs: 1000, platform: 'win32',
    verifyDownloaded: async () => { throw new Error('manifest fetch failed'); },
  });
  assert.equal(result, 'start');
});

test('ошибка проверки (нет сети) — запускаем приложение', async () => {
  const u = fakeUpdater({ check: (u) => u.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED')) });
  assert.equal((await run(u)).result, 'start');
});

test('проверка затянулась — не держим человека, запускаем', async () => {
  const u = fakeUpdater({});
  const started = Date.now();
  assert.equal((await run(u, 50)).result, 'start');
  assert.ok(Date.now() - started < 1000);
});

test('скачивание сорвалось — запускаем приложение, обновление предложат позже', async () => {
  const u = fakeUpdater({
    check: (u) => u.emit('update-available', { version: '2.4.2' }),
    download: (u) => u.emit('error', new Error('обрыв')),
  });
  assert.equal((await run(u)).result, 'start');
});

test('updater молчит после начала скачивания — заставка закрывается по таймауту бездействия', async () => {
  const u = fakeUpdater({ check: (u) => u.emit('update-available', { version: '2.4.2' }) });
  const { result, shown } = await run(u, 1000, 'win32', 25);
  assert.equal(result, 'start');
  assert.deepEqual(shown.map((status) => status.state), ['checking', 'downloading', 'starting']);
});

test('прогресс скачивания продлевает watchdog до завершения загрузки', async () => {
  const u = fakeUpdater({
    check: (u) => u.emit('update-available', { version: '2.4.2' }),
    download: (u) => {
      setTimeout(() => u.emit('download-progress', { percent: 20 }), 35);
      setTimeout(() => u.emit('update-downloaded', { version: '2.4.2' }), 75);
    },
  });
  assert.equal((await run(u, 1000, 'win32', 60)).result, 'install');
});

test('после запуска события обновления больше не трогают окно загрузки', async () => {
  const u = fakeUpdater({ check: (u) => u.emit('update-not-available', {}) });
  const { shown } = await run(u);
  u.emit('update-available', { version: '9.9.9' });
  assert.equal(shown.length, 2);
});

test('заставка ждёт готовности интерфейса после загрузки HTML и не блокирует окно при задержке', async () => {
  for (const slow of [false,true]) {
    const webContents=new EventEmitter();
    webContents.isLoading=()=>false;
    let ready;
    const events=[];
    const win={webContents,show:()=>events.push('show'),startupScreen:new Promise(resolve=>{ready=resolve;})};
    const pending=revealWindowWithWatchdog(win,{close:()=>events.push('close')},{timeoutMs:30});
    assert.deepEqual(events,[]);
    if (!slow) ready();
    assert.equal(await pending,'loaded');
    ready();
    assert.deepEqual(events,['show','close']);
  }
});

test('заставка закрывается по watchdog даже если renderer не заканчивает загрузку', async () => {
  const webContents = new EventEmitter();
  webContents.isLoading = () => true;
  let shows = 0;
  let closes = 0;
  const win = { webContents, show: () => shows++, isDestroyed: () => false };
  const splash = { close: () => closes++, isDestroyed: () => false };
  let failureReason;
  await revealWindowWithWatchdog(win, splash, { timeoutMs: 15, onLoadFailure: (reason) => { failureReason = reason; } });
  assert.equal(failureReason, 'timeout');
  assert.equal(shows, 1);
  assert.equal(closes, 1);
  webContents.emit('did-finish-load');
  assert.equal(shows, 1);
});

test('заставка уступает main window сразу после завершения загрузки', async () => {
  const webContents = new EventEmitter();
  webContents.isLoading = () => true;
  let shows = 0;
  let closes = 0;
  const pending = revealWindowWithWatchdog(
    { webContents, show: () => shows++, isDestroyed: () => false },
    { close: () => closes++, isDestroyed: () => false },
    { timeoutMs: 1000 },
  );
  webContents.emit('did-finish-load');
  await pending;
  assert.equal(shows, 1);
  assert.equal(closes, 1);
});

test('ошибка загрузки раскрывает fallback, destroyed window лишь закрывает заставку', async () => {
  const webContents = new EventEmitter();
  webContents.isLoading = () => true;
  let shows = 0;
  let closes = 0;
  let failureReason;
  const win = { webContents, show: () => shows++, isDestroyed: () => false };
  const splash = { close: () => closes++, isDestroyed: () => false };
  const failed = revealWindowWithWatchdog(win, splash, { timeoutMs: 1000, onLoadFailure: (reason) => { failureReason = reason; } });
  webContents.emit('did-fail-load', {}, -105, 'network error', 'file:///app/index.html', true);
  assert.equal(await failed, 'failed');
  assert.equal(failureReason, 'failed');
  webContents.emit('did-finish-load');
  assert.equal(shows, 1);
  assert.equal(closes, 1);

  const deadContents = new EventEmitter();
  deadContents.isLoading = () => true;
  let deadCloses = 0;
  const dead = revealWindowWithWatchdog(
    { webContents: deadContents, show: () => assert.fail('destroyed window must not show'), isDestroyed: () => true },
    { close: () => deadCloses++, isDestroyed: () => false },
    { timeoutMs: 1000 },
  );
  deadContents.emit('destroyed');
  assert.equal(await dead, 'destroyed');
  assert.equal(deadCloses, 1);
});

test('watchdog очищает listeners через захваченный WebContents при закрытии окна', async () => {
  const contents = new EventEmitter();
  contents.isLoading = () => true;
  contents.isDestroyed = () => windowDestroyed;
  let windowDestroyed = false;
  let webContentsReads = 0;
  const win = {
    get webContents() {
      webContentsReads++;
      if (windowDestroyed) throw new Error('Object has been destroyed');
      return contents;
    },
    isDestroyed: () => windowDestroyed,
    show: () => assert.fail('destroyed window must not show'),
  };
  let splashCloses = 0;
  const splash = { isDestroyed: () => false, close: () => splashCloses++ };

  const pending = revealWindowWithWatchdog(win, splash, { timeoutMs: 1000 });
  windowDestroyed = true;
  contents.emit('destroyed');

  assert.equal(await pending, 'destroyed');
  assert.equal(webContentsReads, 1);
  // A destroyed native WebContents owns these listeners and will release them
  // with itself; calling removeListener on it can throw in Electron.
  assert.equal(contents.listenerCount('did-finish-load'), 1);
  assert.equal(contents.listenerCount('did-fail-load'), 1);
  assert.equal(contents.listenerCount('render-process-gone'), 1);
  assert.equal(contents.listenerCount('destroyed'), 1);
  assert.equal(splashCloses, 1);
});

test('заставка переживает гонку уничтожения WebContents при очистке listeners', async () => {
  const contents = new EventEmitter();
  contents.isLoading = () => true;
  let destroyed = false;
  let removeAttempts = 0;
  const removeListener = contents.removeListener.bind(contents);
  contents.isDestroyed = () => destroyed;
  contents.removeListener = (event, listener) => {
    removeAttempts++;
    if (!destroyed) {
      destroyed = true;
      throw new TypeError('Object has been destroyed');
    }
    return removeListener(event, listener);
  };
  const win = {
    webContents: contents,
    isDestroyed: () => destroyed,
    show: () => assert.fail('destroyed window must not show'),
  };
  let splashCloses = 0;
  const splash = { isDestroyed: () => false, close: () => splashCloses++ };

  const pending = revealWindowWithWatchdog(win, splash, { timeoutMs: 1000 });
  assert.doesNotThrow(() => contents.emit('did-finish-load'));

  assert.equal(await pending, 'loaded');
  assert.equal(removeAttempts, 1);
  assert.equal(splashCloses, 1);
});

test('на macOS при запуске ставим подготовленный ZIP через свой установщик', async () => {
  const u = fakeUpdater({ check: (u) => u.emit('update-available', { version: '3.4.1' }) });
  const shown = [];
  let preparedVersion = null;
  const result = await runStartup(u, {
    onStatus: (status) => shown.push(status),
    timeoutMs: 1000,
    downloadTimeoutMs: 1000,
    platform: 'darwin',
    verifyCandidate: async (info) => assert.equal(info.version, '3.4.1'),
    downloadMacUpdate: async (info, onProgress) => {
      preparedVersion = info.version;
      onProgress(60);
      return '/tmp/Sozvon.app';
    },
  });
  assert.equal(result, 'install');
  assert.equal(preparedVersion, '3.4.1');
  assert.equal(canAutoInstall('darwin', result), true);
  assert.equal(canAutoInstall('win32', 'install'), true);
  assert.equal(u.downloads, 0, 'macOS must not invoke the Squirrel updater');
  assert.deepEqual(shown.map((status) => status.state), ['checking', 'downloading', 'downloading', 'installing']);
  // Если ставить нечего — приложение просто открывается на любой платформе
  assert.equal(canAutoInstall('win32', 'start'), false);
  assert.equal(canAutoInstall('darwin', 'start'), false);
});

test('после отката macOS проверяет версию, но не закрывает восстановленное приложение ради повторной установки', async () => {
  const u = fakeUpdater({ check: (u) => u.emit('update-available', { version: '4.0.1' }) });
  let checks = 0;
  let downloads = 0;
  const options = {
    platform: 'darwin',
    onStatus() {},
    verifyCandidate: async () => { checks++; },
    downloadMacUpdate: async () => { downloads++; },
  };
  assert.equal(await runStartup(u, { ...options, recovered: true }), 'start');
  assert.equal(checks, 1);
  assert.equal(downloads, 0);
  assert.equal(await runStartup(u, options), 'install');
  assert.equal(downloads, 1);
});

test('renderer crash fallback loads once and can retry after load failure', async () => {
  let calls = 0;
  let rejectLoad;
  const recovery = createRendererRecovery(() => {
    calls++;
    return new Promise((_, reject) => { rejectLoad = reject; });
  });

  assert.equal(recovery.loadIfFailed(false), false);
  assert.equal(recovery.loadIfFailed(true), true);
  assert.equal(recovery.loadIfFailed(true), false);
  assert.equal(calls, 1);

  rejectLoad(new Error('fallback page failed'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(recovery.loadIfFailed(true), true);
  assert.equal(calls, 2);

  recovery.didFinishLoad();
  assert.equal(recovery.loadIfFailed(true), true);
  assert.equal(calls, 3);
});

test('на macOS запуск не качает Squirrel-обновление и не уходит в install', async () => {
  const u = fakeUpdater({ check: (u) => u.emit('update-available', { version: '3.4.1' }) });
  const { result, shown } = await run(u, 1000, 'darwin');
  assert.equal(result, 'start');
  assert.equal(u.downloads, 0);
  assert.deepEqual(shown.map((s) => s.state), ['checking', 'starting']);
});

test('macOS ignores stale Squirrel events until the verified bundle is ready', async () => {
  const u = fakeUpdater({ check: (updater) => updater.emit('update-available', { version: '4.0.0' }) });
  const result = await runStartup(u, {
    onStatus() {},
    platform: 'darwin',
    downloadMacUpdate: async () => {
      u.emit('update-downloaded', { version: '4.0.0' });
      throw new Error('incomplete archive');
    },
  });
  assert.equal(result, 'start');
});

test('macOS startup uses only the ZIP download once preparation begins', async () => {
  const u = fakeUpdater({ check: updater => updater.emit('update-available', { version: '4.0.1' }) });
  const shown = [];
  let starts = 0;
  const result = await runStartup(u, {
    onStatus: s => shown.push(s),
    platform: 'darwin',
    downloadMacUpdate: async (_info, progress) => {
      starts++;
      if (starts === 1) {
        u.emit('download-progress', { percent: 5 });
        u.emit('update-available', { version: '4.0.2' });
        u.emit('update-not-available', {});
        u.emit('error', Error('late provider error'));
      }
      progress(100);
      return '/tmp/Sozvon.app';
    },
  });
  assert.equal(result, 'install');
  assert.equal(starts, 1);
  assert.deepEqual(shown.at(-1), { state: 'installing', version: '4.0.1' });
  assert.ok(!shown.some(s => s.percent === 5));
});

test('startup continues when the provider fails before emitting an event', async () => {
  for (const check of [() => { throw Error('provider'); }, async () => { throw Error('offline'); }]) {
    const updater = new (require('node:events').EventEmitter)();
    updater.checkForUpdates = check;
    const result = await runStartup(updater, { onStatus() {}, timeoutMs: 2000 });
    assert.equal(result, 'start');
    assert.equal(updater.listenerCount('update-available'), 0);
  }
});
