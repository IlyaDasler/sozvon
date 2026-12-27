// Трансляция монитора своим захватом (native/capture). Chromium снимает кадр 3440×1440 ~20 мс — потолок ~51 к/с;
// модуль берёт его у Windows за 2,5 мс и уменьшает на видеокарте. Кадры идут в окно общей текстурой (sharedTexture),
// без копирования через процессор; там из них собирается дорожка для WebRTC.
// Окно приложения как источник, другая ОС, модуль не собран или первый кадр не дошёл (две видеокарты) — null,
// и окно снимает экран по-старому, через Chromium.
const { app, ipcMain, screen, sharedTexture } = require('electron');
const capture = require('./native/capture');
const { fitSize, validNativeCaptureMode } = require('./screen-size');

const FIRST_FRAME_MS = 2000;
const MAX_IN_FLIGHT = 2; // окно не успевает — лишние кадры не копим

let session = null;
let sessionId = 0;
let onStop = null;

/** Монитор Windows для источника «screen:…» — по прямоугольнику в физических пикселях */
function outputFor(source) {
  const display = screen.getAllDisplays().find((d) => String(d.id) === String(source.display_id));
  if (!display) return null;
  const r = screen.dipToScreenRect(null, display.bounds);
  return capture.outputs().find((o) => o.left === r.x && o.top === r.y) || null;
}

/** Свой захват не вышел — окно снимет экран через Chromium; почему — в журнал */
function fallback(reason) {
  console.warn('Свой захват не используется:', reason);
  return Promise.resolve(null);
}

// Пока идёт показ, процессы Созвона — с приоритетом «выше обычного»: окно (кодировщик), видеокарта (передача
// кадров) и главный (захват). Иначе тяжёлая игра забирает процессор и 1440p падает до 17 к/с (e2e-screen-fps, E2E_CPU_LOAD)
let boosted = [];

function boost(frame) {
  const gpu = app.getAppMetrics().find((m) => m.type === 'GPU')?.pid;
  boosted = [process.pid, frame.osProcessId, gpu].filter((pid) => pid && capture.setPriority(pid, 'above'));
}

function stop() {
  const notify = onStop;
  onStop = null;
  session?.stop();
  session = null;
  notify?.();
  for (const pid of boosted.splice(0)) capture.setPriority(pid, 'normal');
}

/** Запустить захват монитора в окно frame; { width, height, id } — когда первый кадр дошёл, иначе null */
function start(frame, source, mode) {
  if (!validNativeCaptureMode(mode)) return fallback('некорректный режим захвата');
  stop();
  if (!capture || !sharedTexture) return fallback('модуль захвата недоступен');
  if (!source?.id.startsWith('screen:')) return fallback('выбран не монитор');
  const output = outputFor(source);
  if (!output) return fallback(`монитор ${source.display_id} не найден среди ${JSON.stringify(capture.outputs())}`);
  const size = fitSize({ width: output.right - output.left, height: output.bottom - output.top }, mode);
  return new Promise((resolve) => {
    let inFlight = 0;
    let first = true;
    let transferErrors = 0;
    const done = (result) => {
      if (!first) return;
      first = false;
      clearTimeout(timer);
      if (!result && session === current) stop();
      resolve(result);
    };
    let current;
    try {
      current = capture.start({ output: output.index, name: output.name, width: size.width, height: size.height, fps: mode.fps }, async (slot, handle, timestamp) => {
        // The worker sends an empty callback if DXGI cannot resume this display.
        if (slot === undefined) {
          if (session === current) stop();
          return;
        }
        if (session !== current || inFlight >= MAX_IN_FLIGHT || frame.isDestroyed()) return current.release(slot);
        inFlight++;
        let imported;
        try {
          imported = sharedTexture.importSharedTexture({
            textureInfo: { pixelFormat: 'bgra', codedSize: size, visibleRect: { x: 0, y: 0, ...size }, timestamp, handle: { ntHandle: handle } },
            allReferencesReleased: () => current.release(slot),
          });
          await sharedTexture.sendSharedTexture({ frame, importedSharedTexture: imported }, id);
          transferErrors = 0;
          if (session !== current || frame.isDestroyed()) return done(null);
          if (first) boost(frame);
          done({ ...size, id });
        } catch (err) {
          if (!imported) current.release(slot);
          if (session !== current) return;
          transferErrors++;
          if (transferErrors === 1) console.warn('Свой захват: кадр не передан —', err.message);
          if (first) done(null);
          else if (transferErrors >= 3) stop();
        } finally {
          imported?.release();
          inFlight--;
        }
      });
    } catch (err) {
      return resolve(fallback(err.message)); // Windows не дала захватить монитор
    }
    session = current;
    const id = ++sessionId;
    onStop = () => {
      done(null);
      if (!frame.isDestroyed()) {
        try {
          frame.send('screen:native-ended', id);
        } catch (error) {
          if (!frame.isDestroyed()) console.warn('Свой захват: окно недоступно —', error.message);
        }
      }
    };
    const timer = setTimeout(() => {
      if (session === current) console.warn('Свой захват: первый кадр не дошёл за', FIRST_FRAME_MS, 'мс');
      done(null);
    }, FIRST_FRAME_MS);
  });
}

/** chosenSource() — источник, который человек выбрал в окне выбора экрана */
function registerNativeScreen(chosenSource, ipc = ipcMain, onStarted = () => {}) {
  ipc.handle('screen:native-start', async (event, mode) => {
    const source = chosenSource();
    if (!source) return null;
    const result = await start(event.senderFrame, source, mode);
    onStarted(result, source);
    return result;
  });
  // Остановить только свой захват: при смене окна на ходу новый уже запущен, старая дорожка его не трогает
  ipc.handle('screen:native-stop', (_event, id) => id === sessionId && stop());
}

module.exports = { registerNativeScreen, stopNativeScreen: stop };
