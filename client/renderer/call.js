// Звонки через WebRTC: звук, камера и демонстрация экрана, звуки вызова и индикатор «говорит».
// Один и тот же код работает и для звонка один на один, и для голосовой комнаты (там каждый соединён с каждым).

// Оба набора хранятся в приложении. Сигналы сведены с учётом громкости каждого события.
const SOUND_PACKS = { classic: 'Классический', winter: 'Новогодний' };
const BUILTIN_EVENTS = ['ring', 'ringback', 'notify', 'join', 'leave', 'end', 'mute', 'unmute', 'test'];
let soundPack = 'classic';
const soundBuffers = new Map();
let soundDecoder;

function soundLevel(kind) {
  if (kind === 'test') return .15;
  return kind === 'ring' || kind === 'ringback' ? .10 : .08;
}

function soundPath(pack, kind) {
  if (!Object.hasOwn(SOUND_PACKS, pack) || !BUILTIN_EVENTS.includes(kind)) throw new Error('Неизвестный сигнал');
  return `sounds/${pack}/${kind}.wav`;
}

function builtInSound(pack, kind) {
  const path = soundPath(pack, kind);
  if (!soundBuffers.has(path)) {
    // Общий декодер не открывает динамики. Отмена предпросмотра не прерывает загрузку для звонка.
    soundDecoder ??= new OfflineAudioContext(2, 1, 44100);
    const loading = fetch(path).then(response => {
      if (!response.ok) throw new Error(`Не удалось загрузить ${path}`);
      return response.arrayBuffer();
    }).then(bytes => soundDecoder.decodeAudioData(bytes)).catch(error => {
      soundBuffers.delete(path);
      throw error;
    });
    soundBuffers.set(path, loading);
  }
  return soundBuffers.get(path);
}

// Звуки играют в выбранные в настройках динамики
function newAudioContext(sinkId) {
  if (sinkId) {
    try {
      return new AudioContext({ sinkId });
    } catch {}
  }
  return new AudioContext();
}

// Fall back to HTML audio when this browser has no usable Web Audio output.
// A ringing call and the one-shot effects have independent playback lifetimes.
function signalOutput(sinkId) {
  if (typeof AudioContext !== 'undefined' && typeof OfflineAudioContext !== 'undefined') {
    try { return newAudioContext(sinkId); } catch { /* No free audio contexts. */ }
  }
  const sounds = new Set();
  return {
    state: 'running',
    close() {
      this.state = 'closed';
      for (const stop of sounds) stop();
    },
    async playFile(file, volume) {
      const audio = new Audio();
      const url = typeof file === 'string' ? file : URL.createObjectURL(file);
      const stop = () => {
        if (!sounds.delete(stop)) return;
        clearTimeout(timeout);
        audio.onended = audio.onerror = null;
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        if (typeof file !== 'string') URL.revokeObjectURL(url);
      };
      const timeout = setTimeout(stop, 35000);
      audio.onended = audio.onerror = stop;
      sounds.add(stop);
      try {
        audio.volume = Math.min(1, volume);
        audio.src = url;
        if (sinkId && audio.setSinkId) await audio.setSinkId(sinkId);
        if (!sounds.has(stop)) return 0;
        await audio.play();
        return Number.isFinite(audio.duration) ? audio.duration : 0;
      } catch (error) {
        stop();
        throw error;
      }
    },
  };
}

class Tone {
  constructor() {
    this.ctx = null;
    this.timer = null;
    this.sinkId = '';
    this.effect = null;
  }

  /** Повторяющийся сигнал: 'ring' — входящий, 'ringback' — исходящий. Свой звук (sounds.js) — вместо стандартного */
  loop(kind) {
    this.stop();
    const ctx = this.ctx = signalOutput(this.sinkId);
    const repeat = async () => {
      const result = await this.play(ctx, kind, soundLevel(kind));
      if (this.ctx !== ctx) return;
      const interval = kind === 'ring' ? 4200 : 3800;
      const delay = result.custom ? Math.max(result.duration * 1000 + 900, 2600) : interval;
      this.timer = setTimeout(repeat, delay);
    };
    void repeat();
  }

  async play(ctx, kind, volume, previewPack) {
    const custom = !previewPack && typeof customSounds !== 'undefined' && customSounds.get(kind);
    const pack = previewPack || soundPack;
    if (volume <= 0) return { duration: 0 };
    try {
      if (ctx.playFile) {
        const file = custom?.buffer?.file || soundPath(pack, kind);
        const duration = await ctx.playFile(file, typeof file === 'string' ? volume / soundLevel(kind) : volume * 6);
        if (ctx.state !== 'closed' && duration) this.lastPlayed = `${typeof file === 'string' ? pack : 'custom'}:${kind}`;
        return { duration, custom: typeof file !== 'string' };
      }
      const buffer = custom ? custom.buffer : await builtInSound(pack, kind);
      if (ctx.state === 'closed') return { duration: 0 };
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = custom ? Math.min(1, volume * 6) : volume / soundLevel(kind);
      src.connect(gain).connect(ctx.destination);
      src.start();
      this.lastPlayed = `${custom ? 'custom' : pack}:${kind}`;
      return { duration: buffer.duration, custom: !!custom };
    } catch (error) {
      if (ctx.state !== 'closed') console.warn('Не удалось воспроизвести сигнал', kind, error);
      return { duration: 0 };
    }
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.ctx?.close();
    this.ctx = null;
  }

  /** Короткий одиночный звук: 'end', 'mute', 'unmute', 'join', 'leave', 'test' */
  async blip(kind, sinkId = this.sinkId, volume = soundLevel(kind), previewPack) {
    if (volume <= 0) return 0;
    if (this.effect?.sinkId !== sinkId || this.effect?.ctx.state === 'closed') this.stopEffects();
    const effect = this.effect ??= { ctx: signalOutput(sinkId), sinkId, until: 0, pending: 0 };
    clearTimeout(effect.timer);
    effect.pending++;
    const { duration } = await this.play(effect.ctx, kind, volume, previewPack);
    if (effect !== this.effect) return 0;
    // Короткое уведомление не должно оборвать длинный файл или ещё загружающийся сигнал.
    effect.until = Math.max(effect.until, performance.now() + Math.max(2000, duration * 1000 + 500));
    if (--effect.pending === 0) effect.timer = setTimeout(() => this.stopEffects(), effect.until - performance.now());
    return duration;
  }

