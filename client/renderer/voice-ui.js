// Панель разговора — общая для звонка и голосовой комнаты: плитки участников (камера, экран или аватар),
// кнопки микрофона, камеры и экрана, качество связи и окно выбора экрана для демонстрации

const activeSession = () => state.call?.session || state.room?.session || null;
const speaking = new Map(); // 'me' или id собеседника -> говорит ли сейчас
let focusedTile = null; // плитка, развёрнутая на всю панель (по клику)
let voiceTimer = null;

// Без права говорить в комнате микрофон выключен, что бы ни стояло на кнопке
// Рация включена — микрофон слышно, только пока держат клавишу
const pttMode = () => Boolean(state.settings.ptt && state.settings.pttBinding && window.desktop?.ptt);
const audioFlags = () => ({ muted: state.muted || state.deafened || !!activeSession()?.local?.micUnavailable || forcedMute() || (pttMode() && !state.pttDown), deafened: state.deafened });

function newSession(sendSignal) {
  return new MediaSession(sessionOptions(sendSignal));
}

// Что сессия разговора сообщает интерфейсу — одинаково для «каждый с каждым» и для медиасервера
function sessionOptions(sendSignal) {
  return {
    settings: state.settings,
    sendSignal,
    onChange() {
      renderVoice();
      sendRoomState();
    },
    onSpeaking: (who, on) => setSpeaking(who, on && (who === 'me' || voiceAllowed(who).speak)),
    onPeerState,
    onFilterChange: renderNoiseButton,
    onScreenAudioEnded() {
      toast('Звук трансляции отключился. Чтобы вернуть звук, запустите показ заново.', 6000);
    },
    onMicAvailability(error) {
      setSpeaking('me', false);
      applyAudioState();
      if (error) toast(mediaErrorText(error) + ' Можно слушать. Для повтора нажмите на микрофон.', 6500);
    },
    // Раз в 2 секунды: качество связи и статистика трансляций на плитках
    onStats() {
      renderVoiceStatus();
      renderStage();
    },
    volumeOf: (id) => store.get(`volume:${id}`, 100) / 100,
    // Звук трансляции — своя громкость у каждого человека
    screenVolumeOf: (id) => store.get(`volume:screen:${id}`, 100) / 100,
    selfId: state.me.id,
    allowed: voiceAllowed,
  };
}

function mediaErrorText(err, what = 'микрофон') {
  if (err.name === 'NotAllowedError') {
    const where = window.desktop?.platform === 'darwin' ? 'в настройках конфиденциальности macOS'
      : window.desktop?.platform === 'win32' ? 'в настройках конфиденциальности Windows' : 'в разрешениях сайта';
    return `Нет доступа к устройству «${what}». Проверьте доступ ${where}.`;
  }
  if (err.name === 'NotSupportedError') return `Устройство «${what}» недоступно в этом браузере.`;
  if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError')
    return `Устройство «${what}» недоступно. Подключите его или выберите другое в настройках.`;
  if (err.name === 'NotReadableError') return `Устройство (${what}) занято другой программой.`;
  return err.message || 'Не удалось включить устройство';
}

const qualityBars = (q) => {
  const el = document.createElement('span');
  el.className = `q-bars q${qualityLevel(q)}`;
  el.innerHTML = '<i></i><i></i><i></i>';
  el.title = qualityText(q);
  return el;
};

function setQualityBars(el, q) {
  el.className = `q-bars q${qualityLevel(q)}`;
  if (!el.firstChild) el.innerHTML = '<i></i><i></i><i></i>';
  el.title = qualityText(q);
}

// ---------- Плитки ----------

function voiceTiles() {
  const session = activeSession();
  if (!session) return [];
  const local = session.local;
  const tiles = [
    {
      key: 'me',
      user: state.me,
      isMe: true,
      video: local.tracks.cam,
      muted: local.muted,
      deafened: session.deafened,
      speaking: speaking.get('me'),
    },
  ];
  if (local.tracks.screen) tiles.push({ key: 'me:screen', id: state.me.id, user: state.me, isMe: true, screen: true, video: local.tracks.screen, stats: session.screenStats });

  for (const p of session.peers.values()) {
    const user = userById(p.id) || { id: p.id, displayName: '…', avatarColor: '#555' };
    const allowed = voiceAllowed(p.id);
    tiles.push({
      key: `u${p.id}`,
      id: p.id,
      user,
      video: p.media.video && allowed.video ? p.tracks.cam : null,
      muted: p.media.muted || !allowed.speak,
      deafened: p.media.deafened,
      speaking: p.speaking,
      quality: p.quality,
      connecting: p.state !== 'connected',
    });
    // Чужую трансляцию смотрят по желанию: пока не смотрим — карточка с кнопкой «Смотреть»
    if (p.media.screen && allowed.video) {
      const watching = session.watching.has(p.id);
      tiles.push({ key: `u${p.id}:screen`, id: p.id, user, screen: true, watching, video: watching ? p.tracks.screen || null : null, stats: watching ? p.screenStats : null, quality: p.quality });
    }
  }

  // Звонок ещё не принят — показываем собеседника заранее
  if (state.call && !session.peers.size) {
    tiles.push({ key: `u${state.call.peerId}`, id: state.call.peerId, user: state.call.peer, connecting: true });
  }
  return tiles;
}

/** Ползунок громкости: значение хранится в store под своим ключом */
function volumeSlider(title, key, onSet, icon = ICONS.volume) {
  const label = document.createElement('label');
  label.className = 'tile-volume';
  label.title = title;
  label.innerHTML = icon;
  const range = document.createElement('input');
  range.setAttribute('aria-label', title);
  range.type = 'range';
  range.min = 0;
  range.max = 100;
  range.value = store.get(key, 100);
  range.oninput = () => {
    store.set(key, Number(range.value));
    onSet(range.value / 100);
  };
  range.onclick = (e) => e.stopPropagation();
  label.append(range);
  return label;
}

