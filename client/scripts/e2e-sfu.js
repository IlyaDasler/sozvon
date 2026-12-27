// Большая голосовая комната через медиасервер LiveKit: пятеро слышат друг друга, звук зашифрован ключом
// комнаты (у всех один код), камера видна всем, выгнанного отключает и медиасервер.
// Нужны: LiveKit (livekit-server --dev) и наш сервер с LIVEKIT_URL=ws://127.0.0.1:7880 LIVEKIT_API_KEY=devkey
// LIVEKIT_API_SECRET=secret. Запуск: npx electron scripts/e2e-sfu.js [адрес сервера]
const {
  api,
  befriend,
  register,
  js,
  waitFor,
  sleep,
  openClient,
  tilePlaying,
  screenshot,
  runTest
} = require('./e2e-lib');

const missingLiveKitConfig = ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET'].filter(
  (name) => !process.env[name]
);
if (missingLiveKitConfig.length) {
  console.error(`Для e2e-sfu нужен локальный LiveKit; не заданы ${missingLiveKitConfig.join(', ')}`);
  process.exit(2);
}

runTest(async () => {
  const people = [];
  for (const [i, name] of ['Аня', 'Боря', 'Вика', 'Гоша', 'Дина'].entries())
    people.push(await register(`sf${i}`, name));
  const [owner, ...rest] = people;
  const hub = await api('POST', '/hubs', { name: 'Большая компания' }, owner.token);
  for (const u of rest) {
    await befriend(owner, u);
    await api('POST', `/hubs/${hub.id}/invites`, { userIds: [u.user.id] }, owner.token);
    await api('POST', `/hub-invites/${hub.id}/accept`, null, u.token);
  }
  const room = await api('POST', '/rooms', { name: 'Общий голос', kind: 'voice', hubId: hub.id }, owner.token);
  const wins = [];
  for (const [i, u] of people.entries()) wins.push(await openClient(`sf${i}`, u));
  for (const win of wins) await waitFor(win, `e2eeReady() && Boolean(roomById(${room.id}))`, 'вход и ключ');
  console.log('✔ пятеро вошли, комната на пятерых');

  for (const win of wins) {
    await js(win, `joinRoomVoice(${room.id}); true`);
    await sleep(400);
  }
  const allIn = `state.room?.joined && state.room.session instanceof SfuSession && state.room.session.peers.size === 4`;
  for (const win of wins)
    await waitFor(win, allIn, 'все в голосе через медиасервер', 30000).catch(async (err) => {
      for (const w of wins)
        console.error(
          await js(
            w,
            `JSON.stringify({ me: state.me.id, joined: state.room?.joined, kind: state.room?.session?.constructor.name, peers: [...(state.room?.session?.peers.keys() || [])], lk: state.room?.session?.room?.state, remote: [...(state.room?.session?.room?.remoteParticipants.values() || [])].map((p) => p.identity), toast: document.getElementById('toast').textContent })`
          )
        );
      throw err;
    });
  console.log('✔ голос идёт через медиасервер, каждый видит четверых');

  // Capture SDK encryption errors as structured diagnostics; the worker's console
  // message alone does not identify which remote participant/track failed.
  for (const win of wins)
    await js(
      win,
      `(() => { window.__sfuEncryptionErrors = []; window.__sfuStage = 'joined'; state.room.session.room.on(LivekitClient.RoomEvent.EncryptionError, (error, participant) => window.__sfuEncryptionErrors.push({ at: Math.round(performance.now()), stage: window.__sfuStage, name: error?.name, message: error?.message, participant: participant?.identity })); return true; })()`
    );

  // Звук зашифрован, и у всех один код; звук доходит (по нему срабатывает «говорит»)
  for (const win of wins)
    if (!(await js(win, 'state.room.session.room.isE2EEEnabled')))
      throw new Error('Голос через медиасервер не зашифрован');
  const codes = await Promise.all(wins.map((w) => js(w, 'JSON.stringify(state.room.session.code)')));
  if (codes.some((c) => c === 'null' || c !== codes[0])) throw new Error('Коды шифрования разные');
  const initialRoomKeyCode = codes[0];
  for (const win of wins)
    await waitFor(
      win,
      `[...state.room.session.peers.values()].filter((p) => p.tracks.mic).length === 4`,
      'микрофоны всех четверых',
      20000
    );
  const heard = `(() => { window.heard ??= new Set(); for (const p of state.room.session.peers.values()) if (p.speaking) heard.add(p.id); return heard.size; })()`;
  for (const win of wins) await waitFor(win, `${heard} === 4`, 'слышно остальных (расшифровка работает)', 30000);
  console.log('✔ звук зашифрован ключом комнаты, код у всех одинаковый, все слышат друг друга');

  // Аня выключает и снова включает шумоподавление — Боря её по-прежнему слышит
  for (const win of wins) await js(win, `window.__sfuStage = 'noise-toggle'; true`);
  const anya = people[0].user.id;
  const hearsAnya = `(() => { const p = state.room.session.peers.get(${anya}); window.anyaLevel = Math.max(window.anyaLevel || 0, p?.meter?.level ?? (p?.speaking ? 1 : 0)); return p?.speaking; })()`;
  await js(wins[0], 'setNoiseLevel(0)');
  await sleep(2000);
  await js(wins[0], 'setNoiseLevel(3)');
  await sleep(1500);
  await js(
    wins[1],
    `window.anyaHeard = false; const t = setInterval(() => { if (${hearsAnya}) { window.anyaHeard = true; clearInterval(t); } }, 50); true`
  );
  await waitFor(wins[1], 'window.anyaHeard', 'Боря слышит Аню после выкл/вкл шумоподавления', 15000);
  console.log('✔ шумоподавление выключили и включили — через медиасервер голос идёт');

  await js(wins[0], `{
    const raw = activeSession().local.micChain.sourceTrack;
    raw.stop();
    raw.dispatchEvent(new Event('ended'));
  } true`);
  await waitFor(wins[1], `!activeSession().peers.get(${anya}).tracks.mic`, 'исчезновение микрофона на медиасервере');
  await js(wins[0], "$('mic-btn').click(); true");
  await waitFor(wins[1], `activeSession().peers.get(${anya}).tracks.mic?.readyState === 'live' && ${hearsAnya}`, 'голос после замены устройства', 20000);
  console.log('✔ В большой комнате голос снова слышен после потери микрофона и повторного подключения');

  // Simulate an SDK publication failure with a live local microphone.
  await js(wins[0], `(async () => {
    const session = activeSession();
    const lp = session.room.localParticipant;
    const publish = lp.publishTrack.bind(lp);
    lp.publishTrack = (track, options) => {
      if (options.name !== 'mic') return publish(track, options);
      lp.publishTrack = publish;
      window.failedMic = track;
      return Promise.reject(Error('Test: publication unavailable'));
    };
    await setNoiseLevel(0);
  })()`);
  await waitFor(wins[0], `window.failedMic?.readyState === 'ended' && activeSession().local.micUnavailable &&
    !activeSession().published.mic && $('mic-btn').title.includes('повторно')`, 'потеря публикации микрофона');
  await waitFor(wins[1], `!activeSession().peers.get(${anya}).tracks.mic`, 'остановка передачи после ошибки');
  await js(wins[0], "$('mic-btn').click(); true");
  await waitFor(wins[1], `activeSession().peers.get(${anya}).tracks.mic?.readyState === 'live' && ${hearsAnya}`, 'звук после ошибки публикации', 15000);
  await js(wins[0], 'setNoiseLevel(3)');
  await waitFor(wins[0], 'activeSession().published.mic?.mediaStreamTrack === activeSession().local.micChain?.track && !!activeSession().local.micChain', 'возврат фильтра');
  console.log('✔ Ошибка передачи выключает микрофон, повтор по кнопке возвращает звук без перезахода');

  if (process.env.E2E_SFU_ROLES === '1') {
    const micAllowed = `(() => {
      const perms = activeSession().room.localParticipant.permissions;
      return perms.canPublish && (!perms.canPublishSources.length ||
        perms.canPublishSources.includes(LivekitClient.Track.sourceToProto('microphone')));
    })()`;
    await js(wins[2], 'toggleMute(); true');
    await api('PATCH', `/rooms/${room.id}`, { defaultPerms: 29 }, owner.token);
    await waitFor(wins[1], '!' + micAllowed + ' && !activeSession().published.mic', 'медиасервер отозвал право говорить');
    await waitFor(wins[0], `!activeSession().peers.get(${people[1].user.id}).tracks.mic`, 'исчезла дорожка микрофона');
    if (!await js(wins[0], micAllowed)) throw Error('Создатель потерял доступ к микрофону');
    await api('PATCH', `/rooms/${room.id}`, { defaultPerms: 31 }, owner.token);
    await waitFor(wins[1], micAllowed + ' && activeSession().published.mic?.mediaStreamTrack.readyState === "live"', 'повторная публикация микрофона');
    await waitFor(wins[0], `activeSession().peers.get(${people[1].user.id}).speaking`, 'снова слышно участника', 15000);
    await waitFor(wins[2], 'Boolean(activeSession().published.mic)', 'вновь доступен микрофон');
    if (!await js(wins[2], 'state.muted && !activeSession().published.mic.mediaStreamTrack.enabled'))
      throw Error('Возврат права говорить включил выключенный пользователем микрофон');
    await js(wins[2], 'toggleMute(); true');
    console.log('✔ медиасервер применил запрет и возврат права говорить без перезахода и сохранил ручное отключение');
  }

  await js(wins[1], `{
    const session = activeSession();
    session.room.emit(LivekitClient.RoomEvent.Reconnecting);
    if ($('voice-state').classList.contains('ok') || !$('call-status').textContent.includes('Восстанавливаем'))
      throw Error('Во время восстановления голоса показывается подключение');
    session.room.emit(LivekitClient.RoomEvent.Reconnected);
    if (!$('voice-state').classList.contains('ok')) throw Error('Не обновился статус после восстановления');
    const lp = session.room.localParticipant;
    const publish = lp.publishTrack.bind(lp);
    lp.publishTrack = (track, options) => {
      if (options.name !== 'cam') return publish(track, options);
      lp.publishTrack = publish;
      window.failedCamera = track;
      return Promise.reject(Error('Test: video unavailable'));
    };
    toggleCamera();
  } true`);
  await waitFor(wins[1], `window.failedCamera?.readyState === 'ended' && !activeSession().local.tracks.cam &&
    !$('voice-cam').classList.contains('on') && activeSession().local.tracks.mic?.enabled`, 'освобождение камеры после отказа');
  console.log('✔ Статус переподключения и выключение камеры при отказе публикации');

  // Камера Бори видна остальным
  for (const win of wins) await js(win, `window.__sfuStage = 'camera-publish'; true`);
  await js(wins[1], 'toggleCamera(); true');
  for (const win of [wins[0], wins[2], wins[3], wins[4]])
    await waitFor(win, tilePlaying(win, `u${people[1].user.id}`), 'камера Бори', 20000);
  console.log('✔ камера одного видна всем');

  if (process.env.E2E_SFU_SKIP_SCREEN !== '1') {
    /* E2E_REAL_SCREEN_BEGIN */
    await screenshot(wins[0], 'sfu-room');
    // Аня показывает экран 1080p60 — через медиасервер уходит 60 к/с с битрейтом режима, а не 15 к/с и 2,5 Мбит/с
    // по умолчанию LiveKit для экрана (videoEncoding для экрана он не читает)
    await js(wins[0], `activeSession().startScreen({ mode: '1080p60' }).then(() => true)`);
    await js(wins[1], `activeSession().setWatching(${anya}, true); true`);
    await waitFor(wins[1], tilePlaying(wins[1], `u${anya}:screen`), 'трансляция Ани у Бори', 20000);
    // и при нехватке канала (пока оценка разгоняется) теряет чёткость, а не кадры — как в звонке вдвоём
    const enc = await js(
      wins[0],
      `(() => { const p = activeSession().published.screen.sender.getParameters(); return JSON.stringify({ deg: p.degradationPreference, enc: p.encodings.map((x) => ({ fps: x.maxFramerate, br: x.maxBitrate })) }); })()`
    );
    if (!/"fps":60,"br":9000000/.test(enc) || !enc.includes('maintain-framerate'))
      throw new Error(`Экран через медиасервер урезан: ${enc}`);
    console.log('✔ экран через медиасервер — 60 к/с и битрейт режима', enc);
    /* E2E_REAL_SCREEN_END */
  }

  const remaining = wins.slice(0, 4);
  // Синтетический микрофон Chromium даёт редкие импульсы. Для замера паузы нужен непрерывный сигнал.
  await Promise.all(remaining.map((win, i) => js(win, `(async () => {
    const ctx = window.__toneCtx = new AudioContext();
    await ctx.resume();
    const tone = ctx.createOscillator();
    tone.frequency.value = ${380 + 50 * i};
    const gain = ctx.createGain();
    gain.gain.value = 0.16;
    const dest = ctx.createMediaStreamDestination();
    tone.connect(gain).connect(dest);
    tone.start();
    await activeSession().published.mic.sender.replaceTrack(dest.stream.getAudioTracks()[0]);
    return true;
  })()`)));
  await sleep(600);
  await Promise.all(remaining.map(win => js(win, `(() => {
    const ctx = window.__toneCtx;
    const samples = new Float32Array(512);
    const meters = [...state.room.session.peers.values()]
      .filter(peer => peer.id !== ${people[4].user.id})
      .map(peer => {
        const node = ctx.createAnalyser();
        node.fftSize = samples.length;
        ctx.createMediaStreamSource(new MediaStream([peer.tracks.mic])).connect(node);
        return { node, last: 0, gap: 0 };
      });
    let last = performance.now(), polling = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      polling = Math.max(polling, now - last);
      last = now;
      for (const m of meters) {
        m.node.getFloatTimeDomainData(samples);
        if (!samples.some(v => Math.abs(v) > 0.02)) continue;
        if (m.last) m.gap = Math.max(m.gap, now - m.last);
        m.last = now;
      }
    }, 15);
    window.__allPlaying = () => meters.length === 3 && meters.every(m => performance.now() - m.last < 100);
    window.__finishProbe = async () => {
      clearInterval(timer);
      const result = { gap: Math.ceil(Math.max(...meters.map(m => m.gap))), polling: Math.ceil(polling) };
      await ctx.close();
      return result;
    };
    const provider = state.room.session.keyProvider;
    const setKey = provider.setKey.bind(provider);
    window.__sfuKeyUpdates = 0;
    provider.setKey = (...args) => { window.__sfuKeyUpdates++; return setKey(...args); };
    return true;
  })()`)));

  for (const win of remaining) await waitFor(win, 'window.__allPlaying()', 'тестовый сигнал до исключения');

  // Один клиент получает обновление позже остальных. Задержка касается только чтения ключа.
  const keyDelay = Number(process.env.E2E_SFU_KEY_DELAY_MS || 0);
  if (!Number.isInteger(keyDelay) || keyDelay < 0 || keyDelay > 5000) throw Error('Некорректная задержка');
  if (keyDelay) {
    await js(remaining[1], `(() => {
      const get = Api.get.bind(Api);
      Api.get = async (path, ...args) => {
        if (path === '/keys/room:${room.id}') await new Promise(resolve => setTimeout(resolve, ${keyDelay}));
        return get(path, ...args);
      };
      return true;
    })()`);
    console.log('SFU key read delay (ms):', keyDelay);
  }

  const reconnect = process.env.E2E_SFU_RECONNECT === '1';
  const holdChat = reconnect && process.env.E2E_SFU_HOLD_CHAT === '1';
  const failFirstRead = holdChat && process.env.E2E_SFU_FIRST_FAILURE === '1';
  if (reconnect) {
    // У исключаемого клиента чат недоступен. Его должен отключить сам медиасервер.
    await js(wins[4], 'window.__evicted = activeSession(); socket.close(); true');
    await waitFor(wins[4], 'window.__evicted.room.state === "connected" && !socket.ws', 'голос без соединения с чатом');
    await js(remaining[1], `new Promise(resolve => {
      window.__oldSocket = socket.ws;
      if (${holdChat}) {
        if (${failFirstRead}) {
          const get = Api.get.bind(Api);
          window.__keyReads = 0;
          Api.get = async (path, ...args) => {
            if (path === '/keys/room:${room.id}' && !Api.online && ++window.__keyReads === 1)
              throw Object.assign(Error('Временная недоступность сервера'), { status: 503 });
            return get(path, ...args);
          };
        }
        const reconnect = socket.connect.bind(socket);
        socket.connect = async () => { window.__resumeChat = reconnect; };
      }
      socket.ws.addEventListener('close', () => resolve(true), { once: true });
      socket.ws.close();
    })`);
    await waitFor(remaining[1], 'state.room?.reconnecting && !Api.online', 'потеря соединения с сервером чата');
  }

  // Дину выгнали из комнаты — медиасервер её отключает, остальные видят троих
  for (const win of wins) await js(win, `window.__sfuStage = 'eviction'; true`);
  await api('DELETE', `/rooms/${room.id}/members/${people[4].user.id}`, null, owner.token);
  if (reconnect) await waitFor(wins[4], 'window.__evicted.room.state === "disconnected"', 'исключение из LiveKit при недоступном чате', 6000);
  await waitFor(wins[4], '!state.room', 'Дина вне голоса');
  if (holdChat) {
    await waitFor(remaining[1], `!Api.online && window.__resumeChat &&
      JSON.stringify(state.room.session.code) !== ${JSON.stringify(initialRoomKeyCode)}
      && state.room.session.keyEpoch > 0 && window.__allPlaying()`,
      'восстановление голоса до возврата WebSocket', 4500);
    // Exclude samples buffered before the key change.
    await sleep(350);
    if (!await js(remaining[1], '!Api.online && window.__allPlaying()'))
      throw Error('Сигнал пропал до восстановления чата');
    if (failFirstRead && !await js(remaining[1], 'window.__keyReads >= 2'))
      throw Error('Не проверен повторный запрос после 503');
    await js(remaining[1], 'socket.connect = window.__resumeChat; socket.connect(); true');
    console.log('✔ голос восстановлен до возврата WebSocket');
  }
  if (reconnect) {
    await waitFor(remaining[1], 'socket.ws !== window.__oldSocket && Api.online && state.room?.joined && !state.room.reconnecting', 'возврат в разговор');
    console.log('✔ восстановлено соединение с сервером чата после исключения');
  }
  for (const win of wins.slice(0, 4))
    await waitFor(win, 'state.room.session.peers.size === 3', 'Дины нет у остальных', 20000);
  for (const win of wins.slice(0, 4))
    await waitFor(
      win,
      `(() => { const changed = state.room.session.code && JSON.stringify(state.room.session.code) !== ${JSON.stringify(initialRoomKeyCode)}; if (changed) window.__sfuNewRoomKeyAt ??= performance.now(); return changed; })()`,
      'ротация ключа комнаты после исключения',
      20000
    );
  const rotatedKeyCodes = await Promise.all(
    wins.slice(0, 4).map((w) => js(w, 'JSON.stringify(state.room.session.code)'))
  );
  if (rotatedKeyCodes.some((code) => code !== rotatedKeyCodes[0]))
    throw new Error('После исключения участника остались разные E2EE ключи');
  // Новые анализаторы исключают остаток сигнала и задержку индикатора «говорит» до смены ключа.
  const checkAudio = async (win) => js(win, `(async () => {
    const peers = [...state.room.session.peers.values()];
    if (peers.length !== 3) throw Error('Изменился состав комнаты');
    const ctx = new AudioContext();
    try {
      await ctx.resume();
      const meters = peers.map((peer) => {
        const node = ctx.createAnalyser();
        node.fftSize = 512;
        ctx.createMediaStreamSource(new MediaStream([peer.tracks.mic])).connect(node);
        return node;
      });
      const samples = new Float32Array(512);
      const heardAt = [0, 0, 0];
      const start = performance.now();
      while (performance.now() - start < 10000 && heardAt.includes(0)) {
        await new Promise(resolve => setTimeout(resolve, 30));
        meters.forEach((meter, i) => {
          meter.getFloatTimeDomainData(samples);
          if (!heardAt[i] && samples.some(v => Math.abs(v) > 0.02))
            heardAt[i] = Math.round(performance.now() - start);
        });
      }
      return heardAt;
    } finally { await ctx.close(); }
  })()`);
  const signal = (await Promise.all(wins.slice(0, 4).map(checkAudio))).flat();
  if (signal.length !== 12 || signal.includes(0)) throw Error('Нет звука после смены ключа: ' + signal);
  console.log('✔ после смены ключа сигнал получен на всех 12 дорожках за', Math.max(...signal), 'мс от начала замера');
  for (const win of wins.slice(0, 4)) await js(win, 'window.__sfuStableWindowStart = performance.now(); true');
  await sleep(2000);
  for (const win of remaining) await waitFor(win, 'window.__allPlaying()', 'все дорожки возобновились');
  const gaps = await Promise.all(remaining.map(win => js(win, 'window.__finishProbe()')));
  console.log('SFU max signal interval (ms):', Math.max(...gaps.map(m => m.gap)),
    'max polling interval (ms):', Math.max(...gaps.map(m => m.polling)));
  const switches = await Promise.all(remaining.map(win => js(win, 'window.__sfuKeyUpdates')));
  console.log('SFU key updates:', switches);
  if (switches.some(count => count !== 1)) throw Error('Ожидалась одна смена ключа у каждого участника');
  const stableKeyCodes = await Promise.all(
    wins.slice(0, 4).map((w) => js(w, 'JSON.stringify(state.room.session.code)'))
  );
  if (stableKeyCodes.some((code) => code !== rotatedKeyCodes[0]))
    throw new Error('Ключ комнаты продолжил меняться после стабилизации');
  const encryptionErrors = await Promise.all(
    wins.map((win) => js(win, 'JSON.stringify(window.__sfuEncryptionErrors || [])'))
  );
  const postRotationErrors = await Promise.all(
    wins
      .slice(0, 4)
      .map((win) =>
        js(
          win,
          'JSON.stringify((window.__sfuEncryptionErrors || []).filter((error) => error.at >= window.__sfuStableWindowStart))'
        )
      )
  );
  if (postRotationErrors.some((errors) => errors !== '[]'))
    throw new Error(`LiveKit продолжает выдавать ошибки расшифровки после стабилизации ключа: ${postRotationErrors}`);
  if (encryptionErrors.some((errors) => errors !== '[]')) console.log('SFU encryption error events:', encryptionErrors);
  console.log('✔ выгнанную отключает и медиасервер');
  for (const win of [remaining[0], remaining[2], remaining[3]]) {
    await waitFor(win, `(() => {
      const video = document.querySelector('.tile[data-key="u${people[1].user.id}"] video');
      if (!video) return false;
      const decoded = video.getVideoPlaybackQuality().totalVideoFrames;
      window.__beforeCamera ??= decoded;
      return decoded > window.__beforeCamera + 2;
    })()`, 'после смены ключа поступают новые кадры камеры', 10000);
  }
  console.log('✔ после перехода трое видят новые кадры камеры');
  await js(remaining[1], `window.__left = activeSession(); leaveRoomVoice(); true`);
  await waitFor(remaining[1], 'window.__left.room.state === "disconnected"', 'завершение подключения LiveKit');
  await sleep(350);
  if (!await js(remaining[1], '!state.room && !window.__left.peers.size && window.__left.closed'))
    throw Error('После выхода остались дорожки участников');
  console.log('✔ после выхода освободились все дорожки');
  if (process.env.E2E_SFU_EXPIRE === '1') {
    // Здесь сервер запускается с CALL_RECONNECT_GRACE_MS=2000.
    await js(remaining[3], 'window.__paused = activeSession(); socket.close(); true');
    await waitFor(remaining[3], '!socket.ws && window.__paused.room.state === "connected"', 'обрыв только чата');
    await waitFor(remaining[3], 'window.__paused.room.state === "disconnected" && !state.room',
      'завершение медиасеанса по истечении времени восстановления', 6000);
    await waitFor(remaining[0], 'state.room?.session.peers.size === 1', 'остались два участника');
    console.log('✔ после долгого обрыва чата медиасервер завершил только потерянное подключение');
  }
  if (process.env.E2E_SFU_ROLES === '1') {
    await api('PATCH', `/rooms/${room.id}`, { defaultPerms: 8 }, owner.token);
    for (const win of [remaining[2], remaining[3]]) await waitFor(win, '!state.room', 'отозван доступ к разговору');
    await waitFor(remaining[0], 'state.room?.session.peers.size === 0', 'в комнате остался только создатель');
    console.log('✔ отзыв права входа завершил разговор для участников и сохранил связь создателя');
  }
});