  stopEffects() {
    if (!this.effect) return;
    clearTimeout(this.effect.timer);
    if (this.effect.ctx.state !== 'closed') void this.effect.ctx.close();
    this.effect = null;
  }
}

// Следит за громкостью потока и сообщает, когда человек начинает и перестаёт говорить.
// onLevel (необязательно) получает громкость 0..1 — для полоски проверки микрофона
let meterCtx = null;

class LevelMeter {
  constructor(stream, onChange, onLevel) {
    if (typeof AudioContext === 'undefined') return;
    try { meterCtx ??= new AudioContext(); } catch { return; }
    if (meterCtx.state === 'suspended') void meterCtx.resume().catch(() => {});
    const analyser = meterCtx.createAnalyser();
    analyser.fftSize = 512;
    this.source = meterCtx.createMediaStreamSource(stream);
    this.source.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    let speaking = false;
    let lastLoud = 0;

    this.timer = setInterval(() => {
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += v * v;
      const rms = Math.sqrt(sum / data.length);
      onLevel?.(Math.min(1, rms * 6));
      const now = performance.now();
      if (rms > 0.015) lastLoud = now;
      const next = now - lastLoud < 300;
      if (next !== speaking) onChange?.((speaking = next));
    }, 60);
  }

  stop() {
    clearInterval(this.timer);
    this.source?.disconnect();
  }
}

// Шумоподавление нейросетью RNNoise (vendor/noise, MIT/BSD): звук микрофона чистится на этом компьютере —
// клавиатура, вентилятор, улица. Встроенное шумоподавление браузера при этом выключено, чтобы не портить голос дважды
let rnnoiseWasm = null;
async function noiseSuppressorNode(ctx) {
  const ns = await import('./vendor/noise/index.js');
  if (!rnnoiseWasm) {
    rnnoiseWasm = ns.loadRnnoise({ url: 'vendor/noise/rnnoise.wasm', simdUrl: 'vendor/noise/rnnoise_simd.wasm' })
      .then(binary => {
        if (!WebAssembly.validate(binary)) throw Error('Не удалось загрузить модель шумоподавления');
        return binary;
      }).catch(error => {
        rnnoiseWasm = null;
        throw error;
      });
  }
  const [wasmBinary] = await Promise.all([rnnoiseWasm, ctx.audioWorklet.addModule('voice-filter.js')]);
  const node = new AudioWorkletNode(ctx, 'sozvon-voice-filter', {
    processorOptions: { wasmBinary },
    channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(failed, 3000);
    function failed() {
      clearTimeout(timeout);
      reject(Error('Не запустился фильтр микрофона'));
    }
    node.onprocessorerror = failed;
    node.port.onmessage = ({ data }) => {
      if (data !== 'ready') return failed();
      clearTimeout(timeout);
      resolve();
    };
  });
  return node;
}

/** Дорожка микрофона через нейросеть: { track — очищенная, stop() — отпустить всё } */
async function denoiseTrack(raw, level = 2) {
  const ctx = new AudioContext({ sampleRate: 48000 });
  try {
    const node = await noiseSuppressorNode(ctx);
    const dest = ctx.createMediaStreamDestination();
    const source = ctx.createMediaStreamSource(new MediaStream([raw]));
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 75;
    hp.Q.value = 0.7;
    const setLevel = value => node.parameters.get('strength').setValueAtTime(value, ctx.currentTime);
    setLevel(level);
    source.connect(hp).connect(node).connect(dest);
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const track = dest.stream.getAudioTracks()[0];
    const input = {
      track, sourceTrack: raw, setLevel, onFallback: null,
      stop() {
        raw.onended = null;
        input.onFallback = null;
        node.onprocessorerror = null;
        source.disconnect();
        node.port.postMessage('stop');
        node.disconnect();
        track.stop();
        raw.stop();
        ctx.close().catch(() => {});
      },
    };
    node.onprocessorerror = async () => {
      // Keep the published track and mute state. A subsequent level change
      // must start a fresh worklet instead of adjusting the disconnected one.
      node.onprocessorerror = null;
      input.setLevel = null;
      node.disconnect();
      hp.disconnect();
      hp.connect(dest);
      input.fallback = await enableBrowserFilter(raw);
      input.onFallback?.(input.fallback);
    };
    return input;
  } catch (err) {
    ctx.close().catch(() => {});
    throw err;
  }
}

function micConstraints(settings) {
  return {
    audio: {
      deviceId: settings.micId ? { exact: settings.micId } : undefined,
      // Эхоподавление нужно всегда, иначе без наушников друзья слышат сами себя
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true,
      voiceIsolation: false,
    },
  };
}

async function enableBrowserFilter(raw) {
  try {
    await raw.applyConstraints({ ...raw.getConstraints?.(), echoCancellation: true, autoGainControl: true, noiseSuppression: true });
  } catch {
    // Older engines may support capture without optional processing constraints.
  }
  return raw.getSettings?.().noiseSuppression ? 'browser' : 'off';
}

// Share one capture policy with the meter, recording, direct calls and SFU rooms.
async function openMicrophone(settings) {
  const level = Number(settings.noiseLevel || 0);
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('Микрофон недоступен', 'NotSupportedError');
  const stream = await navigator.mediaDevices.getUserMedia(micConstraints(settings));
  const raw = stream.getAudioTracks()[0];
  if (!raw) throw new DOMException('Микрофон не найден', 'NotFoundError');
  let input;
  if (level > 0) {
    try {
      input = await denoiseTrack(raw, level);
    } catch (error) {
      console.warn('Локальное шумоподавление недоступно:', error.message);
    }
  }
  if (!input) {
    const fallback = level > 0 ? await enableBrowserFilter(raw) : undefined;
    input = { track: raw, sourceTrack: raw, fallback, stop() { raw.onended = null; raw.stop(); } };
  }
  // The destination track can stay live after its physical source disappears.
  if (raw.readyState === 'ended' || input.track.readyState === 'ended') {
    input.stop();
    throw new DOMException('Микрофон отключён', 'NotFoundError');
  }
  return input;
}

function cameraConstraints(settings) {
  return {
    video: {
      deviceId: settings.camId ? { exact: settings.camId } : undefined,
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 30 },
    },
  };
}