/** Громкость: у плитки экрана — звук трансляции, у плитки человека — его голос. Это разные ползунки */
function tileVolumes(t) {
  const box = document.createElement('div');
  box.className = 'tile-volumes';
  box.dataset.screen = String(Boolean(t.screen));
  if (t.screen) {
    box.append(volumeSlider('Громкость трансляции', `volume:screen:${t.id}`, (v) => activeSession()?.setScreenVolume(t.id, v), ICONS.screen));
  } else {
    box.append(volumeSlider('Громкость голоса', `volume:${t.id}`, (v) => activeSession()?.setVolume(t.id, v)));
  }
  return box;
}

function createTile(t) {
  const el = document.createElement('div');
  el.className = 'tile';
  el.dataset.key = t.key;
  el.innerHTML = `
    <video autoplay playsinline muted></video>
    <div class="tile-avatar"></div>
    <div class="tile-label"><span class="tile-name ellipsis"></span><span class="tile-icons"></span></div>
    <div class="tile-stats"></div>
    <div class="tile-tools"></div>`;
  const tools = el.querySelector('.tile-tools');

  // Громкость: голос и звук трансляции — раздельно, у каждого человека своя и запоминается
  if (!t.isMe) tools.append(tileVolumes(t));

  // Чужая трансляция: «Смотреть» посередине и «Перестать смотреть» среди кнопок плитки
  if (t.screen && !t.isMe) {
    const watch = document.createElement('button');
    watch.type = 'button';
    watch.className = 'tile-watch';
    watch.title = 'Смотреть трансляцию';
    watch.innerHTML = `${ICONS.eye}<span>Смотреть</span>`;
    watch.onclick = (e) => {
      e.stopPropagation();
      activeSession()?.setWatching(t.id, true);
    };
    el.append(watch);
    const unwatch = document.createElement('button');
    unwatch.className = 'tile-btn tile-unwatch';
    unwatch.title = 'Перестать смотреть';
    unwatch.innerHTML = ICONS.eyeOff;
    unwatch.onclick = (e) => {
      e.stopPropagation();
      if (fullView === t.key) closeFullView();
      if (floatView === t.key) closeFloating();
      activeSession()?.setWatching(t.id, false);
    };
    tools.append(unwatch);

    // Увести показ в плавающее окно поверх переписки
    const pip = document.createElement('button');
    pip.className = 'tile-btn tile-pip';
    pip.title = 'Плавающее окно';
    pip.innerHTML = '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><rect x="11" y="11" width="8" height="6" rx="1"/></svg>';
    pip.onclick = (e) => {
      e.stopPropagation();
      openFloating(t.key);
    };
    tools.append(pip);
  }

  if (t.screen && t.isMe) {
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.className = 'tile-btn tile-stop';
    stop.title = 'Остановить показ';
    stop.setAttribute('aria-label', stop.title);
    stop.innerHTML = ICONS.screenStop;
    stop.onclick = (event) => {
      event.stopPropagation();
      activeSession()?.stopScreen();
    };
    tools.append(stop);
  }
  const full = document.createElement('button');
  full.className = 'tile-btn tile-full';
  full.title = 'Во весь экран (двойной щелчок)';
  full.innerHTML = ICONS.expand;
  full.onclick = (e) => {
    e.stopPropagation();
    openFullView(t.key);
  };
  tools.append(full);

  el.onclick = () => {
    // По чужой трансляции щелчок сразу включает показ — кнопка не единственный вход
    if (el.classList.contains('not-watching')) {
      activeSession()?.setWatching(t.id, true);
      return;
    }
    if (!el.classList.contains('has-video') || el.closest('#stage.single-media:not(.has-focus)')) return;
    focusedTile = focusedTile === t.key ? null : t.key;
    renderStage();
  };
  el.ondblclick = () => openFullView(t.key);
  return el;
}

function tileName(t) {
  const name = channelNickOf(t.id) || t.user.displayName || t.user.username || '';
  return t.isMe ? (t.screen ? 'Ваш экран' : 'Вы') : t.screen ? `Экран: ${name}` : name;
}

function updateTile(el, t, focused) {
  const video = el.querySelector('video');
  // Начал или закончил показывать экран — добавляем или убираем ползунок звука трансляции
  if (!t.isMe) {
    const tools = el.querySelector('.tile-tools');
    const box = tools.querySelector('.tile-volumes');
    if (box && box.dataset.screen !== String(Boolean(t.screen))) {
      const fresh = tileVolumes(t);
      if (box) box.replaceWith(fresh);
      else tools.prepend(fresh);
    }
  }
  el.classList.toggle('focused', focused);
  el.classList.toggle('screen', Boolean(t.screen));
  el.classList.toggle('speaking', Boolean(t.speaking) && !t.screen);
  el.classList.toggle('connecting', Boolean(t.connecting));
  el.classList.toggle('has-video', Boolean(t.video));
  el.classList.toggle('not-watching', Boolean(t.screen && !t.isMe && !t.watching));
  video.classList.toggle('mirror', Boolean(t.isMe && !t.screen));

  if (t.video) {
    if (video.srcObject?.getVideoTracks()[0] !== t.video) video.srcObject = new MediaStream([t.video]);
    // Видео ставится на паузу, если панель убирали со страницы
    if (video.paused) video.play().catch(() => {});
  } else if (video.srcObject) {
    video.srcObject = null;
  }

  const avatar = el.querySelector('.tile-avatar');
  avatar.replaceChildren(makeAvatar(t.user, undefined, 'big'));

  el.querySelector('.tile-name').textContent = tileName(t);

  const icons = el.querySelector('.tile-icons');
  icons.replaceChildren();
  if (t.screen) icons.insertAdjacentHTML('beforeend', '<b class="live">В ЭФИРЕ</b>');
  icons.insertAdjacentHTML('beforeend', voiceStateIcons({ userId: t.user.id, muted: t.muted, deafened: t.deafened }));
  if (!t.isMe && !t.screen && !t.connecting) icons.append(qualityBars(t.quality));
  el.title = t.connecting ? 'Соединение…' : t.quality ? qualityText(t.quality) : '';
  el.querySelector('.tile-stats').textContent = t.screen ? videoStatsText(t.stats) : '';
}

