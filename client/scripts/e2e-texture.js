// Feed an offscreen GPU texture through the real Electron preload. No OS display capture.
const { BrowserWindow, sharedTexture, app } = require('electron');
const { js, waitFor, openClient, register, runTest } = require('./e2e-lib');

runTest(async () => {
  if (process.env.E2E_SHOW === '1' || process.env.E2E_REAL_DEVICES === '1') throw Error('Requires hidden windows and virtual devices');
  const win = await openClient('texture', await register('texture', 'Текстура'));
  const source = new BrowserWindow({
    show: false, width: 320, height: 180, useContentSize: true, backgroundColor: '#ff0000',
    webPreferences: { offscreen: { useSharedTexture: true }, sandbox: true, backgroundThrottling: false },
  });
  const transfers = [];
  let outstanding = 0;
  let requested = false;
  source.webContents.on('paint', (event) => {
    const { texture } = event;
    if (!texture) return;
    if (!requested) return texture.release();
    requested = false;
    transfers.push(texture);
  });
  await source.loadURL('data:text/html,<body style="background:red"></body>');
  const send = async (id, colour) => {
    await js(source, 'document.body.style.background = ' + JSON.stringify(colour));
    requested = true;
    source.webContents.invalidate();
    const deadline = Date.now() + 5000;
    while (!transfers.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    if (!transfers.length) throw Error('Missing offscreen GPU texture ' + app.getGPUFeatureStatus().gpu_compositing);
    const texture = transfers.shift();
    outstanding++;
    const imported = sharedTexture.importSharedTexture({
      textureInfo: texture.textureInfo,
      allReferencesReleased: () => {
        texture.release();
        outstanding--;
      },
    });
    try {
      await sharedTexture.sendSharedTexture({ frame: win.webContents.mainFrame, importedSharedTexture: imported }, id);
    } finally {
      imported.release();
    }
  };
  await send(81, 'red');
  await js(win, `{
    window.testTrack = nativeScreenTrack(81);
    const video = document.createElement('video');
    document.body.append(video);
    video.muted = true;
    video.srcObject = new MediaStream([testTrack]);
    video.play().catch(() => {});
    window.testVideo = video;
    window.pixel = () => {
      if (!video.videoWidth) return [0, 0, 0];
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(video, 0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    };
  } true`);
  await waitFor(win, 'pixel()[0] > 170 && pixel()[2] < 60', 'first GPU frame', 5000);
  await send(81, 'blue');
  await waitFor(win, 'pixel()[2] > 170 && pixel()[0] < 60', 'second GPU frame', 5000);
  win.webContents.mainFrame.send('screen:native-ended', 81);
  await waitFor(win, "testTrack.readyState === 'ended'", 'GPU capture end', 4000);
  await js(win, 'testVideo.srcObject = null; testVideo.remove(); true');
  const deadline = Date.now() + 5000;
  while (outstanding && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  if (outstanding) throw Error('GPU textures still held after stop: ' + outstanding);
  console.log('✔ Получены первый и следующий кадры через GPU, после остановки обе текстуры освобождены');
  source.destroy();
});