// Режимы демонстрации экрана: разрешение, частота кадров и скорость на одного зрителя.
// При нехватке скорости держим плавность; галочка «Для текста» (text) — держим чёткость
const SCREEN_MODES = {
  '1440p60': { width: 2560, height: 1440, frameRate: 60, bitrate: 14_000_000 },
  '1080p60': { width: 1920, height: 1080, frameRate: 60, bitrate: 9_000_000 },
  '720p90': { width: 1280, height: 720, frameRate: 90, bitrate: 7_000_000 },
};
const DEFAULT_SCREEN_MODE = '1080p60';
// Режимы версий до 2.2 (сохранённые в настройках) — на ближайшие новые
const OLD_SCREEN_MODES = { motion: '720p90', detail: '1080p60' };
const screenMode = (id) => SCREEN_MODES[OLD_SCREEN_MODES[id] || id] ? OLD_SCREEN_MODES[id] || id : DEFAULT_SCREEN_MODE;

// Кодек для экрана: VP9 даёт картинку чище при той же скорости, H.264 — запасной (часто аппаратный)
const SCREEN_REPEAT_MS = 1000;

// One listener owns transferred frames, including late arrivals after stop.
const nativeReceivers = new Map();
window.addEventListener?.('message', (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (data?.sozvonScreenEnded) {
    nativeReceivers.get(data.sozvonScreenEnded)?.end();
    return;
  }
  const frame = data?.sozvonScreenFrame;
  if (!frame || !(frame instanceof VideoFrame)) return;
  const receiver = nativeReceivers.get(data.captureId);
  if (receiver) receiver.onFrame(frame);
  else frame.close();
});

/** Дорожка из кадров своего захвата (их присылает preload); остановили дорожку — останавливаем и захват */
function nativeScreenTrack(id, bridge = window.desktop.screen) {
  const track = new MediaStreamTrackGenerator({ kind: 'video' });
  const writer = track.writable.getWriter();
  const send = (frame) => {
    // Кодировщик не успевает — кадр не копим, берём следующий
    if (writer.desiredSize <= 0) return frame.close();
    writer.write(frame).catch(() => frame.close());
  };
  // Захват присылает кадры, только когда картинка меняется. Без повтора зритель,
  // нажавший «Смотреть» на неподвижном экране, ждал бы, пока что-нибудь сдвинется
  let last = null;
  let lastAt = 0;
  let canvas = null;
  const onFrame = (frame) => {
    last?.close();
    last = frame.clone();
    lastAt = performance.now();
    send(frame);
  };
  const repeat = setInterval(() => {
    const idle = performance.now() - lastAt;
    if (!last || idle < SCREEN_REPEAT_MS) return;
    // Копия кадра хранит старое время захвата, и кодировщик её отбрасывает: нужен новый кадр
    canvas ??= new OffscreenCanvas(last.displayWidth, last.displayHeight);
    canvas.getContext('2d').drawImage(last, 0, 0);
    send(new VideoFrame(canvas, { timestamp: last.timestamp + idle * 1000 }));
  }, SCREEN_REPEAT_MS);
  const stopTrack = track.stop.bind(track);
  track.stop = () => {
    if (!nativeReceivers.delete(id)) return;
    clearInterval(repeat);
    last?.close();
    bridge.nativeStop(id).catch(error => console.warn('Остановка показа:', error.message));
    writer.close().catch(() => {});
    stopTrack();
  };
  nativeReceivers.set(id, {
    onFrame,
    end() {
      track.stop();
      track.dispatchEvent(new Event('ended'));
    },
  });
  try {
    if (!bridge.nativeReady(id)) throw new Error('Показ экрана прерван. Выберите монитор ещё раз.');
  } catch (error) {
    track.stop();
    throw error;
  }
  return track;
}

const SCREEN_CODECS = ['video/H264', 'video/VP9', 'video/VP8'];
function preferScreenCodecs(transceiver) {
  const caps = RTCRtpReceiver.getCapabilities?.('video');
  if (!caps || !transceiver.setCodecPreferences) return;
  const rank = (c) => (SCREEN_CODECS.indexOf(c.mimeType) + SCREEN_CODECS.length + 1) % (SCREEN_CODECS.length + 1);
  const codecs = [...caps.codecs].sort((a, b) => rank(a) - rank(b));
  try {
    transceiver.setCodecPreferences(codecs);
  } catch {}
}

// Только добавляем в конец. У старых клиентов остаются прежние номера слотов.
const SLOTS = ['mic', 'cam', 'screen', 'screenAudio', 'roomMusic', 'roomVideo'];
const SLOT_KIND = { mic: 'audio', cam: 'video', screen: 'video', screenAudio: 'audio', roomMusic: 'audio', roomVideo: 'video' };
const ROOM_VIDEO_ENCODING = { maxBitrate: 3_000_000, maxFramerate: 30 };

// Голос в Opus — 64 кбит/с вместо 32 по умолчанию, с защитой от потерь пакетов.
// Видео сразу стартует с 8 Мбит/с: трансляции 1440p60 нужно ~14, и с 2,5 оценка канала разгонялась 15–20 с —
// всё это время кадры и разрешение падали (замер e2e-screen-fps, E2E_HEAVY). Камере не мешает: у неё потолок 2,5
const tuneSdp = (sdp) =>
  sdp
    .replace(/a=fmtp:(\d+) (.*useinbandfec=1.*)/g, (line, pt, params) =>
      params.includes('maxaveragebitrate') ? line : `a=fmtp:${pt} ${params};maxaveragebitrate=64000`
    )
    .replace(/a=fmtp:(\d+) ((?:.*;)?(?:profile-id|level-asymmetry-allowed|x-google)[^\r\n]*)/g, (line, pt, params) =>
      params.includes('x-google-start-bitrate') ? line : `a=fmtp:${pt} ${params};x-google-start-bitrate=8000;x-google-min-bitrate=1500`
    );

// Свои микрофон, камера и экран — общие для всех соединений звонка
class LocalMedia {
  constructor(onChange) {
    this.tracks = Object.fromEntries(SLOTS.map(slot => [slot, null]));
    this.muted = false;
    this.micUnavailable = false;
    this.screenMode = DEFAULT_SCREEN_MODE;
    this.screenText = false;
    this.onChange = onChange;
    this.screenOutCtx = null;
    this.screenOutGain = null;
    this.screenOutRaw = null;
  }

  loseMic(error) {
    this.micUnavailable = true;
    this.muted = true;
    this.micChain?.stop();
    this.micChain = null;
    this.micFallback = undefined;
    this.replace('mic', null);
    this.onMicAvailability?.(error);
  }