function renderStage() {
  const stage = $('stage');
  const strip = $('tile-strip');
  const tiles = voiceTiles().sort((a, b) => Number(Boolean(b.screen)) - Number(Boolean(a.screen)));
  const media = tiles.filter((t) => t.screen || t.video);
  if (!media.some((t) => t.key === focusedTile && t.video)) focusedTile = null;
  const focus = focusedTile;
  const panel = $('call-panel');
  panel.classList.toggle('audio-only', !media.length);
  panel.classList.toggle('stream-offer', media.length > 0 && media.every((t) => !t.video && !t.watching));
  stage.classList.toggle('watching-screen', media.some((t) => t.watching));
  stage.classList.toggle('single-media', media.length === 1 || Boolean(focus));
  stage.classList.toggle('has-focus', Boolean(focus));
  stage.classList.toggle('has-video', tiles.some((t) => t.video));

  // При фокусе остальные видеопотоки доступны в ленте под основным.
  const stageTiles = focus ? tiles.filter((t) => t.key === focus) : tiles;
  const stripTiles = focus ? tiles.filter((t) => t.key !== focus) : [];

  // Плитки двигаем, только если порядок поменялся: перенос элемента сбивает щелчок и выводит его из полноэкранного режима
  const existing = new Map([...panel.querySelectorAll('.tile')].map((el) => [el.dataset.key, el]));
  const place = (container, list) => {
    list.forEach((t, i) => {
      let el = existing.get(t.key);
      if (!el) el = createTile(t);
      existing.delete(t.key);
      updateTile(el, t, t.key === focus);
      if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
    });
  };
  place(stage, stageTiles);
  place(strip, stripTiles);
  for (const el of existing.values()) el.remove();
  updateFullView();
  updateFloating();
}

// ---------- Просмотр развёрнуто и в плавающем окне ----------
// Развернуть можно внутри приложения (на всё его окно) и во весь монитор — это две разные
// вещи, переключаются кнопкой. Отдельно трансляцию можно увести в плавающее окно поверх чатов

let fullView = null; // ключ плитки, которую смотрим развёрнуто
let fullViewBarTimer = null;

function openFullView(key) {
  if (!voiceTiles().some((t) => t.key === key && t.video)) return;
  closeFloating();
  fullView = key;
  $('fullview').classList.remove('hidden');
  updateFullView();
  showFullViewBar();
  updateFullViewScreenButton();
}

function closeFullView() {
  if (!fullView) return;
  fullView = null;
  clearTimeout(fullViewBarTimer);
  $('fullview').classList.add('hidden');
  $('fullview-video').srcObject = null;
  if (document.fullscreenElement === $('fullview')) document.exitFullscreen().catch(() => {});
}

function updateFullView() {
  if (!fullView) return;
  const t = voiceTiles().find((x) => x.key === fullView);
  if (!t?.video) return closeFullView(); // показ закончился или человек вышел
  const video = $('fullview-video');
  if (video.srcObject?.getVideoTracks()[0] !== t.video) video.srcObject = new MediaStream([t.video]);
  if (video.paused) video.play().catch(() => {});
  video.classList.toggle('mirror', Boolean(t.isMe && !t.screen));
  $('fullview-name').textContent = tileName(t);
  const size = video.videoWidth ? `${video.videoWidth}×${video.videoHeight}` : '';
  $('fullview-info').textContent = [size, t.quality && qualityText(t.quality)].filter(Boolean).join(' · ');
}

// Кнопка говорит, что произойдёт: развернуть на весь монитор или вернуть в окно приложения
function updateFullViewScreenButton() {
  const btn = $('fullview-screen');
  const expanded = document.fullscreenElement === $('fullview');
  btn.title = btn.ariaLabel = expanded ? 'Вернуть в окно' : 'Во весь экран';
  btn.setAttribute('aria-pressed', String(expanded));
  if (fullView) showFullViewBar();
}

// ---------- Плавающее окно ----------

let floatView = null; // ключ плитки в плавающем окне
// true — картинка ушла в отдельное окно Windows; иначе показываем её внутри приложения
let pipActive = false;
const FLOAT_SIZES = ['small', 'medium', 'large'];

const floatBox = () => $('stream-float');

function applyFloatSize(size) {
  const box = floatBox();
  box.classList.remove(...FLOAT_SIZES.map((s) => `size-${s}`));
  box.classList.add(`size-${FLOAT_SIZES.includes(size) ? size : 'small'}`);
}

function placeFloating() {
  applyFloatSize(store.get('float:size', 'small'));
  const pos = store.get('float:pos', null);
  const box = floatBox();
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    box.classList.remove('at-corner');
    box.style.left = `${Math.max(4, Math.min(pos.x, innerWidth - 120))}px`;
    const safeTop = document.documentElement.classList.contains('is-win') ? 44 : 4;
    box.style.top = `${Math.max(safeTop, Math.min(pos.y, innerHeight - 80))}px`;
  } else {
    box.classList.add('at-corner');
    box.style.left = '';
    box.style.top = '';
  }
}

/** В приложении плавающее окно — отдельное окно Windows, в браузере — картинка внутри страницы */
const nativePip = () => Boolean(window.desktop?.pip);

let pipVideo = null;
let pipTimer = null;
let pipCanvas = null;

/** Скрытое видео, из которого снимаем кадры для отдельного окна */
function pipSource() {
  if (!pipVideo) {
    pipVideo = document.createElement('video');
    pipVideo.autoplay = true;
    pipVideo.muted = true;
    pipVideo.playsInline = true;
    // Не display:none — иначе браузер перестаёт рисовать кадры, и снимать нечего
    pipVideo.style.cssText = 'position:fixed;left:-4px;top:-4px;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.append(pipVideo);
  }
  return pipVideo;
}

