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
    devices.getUserMedia = async (options) => {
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
  await js(win, "$('mic-test-btn').click(); showSettingsTab('profile')");
  assert.equal(await js(win, "testTracks[0].readyState"), 'ended');
  await js(win, "window.delayCapture = true; showSettingsTab('sound')");
  await waitFor(win, '!!window.finishCapture', 'задержка микрофона', 8000);
  await js(win, "closeSettings(); finishCapture(); window.finishCapture = null; window.delayCapture = false");
  await waitFor(win, "testTracks[1]?.readyState === 'ended'", 'остановка микрофона');
  await js(win, "openSettings('sound')");
  await js(win, "window.delayCapture = true; $('cam-picker-btn').click()");
  await waitFor(win, '!!window.finishCapture', 'задержка камеры', 8000);
  await js(win, "closeCameraPicker(); finishCapture(); window.delayCapture = false");
  await waitFor(win, "testTracks[3]?.kind === 'video' && testTracks[3].readyState === 'ended'", 'остановка камеры');
  await js(win, 'openCameraPicker()');
  assert.equal(await js(win, "camPreview?.getVideoTracks()[0]?.readyState"), 'live');
  await js(win, "showSettingsTab('look')");
  assert.equal(await js(win, "!micTest && !camPreview && !$('camera-picker').open && testTracks.every(t => t.readyState === 'ended')"), true);
  console.log('Микрофон и камера освобождены, включая отложенные разрешения');
});