  async openMic(settings, joining = false) {
    if (this.closed) return;
    const request = Symbol();
    this.micRequest = request;
    const device = settings.micId || '';
    const level = Number(settings.noiseLevel || 0);
    if (this.micDevice === device && this.tracks.mic?.readyState === 'live' && level &&
        this.micChain?.setLevel && this.micChain.sourceTrack.readyState === 'live') {
      this.micChain.setLevel(level);
      this.micLevel = level;
      return;
    }
    let input;
    try {
      input = await openMicrophone(settings);
    } catch (error) {
      if (this.closed || request !== this.micRequest) return;
      // A missing or denied microphone must not block listening or screen sharing.
      if (joining && ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'NotSupportedError', 'AbortError'].includes(error.name)) {
        return this.loseMic(error);
      }
      throw error;
    }
    if (this.closed || request !== this.micRequest) return input.stop();
    const previous = this.micChain;
    this.micChain = 'setLevel' in input ? input : null;
    this.micFallback = input.fallback;
    if (this.micChain) input.onFallback = fallback => {
      this.micFallback = fallback;
      this.onFilterChange?.();
    };
    const recovering = this.micUnavailable;
    this.micUnavailable = false;
    this.micLevel = level;
    this.micDevice = device;
    input.sourceTrack.onended = () => {
      if (!this.closed && this.tracks.mic === input.track) this.loseMic(new DOMException('Микрофон отключён', 'NotFoundError'));
    };
    input.track.enabled = !this.muted;
    this.replace('mic', input.track);
    previous?.stop();
    if (recovering) this.onMicAvailability?.();
  }

  async startCamera(settings) {
    if (this.closed) return;
    const request = this.cameraRequest = Symbol();
    try {
      const stream = await navigator.mediaDevices.getUserMedia(cameraConstraints(settings));
      const [track] = stream.getVideoTracks();
      if (this.closed || this.cameraRequest !== request) return track?.stop();
      if (!track || track.readyState === 'ended') throw new DOMException('Камера отключена', 'NotFoundError');
      track.contentHint = 'motion';
      track.onended = () => {
        if (this.tracks.cam === track) this.replace('cam', null);
      };
      this.replace('cam', track);
    } catch (error) {
      if (!this.closed && this.cameraRequest === request) throw error;
    } finally {
      if (this.cameraRequest === request) this.cameraRequest = null;
    }
  }

  stopCamera() {
    this.cameraRequest = null;
    this.replace('cam', null);
  }

  /** mode — один из SCREEN_MODES; text — держать чёткость (мелкий текст, код), а не плавность */
  async startScreen({ mode = DEFAULT_SCREEN_MODE, text = false, audio = false, signal } = {}) {
    if (this.closed || signal?.aborted) return;
    this.screenRequest?.abort();
    const request = this.screenRequest = new AbortController();
    const cancel = () => request.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      await this.acquireScreen({ mode, text, audio }, request.signal);
    } catch (error) {
      if (!request.signal.aborted) throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (request === this.screenRequest) this.screenRequest = null;
    }
  }

  async acquireScreen({ mode, text, audio }, signal) {
    const id = screenMode(mode);
    const m = SCREEN_MODES[id];
    const limits = { width: { max: m.width }, height: { max: m.height }, frameRate: { ideal: m.frameRate, max: m.frameRate } };
    // Звук компьютера — без звука самого Созвона: иначе друзья слышат в трансляции собственные голоса
    const sound = audio && { restrictOwnAudio: true, suppressLocalAudioPlayback: false };
    // Целый монитор — своим захватом: ровные 60 к/с там, где Chromium даёт ~50. Окно приложения или не вышло — Chromium
    let video, audioTrack;
    const nativeTracks = await ScreenAcquire.nativeTracks({
      signal,
      start: () => window.desktop?.screen.nativeStart?.({ width: m.width, height: m.height, fps: m.frameRate }),
      stop: (nativeId) => window.desktop?.screen.nativeStop?.(nativeId),
      createVideoTrack: nativeScreenTrack,
      audio,
      // Звук компьютера всё равно берёт Chromium; выбранный мониторный кадр уже идёт через native capture.
      requestAudio: () => navigator.mediaDevices.getDisplayMedia({ video: true, audio: sound }),
    });
    if (nativeTracks) {
      video = nativeTracks.video;
      audioTrack = nativeTracks.audioTrack;
    } else {
      if (signal.aborted) return;
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: limits, audio: sound });
      video = stream.getVideoTracks()[0];
      audioTrack = stream.getAudioTracks()[0] || null;
    }
    if (signal.aborted) {
      video?.stop();
      audioTrack?.stop();
      return;
    }
    if (!video || video.readyState === 'ended') {
      audioTrack?.stop();
      throw new Error('Источник трансляции больше недоступен. Выберите его ещё раз.');
    }
    video.contentHint = text ? 'detail' : 'motion';
    // «Остановить показ» из системы или закрытое окно — заканчиваем демонстрацию
    video.onended = () => {
      if (this.tracks.screen === video) this.releaseScreen();
    };
    this.screenMode = id;
    this.screenText = text;
    // Keep a presentation identity across quality changes and media-server reconnects.
    if (!this.tracks.screen) this.presentationId = crypto.randomUUID();
    const outgoing = this.prepareScreenAudio(audioTrack);
    this.replace('screen', video);
    this.replace('screenAudio', outgoing);
    if (audioTrack) {
      audioTrack.onended = () => {
        if (this.tracks.screen !== video || this.tracks.screenAudio !== outgoing) return;
        this.stopScreenAudio();
        this.replace('screenAudio', null);
        this.onScreenAudioEnded?.();
      };
      if (audioTrack.readyState === 'ended') audioTrack.onended();
    }
  }

  stopScreen() {
    this.screenRequest?.abort();
    this.screenRequest = null;
    this.releaseScreen();
  }

  releaseScreen() {
    this.presentationId = null;
    this.stopScreenAudio();
    this.replace('screenAudio', null);
    this.replace('screen', null);
  }

  /** Своя трансляция: усиление звука до отправки, чтобы ползунок работал у зрителя. */
  prepareScreenAudio(track) {
    this.stopScreenAudio();
    if (!track) return null;
    try {
      const ctx = new AudioContext();
      this.screenOutCtx = ctx;
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      const gain = ctx.createGain();
      const dest = ctx.createMediaStreamDestination();
      source.connect(gain).connect(dest);
      gain.gain.value = 1;
      this.screenOutGain = gain;
      this.screenOutRaw = track;
      ctx.resume?.().catch(() => {});
      return dest.stream.getAudioTracks()[0];
    } catch {
      this.stopScreenAudio();
      return track;
    }
  }

  stopScreenAudio() {
    if (this.screenOutRaw) this.screenOutRaw.onended = null;
    this.screenOutRaw?.stop?.();
    this.screenOutRaw = null;
    this.screenOutGain = null;
    this.screenOutCtx?.close?.().catch(() => {});
    this.screenOutCtx = null;
  }

  outbound(slot) {
    return slot === 'mic' && this.music ? this.music.track : this.tracks[slot];
  }

  replace(slot, track) {
    // Звонок уже завершили, пока открывалось устройство, — сразу его отпускаем
    if (this.closed) return track?.stop();
    const old = this.tracks[slot];
    if (old === track) return;
    if (old) {
      old.onended = null;
      old.stop();
    }
    this.tracks[slot] = track;
    if (slot === 'mic') this.music?.stop();
    this.onChange(slot);
  }

  setMuted(muted) {
    this.muted = this.micUnavailable || muted;
    if (this.tracks.mic) this.tracks.mic.enabled = !this.muted;
    if (this.muted) this.music?.stop();
  }

  close() {
    this.closed = true;
    this.music?.stop();
    this.screenRequest?.abort();
    this.stopScreenAudio();
    this.micChain?.stop();
    this.micChain = null;
    for (const slot of SLOTS) {
      if (this.tracks[slot]) this.tracks[slot].onended = null;
      this.tracks[slot]?.stop();
      this.tracks[slot] = null;
    }
  }
}