function startPipFrames() {
  stopPipFrames();
  pipCanvas ??= document.createElement('canvas');
  pipTimer = setInterval(() => {
    const t = floatView && voiceTiles().find((x) => x.key === floatView);
    if (!t?.video) return;
    const v = pipSource();
    if (v.srcObject?.getVideoTracks()[0] !== t.video) {
      v.srcObject = new MediaStream([t.video]);
      v.play().catch(() => {});
    }
    if (!v.videoWidth) return;
    // 960 px по ширине и 20 кадров в секунду — картинка читаемая, а канал не забит
    const w = Math.min(960, v.videoWidth);
    const h = Math.round((v.videoHeight * w) / v.videoWidth);
    if (pipCanvas.width !== w || pipCanvas.height !== h) {
      pipCanvas.width = w;
      pipCanvas.height = h;
    }
    pipCanvas.getContext('2d').drawImage(v, 0, 0, w, h);
    window.desktop.pip.frame(pipCanvas.toDataURL('image/jpeg', 0.7));
  }, 50);
}

function stopPipFrames() {
  clearInterval(pipTimer);
  pipTimer = null;
  if (pipVideo) pipVideo.srcObject = null;
}

async function openFloating(key) {
  const t = voiceTiles().find((x) => x.key === key && x.video);
  if (!t) return;
  floatView = key;
  pipActive = false;
  if (nativePip()) {
    // Размер и место отдельного окна запоминаем
    try {
      // Если главный процесс не ответил за секунду, не ждём: показываем окно внутри приложения
      const res = await Promise.race([
        window.desktop.pip.open({ title: `Экран: ${tileName(t)}`, bounds: store.get('pip:bounds', null) }).catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), 1200)),
      ]);
      // Успех — только явное подтверждение главного процесса
      if (floatView !== key) {
        if (!floatView && res?.ok) window.desktop.pip.close();
        return;
      }
      if (res?.ok === true) {
        pipActive = true;
        startPipFrames();
        return;
      }
    } catch {
      // Отдельное окно не открылось (нет прав, сбой системы) — показываем внутри приложения
    }
    if (floatView !== key) return;
    window.desktop.pip.close();
  }
  floatBox().classList.remove('hidden');
  placeFloating();
  updateFloating();
}

function closeFloating() {
  if (!floatView) return;
  floatView = null;
  const wasPip = pipActive;
  pipActive = false;
  stopPipFrames();
  if (wasPip && nativePip()) window.desktop.pip.close();
  floatBox().classList.add('hidden');
  $('stream-float-video').srcObject = null;
}

// Окно закрыли крестиком или Alt+F4 — прекращаем снимать кадры и запоминаем его размер
window.desktop?.pip?.onClosed?.((bounds) => {
  if (bounds && Number.isFinite(bounds.width)) store.set('pip:bounds', bounds);
  if (!floatView || !pipActive) return;
  pipActive = false;
  floatView = null;
  stopPipFrames();
});

function updateFloating() {
  if (!floatView) return;
  const t = voiceTiles().find((x) => x.key === floatView);
  if (!t?.video) return closeFloating();
  // В отдельном окне картинку собирает startPipFrames, страница для этого не нужна
  if (pipActive) return;
  const video = $('stream-float-video');
  if (video.srcObject?.getVideoTracks()[0] !== t.video) video.srcObject = new MediaStream([t.video]);
  if (video.paused) video.play().catch(() => {});
  video.classList.toggle('mirror', Boolean(t.isMe && !t.screen));
  $('stream-float-name').textContent = tileName(t);
}

// Панель с названием и кнопкой выхода видна при движении мыши и прячется через 2,5 секунды
function showFullViewBar() {
  $('fullview').classList.add('show-bar');
  clearTimeout(fullViewBarTimer);
  fullViewBarTimer = setTimeout(() => $('fullview').classList.remove('show-bar'), 2500);
}

$('fullview').onpointermove = showFullViewBar;
$('fullview').onpointerdown = showFullViewBar;
$('fullview-video').ondblclick = closeFullView;
$('fullview-exit').onclick = closeFullView;
$('fullview-screen').onclick = async () => {
  const btn = $('fullview-screen');
  if (!fullView || btn.disabled) return;
  btn.disabled = true;
  try {
    if (document.fullscreenElement === $('fullview')) await document.exitFullscreen();
    else await $('fullview').requestFullscreen();
  } catch {
    toast('Не удалось переключить полноэкранный режим.');
  } finally {
    btn.disabled = false;
    updateFullViewScreenButton();
  }
};
$('fullview-float').onclick = async () => {
  const key = fullView;
  if (!key) return;
  if (document.fullscreenElement === $('fullview')) {
    try { await document.exitFullscreen(); }
    catch { return toast('Сначала выйди из полноэкранного режима.'); }
    if (fullView !== key) return;
  }
  closeFullView();
  await openFloating(key);
};
// Выход из полноэкранного режима ОС не закрывает просмотр — остаёмся развёрнутыми в окне
document.addEventListener('fullscreenchange', updateFullViewScreenButton);

// Перетаскивание плавающего окна за заголовок
let floatDrag = null;
$('stream-float-bar').addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  const r = floatBox().getBoundingClientRect();
  floatDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
  floatBox().classList.remove('at-corner');
  e.preventDefault();
});
addEventListener('pointermove', (e) => {
  if (!floatDrag) return;
  const box = floatBox();
  const x = Math.max(4, Math.min(e.clientX - floatDrag.dx, innerWidth - box.offsetWidth - 4));
  const safeTop = document.documentElement.classList.contains('is-win') ? 44 : 4;
  const y = Math.max(safeTop, Math.min(e.clientY - floatDrag.dy, innerHeight - box.offsetHeight - 4));
  box.style.left = `${x}px`;
  box.style.top = `${y}px`;
  store.set('float:pos', { x, y });
});
addEventListener('pointerup', () => {
  floatDrag = null;
});
$('stream-float-close').onclick = closeFloating;
$('stream-float-size').onclick = () => {
  const cur = store.get('float:size', 'small');
  const next = FLOAT_SIZES[(FLOAT_SIZES.indexOf(cur) + 1) % FLOAT_SIZES.length];
  store.set('float:size', next);
  applyFloatSize(next);
};
$('stream-float-restore').onclick = () => {
  const key = floatView;
  closeFloating();
  if (key) openFullView(key);
};

