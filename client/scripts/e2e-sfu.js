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
  if (codes.some((c) => c === 'null' || c !== codes[0])) throw new Error(`Коды шифрования разные: ${codes}`);
  const initialRoomKeyCode = codes[0];
  for (const win of wins)
    await waitFor(
      win,
      `[...state.room.session.peers.values()].filter((p) => p.tracks.mic).length === 4`,
      'микрофоны всех четверых',
      20000
    );
  const heard = `(() => { window.heard ??= new Set(); for (const p of state.room.session.peers.values()) if (p.speaking) heard.add(p.id); return heard.size; })()`;
  for (const win of wins) await waitFor(win, `${heard} >= 3`, 'слышно остальных (расшифровка работает)', 30000);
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

  // Дину выгнали из комнаты — медиасервер её отключает, остальные видят троих
  for (const win of wins) await js(win, `window.__sfuStage = 'eviction'; true`);
  await api('DELETE', `/rooms/${room.id}/members/${people[4].user.id}`, null, owner.token);
  await waitFor(wins[4], '!state.room', 'Дина вне голоса');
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
    throw new Error(`После исключения участника остались разные E2EE ключи: ${rotatedKeyCodes}`);
  for (const win of wins.slice(0, 4)) await js(win, 'window.heard = new Set(); true');
  for (const win of wins.slice(0, 4))
    await waitFor(win, `${heard} >= 2`, 'оставшиеся участники слышат друг друга после отключения', 15000);
  console.log('✔ оставшиеся участники продолжают слышать друг друга после отключения');
  for (const win of wins.slice(0, 4)) await js(win, 'window.__sfuStableWindowStart = performance.now(); true');
  await sleep(2000);
  const stableKeyCodes = await Promise.all(
    wins.slice(0, 4).map((w) => js(w, 'JSON.stringify(state.room.session.code)'))
  );
  if (stableKeyCodes.some((code) => code !== rotatedKeyCodes[0]))
    throw new Error(`Ключ комнаты продолжил меняться после стабилизации: ${stableKeyCodes}`);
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
});