// Соединение с одним собеседником. Предложение (offer) делает только initiator, второй лишь отвечает —
// поэтому встречных предложений не бывает
class PeerLink {
  constructor({ iceServers, certificate, initiator, local, send, onTrack, onState, onMedia, onFingerprint }) {
    this.initiator = initiator;
    this.local = local;
    this.screenWanted = false; // Экран и его звук подключаются только по запросу зрителя.
    this.send = send;
    this.onMedia = onMedia;
    this.onFingerprint = onFingerprint;
    this.bound = false;
    this.pending = [];
    this.queue = Promise.resolve();
    this.prev = { lost: 0, received: 0 };
    this.id = Math.random().toString(36).slice(2, 10);
    // Все дорожки в одном «потоке» — так их правильно разберут и версии приложения до 1.5
    this.msid = new MediaStream();

    // Один сертификат на все соединения звонка — тогда у каждого участника один ключ и код у всех общий
    const pc = (this.pc = new RTCPeerConnection({ iceServers, ...(certificate && { certificates: [certificate] }) }));
    pc.onicecandidate = (e) => e.candidate && send({ candidate: e.candidate });
    pc.ontrack = (e) => {
      const slot = SLOTS[pc.getTransceivers().indexOf(e.transceiver)];
      if (slot) onTrack(slot, e.track);
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') for (const slot of SLOTS) this.tune(slot);
      // Сеть сменилась или оборвалась — пробуем заново подобрать маршрут
      if (st === 'failed' && initiator) pc.restartIce();
      onState(st);
    };

    if (initiator) {
      for (const slot of SLOTS) {
        const t = pc.addTransceiver(this.localTrack(slot) || SLOT_KIND[slot], { direction: 'sendrecv', streams: [this.msid] });
        if (slot === 'screen') preferScreenCodecs(t);
      }
      this.bound = true;
      pc.onnegotiationneeded = () => this.enqueue(() => this.offer());
    }
  }

  async offer() {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription({ type: 'offer', sdp: tuneSdp(offer.sdp) });
    this.send({ sdp: this.pc.localDescription });
  }

  // Сигналы обрабатываем строго по очереди, иначе кандидаты могут обогнать SDP
  enqueue(task) {
    this.queue = this.queue.then(task).catch((err) => console.error(err));
  }

  signal(data) {
    this.enqueue(() => this.handle(data));
  }

  async handle(data) {
    const pc = this.pc;
    if (pc.signalingState === 'closed') return;
    if (data.sdp) {
      if (data.sdp.type === 'offer') {
        if (this.initiator) return;
        await pc.setRemoteDescription(data.sdp);
        this.bind();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription({ type: 'answer', sdp: tuneSdp(answer.sdp) });
        this.send({ sdp: pc.localDescription });
      } else {
        await pc.setRemoteDescription(data.sdp);
      }
      this.onFingerprint?.(fingerprintOf(data.sdp.sdp));
      for (const c of this.pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
    } else if (data.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
      else this.pending.push(data.candidate);
    } else if (data.media) {
      this.onMedia(data.media);
    } else if (typeof data.watch === 'boolean') {
      // Собеседник начал или перестал смотреть нашу трансляцию
      this.setScreenWanted(data.watch);
    }
  }

  transceiver(slot) {
    const t = this.pc.getTransceivers()[SLOTS.indexOf(slot)];
    return t && t.receiver.track.kind === SLOT_KIND[slot] ? t : null;
  }

  // Отвечающая сторона получает слоты из предложения и кладёт в них свои дорожки
  bind() {
    for (const slot of SLOTS) {
      const t = this.transceiver(slot);
      if (!t) continue;
      if (slot === 'screen') preferScreenCodecs(t);
      t.direction = 'sendrecv';
      t.sender.setStreams?.(this.msid);
      t.sender.replaceTrack(this.localTrack(slot)).catch(() => {});
    }
    this.bound = true;
  }

  async updateTrack(slot) {
    const t = this.bound && this.transceiver(slot);
    if (!t) return;
    await t.sender.replaceTrack(this.localTrack(slot)).catch(() => {});
    this.tune(slot);
  }

  /** Своя дорожка для этого собеседника: экран и его звук — только если он смотрит трансляцию */
  localTrack(slot) {
    if ((slot === 'screen' || slot === 'screenAudio') && !this.screenWanted) return null;
    return (this.local.outbound ? this.local.outbound(slot) : this.local.tracks[slot]) || null;
  }

  setScreenWanted(on) {
    if (this.screenWanted === on) return;
    this.screenWanted = on;
    this.updateTrack('screen');
    this.updateTrack('screenAudio');
  }

  /** Что сейчас уходит или приходит по видео слота: кадры/с, размер, кодек */
  async videoStats(slot, dir) {
    const t = this.transceiver(slot);
    if (!t) return null;
    this.prevVideo ??= {};
    const prev = (this.prevVideo[slot + dir] ??= {});
    return readVideoStats(await (dir === 'out' ? t.sender : t.receiver).getStats(), dir, prev);
  }

  // Ограничения скорости: голос важнее всего, экран — по режиму (7–14 Мбит/с), камера — до 2,5
  async tune(slot) {
    const t = this.transceiver(slot);
    if (!t || !this.local.tracks[slot]) return;
    const params = t.sender.getParameters();
    const enc = params.encodings?.[0];
    if (!enc) return;
    if (slot === 'mic') {
      enc.priority = enc.networkPriority = 'high';
    } else if (slot === 'roomMusic') {
      enc.maxBitrate = 128000;
    } else if (slot === 'roomVideo') {
      Object.assign(enc, ROOM_VIDEO_ENCODING);
      params.degradationPreference = 'maintain-framerate';
    } else if (slot === 'cam') {
      enc.maxBitrate = 2_500_000;
      enc.maxFramerate = 30;
    } else if (slot === 'screen') {
      const mode = SCREEN_MODES[this.local.screenMode];
      enc.maxBitrate = mode.bitrate;
      enc.maxFramerate = mode.frameRate;
      enc.scaleResolutionDownBy = 1;
      enc.priority = enc.networkPriority = 'high';
      params.degradationPreference = this.local.screenText ? 'maintain-resolution' : 'maintain-framerate';
    } else {
      return;
    }
    try {
      await t.sender.setParameters(params);
    } catch {
      delete params.degradationPreference;
      await t.sender.setParameters(params).catch(() => {});
    }
  }

  /** Качество связи: пинг, потери пакетов голоса за последний интервал, джиттер, идёт ли через TURN */
  async stats() {
    const report = await this.pc.getStats();
    let rtt = null;
    let pairLocal = null;
    let lost = 0;
    let received = 0;
    let jitter = 0;
    report.forEach((s) => {
      if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
        if (s.currentRoundTripTime != null) rtt = Math.round(s.currentRoundTripTime * 1000);
        pairLocal = s.localCandidateId;
      }
      if (s.type === 'inbound-rtp' && s.kind === 'audio') {
        lost += s.packetsLost || 0;
        received += s.packetsReceived || 0;
        jitter = Math.max(jitter, Math.round((s.jitter || 0) * 1000));
      }
    });
    const dLost = Math.max(0, lost - this.prev.lost);
    const dReceived = Math.max(0, received - this.prev.received);
    this.prev = { lost, received };
    const loss = dLost + dReceived ? (dLost / (dLost + dReceived)) * 100 : 0;
    const relay = pairLocal ? report.get(pairLocal)?.candidateType === 'relay' : false;
    return { rtt, loss, jitter, relay };
  }