function setSpeaking(who, isSpeaking) {
  speaking.set(who, isSpeaking);
  const key = who === 'me' ? 'me' : `u${who}`;
  $('call-panel').querySelector(`.tile[data-key="${key}"]`)?.classList.toggle('speaking', isSpeaking);
  const id = who === 'me' ? state.me?.id : who;
  for (const el of document.querySelectorAll(`[data-voice-user="${id}"]`)) el.classList.toggle('speaking', isSpeaking);
}

// ---------- Панель целиком ----------

function voiceTitle() {
  if (state.call) {
    const ids = state.call.session.peers.size ? [...state.call.session.peers.keys()] : [state.call.peerId];
    return `Звонок: ${ids.map((id) => userById(id)?.displayName || '…').join(', ')}`;
  }
  if (state.room) return state.rooms.get(state.room.roomId)?.name || 'Голосовая комната';
  return '';
}

function renderVoice() {
  window.ChannelOwl?.refresh();
  syncPreviews();
  const session = activeSession();
  const panel = $('call-panel');
  if (screenPickerSession && session !== screenPickerSession) closeScreenPicker();

  // Панель видна в чате с собеседником или в открытой комнате, где идёт разговор
  const host = state.call && state.call.peerId === state.selectedId ? $('chat') : state.room && state.room.roomId === state.selectedRoomId ? $('room-view') : null;
  if (host) {
    const before = host.querySelector('.messages');
    if (panel.parentElement !== host || panel.nextElementSibling !== before) host.insertBefore(panel, before);
  }
  panel.classList.toggle('hidden', !host);
  // В личном чате приглашение рядом с кнопками звонка, при переходе из чата — над профилем.
  const add = $('call-add');
  const inChat = host === $('chat');
  const actions = inChat ? panel.querySelector('.call-controls') : $('voice-details');
  if (add.parentElement !== actions) {
    add.classList.toggle('icon-btn', !inChat);
    add.classList.toggle('round-btn', inChat);
    actions.insertBefore(add, inChat ? $('hangup-btn') : null);
  }
  if (host) renderStage();
  if (!session) {
    closeFullView();
    $('stage').replaceChildren();
    $('tile-strip').replaceChildren();
    speaking.clear();
    focusedTile = null;
  }

  const cam = Boolean(session?.local.tracks.cam);
  const screen = Boolean(session?.local.tracks.screen);
  for (const id of ['call-cam', 'voice-cam']) {
    $(id).innerHTML = cam ? ICONS.cam : ICONS.camOff;
    $(id).classList.toggle('on', cam);
    $(id).title = cam ? 'Выключить камеру' : 'Включить камеру';
  }
  for (const id of ['call-screen', 'voice-screen']) {
    $(id).innerHTML = screen ? ICONS.screenStop : ICONS.screen;
    $(id).classList.toggle('on', screen);
    $(id).title = screen ? 'Сменить окно или качество, остановить показ' : 'Показать экран';
  }
  $('hangup-btn').title = state.room ? 'Выйти из голосового канала' : 'Завершить звонок';
  renderNoiseButton();

  // Панель «В голосе» над профилем — видна из любого места приложения
  $('voice-details').classList.toggle('hidden', !session);
  $('voice-details').classList.toggle('direct-call', Boolean(state.call));
  $('voice-panel').classList.toggle('hidden', !session);
  document.body.classList.toggle('has-voice', Boolean(session));
  $('voice-where').textContent = voiceTitle();

  if (session && !voiceTimer) voiceTimer = setInterval(renderVoiceStatus, 1000);
  if (!session) {
    clearInterval(voiceTimer);
    voiceTimer = null;
  }
  renderVoiceStatus();
}

function renderVoiceStatus() {
  const session = activeSession();
  if (!session) return;
  const q = session.worstQuality();
  let text = '';
  let connected = false;
  if (state.call) {
    const call = state.call;
    connected = call.phase === 'connected';
    text = {
      calling: 'Вызов…',
      connecting: 'Соединение…',
      reconnecting: 'Связь прервалась, переподключаемся…',
      connected: call.connectedAt ? formatDuration(Date.now() - call.connectedAt) : '',
    }[call.phase];
  } else if (state.room) {
    const room = state.room;
    connected = room.joined && !session.reconnecting;
    const count = session.peers.size + 1;
    // Время разговора — по серверным часам и от первого вошедшего: иначе в панели и в списке
    // комнат получаются разные цифры
    const since = roomById(room.roomId)?.voiceSince;
    const elapsed = Number.isFinite(since) ? serverNow() - since : Date.now() - room.connectedAt;
    text = session.reconnecting ? 'Восстанавливаем голос…' : room.joined
      ? `${formatDuration(elapsed)} · ${count} ${plural(count, 'участник', 'участника', 'участников')}`
      : 'Подключение…';
  }
  $('call-status').textContent = text ?? '';
  const withPeers = connected && session.peers.size > 0;
  $('call-quality').classList.toggle('hidden', !withPeers);
  if (withPeers) {
    setQualityBars($('call-quality'), q);
    $('call-quality-text').textContent = qualityText(q);
  }
  $('call-quality-text').classList.toggle('hidden', !withPeers);
  renderCallCode(session.code);
  // Позвать ещё кого-то можно в личный звонок, когда уже соединились
  $('call-add').classList.toggle('hidden', !(state.call && connected));

  // Значки качества на плитках собеседников
  for (const p of session.peers.values()) {
    const tile = $('call-panel').querySelector(`.tile[data-key="u${p.id}"]`);
    const bars = tile?.querySelector('.q-bars');
    if (bars && p.quality) {
      setQualityBars(bars, p.quality);
      tile.title = qualityText(p.quality);
    }
  }

  updateFullView();
  const recovering = session.reconnecting || state.call?.phase === 'reconnecting';
  $('voice-state').textContent = recovering ? 'Повторный вход…' : connected ? 'В голосе' : 'Подключение…';
  $('voice-state').classList.toggle('ok', connected);
  setQualityBars($('voice-quality'), connected ? q : null);
}

