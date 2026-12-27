// Сквозной тест звонка один на один: два окна с виртуальными микрофоном и камерой звонят друг другу.
// Запуск (сервер должен работать): npx electron scripts/e2e-call.js [адрес сервера]
// E2E_RELAY=1 — только через TURN, E2E_SHOTS=папка — скриншоты, E2E_SHOW=1 — показать окна
const { api, befriend, register, js, waitFor, sleep, openClient, received, tilePlaying, screenshot, runTest } = require('./e2e-lib');

runTest(async () => {
  const a = await register('a', 'Тест А');
  const b = await register('b', 'Тест Б');
  await befriend(a, b);

  const winA = await openClient('a', a);
  const winB = await openClient('b', b);
  console.log('✔ оба клиента вошли и подключились');

  if (process.env.E2E_RELAY === '1') {
    for (const win of [winA, winB]) {
      await js(win, `{
        const Orig = RTCPeerConnection;
        window.RTCPeerConnection = function (cfg) { return new Orig({ ...cfg, iceTransportPolicy: 'relay' }); };
      } true`);
    }
  }

  // A slow history response must not start a call after leaving the conversation.
  await js(winA, `{ const pending = callContact(${b.user.id}); selectContact(null); pending.then(() => true); }`);
  if (await js(winA, 'Boolean(state.call)')) throw new Error('Звонок начался после выхода из чата');
  await js(winA, `callContact(${b.user.id})`);
  await waitFor(winB, `!document.getElementById('incoming').classList.contains('hidden')`, 'входящий звонок у Б');
  console.log('✔ у Б появился входящий звонок');

  // A denied input must leave the call usable for listening.
  await js(winB, `window.savedCapture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
    acceptIncoming()`);
  const connected = `state.call?.phase === 'connected'`;
  await waitFor(winA, connected, 'соединение у А');
  await waitFor(winB, connected, 'соединение у Б');
  console.log('✔ WebRTC-соединение установлено');
  await waitFor(winB, `activeSession().local.micUnavailable && !activeSession().local.tracks.mic &&
    $('call-mute').classList.contains('off') && $('call-mute').title.includes('повторно')`, 'режим слушателя');
  await waitFor(winA, `activeSession().peers.get(${b.user.id}).media.muted`, 'у А виден выключенный микрофон Б');
  await waitFor(winB, `activeSession().peers.get(${a.user.id}).tracks.mic?.readyState === 'live'`, 'входящий звук без микрофона');
  await waitFor(winB, `activeSession().peers.get(${a.user.id}).speaking`, 'слышна речь в режиме слушателя', 10000);
  await js(winB, `navigator.mediaDevices.getUserMedia = savedCapture; $('call-mute').click(); true`);
  await waitFor(winB, `activeSession().local.tracks.mic?.enabled && !$('call-mute').classList.contains('off')`, 'повтор после отказа');
  await waitFor(winA, `!activeSession().peers.get(${b.user.id}).media.muted`, 'у А виден подключённый микрофон Б');
  console.log('✔ Звонок без доступа к микрофону и включение по кнопке после разрешения');

  // Simulate a download requested before the call. No installation IPC is sent.
  if (!(await js(winA, `updateRequested = true; onUpdateStatus({ state: 'ready', version: '9.9.9' });
    state.call?.phase === 'connected' && !updateRequested && $('updating').classList.contains('hidden')`)))
    throw new Error('Завершение загрузки прервало новый звонок');
  console.log('✔ завершение загрузки обновления не прерывает звонок');

  const before = [(await received(winA))[b.user.id].audio, (await received(winB))[a.user.id].audio];
  await sleep(2000);
  const after = [(await received(winA))[b.user.id].audio, (await received(winB))[a.user.id].audio];
  if (!(after[0] > before[0] && after[1] > before[1])) throw new Error(`Звук не идёт: ${before} -> ${after}`);
  console.log(`✔ звук идёт в обе стороны (получено байт: А ${after[0]}, Б ${after[1]})`);

  // Аня выключает и снова включает шумоподавление — Боря её по-прежнему слышит (громкость, а не просто байты)
  const loudness = () =>
    js(winB, `(async () => {
      let level = 0;
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 150));
        for (const p of activeSession().peers.values()) (await p.link.pc.getStats()).forEach((s) => { if (s.type === 'inbound-rtp' && s.kind === 'audio') level = Math.max(level, s.audioLevel || 0); });
      }
      return level;
    })()`);
  await js(winA, 'setNoiseLevel(3)');
  await sleep(1500);
  const heardOn = await loudness();
  await js(winA, 'setNoiseLevel(0)');
  await sleep(1500);
  await js(winA, 'setNoiseLevel(3)');
  await sleep(1500);
  const heardAgain = await loudness();
  console.log(`  Боря слышит Аню: ${heardOn.toFixed(3)}, после выкл/вкл шумоподавления ${heardAgain.toFixed(3)}`);
  // Тестовый микрофон пищит раз в секунду, а нейросеть приглушает писк как шум — громкость скачет; ловим тишину
  if (!(heardAgain > 0.01)) throw new Error('После выключения и включения шумоподавления Аню не слышно');
  console.log('✔ шумоподавление выключили и включили — собеседник слышит');

  await js(winA, `window.originalCall = state.call;
    window.lostSource = activeSession().local.micChain.sourceTrack;
    lostSource.stop(); lostSource.dispatchEvent(new Event('ended')); true`);
  await waitFor(winA, `activeSession().local.micUnavailable && !activeSession().local.tracks.mic &&
    $('mic-btn').classList.contains('off') && !state.muted`, 'потеря источника за фильтром');
  await waitFor(winB, `activeSession().peers.get(${a.user.id}).media.muted`, 'у Б видна потеря микрофона');
  await js(winA, `$('mic-btn').click(); true`);
  await waitFor(winA, `activeSession().local.tracks.mic?.enabled && activeSession().local.micChain?.sourceTrack !== lostSource &&
    originalCall === state.call && state.call.phase === 'connected'`, 'замена микрофона без нового звонка');
  await waitFor(winB, `!activeSession().peers.get(${a.user.id}).media.muted`, 'у Б виден возврат микрофона');
  await sleep(900);
  if (!(await loudness() > 0.01)) throw new Error('Голос не восстановился после потери микрофона');
  console.log('✔ После отключения микрофона за фильтром собеседник снова слышит голос в том же звонке');

  await js(winA, `window.beforeFailure = activeSession().local.tracks.mic;
    window.savedCapture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Busy', 'NotReadableError'); };
    setNoiseLevel(0)`);
  if (!await js(winA, `noiseLevelOf() === 3 && store.get('audio').noiseLevel === 3 &&
      beforeFailure === activeSession().local.tracks.mic && beforeFailure.enabled && beforeFailure.readyState === 'live'`))
    throw new Error('Сбой переключения оставил ложный уровень шумоподавления');
  await js(winA, `navigator.mediaDevices.getUserMedia = savedCapture; openSettings('sound')`);
  await waitFor(winA, '!!micTest', 'микрофон в настройках');
  await js(winA, `{
    const select = $('set-mic');
    select.append(new Option('Отключённая гарнитура', 'missing-device'));
    select.value = 'missing-device';
    select.dispatchEvent(new Event('change'));
  } true`);
  await waitFor(winA, `!micTest && !!$('mic-test-hint').textContent`, 'предупреждение о пропавшем устройстве');
  await js(winA, `$('settings-form').requestSubmit(); true`);
  await waitFor(winA, `!settingsOpen() && !state.settings.micId && !store.get('audio').micId &&
    beforeFailure === activeSession().local.tracks.mic && beforeFailure.enabled`, 'рабочий микрофон после неудачной замены');
  console.log('✔ Недоступное устройство и ошибка переключения фильтра сохраняют рабочий микрофон и настройки');

  // Камера включается посреди разговора, без переподключения
  await js(winA, 'toggleCamera()');
  await waitFor(winB, tilePlaying(winB, `u${a.user.id}`), 'видео А у Б');
  await waitFor(winA, tilePlaying(winA, 'me'), 'своё видео у А');
  console.log('✔ видео с камеры А видно у Б');

  await waitFor(winA, `activeSession().worstQuality()?.rtt != null`, 'качество связи');
  console.log('✔ качество связи:', await js(winA, 'qualityText(activeSession().worstQuality())'));
  await screenshot(winA, 'call-a');
  await screenshot(winB, 'call-b');

  await js(winA, 'toggleCamera()');
  await waitFor(winB, `!document.querySelector('.tile[data-key="u${a.user.id}"]').classList.contains('has-video')`, 'камера выключилась у Б');
  console.log('✔ камера выключается');

  await js(winA, 'toggleMute()');
  if (!(await js(winA, 'state.call.session.local.tracks.mic.enabled === false'))) throw new Error('Микрофон не выключился');
  await waitFor(winB, `document.querySelector('.tile[data-key="u${a.user.id}"] .tile-icons svg') !== null`, 'значок выключенного микрофона у Б');
  await js(winA, 'toggleMute()');
  console.log('✔ выключение микрофона работает и видно собеседнику');

  await js(winA, 'hangup()');
  await waitFor(winB, 'state.call === null', 'завершение звонка у Б');
  console.log('✔ звонок завершился у обоих');
});