  close() {
    this.pc.ontrack = this.pc.onicecandidate = this.pc.onconnectionstatechange = this.pc.onnegotiationneeded = null;
    this.pc.close();
  }
}

/** Видео одного направления из отчёта getStats: кадры/с (по разнице с прошлым замером), размер, кодек, ограничение.
 *  prev — объект, где храним прошлый замер этого направления */
function readVideoStats(report, dir, prev) {
  let s = null;
  report.forEach((x) => {
    if (x.type === (dir === 'out' ? 'outbound-rtp' : 'inbound-rtp') && x.kind === 'video' && (!s || (x.frameWidth || 0) > (s.frameWidth || 0))) s = x;
  });
  if (!s) return null;
  const frames = dir === 'out' ? s.framesEncoded : s.framesDecoded;
  const fps = prev.at && frames >= prev.frames ? ((frames - prev.frames) * 1000) / (s.timestamp - prev.at) : s.framesPerSecond || 0;
  Object.assign(prev, { frames, at: s.timestamp });
  const codec = report.get(s.codecId)?.mimeType?.split('/')[1] || '';
  return { fps, width: s.frameWidth, height: s.frameHeight, codec, limit: dir === 'out' ? s.qualityLimitationReason : 'none' };
}

const LIMIT_TEXT = { bandwidth: 'упирается в интернет', cpu: 'упирается в процессор' };
/** «48 к/с · 2560×1440 · VP9 · упирается в интернет» — для плитки трансляции */
function videoStatsText(s) {
  if (!s?.width) return '';
  return [`${Math.round(s.fps)} к/с`, `${s.width}×${s.height}`, s.codec, LIMIT_TEXT[s.limit]].filter(Boolean).join(' · ');
}

/** Оценка связи для значка: 3 — отлично, 2 — нормально, 1 — плохо */
function qualityLevel(q) {
  if (q?.sfu) return q.level || 0;
  if (!q || q.rtt == null) return 0;
  if (q.rtt > 400 || q.loss > 8) return 1;
  if (q.rtt > 180 || q.loss > 2 || q.jitter > 40) return 2;
  return 3;
}

const SFU_QUALITY_TEXT = ['Соединение…', 'через медиасервер · связь плохая', 'через медиасервер · связь нормальная', 'через медиасервер · связь отличная'];

function qualityText(q) {
  if (q?.sfu) return SFU_QUALITY_TEXT[q.level || 0];
  if (!q || q.rtt == null) return 'Соединение…';
  const parts = [`пинг ${q.rtt} мс`, `потери ${q.loss < 0.1 ? 0 : q.loss.toFixed(1)}%`, `джиттер ${q.jitter} мс`];
  if (q.relay) parts.push('через сервер');
  return parts.join(' · ');
}

// Звонок целиком: свои устройства плюс соединения со всеми собеседниками
class MediaSession {
  // allowed(id) -> { speak, video }: что собеседнику разрешено в комнате; без права его не слышно и не видно
  constructor({ settings, sendSignal, onChange, onSpeaking, onPeerState, onStats, onFilterChange, onMicAvailability, onScreenAudioEnded, volumeOf, screenVolumeOf, allowed, selfId }) {
    this.settings = settings;
    this.volumeOf = volumeOf;
    // Громкость звука трансляции — своя, чтобы игру можно было прикрутить, не трогая голос
    this.screenVolumeOf = screenVolumeOf;
    this.selfId = selfId;
    this.allowed = allowed;
    this.sendSignal = sendSignal;
    this.onChange = onChange;
    this.onSpeaking = onSpeaking;
    this.onPeerState = onPeerState;
    this.onStats = onStats;
    this.local = new LocalMedia((slot) => this.onLocal(slot));
    this.local.onFilterChange = onFilterChange;
    this.local.onMicAvailability = onMicAvailability;
    this.local.onScreenAudioEnded = onScreenAudioEnded;
    this.peers = new Map(); // id собеседника -> { link, tracks, media, audio, meter, speaking, state, quality }
    this.iceServers = [];
    this.deafened = false;
    this.volumes = {};
    this.screenVolumes = {};
    this.sinkId = settings.speakerId || '';
    this.meter = null;
    this.closed = false;
    this.code = null; // код шифрования: { emoji, digits }, когда соединились со всеми
    this.watching = new Set(); // чьи трансляции смотрим (по умолчанию — ничьи)
    this.screenStats = null; // своя трансляция: что уходит
    // Звук трансляции по умолчанию тише голоса; усилим его отдельным GainNode,
    // чтобы ползунок «Громкость трансляции» реально менял громкость, а не упирался в 100%.
    this.screenAudioCtx = null;
    this.statsTimer = setInterval(() => this.collectStats(), 2000);
  }