function onPeerState(id, st) {
  const call = state.call;
  if (!call || id !== call.peerId) return;
  if (st === 'connected') {
    call.phase = 'connected';
    call.connectedAt ??= Date.now();
    clearTimeout(call.failTimer);
    call.failTimer = null;
  } else if (st === 'disconnected' || st === 'failed') {
    // Ни разу не соединились — дальше ждать бессмысленно; иначе даём время на переподключение
    if (st === 'failed' && !call.connectedAt)
      return hangup('Не удалось соединиться. Скорее всего, мешает сеть — попробуйте ещё раз.');
    call.phase = 'reconnecting';
    call.failTimer ??= setTimeout(() => {
      if (state.call !== call) return;
      // Связи с сервером нет — звонок не рвём сами: сервер держит наше место, ждём переподключения
      if (!Api.online) return;
      if (call.phase !== 'connected') hangup('Связь потеряна');
    }, 20_000);
  }
  renderVoice();
  renderChatHeader();
  renderContacts();
}

// ---------- Камера и экран ----------

const noVideoRight = () => !voiceAllowed(state.me.id).video && (toast('В этой комнате вам нельзя включать камеру и показывать экран'), true);

async function toggleCamera() {
  const session = activeSession();
  if (!session) return;
  if (!session.local.tracks.cam && noVideoRight()) return;
  try {
    await session.toggleCamera();
  } catch (err) {
    toast(mediaErrorText(err, 'камера'));
  }
}

function toggleScreen() {
  const session = activeSession();
  if (!session) return;
  if (noVideoRight()) return;
  // В браузере нет нашего окна выбора источника: система уже показала свой выбор,
  // а остановить показ из интерфейса иначе нечем. Повторное нажатие — стоп.
  if (!window.desktop?.screen && session.local.tracks.screen) {
    session.stopScreen();
    return;
  }
  openScreenPicker({ change: Boolean(session.local.tracks.screen) });
}

let pickedSource = null;
let screenPickerSession = null;
let screenPickerHandoff = null;
let oneOffScreenChoice = false;
let screenListRequest = 0;
let screenStartRequest = null;

let sharingSource = null; // что показываем сейчас — в окне смены уже выбрано

/** change — показ уже идёт: можно сменить окно и качество или остановить */
async function openScreenPicker({ change = false, initialTab, onStarted, fromPlayer = false } = {}) {
  // В браузере экран выбирают в системном окне браузера
  if (!window.desktop?.screen) {
    try {
      await activeSession()?.startScreen({ audio: true });
    } catch (err) {
      if (err.name !== 'NotAllowedError') toast(mediaErrorText(err, 'экран'));
    }
    return;
  }

  screenPickerSession = activeSession();
  screenPickerHandoff = onStarted;
  // Both the player card and its verification dialog need fresh consent
  // for system audio. Keep normal screen-sharing preferences untouched.
  oneOffScreenChoice = fromPlayer || !!onStarted;
  pickedSource = change ? sharingSource : null;
  $('screen-title').textContent = change ? 'Сменить трансляцию' : 'Что показать?';
  $('screen-start').textContent = change ? 'Сменить' : 'Начать показ';
  $('screen-stop').classList.toggle('hidden', !change);
  $('screen-start').disabled = true;
  $('screen-error').textContent = '';
  $('screen-audio').checked = !oneOffScreenChoice && store.get('screenAudio', false);
  const savedMode = screenMode(store.get('screenMode', DEFAULT_SCREEN_MODE));
  for (const r of document.querySelectorAll('input[name="screen-mode"]')) r.checked = r.value === savedMode;
  $('screen-text').checked = store.get('screenText', true);
  $('screen-picker').classList.remove('hidden');
  // Окно выбора — обычный top-layer dialog, как у камеры.
  const picker = $('screen-picker');
  // <dialog> выводит окно в top layer: его не перекрывают ни панель звонка,
  // ни стеклянные слои с backdrop-filter.
  if (typeof picker.showModal === 'function' && !picker.open) {
    try { picker.showModal(); } catch { /* уже открыт */ }
  }
  await loadScreenSources(initialTab || store.get('screenTab', 'screen'));
}

// Две вкладки: «Весь экран» (мониторы) и «Окно приложения» (игра, браузер, любая программа)
let screenSourceList = [];
let screenTab = 'screen';

async function loadScreenSources(tab = screenTab) {
  const request = ++screenListRequest;
  // The player asks for a new window, even while sharing another app.
  // A refresh may also reuse a window ID for a different source.
  if (oneOffScreenChoice) pickedSource = null;
  screenTab = tab;
  screenSourceList = [];
  $('screen-start').disabled = true;
  $('screen-error').textContent = '';
  $('screen-sources').innerHTML = '<p class="muted">Загрузка…</p>';
  try {
    const sources = await Promise.race([
      window.desktop.screen.sources(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Список экранов не ответил за 7 секунд')), 7000)),
    ]);
    if (request !== screenListRequest) return;
    screenSourceList = sources;
  } catch (err) {
    if (request !== screenListRequest) return;
    screenSourceList = [];
    $('screen-sources').replaceChildren();
    $('screen-error').textContent = 'Не удалось получить список экранов: ' + cleanError(err);
    return;
  }
  showScreenTab(screenTab);
}

function showScreenTab(tab) {
  screenTab = tab;
  if (!oneOffScreenChoice) store.set('screenTab', tab);
  const screens = screenSourceList.filter((s) => s.screen);
  const windows = screenSourceList.filter((s) => !s.screen);
  $('screen-count-screen').textContent = screens.length ? `(${screens.length})` : '';
  $('screen-count-window').textContent = windows.length ? `(${windows.length})` : '';
  for (const t of document.querySelectorAll('#screen-tabs .tab')) t.classList.toggle('active', t.dataset.tab === tab);

  const list = tab === 'screen' ? screens : windows;
  if (!list.some(s => s.id === pickedSource)) pickedSource = null;
  const box = $('screen-sources');
  box.replaceChildren();
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = tab === 'screen' ? 'Экраны не найдены.' : 'Открытых окон нет. Запустите игру или программу и нажмите «Обновить список».';
    box.append(p);
  }
  const grid = document.createElement('div');
  grid.className = 'source-grid';
  for (const s of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'source';
    b.classList.toggle('selected', s.id === pickedSource);
    const preview = document.createElement('div');
    preview.className = 'source-preview';
    if (s.thumbnail) {
      const img = document.createElement('img');
      img.src = s.thumbnail;
      img.alt = '';
      preview.append(img);
    } else {
      // Свёрнутое окно: картинки нет, показываем значок приложения
      preview.classList.add('empty');
      preview.textContent = 'Окно свёрнуто — разверните его, иначе друзья увидят чёрный экран';
    }
    const caption = document.createElement('span');
    caption.className = 'source-name';
    if (s.icon) {
      const icon = document.createElement('img');
      icon.src = s.icon;
      icon.alt = '';
      icon.className = 'source-icon';
      caption.append(icon);
    }
    const name = document.createElement('span');
    name.className = 'ellipsis';
    name.textContent = s.name;
    caption.append(name);
    b.title = s.name;
    b.append(preview, caption);
    b.onclick = () => {
      if (screenStartRequest) return;
      pickedSource = s.id;
      for (const el of box.querySelectorAll('.source')) el.classList.toggle('selected', el === b);
      $('screen-start').disabled = false;
    };
    b.ondblclick = () => $('screen-start').click();
    grid.append(b);
  }
  box.append(grid);
  $('screen-start').disabled = Boolean(screenStartRequest) || !pickedSource;
  // Один экран — сразу выбран
  if (!oneOffScreenChoice && tab === 'screen' && screens.length === 1 && !pickedSource) box.querySelector('.source')?.click();
}

