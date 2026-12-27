const assert = require('node:assert/strict');
const { js, openClient, register, runTest, waitFor } = require('./e2e-lib');

runTest(async () => {
  if (process.env.E2E_REAL_DEVICES === '1') throw Error('This test requires fake media devices');
  const user = await register('media' + Date.now().toString(36), 'Аня');
  const win = await openClient('media', user);
  await js(win, `(async () => {
    const devices = navigator.mediaDevices;
    const capture = devices.getUserMedia.bind(devices);
    window.testTracks = [];
    window.audioOptions = [];
    devices.getUserMedia = async (options) => {
      if (options.audio) audioOptions.push(options.audio);
      const stream = await capture(options);
      testTracks.push(...stream.getTracks());
      if (window.delayCapture) await new Promise(resolve => { window.finishCapture = resolve; });
      return stream;
    };
    await openSettings('profile');
    showSettingsTab('account');
    showSettingsTab('privacy');
    showSettingsTab('about');
  })()`);
  assert.equal(await js(win, 'testTracks.length'), 0);
  await js(win, "showSettingsTab('sound')");
  await waitFor(win, '!!micTest', 'измеритель громкости', 8000);
  assert.deepEqual(await js(win, 'testTracks.map(t => t.kind)'), ['audio']);
  assert.equal(await js(win, `audioOptions[0].echoCancellation && !audioOptions[0].noiseSuppression &&
    !audioOptions[0].voiceIsolation && micTest.input.track !== testTracks[0] &&
    micTest.stream.getAudioTracks()[0] === micTest.input.track`), true, "неверный фильтр предпрослушивания");
  await js(win, "window.previewMicTrack = micTest.input.track; setNoiseLevel(1)");
  await js(win, "setNoiseLevel(3)");
  assert.equal(await js(win, "previewMicTrack === micTest.input.track && testTracks.length === 1"), true, "смена уровня открыла микрофон повторно");
  await js(win, "$('mic-test-btn').click(); showSettingsTab('profile')");
  assert.equal(await js(win, "previewMicTrack.readyState"), 'ended');
  assert.equal(await js(win, "testTracks[0].readyState"), 'ended');
  await js(win, "window.delayCapture = true; showSettingsTab('sound')");
  await waitFor(win, '!!window.finishCapture', 'задержка микрофона', 8000);
  await js(win, "closeSettings(); finishCapture(); window.finishCapture = null; window.delayCapture = false");
  await waitFor(win, "testTracks[1]?.readyState === 'ended'", 'остановка микрофона');
  await js(win, "openSettings('sound')");
  await waitFor(win, "!!micTest", "подготовка микрофона перед проверкой камеры");
  await js(win, "window.delayCapture = true; $('cam-picker-btn').click()");
  await waitFor(win, '!!window.finishCapture', 'задержка камеры', 8000);
  await js(win, "closeCameraPicker(); finishCapture(); window.delayCapture = false");
  await waitFor(win, "testTracks[3]?.kind === 'video' && testTracks[3].readyState === 'ended'", 'остановка камеры');
  await js(win, 'openCameraPicker()');
  assert.equal(await js(win, "camPreview?.getVideoTracks()[0]?.readyState"), 'live');
  await js(win, `{
    const selected = camPreview.getVideoTracks()[0];
    selected.stop();
    selected.dispatchEvent(new Event('ended'));
  } true`);
  await waitFor(win, `!camPreview && !$('camera-preview').srcObject && $('camera-error').textContent.includes('отключена')`, 'камера отключена во время предпросмотра');
  await js(win, `(async () => {
    soundSelection.camId = 'missing-camera';
    await refreshSoundDevices();
    await startCameraPreview($('set-cam').value);
  })()`);
  assert.equal(await js(win, `!camPreview && $('set-cam').value === 'missing-camera' &&
    $('cam-picker-btn').textContent.includes('недоступна') && !!$('camera-error').textContent`), true, 'вместо выбранной камеры включилась другая');
  await js(win, `document.querySelector('#camera-list button').click(); true`);
  await waitFor(win, "camPreview?.getVideoTracks()[0]?.readyState === 'live'", 'повторное подключение камеры по выбору пользователя');
  await js(win, "showSettingsTab('look')");
  assert.equal(await js(win, "!micTest && !camPreview && !$('camera-picker').open && testTracks.every(t => t.readyState === 'ended')"), true, "после смены вкладки остались активные устройства");
  console.log('Микрофон и камера освобождены, включая отложенные разрешения');
  // Fail a running AudioWorklet, after it has already published a muted track.
  await js(win, `closeSettings();
    window.makeNode = noiseSuppressorNode;
    noiseSuppressorNode = async ctx => (window.testFilter = await makeNode(ctx));
    window.localTest = new LocalMedia(() => {});
    localTest.openMic({ noiseLevel: 3 })`);
  await js(win, "localTest.setMuted(true); window.testOutgoingTrack = localTest.tracks.mic; localTest.openMic({ noiseLevel: 1 })");
  assert.equal(await js(win, "testOutgoingTrack === localTest.tracks.mic && !testOutgoingTrack.enabled"), true);
  await js(win, "window.rawBeforeFailure = testTracks.at(-1); window.firstFilter = testFilter; window.delayCapture = true; window.off = localTest.openMic({ noiseLevel: 0 }); true");
  await waitFor(win, "!!window.finishCapture", 'отложенное переключение');
  await js(win, "localTest.openMic({ noiseLevel: 2 })");
  await js(win, "window.delayCapture = false; finishCapture(); off");
  assert.equal(await js(win, "testTracks.at(-1).readyState === 'ended' && testOutgoingTrack === localTest.tracks.mic && !testOutgoingTrack.enabled"), true);
  await js(win, "firstFilter.onprocessorerror().then(() => true)");
  assert.equal(await js(win, "rawBeforeFailure.getConstraints().noiseSuppression === true && !!localTest.micFallback"), true);
  assert.equal(await js(win, "testOutgoingTrack === localTest.tracks.mic && !testOutgoingTrack.enabled"), true);
  await js(win, "localTest.openMic({ noiseLevel: 3 })");
  assert.equal(await js(win, "testOutgoingTrack.readyState === 'ended' && !localTest.tracks.mic.enabled && !!localTest.micChain?.setLevel"), true, 'не восстановлен фильтр после сбоя');
  await js(win, "window.testOutgoingTrack = localTest.tracks.mic; localTest.openMic({ noiseLevel: 0 })");
  assert.equal(await js(win, "testOutgoingTrack.readyState === 'ended' && !localTest.tracks.mic.enabled && !audioOptions.at(-1).noiseSuppression && localTest.tracks.mic === testTracks.at(-1)"), true);
  await js(win, `window.denoiseSaved = denoiseTrack; denoiseTrack = async () => { throw Error('offline'); };
    localTest.openMic({ noiseLevel: 3 })`);
  assert.equal(await js(win, "localTest.tracks.mic.readyState === 'live' && localTest.tracks.mic.getConstraints().noiseSuppression === true && !localTest.tracks.mic.enabled"), true, "не включился запасной фильтр");
  await js(win, "denoiseTrack = denoiseSaved; localTest.close(); openSettings('sound')");
  await waitFor(win, '!!micTest?.input.setLevel', 'локальный фильтр перед сбоем');
  await js(win, "window.oldMeter = micTest.input.track; testFilter.onprocessorerror().then(() => true)");
  assert.equal(await js(win, "!!$('mic-test-hint').textContent && !micTest.input.setLevel && oldMeter.readyState === 'live'"), true);
  await js(win, "setNoiseLevel(2)");
  await waitFor(win, "!!micTest?.input.setLevel && !$('mic-test-hint').textContent", 'восстановление предпрослушивания', 5000);
  assert.equal(await js(win, "oldMeter.readyState === 'ended' && micTest.input.track.readyState === 'live'"), true);
  await js(win, `{
    const raw = micTest.input.sourceTrack;
    raw.stop();
    raw.dispatchEvent(new Event('ended'));
  } true`);
  await waitFor(win, "!micTest && $('mic-test-hint').textContent.includes('отключён')", 'предпрослушивание после отключения');
  await js(win, "startMicMeter()");
  await waitFor(win, '!!micTest?.input.setLevel', 'повторная проверка микрофона');
  await js(win, "closeSettings(); noiseSuppressorNode = makeNode; true");
  console.log('✔ Восстановление фильтра во время разговора и в настройках без включения выключенного микрофона');
  assert.equal(await js(win, "testTracks.every(t => t.readyState === 'ended')"), true);
  console.log('✔ Обработка в настройках, быстрые переключения, выключенный микрофон и запасной фильтр');
});
