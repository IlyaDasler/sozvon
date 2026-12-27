// Two isolated clients, no OS window enumeration, real WebRTC encode/decode.
const { ipcMain } = require('electron');
const { api, befriend, register, js, waitFor, openClient, tilePlaying, runTest } = require('./e2e-lib');

runTest(async () => {
  ipcMain.removeHandler('screen:sources');
  ipcMain.removeHandler('screen:choose');
  ipcMain.handle('screen:sources', () => [
    { id: 'window:test', screen: false, name: 'Окно теста' },
    { id: 'screen:test', screen: true, name: 'Тестовый монитор' },
  ]);
  ipcMain.handle('screen:choose', (_event, id) => id === 'window:test');
  const a = await register('streama', 'Автор');
  const b = await register('streamb', 'Зритель');
  await befriend(a, b);
  const hub = await api('POST', '/hubs', { name: 'Эфир' }, a.token);
  await api('POST', `/hubs/${hub.id}/invites`, { userIds: [b.user.id] }, a.token);
  await api('POST', `/hub-invites/${hub.id}/accept`, null, b.token);
  const room = await api('POST', '/rooms', { name: 'Студия', kind: 'voice', hubId: hub.id }, a.token);
  const sender = await openClient('streama', a);
  const viewer = await openClient('streamb', b);
  for (const w of [sender, viewer]) await js(w, `openHub(${hub.id}); openRoom(${room.id}); true`);
  try {
    for (const w of [sender, viewer]) await waitFor(w, 'state.room?.joined && state.room.session.peers.size === 1', 'оба в голосе', 20000);
  } catch (error) {
    for (const w of [sender, viewer]) {
      console.error('Состояние комнаты', await js(w, `({
        joined: Boolean(state.room?.joined), sfu: activeSession() instanceof SfuSession,
        connecting: Boolean(state.room?.connectingSfu), peers: activeSession()?.peers.size,
        ready: e2eeReady(), online: Api.online, mic: activeSession()?.local.tracks.mic?.readyState
      })`));
    }
    throw error;
  }

  const viaSfu = Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_MIN_MEMBERS === '2');
  for (const w of [sender, viewer]) {
    await waitFor(w, `(activeSession() instanceof SfuSession) === ${viaSfu}`, 'ожидаемый режим соединения');
  }
  console.log('Режим трансляции', viaSfu ? 'LiveKit' : 'P2P');
  // Hold the device grants until the owner revokes and restores permission.
  await js(viewer, `{
    const devices = navigator.mediaDevices;
    const canvas = document.createElement('canvas');
    const capture = devices.getUserMedia.bind(devices);
    const display = devices.getDisplayMedia.bind(devices);
    window.testGrants = [];
    window.lateTracks = [];
    const delayed = () => new Promise(resolve => {
      const stream = canvas.captureStream(1);
      lateTracks.push(...stream.getTracks());
      testGrants.push(() => resolve(stream));
    });
    devices.getDisplayMedia = delayed;
    devices.getUserMedia = options => options.video ? delayed() : capture(options);
    window.returnGrants = () => {
      devices.getDisplayMedia = display;
      devices.getUserMedia = capture;
      testGrants.forEach(grant => grant());
    };
    $('voice-cam').click();
    store.set('screenTab', 'window');
    $('voice-screen').click();
  } true`);
  await waitFor(viewer, "document.querySelector('.source-grid .source')?.textContent.includes('Окно теста')", 'отложенный выбор окна');
  await js(viewer, "document.querySelector('.source-grid .source').click(); $('screen-start').click(); true");
  await waitFor(viewer, 'testGrants.length === 2 && !!activeSession().local.cameraRequest', 'ожидание доступа к камере и показу');
  await api('PATCH', `/rooms/${room.id}`, { defaultPerms: 27 }, a.token);
  await waitFor(viewer, `!voiceAllowed(state.me.id).video && !$('screen-picker').open &&
    !activeSession().local.cameraRequest && !activeSession().local.screenRequest`, 'отзыв права видео закрывает выбор');
  await api('PATCH', `/rooms/${room.id}`, { defaultPerms: 31 }, a.token);
  await waitFor(viewer, 'voiceAllowed(state.me.id).video', 'повторная выдача права видео');
  await js(viewer, 'returnGrants(); true');
  await waitFor(viewer, `lateTracks.every(t => t.readyState === 'ended') && !activeSession().local.tracks.cam &&
    !activeSession().local.tracks.screen && activeSession().local.tracks.mic?.enabled`, 'запоздавшие разрешения');
  console.log('✔ Отзыв и возврат права видео отменяют ожидающие камеру и показ, микрофон остаётся включён');
  const fullHD = process.env.E2E_SCREEN_FULL_HD === '1';
  await js(sender, `{
    const canvas = document.createElement('canvas');
    canvas.width = ${fullHD ? 1920 : 640};
    canvas.height = ${fullHD ? 1080 : 360};
    const ctx = canvas.getContext('2d');
    window.testColour = 'red';
    const paint = () => { ctx.fillStyle = testColour; ctx.fillRect(0, 0, canvas.width, canvas.height); };
    paint();
    setInterval(paint, ${fullHD ? 16 : 80});
    const tone = new AudioContext();
    const sine = tone.createOscillator();
    sine.frequency.value = 610;
    const gain = tone.createGain();
    gain.gain.value = 0.1;
    const output = tone.createMediaStreamDestination();
    sine.connect(gain).connect(output);
    sine.start();
    tone.resume();
    window.testTone = tone;
    navigator.mediaDevices.getDisplayMedia = async ({audio}) => {
      const stream = canvas.captureStream(${fullHD ? 60 : 12});
      if (audio) {
        window.testAudio = output.stream.getAudioTracks()[0].clone();
        stream.addTrack(testAudio);
      }
      return stream;
    };
    store.set('screenTab', 'window');
    activeSession().setScreenVolume(state.me.id, 0);
    $('voice-screen').click();
  } true`);
  await waitFor(sender, "document.querySelector('.source-grid .source')?.textContent.includes('Окно теста')", 'список источников');
  if (!await js(sender, `(() => {
    document.querySelector('#screen-tabs [data-tab="screen"]').click();
    document.querySelector('.source-grid .source').click();
    document.querySelector('#screen-tabs [data-tab="window"]').click();
    return $('screen-start').disabled;
  })()`)) throw Error('Кнопка показа разрешает отправить скрытый монитор на вкладке окон');
  await js(sender, `{
    const get = navigator.mediaDevices.getDisplayMedia;
    navigator.mediaDevices.getDisplayMedia = async options => {
      const delayed = await get(options);
      window.testCancelled = delayed;
      return new Promise(resolve => { window.finishSelection = () => resolve(delayed); });
    };
    document.querySelector('.source-grid .source').click();
    $('screen-audio').checked = true;
    $('screen-start').click();
    window.testGetDisplay = get;
  } true`);
  await waitFor(sender, 'Boolean(window.finishSelection)', 'отложенный захват');
  await js(sender, "$('screen-cancel').click(); finishSelection(); navigator.mediaDevices.getDisplayMedia = testGetDisplay; true");
  await waitFor(sender, "!activeSession().local.tracks.screen && testCancelled.getTracks().every(t => t.readyState === 'ended')", 'отмена останавливает запоздавший захват');
  console.log('✔ скрытый источник недоступен, отменённый показ не запускается');
  await js(sender, "$('voice-screen').click(); true");
  await waitFor(sender, "document.querySelector('.source-grid .source')?.textContent.includes('Окно теста')", 'повторный выбор окна');
  await js(sender, "document.querySelector('.source-grid .source').click(); $('screen-audio').checked = true; $('screen-text').checked = true; $('screen-start').click(); true");
  await waitFor(sender, 'Boolean(activeSession().local.tracks.screen)', 'показ начался');
  if (!await js(sender, 'activeSession().local.screenOutGain?.gain.value === 0'))
    throw Error('Сохранённая нулевая громкость трансляции потеряна');
  await js(sender, 'activeSession().setScreenVolume(state.me.id, 1)');
  const key = `u${a.user.id}:screen`;
  const tile = `document.querySelector('.tile[data-key="${key}"]')`;
  const watch = tile + "?.querySelector('.tile-watch')";
  const delivery = viaSfu ? viewer : sender;
  const remote = '[...activeSession().peers.values()][0]';
  const sending = viaSfu ? `Boolean(${remote}.tracks["screen"])` : `Boolean(${remote}.link.localTrack("screen"))`;
  await waitFor(viewer, `Boolean(${watch})`, 'приглашение смотреть');
  if (await js(delivery, sending)) throw Error('Передача до нажатия «Смотреть»');
  console.log('✔ карточка трансляции, до подключения зрителя видео не передаётся');
  const checkFrame = async (colour, channel) => {
    await js(sender, `testColour = '${colour}'`);
    await waitFor(viewer, tilePlaying(viewer, key), 'видео у зрителя', 15000);
    await waitFor(viewer, `(() => {
      const video = ${tile}.querySelector('video');
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(video, 0, 0, 1, 1);
      const rgb = ctx.getImageData(0, 0, 1, 1).data;
      return rgb[${channel}] > 170 && rgb[(${channel}+1)%3] < 60 && rgb[(${channel}+2)%3] < 60;
    })()`, 'зритель видит ' + colour, 10000);
  };
  const audioSent = sending.replace('"screen"', '"screenAudio"');
  if (await js(delivery, audioSent)) throw Error('Звук передаётся до подключения зрителя');
  await js(viewer, `${watch}.click(); true`);
  const checkEncoding = async (preference) => {
    const source = viaSfu ? 'activeSession().published.screen' : `${remote}.link.transceiver('screen')`;
    await waitFor(sender, `(() => {
      const params = ${source}?.sender?.getParameters();
      const enc = params?.encodings[0];
      return params?.degradationPreference === '${preference}' && enc?.maxFramerate === 60 && enc.maxBitrate === 9000000;
    })()`, 'параметры 1080p60 ' + preference);
  };
  await checkFrame('red', 0);
  await checkEncoding('maintain-resolution');
  if (fullHD) {
    await waitFor(viewer, `(() => {
      const video = ${tile}.querySelector('video');
      return video.videoWidth === 1920 && video.videoHeight === 1080;
    })()`, 'зритель получает Full HD', 15000);
    console.log('✔ у зрителя декодировано видео 1920 × 1080');
  }
  const checkAudio = async () => {
    await waitFor(viewer, `Boolean(${remote}.tracks.screenAudio && !${remote}.audio.screenAudio?.muted)`, 'звук у зрителя');
    await js(viewer, `{
      const ctx = new AudioContext();
      window.testSpectrum = ctx.createAnalyser();
      ctx.createMediaStreamSource(new MediaStream([${remote}.tracks.screenAudio])).connect(testSpectrum);
      ctx.resume();
    } true`);
    const hearsTone = `(() => {
      const bins = new Float32Array(testSpectrum.frequencyBinCount);
      testSpectrum.getFloatFrequencyData(bins);
      const hz = bins.indexOf(Math.max(...bins)) * testSpectrum.context.sampleRate / testSpectrum.fftSize;
      return Math.max(...bins) > -50 && Math.abs(hz - 610) < 30;
    })()`;
    await waitFor(viewer, hearsTone, 'контрольная частота из аудиодорожки трансляции');
    await js(viewer, 'testSpectrum.context.close()');
  };
  await checkAudio();
  console.log('✔ звук трансляции пришёл отдельной дорожкой');
  if (viaSfu && process.env.E2E_SFU_RECONNECT === '1') {
    for (const [win, name, colour, index] of [[viewer, 'зрителя', 'blue', 2], [sender, 'автора', 'red', 0]]) {
      await js(win, `(async () => {
        const session = activeSession();
        window.rejoined = false;
        session.room.once(LivekitClient.RoomEvent.Reconnecting, () => {
          window.wasRecovering = !$('voice-state').classList.contains('ok') &&
            $('call-status').textContent.includes('Восстанавливаем');
        });
        session.room.once(LivekitClient.RoomEvent.Reconnected, () => { window.rejoined = true; });
        await session.room.simulateScenario('full-reconnect');
      })()`);
      await waitFor(win, "window.rejoined && window.wasRecovering && $('voice-state').classList.contains('ok')", 'переподключение ' + name, 15000);
      await waitFor(viewer, `activeSession().watching.has(${a.user.id}) && ${sending} && ${audioSent}`, 'подписка после переподключения ' + name, 10000);
      await checkFrame(colour, index);
      await checkAudio();
      await waitFor(win, `activeSession().published.mic?.sender?.track === activeSession().local.tracks.mic`, 'передача голоса после переподключения ' + name, 5000);
      console.log('✔ Возврат изображения и звука после полного переподключения ' + name);
    }
  }
  await js(sender, 'setNoiseLevel(1)');
  await checkFrame('lime', 1);
  console.log('✔ зритель получает смену кадров и при смене шумоподавления');
  await js(sender, `{
    const local = activeSession().local;
    const raw = local.micChain?.sourceTrack || local.tracks.mic;
    raw.stop();
    raw.dispatchEvent(new Event('ended'));
  } true`);
  await waitFor(sender, 'activeSession().local.micUnavailable && !activeSession().local.tracks.mic', 'голос отключён');
  await checkFrame('red', 0);
  await checkAudio();
  await js(sender, "$('mic-btn').click(); true");
  await waitFor(sender, 'activeSession().local.tracks.mic?.enabled', 'микрофон подключён снова');
  await checkFrame('lime', 1);
  await checkAudio();
  console.log('✔ кадры и звук показа сохраняются при потере и повторном подключении микрофона');
  await js(viewer, `${tile}.querySelector('.tile-unwatch').click(); true`);
  await waitFor(delivery, '!' + sending + ' && !' + audioSent, 'зритель отключился');
  await js(viewer, `${watch}.click(); true`);
  await checkFrame('blue', 2);
  await checkAudio();
  await js(sender, "testAudio.stop(); testAudio.dispatchEvent(new Event('ended')); true");
  await waitFor(sender, "!activeSession().local.tracks.screenAudio && !activeSession().local.screenOutCtx && activeSession().local.tracks.mic?.enabled", 'освобождение потерянного звука трансляции');
  await waitFor(delivery, '!' + audioSent, 'убран только звук показа');
  await checkFrame('lime', 1);
  console.log('✔ Потеря звука трансляции не выключает видео или микрофон');
  await js(sender, "$('voice-screen').click(); $('screen-stop').click(); true");
  await waitFor(viewer, '!' + tile, 'показ завершён');
  await waitFor(viewer, `!activeSession().watching.has(${a.user.id})`, 'завершённый показ не должен включаться снова автоматически', 2500);
  await waitFor(sender, '!activeSession().local.tracks.screen && activeSession().local.tracks.mic.readyState === "live"', 'остался голос');
  await waitFor(sender, "testAudio.readyState === 'ended' && !activeSession().local.screenOutCtx", 'остановка исходной дорожки звука');
  console.log('✔ отключение зрителя, повторный просмотр и остановка без выхода из голоса');

  if (viaSfu) {
    await js(sender, `{
      const lp = activeSession().room.localParticipant;
      const publish = lp.publishTrack.bind(lp);
      lp.publishTrack = (track, options) => {
        if (options.source !== 'screen_share') return publish(track, options);
        lp.publishTrack = publish;
        window.rejectedVideo = track;
        return Promise.reject(Error('Test: screen unavailable'));
      };
      $('voice-screen').click();
    } true`);
    await waitFor(sender, "document.querySelector('.source-grid .source')?.textContent.includes('Окно теста')", 'тестовый отказ передачи');
    await js(sender, "document.querySelector('.source-grid .source').click(); $('screen-audio').checked = true; $('screen-start').click(); true");
    await waitFor(sender, `window.rejectedVideo?.readyState === 'ended' && testAudio.readyState === 'ended' &&
      !activeSession().local.tracks.screen && !activeSession().local.tracks.screenAudio && !activeSession().published.screenAudio &&
      activeSession().published.mic?.mediaStreamTrack.enabled`, 'остановка показа и звука после отказа');
    console.log('✔ При отказе передачи экрана остановлены обе дорожки, голос остаётся в эфире');
  }

  await js(sender, "$('voice-screen').click(); true");
  await waitFor(sender, "document.querySelector('.source-grid .source')?.textContent.includes('Окно теста')", 'повторный выбор окна');
  await js(sender, "document.querySelector('.source-grid .source').click(); $('screen-text').checked = false; $('screen-start').click(); true");
  await waitFor(sender, 'Boolean(activeSession().local.screenOutRaw)', 'повторная трансляция со звуком');
  await waitFor(viewer, `Boolean(${watch})`, 'приглашение на повторный показ');
  if (await js(delivery, `${sending} || ${audioSent}`)) throw Error('Новая трансляция началась без запроса зрителя');
  await js(viewer, `${watch}.click(); true`);
  await checkFrame('red', 0);
  await checkEncoding('maintain-framerate');
  console.log('✔ приоритет чёткости для текста и плавности для движения при 1080p60');
  if (viaSfu) {
    // Drop the chat notification for stop/start. The media channel stays online.
    await js(viewer, `{
      window.deliverEvent = socket.onMessage;
      socket.onMessage = msg => { if (msg.type !== 'room:voice') deliverEvent(msg); };
    } true`);
    await js(sender, `window.oldPresentation = activeSession().local.presentationId;
      $('voice-screen').click(); $('screen-stop').click(); true`);
    await waitFor(sender, "!activeSession().published.screen && !activeSession().published.screenAudio", 'окончание предыдущего показа');
    await js(sender, "$('voice-screen').click(); true");
    await waitFor(sender, "document.querySelector('.source-grid .source')?.textContent.includes('Окно теста')", 'новый показ без уведомления');
    await js(sender, "document.querySelector('.source-grid .source').click(); $('screen-audio').checked = true; $('screen-start').click(); true");
    await waitFor(sender, 'activeSession().published.screen && activeSession().published.screenAudio && activeSession().local.presentationId !== oldPresentation', 'новая трансляция');
    await waitFor(viewer, `!activeSession().watching.has(${a.user.id}) && !${sending} && !${audioSent} && Boolean(${watch})`, 'ожидание согласия на новый показ', 5000);
    await js(viewer, `socket.onMessage = deliverEvent; ${watch}.click(); true`);
    await checkFrame('blue', 2);
    await checkAudio();
    console.log('✔ Пропущенное событие остановки не открывает новый показ, повторный выбор возвращает звук и видео');
  }
  await js(sender, `window.testSource = activeSession().local; window.testVideo = testSource.tracks.screen; $('voice-leave').click(); true`);
  if (!await js(sender, "testAudio.readyState === 'ended' && testVideo.readyState === 'ended' && !testSource.screenOutCtx"))
    throw Error('Источник трансляции остался активен при выходе из разговора');
  await js(sender, 'testTone.close()');
  console.log('✔ выход из разговора освобождает исходные видео и звук');
});