for (const t of document.querySelectorAll('#screen-tabs .tab')) t.onclick = () => showScreenTab(t.dataset.tab);
$('screen-refresh').onclick = () => loadScreenSources();

function closeScreenPicker() {
  screenListRequest++;
  screenSourceList = [];
  pickedSource = null;
  screenPickerSession = null;
  screenPickerHandoff = null;
  oneOffScreenChoice = false;
  screenStartRequest?.abort();
  screenStartRequest = null;
  $('screen-tabs').inert = false;
  const picker = $('screen-picker');
  if (picker.open) picker.close();
  picker.classList.add('hidden');
  $('screen-sources').replaceChildren();
}

async function startScreenShare() {
  const session = activeSession();
  if (screenStartRequest) return;
  if (!session || session !== screenPickerSession || !pickedSource || noVideoRight()) return closeScreenPicker();
  const source = pickedSource;
  const request = new AbortController();
  screenStartRequest = request;
  $('screen-tabs').inert = true;
  const audio = $('screen-audio').checked;
  const mode = document.querySelector('input[name="screen-mode"]:checked')?.value || DEFAULT_SCREEN_MODE;
  const text = $('screen-text').checked;
  if (!oneOffScreenChoice) {
    store.set('screenAudio', audio);
    store.set('screenMode', mode);
    store.set('screenText', text);
  }
  $('screen-start').disabled = true;
  $('screen-error').textContent = '';
  try {
    const selected = await window.desktop.screen.choose(source, audio);
    if (request.signal.aborted) return;
    if (session !== activeSession() || noVideoRight()) return closeScreenPicker();
    if (!selected) {
      $('screen-error').textContent = 'Источник больше недоступен. Обновите список и выберите окно или экран.';
      return;
    }
    const previous = session.local.tracks.screen;
    await session.startScreen({ mode, text, audio, signal: request.signal });
    if (request.signal.aborted) return;
    // Cancelling acquisition can resolve startScreen without installing a
    // new track. Only a live replacement can take over from the player.
    const screen = session.local.tracks.screen;
    if (oneOffScreenChoice && (screen === previous || screen?.readyState !== 'live')) {
      $('screen-error').textContent = 'Показ не начался. Выберите окно и повторите попытку.';
      $('screen-start').disabled = false;
      return;
    }
    sharingSource = source;
    const started = screenPickerHandoff;
    closeScreenPicker();
    started?.();
  } catch (err) {
    if (request.signal.aborted) return;
    $('screen-error').textContent = mediaErrorText(err, 'экран');
    $('screen-start').disabled = false;
  } finally {
    if (screenStartRequest === request) {
      $('screen-tabs').inert = false;
      screenStartRequest = null;
    }
  }
}

// ---------- Шумоподавление ----------

// Мягкий режим оставляет только RNNoise. Средний и сильный дополнительно приглушают паузы.
const NOISE_LEVELS = [
  { value: 0, name: 'Выключено' },
  { value: 1, name: 'Мягкое' },
  { value: 2, name: 'Среднее' },
  { value: 3, name: 'Сильное' },
];
let lastNoiseLevel = 3; // что включить, если человек выключил и снова нажал

function noiseFallbackHint(fallback) {
  return fallback === 'browser'
    ? 'Используется встроенное шумоподавление браузера.'
    : 'Шумоподавление недоступно. Микрофон работает без фильтра.';
}

function renderNoiseButton() {
  const level = noiseLevelOf();
  const local = activeSession()?.local;
  const fallback = local?.micFallback;
  const on = level > 0 && !local?.micUnavailable && fallback !== 'off';
  const name = NOISE_LEVELS.find((l) => l.value === level)?.name ?? '';
  for (const id of ['call-ns', 'voice-ns']) {
    const btn = $(id);
    if (!btn) continue;
    btn.innerHTML = on ? ICONS.noise : ICONS.noiseOff;
    btn.classList.toggle('on', on);
    if (local?.micUnavailable) btn.title = 'Микрофон недоступен. Уровень применится после подключения.';
    else if (level && fallback) btn.title = noiseFallbackHint(fallback);
    else btn.title = on
      ? `Шумоподавление: ${name.toLowerCase()} — нажмите, чтобы выбрать уровень`
      : 'Шумоподавление выключено — нажмите, чтобы выбрать уровень';
  }
}

// The last live source wins if opening a replacement fails. Ignore replies from
// old calls and older slider positions, including a handover to the SFU.
async function applyLiveMic(session, previous) {
  const requested = state.settings;
  const local = session.local;
  const current = () => activeSession()?.local === local && state.settings === requested;
  try {
    await session.switchMic(requested);
  } catch (error) {
    if (!current()) return false;
    state.settings = {
      ...requested,
      micId: local.micDevice ?? previous.micId,
      noiseLevel: local.micLevel ?? previous.noiseLevel,
    };
    activeSession().settings = state.settings;
    store.set('audio', state.settings);
    renderNoiseButton();
    $('set-ns-level').value = String(noiseLevelOf());
    if (soundOpen()) void startMicMeter();
    toast(mediaErrorText(error));
    return false;
  }
  return current();
}