  async start({ muted, deafened }) {
    this.local.muted = muted;
    this.deafened = deafened;
    const [{ iceServers }, certificate] = await Promise.all([
      Api.get('/ice').catch(() => ({ iceServers: [] })),
      Promise.resolve()
        .then(() => RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' }))
        .catch(() => null),
      this.local.openMic(this.settings, true),
    ]);
    this.iceServers = iceServers;
    this.certificate = certificate;
    this.fingerprint = certificate?.getFingerprints?.()[0]?.value?.toUpperCase() || null;
  }

  /** Код шифрования — когда соединились со всеми и знаем ключ каждого; иначе нет */
  async updateCode() {
    const peers = [...this.peers.values()];
    const ready = this.fingerprint && peers.length && peers.every((p) => p.state === 'connected' && p.fingerprint);
    const code = ready ? await securityCode([this.fingerprint, ...peers.map((p) => p.fingerprint)]) : null;
    if (this.closed || JSON.stringify(code) === JSON.stringify(this.code)) return;
    this.code = code;
    this.onChange();
  }

  mediaState() {
    return {
      muted: this.local.muted,
      deafened: this.deafened,
      video: Boolean(this.local.tracks.cam),
      screen: Boolean(this.local.tracks.screen),
    };
  }

  broadcastMedia() {
    for (const id of this.peers.keys()) this.sendSignal(id, { media: this.mediaState() });
  }

  onLocal(slot) {
    if (this.closed) return;
    if (slot === 'mic') {
      this.meter?.stop();
      const track = this.local.tracks.mic;
      this.meter = track && new LevelMeter(new MediaStream([track]), (s) => this.onSpeaking('me', s));
    }
    for (const peer of this.peers.values()) {
      if (slot === 'screen' && !this.local.tracks.screen) peer.link.setScreenWanted(false);
      else peer.link.updateTrack(slot);
    }
    if (slot !== 'mic') this.broadcastMedia();
    this.onChange();
  }

  addPeer(id, initiator) {
    this.removePeer(id);
    const peer = {
      id,
      tracks: {},
      media: { muted: false, deafened: false, video: false, screen: false },
      audio: {},
      meter: null,
      speaking: false,
      state: 'new',
      quality: null,
    };
    peer.link = new PeerLink({
      iceServers: this.iceServers,
      certificate: this.certificate,
      initiator,
      onFingerprint: (fp) => {
        peer.fingerprint = fp;
        this.updateCode();
      },
      local: this.local,
      send: (data) => this.sendSignal(id, { ...data, link: peer.link.id }),
      onTrack: (slot, track) => this.onRemoteTrack(peer, slot, track),
      onState: (st) => {
        peer.state = st;
        if (st === 'connected') {
          this.sendSignal(id, { media: this.mediaState() });
          this.sendSignal(id, { watch: this.watching.has(id) });
        }
        this.onPeerState?.(id, st);
        this.updateCode();
        this.onChange();
      },
      onMedia: (media) => {
        peer.media = { ...peer.media, ...media };
        // Показ закончился — перестаём смотреть: начнётся снова — снова по желанию
        if (!peer.media.screen && this.watching.has(id)) this.setWatching(id, false);
        this.onChange();
      },
    });
    this.peers.set(id, peer);
    return peer;
  }

  removePeer(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    this.watching.delete(id);
    peer.link.close();
    peer.meter?.stop();
    peer.screenGain?.disconnect();
    peer.screenGain = null;
    for (const el of Object.values(peer.audio)) {
      el.pause();
      el.srcObject = null;
    }
    if (peer.speaking) this.onSpeaking(id, false);
    this.updateCode();
    this.onChange();
  }

  // У каждого соединения свой номер (link). Если собеседник переподключился и прислал новое предложение,
  // старое соединение с ним выбрасываем; сигналы от уже закрытого соединения игнорируем
  handleSignal(id, data) {
    let peer = this.peers.get(id);
    const isOffer = data.sdp?.type === 'offer';
    if (peer && data.link && peer.remoteLink && peer.remoteLink !== data.link) {
      if (!isOffer) return;
      peer = null;
    }
    if (!peer) {
      if (!isOffer) return;
      peer = this.addPeer(id, false);
    }
    if (data.link) peer.remoteLink = data.link;
    peer.link.signal(data);
  }

  /** Отдельная цепочка усиления для звука трансляции: элемент + GainNode.
   *  Через обычный HTMLMediaElement нельзя сделать громче 100%, а стримы часто тихие. */
  connectScreenAudio(peer, el) {
    if (peer.screenGain) return;
    try {
      this.screenAudioCtx ??= new AudioContext();
      const source = this.screenAudioCtx.createMediaElementSource(el);
      const gain = this.screenAudioCtx.createGain();
      source.connect(gain).connect(this.screenAudioCtx.destination);
      peer.screenGain = gain;
      this.screenAudioCtx.resume?.().catch(() => {});
    } catch {
      peer.screenGain = null;
    }
  }

  onRemoteTrack(peer, slot, track) {
    if (this.closed || this.peers.get(peer.id) !== peer) return;
    peer.tracks[slot] = track;
    if (SLOT_KIND[slot] === 'audio') {
      let el = peer.audio[slot];
      if (!el) el = peer.audio[slot] = new Audio();
      el.autoplay = true;
      el.srcObject = new MediaStream([track]);
      if (slot === 'screenAudio') this.connectScreenAudio(peer, el);
      this.applyPeerAudio(peer);
      el.play().catch(() => {});
      if (slot === 'mic') {
        peer.meter?.stop();
        peer.meter = new LevelMeter(el.srcObject, (s) => {
          peer.speaking = s;
          this.onSpeaking(peer.id, s);
        });
      }
    }
    this.onChange();
  }

  // The host comes from the authenticated room snapshot. A viewer needs no
  // camera, screen-share consent or permission to publish their own video.
  canReceiveRoomVideo(host) {
    if (this.closed || !host || this.musicHost !== host) return false;
    const allowed = this.allowed?.(host);
    return !allowed || !!(allowed.speak && allowed.video);
  }

  roomVideoTrack(host) {
    if (!this.canReceiveRoomVideo(host)) return null;
    const track = this.peers.get(host)?.tracks?.roomVideo;
    return track?.kind === 'video' && track.readyState === 'live' ? track : null;
  }

  listenMusic(host, level) {
    if (this.musicHost===host && this.musicLevel===level) return;
    const previous=this.musicHost;
    this.musicHost=host;
    this.musicLevel=Number.isFinite(level) ? Math.min(1,Math.max(0,level)) : 0;
    for (const id of new Set([previous,host])) {
      const peer=this.peers.get(id);
      if (peer) this.applyPeerAudio(peer);
    }
  }

  applyPeerAudio(peer) {
    const voice = this.volumes[peer.id] ?? this.volumeOf?.(peer.id) ?? 1;
    const screen = this.screenVolumes[peer.id] ?? this.screenVolumeOf?.(peer.id) ?? 1;
    const allowed = this.allowed?.(peer.id) ?? { speak: true, video: true };
    for (const [slot, el] of Object.entries(peer.audio)) {
      // Звук экрана — отдельная громкость: игру можно прикрутить, не трогая голос.
      // 100% на ползунке = 180% усиления, чтобы тихие стримы было слышно.
      if (slot === 'roomMusic') {
        el.volume = this.musicLevel ?? 0;
        el.muted = this.deafened || !allowed.speak || this.musicHost !== peer.id;
        if (el.setSinkId && el.sinkId !== this.sinkId) el.setSinkId(this.sinkId).catch(() => {});
        continue;
      }
      if (slot === 'screenAudio' && peer.screenGain) {
        el.volume = 1;
        const target = this.deafened ? 0 : screen * 1.8;
        const ctx = this.screenAudioCtx;
        if (ctx) peer.screenGain.gain.setTargetAtTime(target, ctx.currentTime, 0.01);
        else peer.screenGain.gain.value = target;
      } else {
        el.volume = slot === 'screenAudio' ? screen : voice;
      }
      el.muted = this.deafened || !(slot === 'mic' ? allowed.speak : allowed.video) || (slot === 'screenAudio' && !this.watching.has(peer.id));
      if (slot !== 'screenAudio' && el.setSinkId && el.sinkId !== this.sinkId) el.setSinkId(this.sinkId).catch(() => {});
    }
    if (this.screenAudioCtx?.setSinkId) this.screenAudioCtx.setSinkId(this.sinkId || '').catch(() => {});
  }

  /** Смотреть трансляцию человека или перестать: он шлёт нам экран, только пока мы смотрим */
  setWatching(id, on) {
    if (on) this.watching.add(id);
    else this.watching.delete(id);
    this.sendSignal(id, { watch: on });
    const peer = this.peers.get(id);
    if (peer) this.applyPeerAudio(peer);
    this.onChange();
  }

  setVolume(id, volume) {
    this.volumes[id] = volume;
    const peer = this.peers.get(id);
    if (peer) this.applyPeerAudio(peer);
  }

  /** Громкость звука трансляции этого человека — отдельно от его голоса */
  setScreenVolume(id, volume) {
    this.screenVolumes[id] = volume;
    if (id === this.selfId && this.local?.screenOutGain) {
      this.local.screenOutGain.gain.value = Math.max(0, volume);
    }
    const peer = this.peers.get(id);
    if (peer) this.applyPeerAudio(peer);
  }

  /** Права в комнате поменялись — заново решаем, кого слышно */
  applyAllowed() {
    for (const peer of this.peers.values()) this.applyPeerAudio(peer);
    this.onChange();
  }

  setSink(sinkId) {
    this.sinkId = sinkId || '';
    for (const peer of this.peers.values()) this.applyPeerAudio(peer);
  }

  setMuted(muted, deafened) {
    this.local.setMuted(muted);
    this.deafened = deafened;
    for (const peer of this.peers.values()) this.applyPeerAudio(peer);
    this.broadcastMedia();
    this.onChange();
  }

  async switchMic(settings) {
    this.settings = settings;
    await this.local.openMic(settings);
  }

  async toggleCamera() {
    if (this.local.tracks.cam || this.local.cameraRequest) this.local.stopCamera();
    else await this.local.startCamera(this.settings);
  }

  async startScreen(options) {
    await this.local.startScreen(options);
    if (this.local.screenOutGain) {
      this.setScreenVolume(this.selfId, this.screenVolumes[this.selfId] ?? this.screenVolumeOf?.(this.selfId) ?? 1);
    }
  }

  stopScreen() {
    this.local.stopScreen();
  }

  async collectStats() {
    let own = null;
    for (const peer of this.peers.values()) {
      if (peer.state !== 'connected') continue;
      try {
        peer.quality = await peer.link.stats();
        peer.screenStats = this.watching.has(peer.id) ? await peer.link.videoStats('screen', 'in') : null;
        // Своя трансляция — по любому, кому она уходит
        if (this.local.tracks.screen && peer.link.localTrack('screen')) own ??= await peer.link.videoStats('screen', 'out');
      } catch {}
    }
    this.screenStats = this.local.tracks.screen ? own : null;
    if (!this.closed) this.onStats?.();
  }

  /** Значки людей из списка нашего сервера — нужно только при голосе через медиасервер (SfuSession) */
  applyVoiceState() {}

  /** Свои устройства переходят к другой сессии (вход в большую комнату): эту останавливаем, устройства не трогаем */
  handOver() {
    this.closed = true;
    clearInterval(this.statsTimer);
    this.meter?.stop();
    this.meter = null;
    this.screenAudioCtx?.close().catch(() => {});
    this.screenAudioCtx = null;
  }

  /** Самое плохое соединение — по нему показываем значок качества связи */
  worstQuality() {
    let worst = null;
    for (const peer of this.peers.values()) {
      if (!peer.quality) continue;
      if (!worst || qualityLevel(peer.quality) < qualityLevel(worst)) worst = peer.quality;
    }
    return worst;
  }

  close() {
    this.closed = true;
    clearInterval(this.statsTimer);
    for (const id of [...this.peers.keys()]) this.removePeer(id);
    this.meter?.stop();
    this.local.close();
    this.screenAudioCtx?.close().catch(() => {});
    this.screenAudioCtx = null;
  }
}
