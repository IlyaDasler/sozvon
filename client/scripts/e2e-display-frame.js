// The only display source is our own hidden WebContents. Never enumerate OS windows.
const { app, BrowserWindow, ipcMain } = require('electron');
const { js, waitFor, openClient, register, runTest } = require('./e2e-lib');

// Let the session handler choose the source instead of Chromium's default fake screen.
app.commandLine.removeSwitch('use-fake-ui-for-media-stream');
// Muting the audio service also silences frame capture. Suppress speaker output instead.
app.commandLine.removeSwitch('mute-audio');
app.commandLine.appendSwitch('disable-audio-output');
runTest(async () => {
  if (process.env.E2E_REAL_DEVICES === '1' || process.env.E2E_SHOW === '1') throw Error('Requires virtual devices and hidden windows');
  const source = new BrowserWindow({
    show: false, width: 800, height: 600, useContentSize: true,
    webPreferences: { sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  await source.loadURL('data:text/html,<body style="background:red"></body>');
  await js(source, `{
    // Keep the hidden frame compositing during capture.
    let x = 0;
    setInterval(() => { document.body.textContent = String(x++); }, 40);
    const ctx = new AudioContext();
    const sine = ctx.createOscillator();
    const gain = ctx.createGain();
    sine.frequency.value = 610;
    gain.gain.value = 0.018;
    sine.connect(gain).connect(ctx.destination);
    window.startTestTone = () => {
      sine.start();
      sine.stop(ctx.currentTime + 2.5);
      return ctx.resume().then(() => ctx.state);
    };
  } true`);
  ipcMain.removeHandler('screen:sources');
  ipcMain.removeHandler('screen:choose');
  ipcMain.handle('screen:sources', () => [{ id: 'window:test', screen: false, name: 'Тест' }]);
  const sender = await openClient('sender', await register('windowtest', 'Проверка'));
  let granted = false;
  ipcMain.handle('screen:choose', (event, id) => {
    granted = event.sender === sender.webContents && id === 'window:test';
    return granted;
  });
  let calls = 0;
  sender.webContents.session.setDisplayMediaRequestHandler((req, cb) => {
    if (!granted || source.isDestroyed() || req.frame !== sender.webContents.mainFrame || !req.videoRequested) return cb(null);
    granted = false;
    calls++;
    const video = source.webContents.mainFrame;
    cb(req.audioRequested ? { video, audio: video, enableLocalEcho: false } : { video });
  });
  const start = sender.webContents.executeJavaScript(`(async () => {
    window.testMedia = new LocalMedia(() => {});
    if (!await desktop.screen.choose('window:test', true)) throw Error('Test source unavailable');
    await testMedia.startScreen({ audio: true });
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = new MediaStream([testMedia.tracks.screen]);
    document.body.append(video);
    video.play().catch(() => {});
    window.frameColour = () => {
      if (!video.videoWidth) return [0, 0, 0];
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(video, 0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    };
    if (!testMedia.tracks.screenAudio) throw Error('Missing audio track');
  })()`, true);
  let timer;
  try {
    await Promise.race([
      start,
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Display capture timeout')), 10000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (calls !== 1) throw Error('Electron did not capture the test frame');
  await waitFor(sender, 'frameColour()[0] > 170 && frameColour()[2] < 60', 'red frame', 7000);
  await js(source, "document.body.style.background = 'blue'");
  await waitFor(sender, 'frameColour()[2] > 170 && frameColour()[0] < 60', 'blue frame');
  console.log('✔ Видеодорожка передаёт смену кадров из выбранного окна');
  await js(source, 'startTestTone()');
  await js(sender, `{
    const ctx = new AudioContext();
    window.testSpectrum = ctx.createAnalyser();
    ctx.createMediaStreamSource(new MediaStream([testMedia.tracks.screenAudio])).connect(testSpectrum);
    ctx.resume();
    window.sourceAudio = testMedia.screenOutRaw;
  } true`);
  await waitFor(sender, `(() => {
    const bins = new Float32Array(testSpectrum.frequencyBinCount);
    testSpectrum.getFloatFrequencyData(bins);
    const hz = bins.indexOf(Math.max(...bins)) * testSpectrum.context.sampleRate / testSpectrum.fftSize;
    return Math.max(...bins) > -62 && Math.abs(hz - 610) < 30;
  })()`, 'audio 610 Hz', 6000);
  await js(sender, 'testSpectrum.context.close()');
  source.destroy();
  await waitFor(sender, "!testMedia.tracks.screen && !testMedia.tracks.screenAudio && sourceAudio.readyState === 'ended' && !testMedia.screenOutCtx", 'capture cleanup', 6000);
  console.log('✔ Получен звук 610 Гц, закрытие окна остановило обе дорожки');

  // Use Chromium's real track generator and transferred VideoFrames without
  // selecting a physical monitor. A stale delivery must never reach the new track.
  await js(sender, `{
    window.stops = [];
    const bridge = {
      nativeReady: () => true,
      nativeStop: async id => { stops.push(id); },
    };
    const screen = nativeScreenTrack(42, bridge);
    const audio = new AudioContext();
    const mic = audio.createMediaStreamDestination().stream.getAudioTracks()[0];
    const system = mic.clone();
    testMedia.replace('mic', mic);
    testMedia.replace('screenAudio', testMedia.prepareScreenAudio(system));
    testMedia.replace('screen', screen);
    screen.onended = () => testMedia.releaseScreen();
    const processor = new MediaStreamTrackProcessor({track: screen});
    const reader = processor.readable.getReader();
    window.receivedFrames = [];
    window.readFrame = async () => {
      const {value, done} = await reader.read();
      if (done) return;
      receivedFrames.push({ width: value.displayWidth, time: value.timestamp });
      value.close();
    };
    window.oldSystem = system;
    window.audioFixture = audio;
    const post = (id, w) => {
      const canvas = new OffscreenCanvas(w, 16);
      canvas.getContext('2d').fillRect(0, 0, w, 16);
      const frame = new VideoFrame(canvas, { timestamp: 1000 });
      window.postMessage({sozvonScreenFrame: frame, captureId: id}, '*', [frame]);
    };
    readFrame();
    post(41, 32);
    window.postMessage({sozvonScreenEnded: 41}, '*');
    post(42, 64);
  } true`);
  await waitFor(sender, 'receivedFrames.length === 1', 'first static frame', 5000);
  await js(sender, 'readFrame(); true');
  await waitFor(sender, 'receivedFrames.length === 2', 'repeated static frame', 5000);
  if (!await js(sender, 'receivedFrames.every(f => f.width === 64) && receivedFrames[1].time > receivedFrames[0].time && stops.length === 0'))
    throw Error('A stale frame or stop crossed monitor sessions');
  await js(sender, "window.postMessage({sozvonScreenEnded: 42}, '*'); true");
  await waitFor(sender, `stops.join(',') === '42' && !testMedia.tracks.screen && !testMedia.tracks.screenAudio
    && !testMedia.screenOutCtx && oldSystem.readyState === 'ended' && testMedia.tracks.mic.readyState === 'live'`, 'lost monitor cleanup', 5000);
  await js(sender, 'testMedia.close(); audioFixture.close()');
  console.log('✔ Неподвижный кадр повторяется, потеря монитора останавливает только показ и его звук');
});
