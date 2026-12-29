'use strict';

// The token lives only in this closure. Remove it before showing any controls.
(() => {
  let token = location.hash.slice(1);
  try { history.replaceState(null, '', '/'); } catch { token = ''; }
  const app = document.getElementById('app');
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) || window !== window.top ||
      !window.isSecureContext || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    app.textContent = 'Ссылка недействительна. Запусти показ заново в Созвоне.';
    return;
  }
  function add(tag, text, parent = app) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  }
  add('small', 'СОЗВОН  /  ВИДЕО ДЛЯ КАНАЛА');
  add('h1', 'Показ вкладки со звуком');
  const managed = document.body?.hasAttribute('data-managed');
  if (managed) {
    add('p', 'Сайт открывается в соседней вкладке. Если требуется вход или проверка, заверши их там. Затем вернись сюда и выбери вкладку с видео.');
  }
  add('p', 'Выбери вкладку с разрешённым видео и включи передачу звука этой вкладки. Если браузер предлагает только звук всего компьютера, отмени выбор.');
  const warning = add('p', 'Участники увидят вкладку целиком, включая уведомления. Останови показ перед переходом на другую страницу или входом в аккаунт.');
  warning.className = 'warning';
  const preview = add('video');
  preview.setAttribute('aria-label', 'Предпросмотр без звука');
  preview.muted = preview.playsInline = preview.disablePictureInPicture = true;
  preview.hidden = true;
  const status = add('p');
  status.setAttribute('role', 'status');
  const controls = add('div');
  const choose = add('button', 'Выбрать вкладку', controls);
  const confirm = add('button', 'Показать в канале', controls);
  const cancel = add('button', 'Отменить', controls);
  add('footer', 'Пауза и перемотка — в исходной вкладке. Громкость — в Созвоне. Не закрывай эту страницу во время показа.');
  const lifetime = new AbortController();
  const deadline = Date.now() + 120000;
  let phase, source, video, audio, pc, watch, timer, confirmedHandle, sent = false;
  function selectedHandle() {
    if (!managed) return;
    try {
      // Capture handles are controlled by the selected tab. Send only a UUID
      // from the chosen track to the authenticated loopback endpoint.
      const handle = video.getCaptureHandle?.()?.handle;
      if (typeof handle === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(handle)) return handle;
    } catch { /* Older browsers or unavailable handles allow plain sharing. */ }
  }
  function show(next, text) {
    phase = next;
    status.textContent = text;
    choose.hidden = phase !== 'ready';
    confirm.hidden = phase !== 'preview';
    cancel.hidden = phase === 'stopped';
    cancel.textContent = source ? 'Остановить' : 'Отменить';
  }
  async function post(path, body) {
    if (!token || Date.now() >= deadline) throw Error();
    return fetch(path, {
      method: 'POST', mode: 'same-origin', credentials: 'omit', cache: 'no-store',
      // The loopback server requires the real Origin for local POSTs.
      referrerPolicy: 'same-origin', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: lifetime.signal
    });
  }
  function stop(text = 'Показ остановлен. Можно закрыть эту страницу.') {
    if (phase === 'stopped') return;
    phase = 'stopped';
    clearTimeout(timer);
    clearInterval(watch);
    lifetime.abort();
    pc?.close();
    for (const track of new Set([video, audio, ...(source?.getTracks() || [])])) track?.stop();
    source = video = audio = pc = null;
    preview.pause();
    preview.srcObject = null;
    preview.hidden = true;
    show('stopped', text);
    // Aborting /lifetime is the stop signal. Never retry on a released port.
    token = '';
  }
  function validate() {
    if (phase === 'stopped') return false;
    if (confirmedHandle && selectedHandle() !== confirmedHandle) {
      stop('Вкладка с видео изменилась. Запусти показ заново в Созвоне.');
      return false;
    }
    try {
      const tracks = source.getTracks();
      const {displaySurface: surface, suppressLocalAudioPlayback} = audio.getSettings();
      if (suppressLocalAudioPlayback !== true) {
        stop('Браузер не подтвердил отключение второго звука. Для показа со звуком попробуй актуальную версию Edge или Chrome.');
        return false;
      }
      if (tracks.length === 2 && tracks.includes(video) && tracks.includes(audio) &&
          video.readyState === 'live' && audio.readyState === 'live' &&
          video.getSettings().displaySurface === 'browser' && (!surface || surface === 'browser')) return true;
    } catch { /* Missing or revoked capture properties. */ }
    stop('Показ остановлен. Нужна одна вкладка с её звуком. Запусти показ заново в Созвоне.');
    return false;
  }
  function listen(target, event, handler) {
    target.addEventListener(event, handler, { signal: lifetime.signal });
  }
  function connected() {
    if (phase === 'stopped') return;
    if (['failed', 'closed', 'disconnected'].includes(pc.connectionState) ||
        ['failed', 'closed', 'disconnected'].includes(pc.iceConnectionState)) {
      stop('Связь с Созвоном прервалась. Показ остановлен.');
    } else if (sent && pc.connectionState === 'connected') {
      clearTimeout(timer);
      show('sharing', 'Вкладка передаётся в Созвон. Предпросмотр без звука.');
    }
  }
  async function share() {
    show('connecting', 'Подключаю вкладку к Созвону…');
    try {
      const captureHandle = selectedHandle();
      const offer = await post('/offer', { captureHandle });
      if (offer.status !== 200) throw Error();
      const { sdp, confirmed } = await offer.json();
      if (confirmed === true) confirmedHandle = captureHandle;
      if (!validate()) return;
      const sections = typeof sdp === 'string' && sdp.split(/^m=/m).slice(1);
      if (!sections || sections.length !== 2 ||
          !['video', 'audio'].every(kind => sections.some(m => m.startsWith(kind + ' ') && /^a=recvonly\r?$/m.test(m)))) throw Error();
      pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
      listen(pc, 'connectionstatechange', connected);
      listen(pc, 'iceconnectionstatechange', connected);
      await pc.setRemoteDescription({ type: 'offer', sdp });
      if (!validate()) return;
      const slots = pc.getTransceivers();
      if (slots.length !== 2) throw Error();
      for (const track of [video, audio]) {
        const slot = slots.find(t => t.receiver.track.kind === track.kind);
        slot.direction = 'sendonly';
        await slot.sender.replaceTrack(track);
        if (!validate()) return;
      }
      await pc.setLocalDescription(await pc.createAnswer());
      if (!validate()) return;
      // No trickle endpoint. Send a single complete answer to this local instance.
      if (pc.iceGatheringState !== 'complete') await new Promise(resolve => {
        listen(pc, 'icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') resolve(); });
        lifetime.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      if (!validate()) return;
      const pending = post('/answer', { sdp: pc.localDescription.sdp });
      token = '';
      const answer = await pending;
      if (answer.status !== 200) throw Error();
      await answer.json();
      if (!validate()) return;
      sent = true;
      connected();
    } catch { stop('Созвон не принял вкладку. Запусти показ заново в приложении.'); }
  }
  listen(choose, 'click', async event => {
    if (!event.isTrusted || phase !== 'ready') return;
    show('choosing', 'Выбери вкладку со звуком в окне браузера.');
    try {
      const picked = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser' }, audio: { suppressLocalAudioPlayback: true },
        systemAudio: 'exclude', windowAudio: 'exclude', monitorTypeSurfaces: 'exclude',
        selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude'
      });
      if (phase === 'stopped') { picked.getTracks().forEach(t => t.stop()); return; }
      source = picked;
      [video] = source.getVideoTracks();
      [audio] = source.getAudioTracks();
      if (!validate()) return;
      for (const track of [video, audio]) listen(track, 'ended', () => stop());
      if (managed) listen(video, 'capturehandlechange', validate);
      for (const event of ['inactive', 'addtrack', 'removetrack']) listen(source, event, () => stop());
      watch = setInterval(validate, 500);
      show('loading', 'Открываю беззвучный предпросмотр…');
      preview.srcObject = source;
      preview.hidden = false;
      await preview.play();
      if (!validate()) return;
      if (preview.readyState < 2 || !preview.videoWidth) throw Error();
      show('preview', 'Проверь кадр. Пока его видишь только ты.');
    } catch { stop('Выбор отменён или предпросмотр недоступен. Запусти показ заново в Созвоне.'); }
  });
  listen(confirm, 'click', event => {
    if (event.isTrusted && phase === 'preview' && validate()) {
      if (preview.srcObject !== source || preview.readyState < 2) return stop('Предпросмотр недоступен.');
      share();
    }
  });
  listen(cancel, 'click', () => stop());
  listen(window, 'pagehide', () => stop());
  async function connect() {
    show('waiting', 'Проверяю связь с Созвоном…');
    timer = setTimeout(() => stop('Время подключения истекло. Запусти показ заново в Созвоне.'), 120000);
    try {
      // Bind to this room before enabling the picker. Closing the room can
      // then cancel a pending grant, the local preview or a live broadcast.
      const link = await post('/lifetime', {});
      if (phase === 'stopped') return;
      if (link.status !== 200 || !link.body) throw Error();
      const revoked = () => stop('Связь с Созвоном завершена. Показ остановлен.');
      link.text().then(revoked, revoked);
      if (!navigator.mediaDevices?.getDisplayMedia || !window.RTCPeerConnection) {
        stop('Этот браузер не поддерживает показ вкладки со звуком.');
        return;
      }
      show('ready', 'После выбора откроется предпросмотр. Для показа в канале понадобится подтверждение.');
    } catch { stop('Связь с Созвоном недоступна. Запусти показ заново в приложении.'); }
  }
  connect();
})();