/** Уровень шумоподавления применяется сразу, без переподключения к разговору */
async function setNoiseLevel(level) {
  const value = Math.min(3, Math.max(0, Number(level) || 0));
  const previous = state.settings;
  if (value > 0) lastNoiseLevel = value;
  state.settings = { ...state.settings, noiseLevel: value };
  store.set('audio', state.settings);
  renderNoiseButton();
  if ($('set-ns-level')) $('set-ns-level').value = String(value);
  if ($('set-ns-value')) {
    $('set-ns-value').textContent = NOISE_LEVELS.find((l) => l.value === value)?.name ?? '';
  }
  if (soundOpen()) {
    if (value && micTest?.input.setLevel) micTest.input.setLevel(value);
    else void startMicMeter();
  }
  const session = activeSession();
  if (session?.local.micUnavailable) {
    session.settings = state.settings;
    return toast('Настройка применится после подключения микрофона.');
  }
  if (session) {
    if (!await applyLiveMic(session, previous)) return;
    renderNoiseButton();
    if (value && session.local?.micFallback) return toast(noiseFallbackHint(session.local.micFallback));
  }
  const name = NOISE_LEVELS.find((l) => l.value === value)?.name ?? '';
  toast(value ? `Шумоподавление: ${name.toLowerCase()}` : 'Шумоподавление выключено');
}

/** Меню уровня: одна и та же шкала в звонке, голосовом канале и по правой кнопке */
function openNoiseMenu(x, y) {
  showMenu(x, y, [{
    range: true,
    label: 'Шумоподавление',
    value: noiseLevelOf(),
    min: 0,
    max: 3,
    step: 1,
    valueLabel: (v) => NOISE_LEVELS.find((l) => l.value === v)?.name || '',
    oninput: (v) => setNoiseLevel(v),
  }]);
}

/** ПКМ по трансляции — меню именно трансляции, а не общий шумодав */
function showTileMenu(key, x, y) {
  const t = voiceTiles().find((item) => item.key === key);
  if (!t) return;
  const items = [];
  if (t.screen && !t.isMe) {
    const watching = activeSession()?.watching.has(t.id);
    items.push({
      label: watching ? 'Перестать смотреть' : 'Смотреть трансляцию',
      onclick: () => activeSession()?.setWatching(t.id, !watching),
    });
  }
  if (t.video) {
    items.push({ label: 'Во весь экран', onclick: () => openFullView(t.key) });
    items.push({ label: 'Плавающее окно', onclick: () => openFloating(t.key) });
  }
  if (t.screen) {
    items.push({
      range: true,
      label: 'Громкость трансляции',
      value: Number(store.get(`volume:screen:${t.id}`, 100)),
      min: 0,
      max: 100,
      step: 5,
      valueLabel: (v) => `${v}%`,
      oninput: (v) => activeSession()?.setScreenVolume(t.id, v / 100),
    });
  }
  if (items.length) showMenu(x, y, items);
}

function toggleNoise() {
  setNoiseLevel(noiseLevelOf() > 0 ? 0 : lastNoiseLevel);
}


for (const id of ['call-ns', 'voice-ns']) {
  const btn = $(id);
  if (!btn) continue;
  // Левая кнопка сразу открывает выбор уровня шумоподавления
  btn.onclick = (e) => openNoiseMenu(e.clientX, e.clientY);
  btn.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    openNoiseMenu(e.clientX, e.clientY);
  };
}
$('call-panel').oncontextmenu = (e) => {
  if (e.target.closest('input, textarea, select, a')) return;
  const tile = e.target.closest('.tile');
  if (tile?.dataset.key) {
    e.preventDefault();
    e.stopPropagation();
    showTileMenu(tile.dataset.key, e.clientX, e.clientY);
    return;
  }
  e.preventDefault();
  openNoiseMenu(e.clientX, e.clientY);
};
$('call-cam').onclick = toggleCamera;
$('voice-cam').onclick = toggleCamera;
$('call-screen').onclick = toggleScreen;
$('voice-screen').onclick = toggleScreen;
$('screen-picker').addEventListener('cancel', closeScreenPicker);
$('screen-cancel').onclick = closeScreenPicker;
$('screen-start').onclick = startScreenShare;
$('screen-stop').onclick = () => {
  activeSession()?.stopScreen();
  closeScreenPicker();
};
$('hangup-btn').onclick = () => (state.call ? hangup() : leaveRoomVoice());
$('voice-leave').onclick = () => (state.call ? hangup() : leaveRoomVoice());
$('voice-where').onclick = (e) => {
  e.preventDefault();
  if (state.call) selectContact(state.call.peerId);
  else if (state.room) selectRoom(state.room.roomId);
};

// ---------- Код шифрования ----------

/** Замок, четыре смайлика и цифры: одинаковы у всех участников, если разговор не перехватили */
function renderCallCode(code) {
  const chip = $('call-code');
  chip.classList.toggle('hidden', !code);
  if (!code) { chip.replaceChildren(); return; }
  if (chip.querySelector('.code-digits')?.textContent === code.digits && chip.querySelector('.code-emoji')?.textContent === code.emoji.join(' ')) return;
  chip.setAttribute('aria-label','Сверить код звонка');
  chip.innerHTML = '<svg viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const emoji = document.createElement('span');
  emoji.className = 'code-emoji';
  emoji.textContent = code.emoji.join(' ');
  const digits = document.createElement('span');
  digits.className = 'code-digits';
  digits.textContent = code.digits;
  chip.append(emoji, digits);
  chip.title = 'Сверить код звонка с собеседниками';
}

$('call-code').onclick = () => {
  const code = activeSession()?.code;
  if (code) toast(`Код шифрования: ${code.emoji.join(' ')} ${code.digits}. Сравните с собеседниками. Если код отличается, завершите звонок.`, 7000);
};
