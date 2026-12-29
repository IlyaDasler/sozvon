'use strict';
// E2E_BROWSER=msedge or chrome, node scripts/e2e-room-backfill-runner.js e2e-browser-video
// Only the provider and native picker are synthetic. The pairing page, HTTP
// server, WebRTC bridge, both Electron clients and the loopback Go API are real.
const assert = require('node:assert/strict');
const { app, ipcMain, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright-core');
const { start } = require('../browser-video');
const { api, register, befriend, openClient, runTest, js, waitFor, sleep, SERVER } = require('./e2e-lib');
app.commandLine.appendSwitch('mute-audio');

const url = 'https://video.example.org/watch/1';
function syntheticTab() {
  if (location.hostname !== '127.0.0.1') {
    const configure = navigator.mediaDevices.setCaptureHandleConfig.bind(navigator.mediaDevices);
    navigator.mediaDevices.setCaptureHandleConfig = config => {
      configure(config);
      window.testHandle = config.handle;
    };
    return;
  }
  const capture = async options => {
    if (options.systemAudio !== 'exclude' || options.video.displaySurface !== 'browser') throw Error('Scope');
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 270;
    const draw = canvas.getContext('2d');
    let frame = 0;
    setInterval(() => {
      draw.fillStyle = ++frame % 14 < 7 ? 'red' : 'lime';
      draw.fillRect(0, 0, canvas.width, canvas.height);
    }, 50);
    const context = new AudioContext({sinkId: {type: 'none'}});
    const audio = context.createMediaStreamDestination();
    const tone = context.createOscillator();
    tone.frequency.value = 600;
    tone.connect(audio);
    tone.start();
    await context.resume();
    const stream = canvas.captureStream(20);
    stream.addTrack(audio.stream.getAudioTracks()[0]);
    stream.getVideoTracks()[0].getCaptureHandle = () => ({handle: window.testHandle});
    for (const track of stream.getTracks()) {
      const read = track.getSettings.bind(track);
      track.getSettings = () => ({...read(), displaySurface: 'browser', suppressLocalAudioPlayback: true});
    }
    return stream;
  };
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {value: capture});
  window.fakeTab = capture;
}

async function meter(id) {
  const context = new AudioContext({sinkId: {type: 'none'}});
  await context.resume();
  const analyser = context.createAnalyser();
  analyser.smoothingTimeConstant = 0;
  const samples = new Float32Array(analyser.frequencyBinCount);
  const draw = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
  let input;
  window.readTab = () => {
    const session = state.room.session;
    const audio = session.peers.get(id)?.audio?.roomMusic;
    const video = document.querySelector('.room-film-player video');
    if (!video?.checkVisibility() || video.paused || video.readyState < 2 ||
        session.roomVideoTrack(id) !== video.srcObject?.getVideoTracks()[0] ||
        !audio?.srcObject || audio.paused || audio.muted) return null;
    if (input?.mediaStream !== audio.srcObject) {
      input?.disconnect();
      input = context.createMediaStreamSource(audio.srcObject);
      input.connect(analyser);
    }
    analyser.getFloatFrequencyData(samples);
    const peak = Math.max(...samples);
    const hz = Math.round(samples.indexOf(peak) * context.sampleRate / analyser.fftSize);
    draw.drawImage(video, 0, 0, 4, 4);
    const [red, green] = draw.getImageData(2, 2, 1, 1).data;
    return {red, green, hz, peak, volume: audio.volume, frames: video.getVideoPlaybackQuality().totalVideoFrames};
  };
  return true;
}
async function motion(guest) {
  let first, last;
  for (let i=0; i<100; i++) {
    last = await js(guest, 'readTab()');
    if (last && last.peak > -60 && Math.abs(last.hz - 600) < 40 && Math.max(last.red,last.green)>150) {
      if (!first) first = last;
      else if ((first.red > first.green) !== (last.red > last.green) && last.frames > first.frames + 1) return last;
    }
    await sleep(100);
  }
  throw Error('Expected moving picture and 600 Hz at viewer, got ' + JSON.stringify(last));
}
async function click(win, selector) {
  const element = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await waitFor(win, element + '?.checkVisibility() && !' + element + '.disabled', selector, 6000);
  await js(win, element + '.click();true');
}

runTest(async () => {
  assert.equal(new URL(SERVER).hostname, '127.0.0.1');
  assert.notEqual(process.env.E2E_REAL_DEVICES, '1');
  const channel = process.env.E2E_BROWSER || 'chrome';
  assert.ok(['msedge','chrome'].includes(channel));
  const engine = channel === 'msedge' ? 'edge' : channel;
  // A real HTML5 source permits checking the source clock separately from
  // the synthetic tab frames. Neither page has access to a desktop source.
  const clip = execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i',
    'testsrc2=size=320x180:rate=15:duration=5','-c:v','libvpx','-deadline','realtime',
    '-cpu-used','8','-f','webm','pipe:1'], { windowsHide:true, timeout:15000 });
  const a = await register('tabqa', 'Анна'), b = await register('tabqb', 'Борис');
  await befriend(a, b);
  const hub = await api('POST', '/hubs', { name: 'Эфир' }, a.token);
  await api('POST', '/hubs/' + hub.id + '/invites', { userIds: [b.user.id] }, a.token);
  await api('POST', '/hub-invites/' + hub.id + '/accept', null, b.token);
  const room = await api('POST', '/rooms', { name: 'Фильм', kind: 'voice', hubId: hub.id }, a.token);
  await api('PUT', '/hubs/' + hub.id + '/sovon', { enabled:true, replies:true, music:true, playlists:true }, a.token);
  let requests = 0, opens = 0, stops = 0, context, handle, loaded, stage = 'IPC', sourceKey;
  const visits = { check:0, verified:0, watch:0 };
  const origin = new URL(url).origin;
  const marker = 'local_pass=one';
  const ready = new Promise(resolve => { loaded = resolve; });
  const driver = { async launchPersistentContext(dir, config) {
    stage = 'launch';
    assert.equal(config.channel, channel);
    context = await chromium.launchPersistentContext(dir, {
      ...config, headless: true, serviceWorkers: 'block',
      args: ['--mute-audio','--disable-background-networking','--proxy-server=http://127.0.0.1:9',
        '--proxy-bypass-list=127.0.0.1','--autoplay-policy=no-user-gesture-required']
    }).catch(error => { stage = 'launch ' + error.message.split('\n')[0].slice(0,120); throw error; });
    stage = 'prepare';
    await context.addInitScript(syntheticTab);
    await context.route('**/*', async route => {
      const target = route.request().url();
      // Only our local fixture can issue this marker. A fresh profile or a
      // reload with missing cookies would display the check again.
      if (target === url) {
        const cookie = await route.request().headerValue('cookie');
        if (cookie !== marker) {
          visits.check++;
          return route.fulfill({status:403, contentType:'text/html',
            body:'<title>Local check</title><a href="/verified">Continue test</a>'});
        }
        visits.watch++;
        return route.fulfill({contentType:'text/html',
          body:'<title>Local test</title><video muted autoplay loop src="/local.webm"></video>'});
      }
      if (target === origin+'/verified') {
        visits.verified++;
        return route.fulfill({contentType:'text/html', headers:{'set-cookie':marker+'; Path=/; Secure; HttpOnly; SameSite=Lax'},
          body:'<script>location.replace("/watch/1")</script>'});
      }
      if (target === origin+'/local.webm') return route.fulfill({contentType:'video/webm',body:clip});
      if (/^http:\/\/127\.0\.0\.1:\d+\//.test(target)) return route.continue();
      return route.abort();
    });
    context.on('page', page => page.on('domcontentloaded', () => { stage='picker'; if (page.url() === url) loaded(); }));
    return context;
  }};
  ipcMain.handle('music-page:last', () => null);
  ipcMain.handle('music-page:library', () => ({ lists:[] }));
  ipcMain.handle('music-page:browsers', () => ({ engine }));
  ipcMain.handle('music-page:clock', () => ({ waiting:true, challenge:true, challengeRepeated:true }));
  ipcMain.handle('music-page:open', (event, target, sync) => {
    opens++;
    assert.equal(event.sender, host.webContents);
    assert.equal(target, url);
    assert.equal(sync.roomVideo, true);
    return { roomVideo:true };
  });
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'v-'));
  ipcMain.handle('music-page:browser', async (event, id, key, offer) => {
    stage='browser-video';
    assert.equal(event.sender, host.webContents);
    sourceKey = key;
    handle = await start({ offer, url, owner:'9'.repeat(64), engine, root,
      stop() { stops++; loaded(); event.sender.send('music-page:browser-ended', id, key); }
    }, driver);
    return handle.answer;
  });
  ipcMain.handle('music-page:browser-playing', (event, id, key, playing) => {
    assert.equal(event.sender, host.webContents);
    assert.equal(sourceKey, key);
    return handle.setPlaying(playing);
  });
  ipcMain.on('music-page:stop-browser', () => handle?.close());
  for (const name of ['tab-host','tab-guest']) {
    session.fromPartition('e2e-' + name).webRequest.onBeforeRequest((req,next) => {
      const target = new URL(req.url);
      if (target.origin === origin) requests++;
      next({cancel:['http:','https:','ws:','wss:'].includes(target.protocol) && target.hostname !== '127.0.0.1'});
    });
  }
  const [host,guest] = await Promise.all([openClient('tab-host',a,undefined,{serverUrl:SERVER}),
    openClient('tab-guest',b,undefined,{serverUrl:SERVER})]);
  try {
    for (const win of [host,guest]) {
      win.webContents.setAudioMuted(true);
      win.setContentSize(1280,850);
      await js(win, `openHub(${hub.id});openRoomChat(${room.id});joinRoomVoice(${room.id});true`);
      await waitFor(win, 'state.room?.joined', 'Joined', 15000);
    }
    await waitFor(guest, 'state.room.session.peers.get('+a.user.id+')?.audio?.mic?.readyState>=2', 'RTC', 18000);
    await js(guest, '(' + meter.toString() + ')(' + a.user.id + ')');
    await click(host, '#owl-invite');
    await waitFor(host,'state.room.owlInvited','Host',6000);
    await click(host, '#owl-link');
    await waitFor(host, "document.querySelector('.ask-text-input')", 'URL', 4000);
    await js(host, "document.querySelector('.ask-text-input').value='"+url+"';document.querySelector('.ask-text-card [data-ok]').click();true");
    await click(host, '.owl-tab-browser');
    await Promise.race([ready, sleep(30000).then(() => { throw Error('Timeout at ' + stage); })]);
    assert.equal(stops, 0, 'Early close at ' + stage);
    const [picker, source] = context.pages();
    assert.equal(source.url(), url);
    assert.equal(await picker.evaluate(() => !!window.fakeTab && navigator.mediaDevices.getDisplayMedia === window.fakeTab), true);
    picker.setDefaultTimeout(5000);
    source.setDefaultTimeout(5000);
    assert.deepEqual(visits, {check:1, verified:0, watch:0});
    assert.equal(await js(guest, "!!document.querySelector('.room-film-player video')?.srcObject"),false);
    await source.getByText('Continue test',{exact:true}).click();
    await source.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
    assert.deepEqual(visits, {check:1, verified:1, watch:1});
    await source.reload({waitUntil:'domcontentloaded'});
    await source.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
    assert.deepEqual(visits, {check:1, verified:1, watch:2});
    assert.equal(context.pages().length,2);
    assert.equal(context.pages()[1],source);
    assert.equal(source.url(),url);
    const testHandle = await source.evaluate(() => window.testHandle);
    assert.ok(testHandle);
    await picker.evaluate(value => { window.testHandle = value; }, testHandle);
    await picker.getByText('Выбрать вкладку',{exact:true}).click();
    await picker.getByText('Показать в канале',{exact:true}).waitFor();
    assert.equal(await picker.evaluate(() => document.querySelector('video').videoWidth),480);
    assert.equal(await js(guest, "!!document.querySelector('.room-film-player video')?.srcObject"),false);
    await picker.getByText('Показать в канале',{exact:true}).click();
    await waitFor(host, "document.querySelector('.owl-browser-preview')?.readyState>=2", 'Host preview', 12000);
    console.log(channel, 'viewer received', await motion(guest));
    await click(guest,'.room-film-player .owl-room-toggle');
    await waitFor(host, "!document.querySelector('.owl-browser-preview').srcObject.getVideoTracks()[0].enabled", 'Viewer pauses host', 6500);
    await source.waitForFunction(() => document.querySelector('video').paused);
    const clock = await source.evaluate(() => document.querySelector('video').currentTime);
    await sleep(900);
    assert.equal(await source.evaluate(() => document.querySelector('video').currentTime), clock);
    const paused = await js(guest, 'readTab()');
    assert.ok(!paused || paused.peak < -65, 'Audible signal after pause');
    await click(guest,'.room-film-player .owl-room-toggle');
    await source.waitForFunction(time => !document.querySelector('video').paused &&
      document.querySelector('video').currentTime !== time, clock);
    console.log(channel, 'viewer resumed', await motion(guest));
    assert.deepEqual(visits, {check:1, verified:1, watch:2});
    assert.equal((await guest.webContents.session.cookies.get({url})).length,0);
    assert.equal(requests,0);
    console.log(channel, 'local fixture visits',visits,'provider requests by Electron clients',requests);
    await picker.getByText('Остановить',{exact:true}).click().catch(() => {});
    await Promise.race([handle.closed, sleep(5000).then(() => { throw Error('Browser remained open'); })]);
    await waitFor(guest, "!document.querySelector('.room-film-player')", 'Viewer stops', 6500);
    assert.equal(stops,1);
    assert.equal(opens,1);
    assert.equal(requests,0);
  } finally {
    await handle?.close();
    await context?.close();
    await fs.rm(root, {recursive:true, force:true, maxRetries:3});
  }
});
