// Интерфейс: вход, список друзей, чат и звонки. Каналы — в hubs.js, комнаты — в rooms.js, панель разговора — в voice-ui.js

const $ = (id) => document.getElementById(id);
const isWeb = location.protocol.startsWith('http');

const DEFAULT_SERVER = 'https://135-106-226-12.sslip.io';
// Тот же сервер по старому адресу без HTTPS: вход переносим на новый адрес, токен остаётся действительным
const SAME_SERVER_OLD = 'http://135.106.226.12:3000';
// Прежние серверы (локальный и домашний): сохранённый вход сбрасываем
const LEGACY_SERVERS = ['http://localhost:3000', 'http://95.173.207.169:3000', 'http://92.241.13.52:3000'];

const COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#30a46c', '#12a594', '#0090ff', '#6e56cf', '#d6409f'];
// Баннеры — мягкие светящиеся оттенки, а не те же кислотные цвета аватаров
const BANNER_COLORS = ['#6d8ee8', '#8f7bf0', '#c47ac8', '#d9899a', '#e0a775', '#73b39d', '#6aa9c9', '#b48ad9'];

const ICONS = {
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/></svg>',
  micOff: '<svg viewBox="0 0 24 24"><path d="M2 2l20 20M9 9v1a3 3 0 0 0 5.1 2.1M15 9.3V5a3 3 0 0 0-5.9-.7M19 10a7 7 0 0 1-1.1 3.8M5 10a7 7 0 0 0 11.2 5.6M12 17v5"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1v-6h3zM3 19a2 2 0 0 0 2 2h1v-6H3z"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24"><path d="M3 17v-5c0-2 .7-3.9 1.8-5.4M8 3.9A9 9 0 0 1 21 12v5M3 14h2.5A1.5 1.5 0 0 1 7 15.5v4A1.5 1.5 0 0 1 5.5 21 2.5 2.5 0 0 1 3 18.5V14ZM21 14h-2.2M17 18.5v1A1.5 1.5 0 0 0 18.5 21h.5M2.5 2.5l19 19"/></svg>',
  cam: '<svg viewBox="0 0 24 24"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>',
  camOff: '<svg viewBox="0 0 24 24"><path d="M2 2l20 20M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.7 0H14a2 2 0 0 1 2 2v3.3l1 1L23 7v10"/></svg>',
  screen: '<svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4M12 13V7M9 10l3-3 3 3"/></svg>',
  screenStop: '<svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4M9.5 7.5l5 5M14.5 7.5l-5 5"/></svg>',
  hash: '<svg viewBox="0 0 24 24"><path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/></svg>',
  speaker: '<svg viewBox="0 0 24 24"><path d="M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>',
  volume: '<svg viewBox="0 0 24 24"><path d="M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7"/></svg>',
  volumeOff: '<svg viewBox="0 0 24 24"><path d="M11 5 6 9H2v6h4l5 4zM22 9l-6 6M16 9l6 6"/></svg>',
  noise: '<svg viewBox="0 0 24 24"><path d="M2 12h2M6 8v8M10 5v14M14 8v8M18 10v4M22 12h0"/></svg>',
  noiseOff: '<svg viewBox="0 0 24 24"><path d="M2 12h2M6 8v8M10 5v14M14 8v8M18 10v4M3 3l18 18"/></svg>',
  expand: '<svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24"><path d="M9.9 4.2A10 10 0 0 1 12 4c6.5 0 10 7 10 7a17 17 0 0 1-2.2 3.2M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6M3 3l18 18M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
};

// Токен и закрытый ключ на диске — только зашифрованными (vault.js)
// Секретным считается и ключ шифрования нового вида: e2ee:<сервер>:identity:<id>
const isSecret = (key) => key === 'session' || key.startsWith('drafts:') || key.startsWith('sovon:') || (key.startsWith('e2ee:') && key.includes(':identity:'));

const secretVault = () => isWeb ? window.SozvonBrowser?.vault : window.desktop?.vault;

let sessionWrite = 0;
let savedBrowserSession;
function recordBrowserSession(storage, key) {
  if (isWeb && key === 'session' && storage === localStorage) savedBrowserSession = storage.getItem(key);
}
const store = {
  get(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      // Secrets are read only through the async API. Never let a
      // synchronous call expose legacy plaintext or mistake ciphertext for data.
      if (isSecret(key)) return fallback;
      return value ?? fallback;
    } catch {
      return fallback;
    }
  },
  async getSecret(key, fallback, resume = false) {
    const storage = isWeb && key === 'session' && sessionStorage.getItem(key) !== null ? sessionStorage : localStorage;
    const raw = storage.getItem(key);
    if (raw === null) return fallback;
    let value;
    try { value = JSON.parse(raw); } catch { return fallback; }
    if (!isSecret(key) || value == null) return value ?? fallback;
    const vault = secretVault();
    if (!vault) throw new Error('Защищённое хранилище недоступно. Перезапустите приложение и войдите снова.');
    if (value?.vault) {
      const opened = await vault.open(value.vault, key);
      if (!opened?.ok) throw new Error('Не удалось открыть защищённые данные. Исходная запись сохранена.');
      if (resume && storage.getItem(key) !== raw) throw new Error('Вход изменился в другой вкладке. Повторите вход.');
      if (opened.sealed && storage.getItem(key) === raw) storage.setItem(key, JSON.stringify({ vault: opened.sealed }));
      if (resume) recordBrowserSession(storage, key);
      return JSON.parse(opened.value) ?? fallback;
    }
    const sealed = await vault.seal(JSON.stringify(value), key);
    if (!sealed) throw new Error('Защищённое хранилище временно недоступно. Исходная запись сохранена.');
    if (resume && storage.getItem(key) !== raw) throw new Error('Вход изменился в другой вкладке. Повторите вход.');
    if (storage.getItem(key) === raw) storage.setItem(key, JSON.stringify({ vault: sealed }));
    if (resume) recordBrowserSession(storage, key);
    return value;
  },
  set(key, value) {
    try {
      if (!isSecret(key)) {
        localStorage.setItem(key, JSON.stringify(value));
        return;
      }
      // Secret writes are async; fail closed rather than persisting plaintext.
      void store.setSecret(key, value).catch((error) => console.error('Не удалось сохранить защищённые данные:', error));
    } catch {}
  },
  async setSecret(key, value) {
    const revision = key === 'session' ? ++sessionWrite : 0;
    const webSession = isWeb && key === 'session';
    if (webSession && value === null && sessionStorage.getItem(key) !== null) {
      sessionStorage.removeItem(key);
      return;
    }
    if (webSession && value === null && savedBrowserSession !== undefined && savedBrowserSession !== localStorage.getItem(key)) return;
    if (value === null || !isSecret(key)) {
      localStorage.setItem(key, JSON.stringify(value));
      return;
    }
    const vault = secretVault();
    if (!vault) throw new Error('Защищённое хранилище недоступно. Перезапустите приложение и войдите снова.');
    const storage = webSession && value.remember === false ? sessionStorage : localStorage;
    const before = revision ? storage.getItem(key) : null;
    const sealed = await vault.seal(JSON.stringify(value), key);
    if (revision && (revision !== sessionWrite || storage.getItem(key) !== before)) {
      throw new Error('Сеанс изменился. Повторите вход.');
    }
    if (!sealed) throw new Error('Защищённое хранилище временно недоступно.');
    storage.setItem(key, JSON.stringify({ vault: sealed }));
    recordBrowserSession(storage, key);
    if (webSession && storage === localStorage) sessionStorage.removeItem(key);
  },
};

/** Старые настройки звука: галочка noiseSuppression превращается в уровень 3 (или 0, если была выключена) */
function migratedAudioSettings() {
  const saved = store.get('audio', {}) || {};
  if ('noiseLevel' in saved) return saved;
  const { noiseSuppression, ...rest } = saved;
  return { ...rest, noiseLevel: noiseSuppression === false ? 0 : 3 };
}

/** Текущий уровень шумоподавления: 0…3 */
function noiseLevelOf() {
  return Math.min(3, Math.max(0, Number(state.settings?.noiseLevel ?? 0)));
}
const state = {
  me: null,
  contacts: new Map(),
  selectedId: null,
  history: new Map(), // id друга -> сообщения
  historyEnd: new Set(), // переписки, у которых старых сообщений больше нет
  readMarks: new Map(), // непрочитанные переписки -> последнее прочитанное сообщение
  newLine: null, // { conv, lastRead } — где в открытом чате линия «Новые сообщения»
  unread: new Map(),
  call: null, // звонок один на один: { session: MediaSession, peerId, peer, callId, phase, connectedAt }
  incoming: null, // { callId, from }
  hubs: new Map(), // id канала -> { id, name, ownerId, iconColor, iconUrl, members, invited, bans }
  hubsLoaded: false, // пока каналы не пришли, раскладку столбца не трогаем
  hubInvites: [], // приглашения в каналы: [{ hub, from, createdAt }]
  view: 'home', // что открыто слева: 'home' — друзья и личные сообщения, иначе id канала
  rooms: new Map(), // id комнаты -> { id, name, kind, hubId, ownerId, members, voice }
  selectedRoomId: null,
  roomHistory: new Map(),
  roomUnread: new Map(),
  room: null, // голосовой канал комнаты: { session, roomId, joined, connectedAt }
  muted: store.get('muted', false),
  deafened: store.get('deafened', false),
  // noiseLevel: 0 — выкл, 1 — мягкое, 2 — среднее, 3 — сильное. Старая галочка noiseSuppression
  // сохраняет выбор тех, кто уже выключил обработку.
  settings: { micId: '', speakerId: '', camId: '', noiseLevel: 3, ...migratedAudioSettings() },  registerMode: false,
  providers: [], // способы входа, включённые на сервере: [{ id, name }]
  inviteRequired: true, // требует ли сервер код приглашения при регистрации
  pendingSignup: null, // { ticket } — аккаунт сервиса подтверждён, ждём код приглашения
};

const PROVIDER_STYLE = {
  yandex: { icon: 'studio/brands/yandex-id.svg' },
  email: { label: '@', bg: '#3e9cff', fg: '#ffffff' },
  phone: { label: '✆', bg: '#2aabee', fg: '#ffffff' },
};

let socket = null;
const tone = new Tone();

// ---------- Мелкие помощники ----------

function makeAvatar(user, online, className = '') {
  const el = document.createElement('div');
  el.className = `avatar ${className}`;
  if (user?.id) el.dataset.profile = String(user.id);
  fillAvatar(el, user, online);
  return el;
}

const AVATAR_URL_RE = /^\/api\/avatars\/[a-f0-9]{32}\.webp$/;

function fillAvatar(el, user, online) {
  // Именно backgroundColor: сокращённое background в инлайн-стиле сбросило бы background-size: cover у фото
  el.style.backgroundColor = user.avatarColor;
  const hasImage = AVATAR_URL_RE.test(user.avatarUrl || '');
  el.classList.toggle('has-image', hasImage);
  el.style.backgroundImage = hasImage ? `url("${Api.base}${user.avatarUrl}")` : '';
  el.textContent = hasImage ? '' : (user.displayName || user.username || '?').trim().charAt(0).toUpperCase();
  if (online !== undefined) {
    const status = window.SozvonPresence.forAvatar(online);
    const dot = document.createElement('span');
    dot.className = `status s-${status}${status === 'online' ? ' online' : ''}`;
    dot.title = STATUS[status]?.label || '';
    el.append(dot);
  }
}

let toastTimer;
function toast(text, ms = 4000) {
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function showScreen(name) {
  $('auth').classList.toggle('hidden', name !== 'auth');
  $('main').classList.toggle('hidden', name !== 'main');
  window.UpdateBar?.place();
  $('recovery').classList.toggle('hidden', name !== 'recovery');
  // 'boot' — пока проверяем связь, не показываем ни вход, ни приложение
  // На экране входа окно фиксированное, после входа — свободное
  // Keep the saved dimensions during boot. Only a real login/recovery screen needs a compact window.
  if (name !== 'boot') window.desktop?.window?.authMode?.(name !== 'main',Api.base,state.me?.id);
  document.documentElement.classList.toggle('auth-screen', name === 'auth' || name === 'boot' || name === 'recovery');
  renderNetOverlay();
}

const formatTime = (ts) => new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const formatDay = (ts) => new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

function formatDuration(ms) {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
}

// 1 участник, 2 участника, 5 участников
function plural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

// Человек по id: я, друг, участник одной из комнат или собеседник в звонке
function userById(id) {
  if (state.me?.id === id) return state.me;
  if (state.contacts.has(id)) return state.contacts.get(id);
  for (const group of [...state.rooms.values(), ...state.hubs.values()]) {
    const m = group.members.find((u) => u.id === id);
    if (m) return m;
  }
  if (state.call?.peerId === id) return state.call.peer;
  if (state.call?.people.has(id)) return state.call.people.get(id);
  // Заявки и заблокированные — чтобы и у них открывалась карточка профиля
  return [...state.requests.incoming, ...state.requests.outgoing, ...state.blocked].find((u) => u.id === id) || null;
}

// Человек по логину (для упоминаний @логин): я, друзья, участники комнат и каналов
function userByUsername(username) {
  const n = username.toLowerCase();
  if (state.me?.username.toLowerCase() === n) return state.me;
  for (const c of state.contacts.values()) if (c.username.toLowerCase() === n) return c;
  for (const group of [...state.rooms.values(), ...state.hubs.values()]) {
    const m = group.members.find((u) => u.username?.toLowerCase() === n);
    if (m) return m;
  }
  return null;
}

/** Заглушил ли я этого человека у себя (громкость 0 — «Заглушить для себя») */
const mutedForMe = (userId) => store.get(`volume:${userId}`, 100) === 0;

/** Значки голоса: выключен микрофон и выключен звук — оба, если оба; «заглушён для вас» — свой */
function voiceStateIcons({ userId, muted, deafened }) {
  const icon = (name, title, svg) => svg.replace('<svg', `<svg data-icon="${name}"`).replace('>', `><title>${title}</title>`);
  return (
    (muted ? icon('mic-off', 'Микрофон выключен', ICONS.micOff) : '') +
    (deafened ? icon('sound-off', 'Звук выключен', ICONS.soundOff) : '') +
    (userId !== state.me.id && mutedForMe(userId) ? icon('muted-for-me', 'Заглушён для вас', ICONS.volumeOff) : '')
  );
}

/** Упомянули ли меня в сообщении (чужом) */
const mentionsMe = (m) => m.fromId !== state.me.id && findMentions(messageView(m).text).includes(state.me.username.toLowerCase());

// Статус «в сети» и профиль обновляем везде, где этот человек виден
function updateUser(id, patch) {
  const c = state.contacts.get(id);
  if (c) Object.assign(c, patch);
  for (const group of [...state.rooms.values(), ...state.hubs.values()]) {
    const m = group.members.find((u) => u.id === id);
    if (m) Object.assign(m, patch);
  }
  if (state.call?.peerId === id) Object.assign(state.call.peer, patch);
  renderContacts();
  renderRooms();
  renderMembers();
  if (id === state.selectedId) {
    renderChatHeader();
    renderMessages();
  }
  if (state.selectedRoomId) {
    renderRoomView();
    renderRoomMessages();
  }
  renderVoice();
}

// ---------- Вход и регистрация ----------

// Режимы экрана: 'login' — вход по почте или логину, 'register' — регистрация по почте,
// 'reset' — новый пароль по коду из письма. true / false — то же, что 'register' / 'login'
function setAuthMode(mode) {
  if (typeof mode === 'boolean') mode = mode ? 'register' : 'login';
  if (state.authMode === 'reset' && mode !== 'reset') resetPhoneReset();
  if (state.authMode === 'register' && mode !== 'register') cancelPhoneSignup();
  state.authMode = mode;
  state.registerMode = mode === 'register';
  state.pendingSignup = null;
  authCodeForm.clear();
  $('auth-totp').value = '';
  $('auth-totp').placeholder = mode === 'reset' ? '6 цифр' : '6 цифр или резервный код';
  $('totp-field').classList.add('hidden');
  $('auth-error').textContent = '';
  $('auth-password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  renderAuthFields();
}

// Какие поля видны — зависит от режима и от сервера (нужен ли код приглашения, отправляет ли он письма)
function renderAuthFields() {
  if (state.pendingSignup) return;
  const mode = state.authMode || 'login';
  const register = mode === 'register';
  const reset = mode === 'reset';
  $('username-field').classList.toggle('hidden', mode !== 'login');
  $('email-field').classList.toggle('hidden', mode === 'login');
  $('display-field').classList.toggle('hidden', !register);
  $('code-field').classList.toggle('hidden', (!reset && !register) || looksLikePhone($('auth-email').value));
  $('password-field').classList.remove('hidden');
  $('invite-field').classList.toggle('hidden', !register || !state.inviteRequired);
  $('forgot-row').classList.toggle('hidden', mode !== 'login');
  $('auth-forgot').hidden = false;
  $('password-label').textContent = reset ? 'Новый пароль' : 'Пароль';
  $('auth-title').textContent = register ? 'Создайте аккаунт' : reset ? 'Сброс пароля' : 'Войдите в Созвон';
  $('auth-eyebrow').textContent = register ? 'Первый раз здесь' : reset ? 'Восстановление доступа' : 'С возвращением';
  $('auth-submit').textContent = register ? 'Создать аккаунт' : reset ? 'Сменить пароль' : 'Войти';
  // Подпись нужна при регистрации и восстановлении; на экране входа заголовка достаточно.
  const subtitle = register
    ? 'Создайте аккаунт по почте или телефону — это займёт полминуты'
    : reset
      ? 'Введите почту или телефон — пришлём код или откроем Telegram'
      : '';
  $('auth-subtitle').textContent = subtitle;
  $('auth-subtitle').classList.toggle('hidden', !subtitle);
  $('auth-switch-text').textContent = register ? 'Уже есть аккаунт?' : reset ? 'Вспомнили пароль?' : 'Нет аккаунта?';
  $('auth-toggle').textContent = mode === 'login' ? 'Зарегистрироваться' : 'Войти';
  renderOAuthButtons();
}

// Each form owns its pending response and resend deadline. An edit or
// navigation invalidates the response even if the same address is retyped.
function emailCodeForm(sendId, emailId, codeId, hintId, errorId) {
  const button = $(sendId);
  let request = null;
  const address = () => $(emailId).value.trim().toLowerCase();
  function clear() {
    clearInterval(request?.timer);
    request?.controller?.abort();
    request = null;
    $(codeId).value = '';
    $(hintId).textContent = '';
    button.disabled = false;
    button.textContent = 'Отправить код';
  }
  $(emailId).addEventListener('input', () => {
    if (request?.address !== address()) {
      clear();
      $(errorId).textContent = '';
    }
  });
  async function send(path, body, hint) {
    if (request?.address === address() && request.path === path && request.base === Api.base) {
      if (request.timer) $(codeId).focus();
      return false;
    }
    if (request) clear();
    const current = { address: address(), base: Api.base, path, controller: new AbortController() };
    request = current;
    button.disabled = true;
    $(errorId).textContent = '';
    const timeout = setTimeout(() => current.controller.abort(), 30_000);
    button.textContent = 'Отправляем…';
    $(hintId).textContent = 'Дождитесь отправки письма, затем подтвердите код.';
    try {
      await Api.post(path, body, current.controller.signal);
    } catch (err) {
      if (request === current) {
        // The server may already have mailed the code. Keep what the user
        // typed even when the response was lost or a resend was declined.
        request = null;
        button.disabled = false;
        button.textContent = 'Отправить ещё раз';
        $(hintId).textContent = '';
        $(errorId).textContent = err.network || current.controller.signal.aborted
          ? 'Нет ответа от сервера. Если письмо пришло, введите код из него. Иначе повторите отправку.'
          : err.message;
      }
      return false;
    } finally {
      clearTimeout(timeout);
    }
    if (request !== current) return false;
    if (Api.base !== current.base || address() !== current.address) {
      clear();
      return false;
    }
    $(hintId).textContent = hint;
    if ($(codeId).value) $(codeId).select();
    else $(codeId).focus();
    const until = Date.now() + 60_000;
    const tick = () => {
      if (request !== current) return;
      const left = Math.ceil((until - Date.now()) / 1000);
      button.textContent = left > 0 ? `Ещё раз через ${left} с` : 'Отправить ещё раз';
      button.disabled = left > 0;
      if (left <= 0) {
        clearInterval(current.timer);
        request = null;
      }
    };
    current.timer = setInterval(tick, 1000);
    tick();
    return true;
  }
  return { send, clear, pending: () => Boolean(request && !request.timer) };
}

const authCodeForm = emailCodeForm('auth-send-code', 'auth-email', 'auth-code', 'code-hint', 'auth-error');
const linkCodeForm = emailCodeForm('link-send', 'link-email', 'link-code', 'link-hint', 'settings-error');

async function sendEmailCode() {
  if ($('auth-submit').disabled) return false;
  const base = isWeb ? location.origin : normalizeServer($('server-url').value);
  const email = $('auth-email').value.trim();
  if (!email) {
    $('auth-error').textContent = 'Введите почту';
    $('auth-email').focus();
    return false;
  }
  if (looksLikePhone(email)) {
    $('code-field').classList.add('hidden');
    $('auth-error').textContent = state.authMode === 'reset'
      ? 'Введите новый пароль, затем нажмите «Сменить пароль».'
      : 'Нажмите «Создать аккаунт», чтобы подтвердить номер в Telegram.';
    return false;
  }
  if (!base) {
    $('auth-error').textContent = 'Укажите адрес сервера';
    return false;
  }
  const mode = state.authMode;
  if (!['reset', 'register'].includes(mode) || Api.token) return false;
  Api.base = base;
  if (mode === 'reset') {
    return authCodeForm.send('/password/code', { email },
      'Введите код из последнего письма на подтверждённую почту аккаунта. Проверьте «Спам» или попробуйте восстановление по телефону.');
  }
  return authCodeForm.send('/register/code', { email, inviteCode: $('auth-invite').value.trim() },
    `Код отправлен на ${email}. Если письма нет, проверьте папку «Спам».`);
}

$('auth-send-code').onclick = sendEmailCode;
$('auth-forgot').onclick = (e) => {
  e.preventDefault();
  const login = $('auth-username').value.trim();
  setAuthMode('reset');
  if (login) $('auth-email').value = login;
  renderAuthFields();
  $('auth-email').focus();
};

// Аккаунт сервиса подтверждён, профиля ещё нет — просим только код приглашения, повторно входить не нужно
function showPendingSignup(ticket, provider) {
  const name = state.providers.find((p) => p.id === provider)?.name || 'сервиса';
  state.inviteRequired = true;
  setAuthMode(true);
  $('auth-password').value = '';
  state.pendingSignup = { ticket };
  for (const id of ['username-field', 'email-field', 'code-field', 'password-field', 'display-field', 'oauth-block', 'forgot-row'])
    $(id).classList.add('hidden');
  $('auth-subtitle').textContent = `Аккаунт ${name} подтверждён. Осталось ввести код приглашения — его даёт владелец сервера`;
  $('auth-subtitle').classList.remove('hidden');
  $('auth-submit').textContent = 'Создать профиль';
  $('auth-switch-text').textContent = 'Передумали?';
  $('auth-toggle').textContent = 'Назад ко входу';
  $('auth-invite').focus();
}

let recoveryTimer = null;
let recoveryPassword = '';
let recoveryPasswordUntil = 0;

function stopRecoveryTimer() {
  if (recoveryTimer) clearInterval(recoveryTimer);
  recoveryTimer = null;
  recoveryPassword = '';
  recoveryPasswordUntil = 0;
}

function showRecovery(user, password = '') {
  stopRecoveryTimer();
  if (state.me && !state.me.deletedAt) {
    closeActiveProfile();
    clearSessionViews();
  }
  // A fresh device may need the login password on immediate restore.
  // Never keep it for the lifetime of the deletion countdown.
  recoveryPassword = password;
  recoveryPasswordUntil = Date.now() + 60000;
  state.me = user;
  $('recovery-error').textContent = '';
  $('recovery-btn').disabled = false;
  const deadline = (Number(user.deletedAt) || 0) * 1000 + 30 * 86400 * 1000;
  const tick = () => {
    if (Date.now() >= recoveryPasswordUntil) recoveryPassword = '';
    const left = Math.max(0, deadline - Date.now());
    if (left <= 0) {
      $('recovery-timer').textContent = 'Срок истёк';
      $('recovery-btn').disabled = true;
      stopRecoveryTimer();
      return;
    }
    const days = Math.floor(left / 86400000);
    const hours = String(Math.floor((left % 86400000) / 3600000)).padStart(2, '0');
    const mins = String(Math.floor((left % 3600000) / 60000)).padStart(2, '0');
    const secs = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');
    $('recovery-timer').textContent = `${days} д ${hours}:${mins}:${secs}`;
  };
  recoveryTimer = setInterval(tick, 1000);
  tick();
  showScreen('recovery');
}

$('recovery-btn').onclick = async () => {
  const button = $('recovery-btn');
  button.disabled = true;
  $('recovery-error').textContent = '';
  try {
    const result = await Api.post('/account/restore', {});
    if (!state.me?.deletedAt || result.user?.id !== state.me.id) throw new Error('Профиль изменился. Войдите заново.');
    const password = Date.now() < recoveryPasswordUntil ? recoveryPassword : '';
    stopRecoveryTimer();
    await enterMain(result.user, password);
  } catch (err) {
    $('recovery-error').textContent = err.message;
    button.disabled = false;
  }
};

async function finishLogin(base, result, password = '') {
  const { token, user, created, keyBackup } = result || {};
  if (typeof token !== 'string' || !token.trim() || !Number.isSafeInteger(user?.id) || user.id <= 0) {
    throw new Error('Сервер не подтвердил вход. Повторите попытку.');
  }
  // «Запомнить меня»: без галочки вход действует до закрытия приложения
  const remember = $('auth-remember')?.checked !== false;
  // Persist the credential before activating it. If the OS vault is
  // unavailable, keep the auth screen unauthenticated instead of retaining a
  // bearer that the user cannot safely resume after restart.
  try {
    await store.setSecret('session', { base, token, remember });
  } catch (error) {
    // Revoke only the login we couldn't persist, even if another account is active now.
    await Api.revokeCurrentSession({ base, token }).catch(() => {});
    throw error;
  }
  authCodeForm.clear();
  Api.token = token;
  if (remember) sessionStorage.removeItem('sozvon.tab');
  else sessionStorage.setItem('sozvon.tab', '1');
  store.set('server', base);
  hideVisiblePasswords($('auth'));
  for (const id of ['auth-password', 'auth-code', 'auth-totp', 'phone-reset-code', 'auth-invite']) $(id).value = '';
  state.pendingSignup = null;
  if (user.deletedAt) {
    showRecovery(user, password);
    return;
  }
  await enterMain(user, password, keyBackup);
  if (created) toast(`Профиль создан! Ваш логин для друзей: ${user.username}`, 8000);
}

// ---------- Вход через Яндекс ----------

// Ошибки из главного процесса Electron приходят с длинным техническим префиксом
const cleanError = (err) => err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomToken = (size) => base64url(crypto.getRandomValues(new Uint8Array(size)));

function providerBadge(id) {
  const style = PROVIDER_STYLE[id] || { label: '?', bg: '#555', fg: '#fff' };
  const el = document.createElement('span');
  el.className = 'provider-badge';
  if (style.icon) {
    const icon = document.createElement('img');
    icon.src = style.icon;
    icon.alt = '';
    icon.width = icon.height = 30;
    el.append(icon);
    return el;
  }
  el.textContent = style.label;
  el.style.background = style.bg;
  el.style.color = style.fg;
  return el;
}

let providersRequest = 0;

async function loadProviders(base) {
  // Учитываем только ответ на последний запрос: более ранний мог прийти позже и затереть список
  const request = ++providersRequest;
  let providers = [];
  let inviteRequired = true;
  let emailCodes = false;
  // В приложении ответ принимает Electron, в браузере — сервер (переадресация), поэтому список нужен везде
  const versionHeaders = Api.versionHeaders?.() || {};
  if (base && (window.desktop?.oauth || isWeb)) {
    try {
      const res = await fetch(`${base}/api/oauth/providers`, { headers: versionHeaders, signal: AbortSignal.timeout(5000) });
      if (res.ok) providers = await res.json();
    } catch {}
  }
  // Требует ли сервер код приглашения: если нет, поле кода не показываем
  try {
    const res = await fetch(`${base}/api/health`, { headers: versionHeaders, signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const health = await res.json();
      inviteRequired = health.inviteRequired !== false;
      emailCodes = health.emailCodes === true;
    }
  } catch {}
  if (request !== providersRequest) return;
  state.providers = providers;
  state.inviteRequired = inviteRequired;
  state.emailCodes = emailCodes;
  renderAuthFields();
}

function renderOAuthButtons() {
  const box = $('oauth-buttons');
  box.replaceChildren();
  for (const p of state.providers) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn oauth-btn';
    const text = document.createElement('span');
    text.textContent = `${state.registerMode ? 'Регистрация' : 'Войти'} через ${p.name}`;
    button.append(providerBadge(p.id), text);
    button.onclick = () => oauthLogin(p.id);
    box.append(button);
  }
  $('phone-help-label').textContent = state.registerMode ? 'Регистрация через Telegram' : 'Войти через Telegram';
  $('phone-help-title').textContent = state.registerMode ? 'Регистрация через Telegram' : 'Вход по номеру Telegram';
  $('phone-help-login').hidden = $('phone-help-signup').hidden = !!state.registerMode;
  $('phone-help-pop').classList.add('hidden');
  $('phone-help').setAttribute('aria-expanded','false');
  $('oauth-block').classList.toggle('hidden', state.authMode === 'reset' || Boolean(state.pendingSignup));
}

// PKCE: сервис входа вернёт код только тому, кто знает исходную случайную строку
async function runOAuth(provider, mode, extra = {}) {
  const checkSession = Api.sessionGuard();
  const verifier = randomToken(48);
  const stateToken = randomToken(16);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64url(new Uint8Array(hash));

  checkSession();
  const { url } = await Api.get(`/oauth/${provider}/url?state=${stateToken}&challenge=${challenge}`);
  checkSession();
  const params = await window.desktop.oauth(url);
  checkSession();
  if (params.error) throw new Error('Вход отменён');
  if (params.state !== stateToken || !params.code) throw new Error('Ответ сервиса не прошёл проверку, попробуйте ещё раз');

  return Api.post(`/oauth/${provider}`, {
    code: params.code,
    codeVerifier: verifier,
    deviceId: params.device_id,
    state: stateToken,
    mode,
    ...extra,
  });
}

async function oauthLogin(provider) {
  const base = isWeb ? location.origin : normalizeServer($('server-url').value);
  if (!base) return ($('auth-error').textContent = 'Укажите адрес сервера');
  // В браузере сервер возвращает одноразовый код в ту же вкладку
  if (isWeb) {
    location.href = `${base}/api/oauth/${provider}/web`;
    return;
  }
  const buttons = $('auth-form').querySelectorAll('button');
  buttons.forEach((b) => (b.disabled = true));
  $('auth-error').textContent = '';
  Api.base = base;
  Api.token = '';
  try {
    await finishLogin(base, await runOAuth(provider, 'login', { inviteCode: $('auth-invite').value.trim() }));
  } catch (err) {
    if (err.data?.needInvite) showPendingSignup(err.data.ticket, provider);
    else $('auth-error').textContent = cleanError(err);
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}

function normalizeServer(url) {
  try { return window.SozvonServerUrl.normalizeServerUrl(url); }
  catch { return ''; }
}

// Настройки → Сервер: сменить адрес (аккаунты на разных серверах не связаны)
$('server-change-btn').onclick = async () => {
  const host = $('server-current-main').textContent;
  const ok = await ask(
    `Сейчас приложение подключено к ${host}. После смены адреса нужно войти заново: аккаунты на разных серверах не связаны.`,
    { title: 'Сменить сервер?', ok: 'Сменить' }
  );
  if (!ok) return;
  await signOutDevice();
  $('server-field').classList.remove('hidden');
  $('server-url').focus();
};
$('auth-toggle').onclick = (e) => {
  e.preventDefault();
  setAuthMode(state.authMode === 'login' || !state.authMode ? 'register' : 'login');
};


  // ---------- Телефон внутри общего окна входа/регистрации ----------

  function looksLikePhone(value) {
    const text = String(value || '').trim();
    if (!/^\+?[\d\s().-]+$/.test(text)) return false;
    const digits = text.replace(/\D/g, '');
    return digits.length >= (text.startsWith('+') ? 8 : 10) && digits.length <= 15;
  }

  function phoneLogin(phone) {
    const digits = phone.replace(/\D/g, '');
    return '+' + (!phone.startsWith('+') && /^8\d{10}$/.test(digits) ? '7' + digits.slice(1) : digits);
  }

  let phoneSignup = null;
  let phoneTimer = null;
  let signupRevision = 0;

  const phonePanel = () => document.getElementById('phone-confirm');
  const resetPhonePanel = () => {
    signupRevision++;
    if (phoneTimer) clearTimeout(phoneTimer);
    phoneTimer = null;
    phoneSignup = null;
    phonePanel().classList.add('hidden');
    document.getElementById('phone-link-text').textContent = '';
    showTelegramQR('phone-confirm-qr', '');
    document.getElementById('phone-confirm-status').textContent = 'Ожидаем подтверждение…';
    $('phone-cancel').disabled = false;
    $('auth-submit').disabled = false;
    $('auth-submit').classList.remove('hidden');
    for (const id of ['auth-email', 'auth-display', 'auth-password', 'auth-invite', 'auth-username']) {
      const field = $(id);
      if (field) field.disabled = false;
    }
  };

  function showTelegramQR(id, link) {
    const container = $(id);
    container.replaceChildren();
    container.classList.toggle('hidden', !link || typeof qrcode !== 'function');
    if (container.classList.contains('hidden')) return;
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    const image = document.createElement('img');
    image.alt = 'QR-код для открытия бота';
    image.src = qr.createDataURL(3, 12);
    container.append('Отсканируйте камерой телефона', image);
  }

  const openTelegram = async () => {
    if (!phoneSignup) return;
    const status = document.getElementById('phone-confirm-status');
    const https = window.SozvonTelegramLinks?.validateTelegramBotLink(phoneSignup.deepLink, phoneSignup.botUsername) || '';
    if (!https) {
      if (status) status.textContent = 'Сервер вернул небезопасную ссылку Telegram. Запустите подтверждение заново.';
      return;
    }
    if (!window.desktop?.openTelegram) {
      window.open(https, '_blank', 'noopener');
      return;
    }
    try {
      const result = await window.desktop.openTelegram(https);
      if (result?.ok) {
        if (status) status.textContent = result.mode === 'web' ? 'Открываем веб-версию Telegram…' : 'Открываем Telegram…';
        return;
      }
      if (status) status.textContent = `Не удалось открыть Telegram: ${result?.error || 'неизвестная ошибка'}. Скопируйте ссылку ниже.`;
    } catch (err) {
      if (status) status.textContent = `Не удалось открыть Telegram: ${err.message}. Скопируйте ссылку ниже.`;
    }
    try { window.open(https, '_blank', 'noopener'); } catch {}
  };

  const pollPhone = async () => {
    const signup = phoneSignup;
    if (!signup) return;
    const base = signup.base;
    if (base !== Api.base || Api.token) return resetPhonePanel();
    try {
      const result = await Api.post('/phone/signup/status', { id: signup.id, secret: signup.secret });
      if (signup !== phoneSignup) {
        if (result.token) await Api.revokeCurrentSession({ base, token: result.token });
        return;
      }
      let login = result.status === 'ready' ? result : null;
      if (result.status === 'used' && Number.isSafeInteger(result.userId) && result.userId > 0) {
        const username = phoneLogin(signup.phone);
        login = await Api.post(keyBackupPath('/login'), {
          username, password: signup.password, expectedUserId: result.userId, includeKeyBackup: true,
        });
        if (signup !== phoneSignup || login.user?.id !== result.userId) {
          if (login.token) await Api.revokeCurrentSession({ base, token: login.token });
          if (signup === phoneSignup) throw new Error('Войдите заново по номеру телефона');
          return;
        }
      }
      if (login?.token && login.user) {
        resetPhonePanel();
        await finishLogin(base, login, signup.password).catch(err => { $('auth-error').textContent = err.message; });
        return;
      }
      if (result.status === 'expired' || result.status === 'used') {
        $('auth-error').textContent = result.status === 'expired'
          ? 'Срок подтверждения истёк. Начните регистрацию заново.'
          : 'Регистрация уже завершена. Войдите по телефону и паролю.';
        resetPhonePanel();
        return;
      }
      phoneTimer = setTimeout(pollPhone, 2000);
    } catch (err) {
      if (signup !== phoneSignup) return;
      if ((err.network || err.status >= 500) && Number(signup.expiresAt) * 1000 > Date.now()) {
        phoneTimer = setTimeout(pollPhone, 3000);
        return;
      }
      $('auth-error').textContent = err.message || 'Сервер не ответил';
      resetPhonePanel();
    }
  };

  async function startPhoneRegistration(base, phone, displayName, password, inviteCode) {
    if ($('auth-submit').disabled) return;
    const revision = ++signupRevision;
    $('auth-email').disabled = true;
    const button = $('auth-submit');
    button.disabled = true;
    $('auth-error').textContent = '';
    Api.base = base;
    Api.token = '';
    try {
      const result = await Api.post('/phone/signup/start', {
        phone,
        username: displayName,
        displayName,
        password,
        inviteCode,
      });
      if (signupRevision !== revision) {
        if (Api.base === base && !Api.token && result?.id && result?.secret) await Api.post('/phone/signup/cancel', { id: result.id, secret: result.secret });
        return;
      }
      const deepLink = window.SozvonTelegramLinks?.validateTelegramBotLink(result?.deepLink, result?.botUsername) || '';
      if (!result?.id || !result?.secret || !deepLink || !Number.isFinite(Number(result.expiresAt))) {
        throw new Error('Сервер вернул неполную или небезопасную ссылку Telegram. Начните регистрацию заново.');
      }
      phoneSignup = { ...result, deepLink, password, phone, base };
      document.getElementById('phone-confirm-text').textContent =
        `Откройте Telegram @${result.botUsername} и нажмите «Отправить номер». Регистрация завершится сама.`;
      document.getElementById('phone-link-text').textContent = deepLink;
      showTelegramQR('phone-confirm-qr', deepLink);
      document.getElementById('phone-confirm-status').textContent = 'Ожидаем подтверждение…';
      phonePanel().classList.remove('hidden');
      $('code-field').classList.add('hidden');
      for (const id of ['auth-email', 'auth-display', 'auth-password', 'auth-invite', 'auth-username']) {
        const field = $(id);
        if (field) field.disabled = true;
      }
      button.classList.add('hidden');
      phoneTimer = setTimeout(pollPhone, 1500);
    } catch (err) {
      if (revision !== signupRevision) return;
      $('auth-email').disabled = false;
      button.disabled = false;
      $('auth-error').textContent = err.message || 'Не удалось начать регистрацию';
    }
  }

  $('phone-open-telegram').onclick = openTelegram;
  $('phone-copy').onclick = async () => {
    if (!phoneSignup) return;
    try {
      if (window.desktop?.copy) await window.desktop.copy(phoneSignup.deepLink);
      else await navigator.clipboard.writeText(phoneSignup.deepLink);
      $('phone-confirm-status').textContent = 'Ссылка скопирована — вставьте её в Telegram.';
    } catch {
      $('phone-confirm-status').textContent = phoneSignup.deepLink;
    }
  };
  const phoneHelp = document.getElementById('phone-help');
  const phoneHelpPop = document.getElementById('phone-help-pop');
  const setPhoneHelp = (open) => {
    phoneHelpPop.classList.toggle('hidden', !open);
    phoneHelp.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  phoneHelp.onclick = (event) => {
    event.stopPropagation();
    setPhoneHelp(phoneHelpPop.classList.contains('hidden'));
  };
  function focusPhoneField() {
    setPhoneHelp(false);
    const field = $(state.registerMode ? 'auth-email' : 'auth-username');
    field.focus();
    field.select();
  }
  $('phone-help-close').onclick = focusPhoneField;
  $('phone-help-signup').onclick = () => {
    setAuthMode('register');
    focusPhoneField();
  };
  document.addEventListener('click', (event) => {
    if (!phoneHelpPop.classList.contains('hidden') && !phoneHelpPop.contains(event.target) && event.target !== phoneHelp) {
      setPhoneHelp(false);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !phoneHelpPop.classList.contains('hidden')) setPhoneHelp(false);
  });

  $('phone-cancel').onclick = () => {
    $('auth-error').textContent = '';
    cancelPhoneSignup();
    renderAuthFields();
  };
  async function cancelPhoneSignup() {
    const current = phoneSignup;
    resetPhonePanel();
    $('auth-password').value = '';
    if (current && current.base === Api.base) {
      try { await Api.post('/phone/signup/cancel', { id: current.id, secret: current.secret }); } catch {}
    }
  }
  const syncPhoneCodeVisibility = () => {
    if (!['register', 'reset'].includes(state.authMode || 'login')) return;
    const phone = looksLikePhone($('auth-email').value);
    $('code-field').classList.toggle('hidden', phone);
  };
  $('auth-email').addEventListener('input', () => {
    $('auth-totp').value = '';
    $('totp-field').classList.add('hidden');
    syncPhoneCodeVisibility();
  });
  syncPhoneCodeVisibility();


  // ---------- Сброс пароля по телефону через Telegram ----------

  let phoneResetSignup = null;
  let phoneResetTimer = null;
  let phoneResetStart = null;
  let phoneResetRetry = null;

  const resetPhoneReset = () => {
    if (phoneResetTimer) clearTimeout(phoneResetTimer);
    phoneResetTimer = null;
    phoneResetSignup = null;
    phoneResetStart = null;
    phoneResetRetry = null;
    $('phone-reset').classList.add('hidden');
    $('phone-reset-link').textContent = '';
    $('phone-reset-code').value = '';
    $('auth-totp').value = '';
    $('totp-field').classList.add('hidden');
    $('phone-reset-code-field').classList.add('hidden');
    showTelegramQR('phone-reset-qr', '');
    $('phone-reset-status').textContent = 'Ожидаем подтверждение…';
    $('auth-email').disabled = false;
    $('auth-submit').disabled = false;
    $('auth-submit').classList.remove('hidden');
  };

  const openPhoneReset = async () => {
    if (!phoneResetSignup) return;
    const link = window.SozvonTelegramLinks?.validateTelegramBotLink(phoneResetSignup.deepLink, phoneResetSignup.botUsername) || '';
    if (!link) { $('phone-reset-status').textContent = 'Сервер вернул небезопасную ссылку Telegram. Запустите сброс заново.'; return; }
    if (window.desktop?.openTelegram && (await window.desktop.openTelegram(link))?.ok) return;
    try { window.open(link, '_blank', 'noopener'); } catch {}
  };

  function phoneResetExpired(signup, err) {
    if (err.status !== 404 && Number(signup.expiresAt) * 1000 > Date.now()) return false;
    resetPhoneReset();
    $('auth-error').textContent = 'Запрос на сброс пароля больше не действует. Начните заново.';
    return true;
  }

  const finishPhoneReset = async (signup, code = '') => {
    if (phoneResetSignup !== signup || signup.submitting) return;
    if (Api.base !== signup.base || Api.token) return resetPhoneReset();
    signup.submitting = true;
    clearTimeout(phoneResetTimer);
    $('auth-submit').disabled = true;
    $('auth-error').textContent = '';
    try {
      const base = Api.base;
      const password = $('auth-password').value;
      const result = await Api.post('/password/phone/reset', {
        signIn: true,
        id: signup.id,
        secret: signup.secret,
        password,
        code,
        totpCode: $('auth-totp').value.trim(),
      });
      if (phoneResetSignup !== signup) {
        if (result.token) await Api.revokeCurrentSession({ base, token: result.token });
        return;
      }
      setAuthMode('login');
      $('auth-username').value = phoneLogin(signup.phone);
      if (result.token && result.user) {
        $('auth-submit').disabled = true;
        try {
          await finishLogin(base, result, password);
        } catch (err) {
          $('auth-error').textContent = 'Пароль изменён. ' + err.message;
        } finally {
          $('auth-submit').disabled = false;
        }
        return;
      }
      $('auth-password').value = '';
      toast('Пароль изменён — войдите с новым паролем');
    } catch (err) {
      if (phoneResetSignup !== signup || phoneResetExpired(signup, err)) return;
      $('auth-error').textContent = err.message;
      if (err.data?.needTotp) {
        $('totp-field').classList.remove('hidden');
        $('auth-totp').focus();
      }
    } finally {
      if (phoneResetSignup === signup) {
        signup.submitting = false;
        if (!signup.verified) phoneResetTimer = setTimeout(pollPhoneReset, 2000);
        $('auth-submit').disabled = false;
      }
    }
  };

  const pollPhoneReset = async () => {
    clearTimeout(phoneResetTimer);
    const signup = phoneResetSignup;
    if (!signup || signup.submitting) return;
    if (Api.base !== signup.base || Api.token) return resetPhoneReset();
    try {
      const result = await Api.post('/password/phone/status', { id: signup.id, secret: signup.secret });
      if (phoneResetSignup !== signup || signup.submitting) return;
      if (result.status === 'ready') {
        signup.verified = true;
        $('phone-reset-code-field').classList.add('hidden');
        $('phone-reset-status').textContent = 'Номер подтверждён. Нажмите «Сменить пароль».';
        return;
      }
      if (result.status === 'expired') {
        resetPhoneReset();
        $('auth-error').textContent = 'Срок подтверждения истёк. Начните заново.';
        return;
      }
      phoneResetTimer = setTimeout(pollPhoneReset, 2000);
    } catch (err) {
      if (phoneResetSignup !== signup || signup.submitting) return;
      if (phoneResetExpired(signup, err)) return;
      phoneResetTimer = setTimeout(pollPhoneReset, 4000);
    }
  };

  async function startPhoneReset(base, phone) {
    if (phoneResetStart || phoneResetSignup) return;
    $('auth-email').disabled = true;
    const request = {};
    phoneResetStart = request;
    const button = $('auth-submit');
    button.disabled = true;
    $('auth-error').textContent = '';
    Api.base = base;
    Api.token = '';
    try {
      // Keep the same attempt if the server sent a code but the response was lost.
      if (phoneResetRetry?.phone !== phone || phoneResetRetry.base !== base || Date.now() >= phoneResetRetry.until) {
        const requestId = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('');
        phoneResetRetry = { base, phone, requestId, until: Date.now() + 60000 };
      }
      const body = { phone, telegramCode: true, requestId: phoneResetRetry.requestId };
      const current = () => phoneResetStart === request && state.authMode === 'reset' && Api.base === base && !Api.token;
      const send = () => Api.post('/password/phone/start', body, AbortSignal.timeout(12000));
      let result;
      try {
        result = await send();
      } catch (err) {
        if (!current() || !(err.network || [502, 503, 504].includes(err.status))) throw err;
        result = await send();
      }
      if (!current()) {
        if (Api.base === base && !Api.token && result?.id && result?.secret) await Api.post('/phone/signup/cancel', { id: result.id, secret: result.secret });
        return;
      }
      const deepLink = window.SozvonTelegramLinks?.validateTelegramBotLink(result?.deepLink, result?.botUsername) || '';
      if (!result?.id || !result?.secret || !deepLink || !Number.isFinite(Number(result.expiresAt))) {
        button.disabled = false;
        $('auth-error').textContent = 'Не удалось начать восстановление по номеру. Проверьте номер или выберите почту.';
        return;
      }
      phoneResetRetry = null;
      phoneResetSignup = { ...result, deepLink, phone, base };
      $('phone-reset-link').textContent = deepLink;
      showTelegramQR('phone-reset-qr', deepLink);
      $('phone-reset-code-field').classList.toggle('hidden', result.telegramCode !== true);
      $('phone-reset-status').textContent = 'Ожидаем подтверждение…';
      $('phone-reset').classList.remove('hidden');
      $('code-field').classList.add('hidden');
      button.disabled = false;
      phoneResetTimer = setTimeout(pollPhoneReset, 1500);
    } catch (err) {
      if (phoneResetStart !== request) return;
      if (err.status === 410) phoneResetRetry = null;
      $('auth-error').textContent = err.message;
    } finally {
      if (phoneResetStart === request) {
        phoneResetStart = null;
        $('auth-email').disabled = !!phoneResetSignup;
        button.disabled = false;
      }
    }
  }

  $('phone-reset-open').onclick = openPhoneReset;
  $('phone-reset-copy').onclick = async () => {
    if (!phoneResetSignup) return;
    if (window.desktop?.copy) await window.desktop.copy(phoneResetSignup.deepLink);
    else await navigator.clipboard.writeText(phoneResetSignup.deepLink);
    $('phone-reset-status').textContent = 'Ссылка скопирована.';
  };
  $('phone-reset-cancel').onclick = async () => {
    const current = phoneResetSignup;
    resetPhoneReset();
    if (current && current.base === Api.base) {
      try { await Api.post('/phone/signup/cancel', { id: current.id, secret: current.secret }); } catch {}
    }
  };

function newPasswordError(value) {
  const count = Array.from(value).length;
  return count < 8 || count > 128 ? 'Пароль должен быть от 8 до 128 символов' : '';
}

$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  if ($('auth-submit').disabled) return;
  const base = isWeb ? location.origin : normalizeServer($('server-url').value);
  const mode = state.authMode || 'login';
  const username = $('auth-username').value.trim();
  const email = $('auth-email').value.trim();
  const code = $('auth-code').value.trim();
  const password = $('auth-password').value;
  const inviteCode = $('auth-invite').value.trim();
  if (!base) return ($('auth-error').textContent = 'Укажите адрес сервера');
  if (state.pendingSignup && !inviteCode) return ($('auth-error').textContent = 'Введите код приглашения');
  if (!state.pendingSignup) {
    if (mode === 'login' && (!username || !password)) return ($('auth-error').textContent = 'Введите почту, логин или телефон и пароль');
    if (mode !== 'login' && (!email || !password || (mode === 'register' && !$('auth-display').value.trim())))
      return ($('auth-error').textContent = mode === 'reset' ? 'Введите почту или телефон и новый пароль' : 'Введите почту или телефон, имя и пароль');
    // Сразу, а не после письма с кодом: иначе человек узнает о слабом пароле в самом конце
    const passwordError = mode !== 'login' && newPasswordError(password);
    if (passwordError) return ($('auth-error').textContent = passwordError);
    // Телефон подтверждается в Telegram — и при регистрации, и при сбросе.
    if (mode === 'register' && looksLikePhone(email)) {
      return startPhoneRegistration(base, email, $('auth-display').value.trim(), password, inviteCode);
    }
    if (mode === 'reset' && looksLikePhone(email)) {
      if (!phoneResetSignup) return startPhoneReset(base, email);
      const telegramCode = $('phone-reset-code').value.trim();
      if (!phoneResetSignup.verified && !/^\d{6}$/.test(telegramCode)) {
        $('auth-error').textContent = 'Введите код из Telegram или подтвердите номер в боте.';
        return;
      }
      return finishPhoneReset(phoneResetSignup, telegramCode);
    }
    if (mode !== 'login' && authCodeForm.pending()) return;
    if (!code && mode !== 'login') return sendEmailCode();
  }

  const button = $('auth-submit');
  button.disabled = true;
  $('auth-error').textContent = '';
  Api.base = base;
  Api.token = '';
  try {
    if (state.pendingSignup) {
      await finishLogin(base, await Api.post('/signup/complete', { ticket: state.pendingSignup.ticket, inviteCode }));
      return;
    }
    if (mode === 'reset') {
      const result = await Api.post('/password/reset', { email, code, password, totpCode: $('auth-totp').value.trim() });
      toast('Пароль изменён');
      // С двухфакторным входом письма мало: дальше обычный вход с кодом
      if (result.needLogin) {
        setAuthMode('login');
        $('auth-username').value = email;
        $('auth-password').value = '';
      }
      else await finishLogin(base, result, password);
      return;
    }
    if (mode === 'register') {
      await finishLogin(base, await Api.post('/register', { email, password, displayName: $('auth-display').value.trim(), inviteCode, code }), password);
      return;
    }
    await finishLogin(base, await Api.post(keyBackupPath('/login'), { username, password, includeKeyBackup: true, totpCode: $('auth-totp').value.trim() }), password);
  } catch (err) {
    $('auth-error').textContent = err.message;
    if (err.data?.needTotp) {
      $('totp-field').classList.remove('hidden');
      $('auth-totp').focus();
    }
  } finally {
    button.disabled = false;
  }
};

let initialE2eeSetup = Promise.resolve();

async function enterMain(user, password = '', keyBackup, restored = false) {
  if (user.deletedAt) {
    showRecovery(user, password);
    return;
  }
  state.me = user;
  const checkSession = Api.sessionGuard();
  await Promise.all([openDrafts(), prepareKeyNotes()]);
  checkSession();
  // The moderation panel can request /moderation/me before a restored or newly
  // entered session has a token. Retry access once the authenticated session is live.
  window.refreshModerationAccess?.();
  renderMe();
  if (!state.providers.length) loadProviders(Api.base);
  applyAudioState();
  showScreen('main');
  window.desktop?.requestStickerLink?.();
  selectContact(null);
  initialE2eeSetup = setupE2EE(password, keyBackup, { login: true });
  initialE2eeSetup.then(() => window.SovonChat?.resume()).catch(() => {});
  initialE2eeSetup.then(() => {
    checkSession();
    if (!restored) return window.SovonGuide?.start(user.id);
  }).catch(() => {});
  loadCustomSounds();

  socket = new ServerSocket({
    inConversation: () => Boolean(state.room?.joined || state.call?.callId),
    onMessage: handleEvent,
    onStatus(ok) {
      net.socketOk = ok;
      renderConnDot();
      // После разрыва событие об ответе на другом устройстве уже не придёт.
      if (!ok && state.incoming) hideIncoming();
      if (!ok) socket.pendingInvite = null;
      if (ok) {
        // The backup notification may have been sent while this device was offline.
        pendingBackup?.onConnected();
        window.SovonChat?.sync();
        retryFailedKeyShares();
        catchUpHistory();
        refreshUnread();
        refreshContacts();
        refreshHubs();
        refreshRooms({ reconnect: Boolean(state.room?.reconnecting) });
        window.loadModerationNotifications?.();
        sendAutoStatus();
        resumeCall();
      } else if (state.call?.callId) {
        // Связь с сервером пропала, но разговор не рвём: сервер держит наше место,
        // а звук идёт напрямую — ждём переподключения
        if (state.call.phase !== 'reconnecting') {
          state.call.phase = 'reconnecting';
          toast('Связь с сервером прервалась, переподключаемся…');
        }
        renderVoice();
        renderChatHeader();
      } else if (state.call) {
        finishCall('Связь с сервером прервалась, звонок завершён');
      }
      onVoiceSocketStatus(ok);
    },
    onDeleted: deletedAt => {
      if (state.me && !state.me.deletedAt) showRecovery({ ...state.me, deletedAt });
    },
    onUnauthorized: () => logout('Сессия истекла, войдите заново'),
  });
  socket.connect();
}

let contactsLoading = null;
function refreshContacts() {
  if (contactsLoading) return contactsLoading;
  const task = loadContacts().finally(() => {
    if (contactsLoading === task) contactsLoading = null;
  });
  contactsLoading = task;
  return task;
}

async function loadContacts() {
  try {
    const list = await Api.get('/contacts');
    state.contacts = new Map(list.map((c) => [c.id, c]));
    noteKeys(list);
    renderContacts();
    refreshFriendRequests();
    if (state.selectedId && !state.contacts.has(state.selectedId)) selectContact(null);
    else if (state.selectedId) renderChatHeader();
  } catch (err) {
    toast(err.message);
  }
}

function clearSessionViews() {
  window.SovonChat?.reset();
  $('owl-tour')?.close();
  window.OwlPlaylist?.close();
  stopRecoveryTimer();
  tone.stop();
  tone.stopEffects();
  clearCustomSounds();
  closeSettings();
  window.resetNavigation?.();
  hideVisiblePasswords(document);
  closeDialog(false);
  for (const button of document.querySelectorAll('.ask-text-card [data-cancel]')) button.click();
  closePopovers();
  window.stickerSuggestions?.logout();
  closeScreenPicker();
  closeImageViewer();
  if (cropOpen()) closeCrop(null);
  window.stickerPacks?.close();
  for (const id of ['room-create', 'room-manage', 'room-invite', 'room-kick', 'call-add-modal',
    'event-create', 'event-view', 'nick-modal', 'delete-account-modal', 'toast', ...HUB_MODALS]) {
    $(id).classList.add('hidden');
  }
  resetPhoneLink();
  lastRoomOf.clear();
  resetUnreadTracking();
  window.refreshModerationAccess?.();
  $('contact-list').stopWindowing?.();
  $('friends-list').stopWindowing?.();
  for (const id of ['messages', 'room-messages', 'chat-pinned', 'room-pinned', 'thread-list',
    'profile-card', 'popup-menu', 'notif-list', 'device-list', 'identity-list', 'members-list',
    'contact-list', 'room-list', 'rail-list', 'friends-list', 'me-avatar', 'me-name', 'me-username',
    'empty-username', 'peer-avatar', 'peer-name', 'peer-status', 'hs-body', 'rs-body', 'image-viewer-name',
    'incoming-avatar', 'incoming-name', 'room-title', 'room-sub', 'toast', 'admin-content', 'admin-error',
    'tf-secret', 'tf-qr', 'tf-recovery']) $(id).replaceChildren();
  for (const box of [$('messages'), $('room-messages')]) {
    box.feed = box.pendingSeek = box.older = box.seekHistory = null;
    box.jumpBar?.classList.add('hidden');
  }
  for (const bar of [$('chat-pinned'), $('room-pinned')]) bar.pinRequest = bar.onclick = null;
  delete $('me-info').dataset.profile;
  $('image-viewer-img').attachment = null;
  $('image-viewer-open').removeAttribute('href');
  for (const id of ['auth-password', 'auth-email', 'auth-display', 'auth-invite', 'auth-username', 'link-email', 'link-code', 'link-phone', 'link-new-password',
    'link-phone-password', 'tf-code', 'tf-password', 'tf-off-code', 'delete-password',
    'set-cur-pass', 'set-new-pass', 'set-display', 'set-bio', 'friend-search', 'friend-add-input', 'local-find']) $(id).value = '';
}

function closeActiveProfile() {
  contactsLoading = null;
  hubRefresh = null;
  activeRailSession = null;
  roomRefresh = null;
  window.closeThread?.();
  hideReactionWho();
  closeDrafts();
  clearTyping();
  hangup();
  leaveRoomVoice();
  // Выход из профиля на одном устройстве не отклоняет вызов на остальных.
  if (state.incoming) hideIncoming();
  socket?.close();
  socket = null;
  net.socketOk = false;
  renderConnDot();
  resetE2EE();
  Object.assign(state, {
    me: null,
    selectedId: null,
    contacts: new Map(),
    roomActions: null,
    history: new Map(),
    historyEnd: new Set(),
    readMarks: new Map(),
    newLine: null,
    unread: new Map(),
    hubs: new Map(),
    hubsLoaded: false,
    hubInvites: [],
    view: 'home',
    rooms: new Map(),
    selectedRoomId: null,
    roomHistory: new Map(),
    roomUnread: new Map(),
    requests: { incoming: [], outgoing: [] },
    blocked: [],
  });
}

async function logout(message) {
  closeActiveProfile();
  Api.token = '';
  const cleared = store.setSecret('session', null).then(() => true, () => false);
  showScreen('auth');
  clearSessionViews();
  setAuthMode(false);
  if (!(await cleared)) {
    if (!Api.token) $('auth-error').textContent = 'Не удалось удалить сохранённый сеанс. Перезапустите приложение и войдите снова.';
    return;
  }
  if (Api.token) return;
  if (message) $('auth-error').textContent = message;
}

// ---------- Друзья ----------

function renderMe() {
  const me = state.me;
  const av = $('me-avatar');
  av.replaceChildren();
  fillAvatar(av, me, myStatus());
  $('me-status-btn').title = `Статус: ${STATUS[myStatus()].label}. Нажмите, чтобы сменить`;
  renderNotifBadge();
  $('me-name').textContent = me.displayName;
  $('me-info').dataset.profile = me.id;
  // Под именем — логин, а если статус не «Активен» — сам статус, чтобы было видно, что он включён
  $('me-username').textContent = myStatus() === 'online' ? `@${me.username}` : STATUS[myStatus()].label;
  $('empty-username').textContent = me.username;
}

function renderContacts() {
  const sorted = sortedFriends();
  renderContactList(sorted);
  renderFriends(sorted);
}

function sidebarSearch(count) {
  const input = $('local-find');
  const view = String(state.view);
  if (input.dataset.view !== view) {
    input.dataset.view = view;
    input.value = '';
    input.placeholder = state.view === 'home' ? 'Найти диалог' : 'Найти комнату';
  }
  input.classList.toggle('hidden', count < 12 && !input.value);
  return input.value.trim().toLowerCase();
}

function renderContactList(sorted = sortedFriends()) {
  const list = $('contact-list');
  const term = state.view === 'home' ? sidebarSearch(sorted.length) : '';
  const shown = filterPeople(sorted, term);
  $('contact-count').textContent = shown.length;
  window.SovonChat?.filter(term);
  renderPeople(list, shown, contactRow);
  if (!shown.length) {
    const li = document.createElement('li');
    li.className = 'muted small pad';
    li.textContent = sorted.length ? 'Диалоги не найдены' : 'Пока никого. Добавьте друга по логину в разделе «Друзья» выше.';
    list.append(li);
  }
}

function contactRow(c) {
  const li = document.createElement('li');
  li.className = `contact${c.id === state.selectedId ? ' active' : ''}${isAvailable(c) ? '' : ' offline'}`;
  li.dataset.contact = c.id;
  li.append(makeAvatar(c, presenceOf(c)));

  const name = document.createElement('div');
  name.className = 'name';
  const title = document.createElement('div');
  title.className = 'ellipsis';
  title.textContent = c.displayName;
  const sub = document.createElement('div');
  sub.className = 'muted ellipsis';
  if (state.call?.peerId === c.id) {
    sub.textContent = 'В звонке';
    sub.classList.add('in-call-tag');
  } else {
    sub.textContent = STATUS[presenceOf(c)].sub;
  }
  name.append(title, sub);
  li.append(name);

  const unread = state.unread.get(c.id);
  if (unread) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = unread > 99 ? '99+' : unread;
    li.append(badge);
  }

  li.onclick = () => selectContact(c.id);
  return li;
}

$('remove-contact-btn').onclick = async () => {
  const c = state.contacts.get(state.selectedId);
  if (!c || !(await ask(`Удалить ${c.displayName} из друзей?`, { title: 'Удалить из друзей?', ok: 'Удалить', danger: true }))) return;
  try {
    await Api.del(`/contacts/${c.id}`);
    if (state.call?.peerId === c.id) hangup();
    state.contacts.delete(c.id);
    state.history.delete(c.id);
    selectContact(null);
  } catch (err) {
    toast(err.message);
  }
};

async function selectContact(id, { sovon = false } = {}) {
  // The key can be ready before the initial contact list. Do not mark the
  // chat read or change drafts until we can actually open it.
  if (id && !state.contacts.has(id)) {
    if (await resolveChatTarget({ contact: id })) return selectContact(id);
    return;
  }
  hideReactionWho();
  window.closeThread?.();
  window.SovonChat?.toggle(!id && sovon);
  state.view = 'home';
  state.selectedId = id;
  state.selectedRoomId = null;
  if (id) {
    openUnread(`dm:${id}`);
    readNotifsOf({ contact: id });
  } else state.newLine = null;
  roomComposer.openDraft(null);
  dmComposer.openDraft(id ? `dm:${id}` : null);
  // Открыли чат — на последнем сообщении, даже если в прошлый раз листали вверх
  $('messages').pendingSeek = null;
  returnToLatest(state.history.get(id));
  $('messages').stick = true;
  renderContacts();
  renderRooms();

  const contact = state.contacts.get(id);
  $('empty-state').classList.toggle('hidden', Boolean(contact));
  $('chat').classList.toggle('hidden', !contact);
  $('room-view').classList.add('hidden');
  renderHubChrome();
  window.sozvonGlassTabs?.refresh('rail');
  renderVoice();
  renderTyping();
  if (!contact) return;

  renderChatHeader();
  applyChatTheme();
  renderMessages();
  dmComposer.focus();

  if (!state.history.has(id)) await loadHistory(dmHistory(id));
}

function renderChatHeader() {
  const c = state.contacts.get(state.selectedId);
  if (!c) return;
  const av = $('peer-avatar');
  av.replaceChildren();
  av.dataset.profile = c.id;
  $('peer-name').dataset.profile = c.id;
  fillAvatar(av, c, presenceOf(c));
  $('peer-name').textContent = c.displayName;
  $('peer-status').textContent = `@${c.username} · ${STATUS[presenceOf(c)].sub.toLowerCase()}`;
  const busy = Boolean(state.call || state.incoming);
  $('call-btn').classList.toggle('hidden', state.call?.peerId === c.id);
  $('call-btn').disabled = !isAvailable(c) || busy;
  $('call-btn').title = !isAvailable(c) ? 'Друг не в сети' : busy ? 'Вы уже в звонке' : 'Звонок — камеру и экран можно включить во время разговора';
}

// ---------- Сообщения ----------

function renderMessages() {
  const peerId = state.selectedId;
  renderMessageList(
    $('messages'),
    state.history.get(peerId) || [],
    state.history.has(peerId),
    'Здесь пока пусто. Напишите что-нибудь или позвоните!',
    // В личной переписке удалить можно только своё
    {
      chat: { kind: 'dm', peerId },
      canDelete: (m) => m.fromId === state.me.id,
      remove: (m) => Api.del(`/messages/${peerId}/${m.id}`),
      history: peerId ? dmHistory(peerId) : null,
    }
  );
  refreshPinned({ kind: 'dm', peerId });
}

/** Сообщение удалили (здесь или на другом устройстве) — убираем из истории и с экрана */
function dropMessage(history, key, id) {
  const list = history.get(key);
  if (!list) return false;
  const visible = visibleHistory(list);
  let removed = false;
  for (const rows of new Set([list, visible])) {
    const index = rows.findIndex(m => m.id === id);
    if (index >= 0) {
      rows.splice(index, 1);
      removed = true;
    }
  }
  if (!visible.length) returnToLatest(list);
  return removed;
}

// ---------- Реакции, правка и закреп ----------

const QUICK_REACTIONS = [
  '👍', '❤️', '😂', '🎉', '😮', '😢', '🔥', '👀',
  '😍', '🤔', '😅', '😡', '🥳', '😴', '🤝', '👏',
  '💪', '🙏', '✅', '❌', '⭐', '💯', '🚀', '☕',
  '🍻', '🎮', '🎧', '🐱', '🐶', '🌟', '💡', '🥲',
  '😎', '🤯', '🥶', '🤗', '😇', '🙃', '😜', '🤪',
  '🥰', '😱', '🤤', '🤑', '🧠', '🫡', '🍕', '🎂',
  '💩',
];

/** Адрес действия над сообщением: личный чат или комната */
function chatPath(chat, m, tail = '') {
  return chat.kind === 'dm'
    ? `/messages/${chat.peerId}/${m.id}${tail}`
    : `/rooms/${chat.roomId}/messages/${m.id}${tail}`;
}

function refreshChat(chat) {
  if (chat.kind === 'dm' && state.selectedId === chat.peerId) renderMessages();
  else if (chat.kind === 'room' && state.selectedRoomId === chat.roomId) renderRoomMessages();
}

async function toggleReaction(m, chat, emoji) {
  try {
    m.reactions = await Api.post(chatPath(chat, m, '/reactions'), { emoji });
    refreshChat(chat);
  } catch (err) {
    toast(err.message);
  }
}

let reactionPop = null;

function closeReactionPicker() {
  if (reactionPop) {
    reactionPop.release();
    reactionPop.remove();
    reactionPop = null;
  }
}

function openReactions(m, chat, anchor, keyboard = false) {
  if (reactionPop?.anchor === anchor) {
    if (keyboard) reactionPop.querySelector('button')?.focus();
    return;
  }
  closeReactionPicker();
  const pop = document.createElement('div');
  pop.className = 'reaction-pop';
  window.mediaPicker?.close();
  if (chat.kind === 'room') hubMedia.reactions(pop,chat.roomId,token => {
    closeReactionPicker();
    toggleReaction(m,chat,token);
  });
  for (const emoji of QUICK_REACTIONS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = emoji;
    b.onclick = (e) => {
      e.stopPropagation();
      closeReactionPicker();
      toggleReaction(m, chat, emoji);
    };
    pop.append(b);
  }
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
  const below = innerHeight-r.bottom-14;
  const above = r.top-14;
  const up = below < pop.offsetHeight && above > below;
  pop.style.maxHeight = Math.min(pop.offsetHeight,Math.max(48,up?above:below))+'px';
  pop.style.top = (up ? r.top-pop.offsetHeight-6 : r.bottom+6)+'px';
  reactionPop = pop;
  pop.anchor = anchor;
  anchor.setAttribute('aria-expanded','true');
  const controller = new AbortController();
  const options = {signal:controller.signal};
  let timer;
  const stay = () => clearTimeout(timer);
  const leave = e => {
    if (e.pointerType === 'touch') return;
    stay();
    timer = setTimeout(() => {
      if (pop === reactionPop && !pop.matches(':hover') && !anchor.matches(':hover')) closeReactionPicker();
    },150);
  };
  for (const element of [anchor,pop]) {
    element.addEventListener('pointerenter',stay,options);
    element.addEventListener('pointerleave',leave,options);
  }
  const scroller = anchor.closest('.messages, .thread-list');
  scroller?.addEventListener('scroll',closeReactionPicker,options);
  window.addEventListener('resize',closeReactionPicker,options);
  window.addEventListener('blur',closeReactionPicker,options);
  pop.release = () => {
    controller.abort();
    stay();
    anchor.setAttribute('aria-expanded','false');
  };
  if (keyboard) pop.querySelector('button')?.focus();
}

document.addEventListener('click', e => {
  if (!reactionPop?.contains(e.target)) closeReactionPicker();
});

/** Пересылка: расшифрованный текст шифруем заново ключом целевой переписки — сервер не участвует */
const forwardOrigin = (user) => ({
  displayName: user?.displayName || '?',
  avatarColor: user?.avatarColor || '#555',
  avatarUrl: user?.avatarUrl || null,
});

async function forwardMessage(m) {
  const { text = '', files: originals = [], preview = null, forward: earlier = null } = m.plain || {};
  if (!text && !originals.length) return toast('Это сообщение нельзя переслать');
  // Переслали пересланное — автором остаётся первый
  const forward = earlier || forwardOrigin(userById(m.fromId));
  const target = await pickForwardTarget();
  if (!target) return;
  try {
    const conv = target.kind === 'dm' ? dmConvOf(target.id) : roomConvOf(target.id);
    // Вложение принадлежит одному сообщению и зашифровано своим ключом: в новую переписку уходит его копия
    const files = await Promise.all(originals.map(forwardFile));
    const { body, plain } = await encryptOutgoing(conv, { text, files, preview, forward });
    if (target.kind === 'dm') addMessage({ ...(await Api.post(`/messages/${target.id}`, body)), plain });
    else addRoomMessage({ ...(await Api.post(`/rooms/${target.id}/messages`, body)), plain });
    toast(`Переслано: ${target.name}`);
  } catch (err) {
    toast(err.message);
  }
}

/** Копия вложения для пересылки: расшифрованный файл загружается заново, новым ключом */
async function forwardFile(a) {
  const blob = await (await fetch(await decryptedFileUrl(a))).blob();
  return uploadEncrypted(new File([blob], a.name, { type: a.mime }), () => {}).done;
}

function pickForwardTarget() {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal';
    wrap.innerHTML = `
      <div class="modal-card forward-card">
        <h3>Переслать сообщение</h3>
        <input class="forward-search" type="search" placeholder="Кому переслать" />
        <div class="forward-list"></div>
        <div class="row"><span class="spacer"></span><button type="button" class="btn" data-cancel>Отмена</button></div>
      </div>`;
    const list = wrap.querySelector('.forward-list');
    const items = [
      ...[...state.contacts.values()].map((u) => ({ kind: 'dm', id: u.id, name: u.displayName, sub: 'личный чат' })),
      ...[...state.rooms.values()].map((r) => ({ kind: 'room', id: r.id, name: r.name, sub: 'комната' })),
    ];
    const finish = (value) => {
      wrap.remove();
      resolve(value);
    };
    const draw = (filter = '') => {
      list.replaceChildren();
      const found = items.filter((i) => i.name.toLowerCase().includes(filter.trim().toLowerCase()));
      for (const item of found) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'forward-item';
        const name = document.createElement('span');
        name.textContent = item.name;
        const sub = document.createElement('span');
        sub.className = 'forward-sub';
        sub.textContent = item.sub;
        b.append(name, sub);
        b.onclick = () => finish(item);
        list.append(b);
      }
      if (!found.length) list.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Никого не нашли' }));
    };
    wrap.querySelector('[data-cancel]').onclick = () => finish(null);
    wrap.onclick = (e) => e.target === wrap && finish(null);
    wrap.querySelector('.forward-search').oninput = (e) => draw(e.target.value);
    draw();
    document.body.append(wrap);
    wrap.querySelector('.forward-search').focus();
  });
}

/** Начать ответ: цитата попадёт внутрь шифрованного конверта */
function startReply(m, chat) {
  setReplyDraft({ id: m.id, fromId: m.fromId, text: m.plain?.text || '' }, chat);
}

/** Правка — в поле ввода чата (полоса «Изменение сообщения» над ним), см. startEdit в composer.js */
function editMessage(m, chat) {
  startEdit(m, chat);
}

/** Сохранить правку: новый конверт с новым текстом, сервер текста не видит */
async function saveEdit(m, chat, next) {
  const text = next.trim();
  const { files = [], preview = null, reply = null, forward = null } = m.plain || {};
  // Без текста может остаться только сообщение с вложением
  if ((!text && !files.length) || text === m.plain?.text) return;
  const conv = chat.kind === 'dm' ? dmConvOf(chat.peerId) : roomConvOf(chat.roomId);
  // Конверт заменяется целиком: файлы (их ключи только здесь), цитата и превью должны перейти в новый
  const { body, plain } = await encryptOutgoing(conv, { text, files, preview, reply, forward });
  Object.assign(m, await Api.patch(chatPath(chat, m), { enc: body.enc }), { plain });
  refreshChat(chat);
}

async function togglePin(m, chat) {
  try {
    // Значение запоминаем заранее: событие от сервера может прийти раньше ответа
    const pinned = !m.pinned;
    if (pinned) await Api.put(chatPath(chat, m, '/pin'), {});
    else await Api.del(chatPath(chat, m, '/pin'));
    m.pinned = pinned;
    refreshChat(chat);
    refreshPinned(chat);
  } catch (err) {
    toast(err.message);
  }
}

/** Текст сообщения из уже расшифрованной истории — для полосы закрепа */
function loadedText(chat, id) {
  const list = chat.kind === 'dm' ? state.history.get(chat.peerId) : state.roomHistory.get(chat.roomId);
  const found = historyMessage(list, id);
  return found ? { fromId: found.fromId, text: messageView(found).text || '' } : null;
}

async function refreshPinned(chat) {
  const chatId = chat.kind === 'dm' ? Number(chat.peerId) : Number(chat.roomId);
  const bar = $(chat.kind === 'dm' ? 'chat-pinned' : 'room-pinned');
  if (!bar) return;
  const request = {};
  const session = state.historyEnd;
  const active = () => bar.pinRequest === request && session === state.historyEnd &&
    (chat.kind === 'dm' ? state.selectedId : state.selectedRoomId) === chatId;
  bar.pinRequest = request;
  if (bar.dataset.chat !== chat.kind + ':' + chatId) {
    bar.dataset.chat = chat.kind + ':' + chatId;
    bar.classList.add('hidden');
    bar.replaceChildren();
    bar.onclick = null;
  }
  if (!Number.isSafeInteger(chatId) || chatId <= 0) {
    bar.classList.add('hidden');
    bar.replaceChildren();
    bar.onclick = null;
    return;
  }
  const path = chat.kind === 'dm' ? `/messages/${chat.peerId}/pins` : `/rooms/${chat.roomId}/pins`;
  let list = [];
  try {
    list = await Api.get(path);
  } catch {
    list = [];
  }
  if (!active()) return;
  if (!list.length) {
    bar.classList.add('hidden');
    bar.replaceChildren();
    bar.onclick = null;
    return;
  }
  const first = list[0];
  const known = loadedText(chat, first.id) || { fromId: first.fromId, text: '' };
  const author = userById(known.fromId) || { displayName: '?' };
  const label = document.createElement('b');
  label.textContent = 'Закреплено';
  const text = document.createElement('span');
  text.className = 'pin-text';
  text.textContent = `${author.displayName}: ${known.text || 'сообщение'}`;
  const unpin = document.createElement('button');
  unpin.type = 'button';
  unpin.className = 'unpin';
  unpin.title = 'Открепить';
  unpin.textContent = '×';
  unpin.onclick = (e) => {
    e.stopPropagation();
    togglePin(first, chat);
  };
  bar.replaceChildren(label, text, unpin);
  bar.classList.remove('hidden');
  bar.onclick = () => jumpToMessage($(chat.kind === 'dm' ? 'messages' : 'room-messages'), first.id) || toast(`${author.displayName}: ${known.text || 'сообщение'}`);
}

/** Открываем фрагмент истории вокруг закрепа, цитаты или уведомления. */
async function seekMessage(box, id) {
  return window.SozvonMessageSeek.seek(box, id, jumpToMessage, () => toast('Сообщение удалено'));
}

/** Пролистать ленту к сообщению и подсветить его; false — перейти некуда */
function jumpToMessage(box, id) {
  const row = box?.querySelector(`[data-msg-id="${id}"]`);
  if (!row) {
    if (!box?.seekHistory) return false;
    seekMessage(box, id);
    return true;
  }
  box.pendingSeek = null;
  const isMessageFeed = box.id === 'messages' || box.id === 'room-messages';
  // Прокручиваем только саму ленту. scrollIntoView мог утащить за собой
  // горизонтальную прокрутку всего окна, из-за чего интерфейс уезжал вбок.
  const boxRect = box.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const target = box.scrollTop + (rowRect.top - boxRect.top) - (box.clientHeight - rowRect.height) / 2;
  box.scrollTop = Math.max(0, Math.min(target, box.scrollHeight - box.clientHeight));
  if (isMessageFeed) {
    // У короткой ленты scrollTop не меняется и событие scroll не придёт.
    jumpBar(box);
    box.stick = !box.feed?.detached && nearBottom(box);
    box.userScrolled = true;
    syncJumpBar(box);
  }
  row.classList.remove('msg-flash');
  void row.offsetWidth;
  row.classList.add('msg-flash');
  clearTimeout(row.flashTimeout);
  row.flashTimeout = setTimeout(() => row.classList.remove('msg-flash'), 1800);
  return true;
}

// Корзина у сообщения: Shift — удалить сразу, без вопроса
async function deleteMessage(m, remove, skipConfirm) {
  const threadReplies = !m.threadRoot ? Number(m.replies || 0) : 0;
  const warning = threadReplies > 0
    ? `При удалении корня также удалятся ответы обсуждения: ${threadReplies}. Это нельзя отменить.`
    : 'Его больше не увидит никто. Совет: с Shift сообщение удаляется сразу, без этого вопроса.';
  if (!skipConfirm && !(await ask(warning, { title: 'Удалить сообщение?', ok: 'Удалить', danger: true }))) return;
  try {
    await remove(m);
  } catch (err) {
    toast(err.message);
  }
}

// Что уже было на экране в каждой ленте: анимируем только новые сообщения той же переписки,
// а не всю ленту при каждой перерисовке и не чужую переписку при переключении

/** Данные цитаты ответа: снимок из конверта, иначе — сообщение из загруженной ленты */
function replyOf(m, list) {
  const snap = m.plain?.reply;
  const id = snap?.id || m.replyTo;
  if (!id) return null;
  const source = snap || list.find((x) => x.id === id);
  if (!source) return null;
  return { id, fromId: source.fromId, text: source.text || '' };
}

function replyQuote(reply) {
  const user = userById(reply.fromId) || { displayName: '?', avatarColor: '#555' };
  const el = document.createElement('div');
  el.className = 'msg-reply';
  const name = document.createElement('b');
  name.textContent = user.displayName;
  name.style.color = user.nameColor || user.avatarColor;
  const text = document.createElement('span');
  text.textContent = reply.text || 'вложение';
  el.append(makeAvatar(user, undefined, 'micro'), name, text);
  el.onclick = (e) => {
    e.stopPropagation();
    jumpToMessage(el.closest('.messages'), reply.id);
  };
  return el;
}

/** «Переслано от …» над пересланным сообщением */
function forwardMark(origin) {
  const el = document.createElement('div');
  el.className = 'msg-forward';
  el.innerHTML = '<svg viewBox="0 0 24 24"><path d="M15 14 20 9l-5-5"/><path d="M20 9h-9a7 7 0 0 0-7 7v3"/></svg>';
  const label = document.createElement('span');
  label.textContent = 'Переслано от';
  const name = document.createElement('b');
  name.textContent = origin.displayName;
  el.append(label, makeAvatar(origin, undefined, 'micro'), name);
  return el;
}

function chatMediaVersion(chat) {
  const hub = chat?.kind === 'room' && hubById(roomById(chat.roomId)?.hubId);
  return hub ? [hub.packs?.map(p=>p.id),hub.emojis?.map(e=>e.id)] : null;
}

function reactionsView(m, chat) {
  if (!m.reactions?.length) return null;
  const row = document.createElement('div');
  row.className = 'msg-reactions';
  for (const r of m.reactions) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `reaction-chip${r.mine ? ' mine' : ''}`;
    const icon = chat?.kind === 'room' && /^(e|p):/.test(r.emoji)
      ? hubMedia.reactionIcon(hubById(roomById(chat.roomId)?.hubId),r.emoji) : null;
    if (chat?.kind === 'room' && /^(e|p):/.test(r.emoji) && !icon) continue;
    chip.append(icon || r.emoji, ' ' + r.count);
    chip.setAttribute('aria-label', r.mine ? 'Убрать реакцию' : 'Поставить реакцию');
    chip.dataset.emoji = r.emoji;
    chip.setAttribute('aria-pressed',String(!!r.mine));
    if (chat) chip.onclick = event => {
      event.stopPropagation();
      hideReactionWho();
      chip.disabled = true;
      toggleReaction(m,chat,r.emoji).finally(() => { chip.disabled = false; });
    };
    row.append(chip);
  }
  return row.childElementCount ? row : null;
}

// ---------- Кто поставил реакцию ----------
// Слушаем ленту целиком: она перерисовывается, пока мышь стоит на реакции

const WHO_DELAY_MS = 250;
const WHO_MAX_NAMES = 10;
let whoTimer = null;
let whoChip = null;

function hideReactionWho() {
  clearTimeout(whoTimer);
  whoChip = null;
  $('reaction-who').classList.add('hidden');
  $('reaction-who').textContent = '';
}

function whoNames(users) {
  const names = users.map((u) => u.displayName);
  const rest = names.length - WHO_MAX_NAMES;
  return rest > 0 ? `${names.slice(0, WHO_MAX_NAMES).join(', ')} и ещё ${rest}` : names.join(', ');
}

async function showReactionWho(chip, chat) {
  const m = chip.closest('.msg')?.message;
  if (!m) return;
  const list = await Api.get(chatPath(chat, m, '/reactions')).catch(() => null);
  if (whoChip !== chip || !chip.isConnected || !reactionsOpen(chat)) return;
  const users = list?.find((r) => r.emoji === chip.dataset.emoji)?.users;
  if (!users?.length) return;
  const box = $('reaction-who');
  box.textContent = `${chip.querySelector('img')?.alt || chip.dataset.emoji} ${whoNames(users)}`;
  box.classList.remove('hidden');
  const r = chip.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - size.width - 8))}px`;
  box.style.top = `${Math.max(8, r.top - size.height - 6)}px`;
}

/** Видно ли в этом чате, кто поставил: в канале это выключается в настройках */
function reactionsOpen(chat) {
  if (chat.kind === 'dm') return state.selectedId === chat.peerId;
  const room = roomById(chat.roomId);
  if (!room || state.selectedRoomId !== chat.roomId) return false;
  return !room.hubId || hubById(room.hubId)?.reactionsVisible === true;
}

function watchReactionChips(feedId, chatOf) {
  const hover = (e) => {
    const chip = e.target.closest('.reaction-chip');
    if (chip === whoChip) return;
    hideReactionWho();
    const chat = chatOf();
    if (!chip || !reactionsOpen(chat)) return;
    whoChip = chip;
    whoTimer = setTimeout(() => showReactionWho(chip, chat), WHO_DELAY_MS);
  };
  $(feedId).addEventListener('mouseover', hover);
  $(feedId).addEventListener('mousemove', hover);
  $(feedId).addEventListener('mouseleave', hideReactionWho);
  $(feedId).addEventListener('click', hideReactionWho);
}
watchReactionChips('messages', () => ({ kind: 'dm', peerId: state.selectedId }));
watchReactionChips('room-messages', () => ({ kind: 'room', roomId: state.selectedRoomId }));

// Лента сообщений: и для чата с другом, и для комнаты. Строка живёт, пока не поменялась: перестроить всю ленту значит
// сбросить выделение, остановить видео, а пока картинки заново узнают размер — сдвинуть текст под глазами читателя

/**
 * Участники обсуждения под сообщением канала. Сервер обычно присылает их сразу,
 * но если данных не оказалось (например, сообщение пришло событием) — подтягиваем
 * один раз, чтобы аватарки были видны без открытия треда
 */
function ensureThreadUsers(m, chat) {
  if (!chat?.roomId || m.threadUsers?.length || m._threadUsersLoaded || !Number(m.replies || 0)) return;
  m._threadUsersLoaded = true;
  Api.get(`/rooms/${chat.roomId}/messages/${m.id}/thread`)
    .then((rows) => {
      const ids = [...new Set((rows || []).map((r) => r.fromId))];
      m.threadUsers = ids.slice(0, 5);
      m.threadUserCount = ids.length;
      if (state.selectedRoomId === chat.roomId && typeof renderRoomMessages === 'function') renderRoomMessages();
    })
    .catch(() => {
      m._threadUsersLoaded = false;
    });
}

/** Строка сообщения; shown — та же строка, уже показанная в ленте (вернётся она же, если ничего не поменялось) */
function messageRow(m, prev, list, actions, shown, fresh) {
  const newDay = !prev || formatDay(prev.createdAt) !== formatDay(m.createdAt);
  const base = userById(m.fromId) || { displayName: '?', avatarColor: '#555' };
  // В комнате у человека может быть своё имя в канале — показываем его
  const nick = actions.chat?.kind === 'room' ? channelNickOf(m.fromId, actions.chat.roomId) : null;
  const author = nick ? { ...base, displayName: nick } : base;
  const reply = replyOf(m, list);
  // У ответа своя дуга к аватарке, поэтому он всегда начинает новую группу
  const forum = actions?.forum && !m.threadRoot && actions.scope !== 'thread';
  const continued = !forum && !reply && !newDay && prev.fromId === m.fromId && m.createdAt - prev.createdAt < 5 * 60_000;

  const look = JSON.stringify([
    continued, forum,
    m.createdAt,
    m.editedAt,
    m.reactions,
    m.reactions?.some(r=>/^(e|p):/.test(r.emoji)) && chatMediaVersion(actions.chat),
    m.pinned,
    // Счётчик и участники обсуждения: без них строка кэшировалась со старым
    // «Обсуждение · 4», хотя в данных уже 5 ответов.
    m.replies,
    m.threadUserCount,
    m.threadUsers?.join(','),
    reply,
    mentionsMe(m),
    actions.canDelete(m),
    author.displayName,
    author.nameColor,
    author.avatarColor,
    author.avatarUrl,
    // Событие в сообщении: ответы участников меняются — карточку нужно перерисовать
    m.plain?.eventId ? JSON.stringify(roomById(m.roomId)?.events?.find((e) => e.id === m.plain.eventId)?.responses || null) : '',
  ]);
  const reason = actions.owlFlags?.get(m.id);
  const text = JSON.stringify([m.text, m.plain, m.attachments, m.preview, reason]);
  if (shown?.look === look && shown.text === text) {
    shown.row.message = m;
    return shown;
  }

  const row = document.createElement('div');
  row.className = `msg${continued ? ' cont' : ''}${fresh ? ' msg-new' : ''}`;
  row.dataset.msgId = m.id;
  if (mentionsMe(m)) row.classList.add('mentions-me');
  if (m.mentionAll) row.classList.add('mentions-all');
  // Для меню по правой кнопке: само сообщение и что с ним можно сделать в этой ленте
  row.message = m;
  row.actions = actions;
  if (reply) {
    row.classList.add('has-reply');
    row.append(replyQuote(reply));
  }
  const avatar = makeAvatar(author);
  if (author.id) avatar.dataset.profile = author.id;
  row.append(avatar);
  const body = document.createElement('div');
  body.className = 'msg-body';
  if (!continued) {
    const head = document.createElement('div');
    head.className = 'msg-head';
    const name = document.createElement('b');
    name.textContent = author.displayName;
    name.style.color = author.nameColor || author.avatarColor;
    if (author.id) name.dataset.profile = author.id;
    const time = document.createElement('time');
    time.textContent = formatTime(m.createdAt);
    head.append(name, time);
    body.append(head);
  }
  if (m.plain?.forward) body.append(forwardMark(m.plain.forward));
  // Реакция или закреп меняют только строку: содержимое (картинки, идущее видео) остаётся тем же
  const content = shown?.text === text ? shown.content : (m.roomId && window.RoomAssistant ? window.RoomAssistant.content(m,reason) : messageContent(m));
  body.append(content);
  if (m.editedAt) {
    const edited = document.createElement('span');
    edited.className = 'msg-edited';
    edited.textContent = '(изменено)';
    body.append(edited);
  }
  const chips = reactionsView(m, actions.chat);
  if (chips) body.append(chips);
  row.append(body);
  if (actions?.chat?.kind === 'room' && (forum || Number(m.replies || 0) > 0 || m.threadUsers?.length)) {
    if (m.replies) ensureThreadUsers(m, actions.chat);
    const rowEl = document.createElement('div');
    rowEl.className = 'msg-thread-row';
    if (m.threadUsers?.length) {
      const strip = document.createElement('div');
      strip.className = 'thread-people';
      for (const uid of m.threadUsers) {
        const u = typeof userById === 'function' ? userById(uid) : null;
        if (u && typeof makeAvatar === 'function') strip.append(makeAvatar(u, typeof presenceOf === 'function' ? presenceOf(u) : undefined, 'small'));
      }
      if (m.threadUserCount > m.threadUsers.length) {
        const more = document.createElement('span');
        more.className = 'thread-more';
        more.textContent = '+\u2009' + (m.threadUserCount - m.threadUsers.length);
        strip.append(more);
      }
      rowEl.append(strip);
    }
    // Внутри обсуждения ссылки «Обсуждение · N» быть не должно: второго треда не существует
    if ((forum || Number(m.replies || 0) > 0) && actions.scope !== 'thread') {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'msg-thread-link';
      link.textContent = forum ? (m.replies ? 'Ответы · ' + m.replies : 'Обсудить тему') : 'Обсуждение · ' + m.replies;
      link.onclick = (e) => {
        e.stopPropagation();
        openThread(m, actions.chat);
      };
      rowEl.append(link);
    }
    body.append(rowEl);
  }
  if (actions?.chat) {
    const tools = document.createElement('div');
    tools.className = 'msg-tools';
    const tool = (title, svg, fn, extra = '') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `msg-tool${extra}`;
      b.title = title;
      b.innerHTML = svg;
      b.onclick = fn;
      tools.append(b);
    };
    // В обсуждении ответ уходит в обсуждение, а не в общий чат
    const inThread = actions.scope === 'thread' || Boolean(tools.closest?.('.thread-panel'));
    tool('Ответить', '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h9a7 7 0 0 1 7 7v3"/></svg>', (e) => {
      e.stopPropagation();
      if (inThread && typeof window.replyInThread === 'function') {
        window.replyInThread(row.message, actions.chat);
        return;
      }
      if (forum) return openThread(row.message, actions.chat);
      startReply(row.message, actions.chat);
    });
    // Внутри обсуждения нельзя завести ещё одно обсуждение
    if (actions.chat.kind === 'room' && !inThread && !forum)
      tool('Обсудить сообщение', '<svg viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>', (e) => {
        e.stopPropagation();
        openThread(row.message, actions.chat);
      }, ' thread');
    // Пересылка и закреп — только для ленты канала, не для обсуждения
    if (!inThread)
      tool('Переслать', '<svg viewBox="0 0 24 24"><path d="M15 14 20 9l-5-5"/><path d="M20 9h-9a7 7 0 0 0-7 7v3"/></svg>', (e) => {
        e.stopPropagation();
        forwardMessage(row.message);
      });
    tool('Реакция', '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 14a4 4 0 0 0 8 0"/><path d="M9 9h.01M15 9h.01"/></svg>', (e) => {
      e.stopPropagation();
      openReactions(row.message, actions.chat, e.currentTarget, e.detail===0);
    }, ' msg-react');
    const trigger=tools.lastElementChild;
    trigger.setAttribute('aria-label','Реакция');
    trigger.setAttribute('aria-expanded','false');
    trigger.onpointerenter = e => {
      if (e.pointerType === 'mouse' && !e.buttons) openReactions(row.message,actions.chat,trigger);
    };
    if (m.fromId === state.me.id)
      tool('Изменить', '<svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>', (e) => {
        e.stopPropagation();
        if (typeof window.editThreadMessage === 'function' && (inThread || tools.closest?.('.thread-panel'))) {
          window.editThreadMessage(row.message, actions.chat);
          return;
        }
        editMessage(row.message, actions.chat);
      });
    if (!inThread)
      tool(
        m.pinned ? 'Открепить' : 'Закрепить',
        '<svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 4 4H6l4-4z"/><path d="M12 14v6"/></svg>',
        (e) => {
          e.stopPropagation();
          togglePin(row.message, actions.chat);
        },
        ' pin'
      );
    if (actions.canDelete(m))
      tool('Удалить (с Shift — без вопроса)', '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>', (e) => {
        deleteMessage(row.message, actions.remove, e.shiftKey);
      }, ' danger');
    row.append(tools);
  }
  // Если у сообщения есть обсуждение — клик по нему открывает тред,
  // а не требует попасть в маленькую иконку на панели действий.
  if (actions?.chat?.kind === 'room' && Number(m.replies || 0) > 0 && actions.scope !== 'thread') {
    row.classList.add('msg-has-thread');
    row.title = 'Открыть обсуждение';
    row.onclick = (e) => {
      if (String(window.getSelection?.() || '').trim()) return;
      const target = e.target;
      if (
        target.closest(
          'a, button, input, textarea, select, video, audio, img, .avatar, .msg-tools, .msg-thread-link, .reaction-chip, .msg-embed, .msg-image, .attachment, .link-card'
        )
      )
        return;
      if (typeof openThread === 'function') openThread(m, actions.chat);
    };
  }
  return { row, look, text, content };
}

/** Последние сообщения и выбранный участок истории используют одну ленту. */
function renderMessageList(box, list, loaded, emptyText, actions) {
  jumpBar(box);
  const conv = `${actions.chat.kind}:${actions.chat.peerId ?? actions.chat.roomId}`;
  const same = box.feed?.conv === conv;
  if (!same) box.feed = { conv, rows: new Map(), days: new Map(), last: 0 };
  const feed = box.feed;
  const h = actions.history;
  const live = list;
  list = visibleHistory(live);
  if (actions.chat.kind === 'room' && window.RoomAssistant) actions = {...actions,owlFlags:window.RoomAssistant.flags(actions.chat.roomId,list)};
  const reading = list !== live;
  const paging = reading || feed.detached;
  feed.detached = reading;
  feed.history = h;
  box.older = h ? () => loadOlder(h) : null;
  box.seekHistory = h ? (target, active) => seekHistory(h, target, active) : null;
  const isNew = (m) => same && !paging && m.id > feed.last;
  // Ту же переписку листают вверх — стоим на месте. Внизу ли человек, решает только его прокрутка (box.stick), а не
  // высота ленты: картинки и превью догружаются позже. Своё новое сообщение — всегда вниз, к нему
  const sentNow = list.some((m) => isNew(m) && m.fromId === state.me.id);
  if (reading) {
    box.stick = false;
    box.userScrolled = true;
  }
  const keepScroll = same && !box.stick && !sentNow;

  if (!list.length) {
    // Пустая переписка — Совон; пока грузим — просто «Загрузка…»
    if (!loaded && h && historyFailed(h)) {
      const notice = Object.assign(document.createElement('div'), { className: 'hint', textContent: 'Не удалось загрузить историю. ' });
      const retry = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: 'Повторить' });
      retry.onclick = () => { if (h.open()) void loadHistory(h); };
      notice.append(retry);
      box.replaceChildren(notice);
    } else if (!loaded) {
      box.replaceChildren(Object.assign(document.createElement('div'), { className: 'hint', textContent: 'Загрузка…' }));
    } else if (box.firstElementChild?.dataset.emptyChat !== conv) {
      const empty = mascot('Здесь пока тихо', emptyText);
      empty.dataset.emptyChat = conv;
      box.replaceChildren(empty);
    }
    box.feed = null;
    jumpBar(box).classList.add('hidden');
    return;
  }

  // messageRow переносит содержимое из старых строк, в том числе картинки.
  // Запоминаем положение до первого переноса, пока старая лента ещё цела.
  const atTop = keepScroll && box.scrollTop === 0;
  const height = atTop ? box.scrollHeight : 0;
  const firstVisible = keepScroll && historyAnchor(box, new Set(list.map(m => m.id)));
  const anchorId = firstVisible && Number(firstVisible.dataset.msgId);
  const oldY = firstVisible && firstVisible.getBoundingClientRect().top;
  const nodes = [];
  const days = new Map();
  const rows = new Map();
  let prev = null;
  // Линия «Новые сообщения» — перед первым непрочитанным, пока чат открыт
  let line = state.newLine?.conv === conv ? list.find((m) => m.id > state.newLine.lastRead && m.fromId !== state.me.id) : null;
  for (const m of list) {
    const day = formatDay(m.createdAt);
    if (!prev || formatDay(prev.createdAt) !== day) {
      if (!feed.days.has(day)) {
        const dayRow = Object.assign(document.createElement('div'), { className: 'day' });
        dayRow.append(Object.assign(document.createElement('span'), { textContent: day }));
        feed.days.set(day, dayRow);
      }
      days.set(day, feed.days.get(day));
      nodes.push(feed.days.get(day));
    }
    if (m === line) {
      feed.line ??= Object.assign(document.createElement('div'), { className: 'new-line', textContent: 'Новые сообщения' });
      nodes.push(feed.line);
    }
    const shown = messageRow(m, prev, list, actions, feed.rows.get(m.id), isNew(m));
    rows.set(m.id, shown);
    nodes.push(shown.row);
    prev = m;
  }
  const bar = jumpBar(box);
  if (keepScroll && list.some(isNew)) bar.classList.add('fresh');
  feed.days = days;
  const returnButton = same && !box.stick && box.querySelector('#return-reading');
  if (returnButton) nodes.push(returnButton);
  feed.rows = rows;
  feed.last = list.at(-1).id;

  box.style.overflowAnchor = keepScroll ? 'auto' : '';
  let at = box.firstChild;
  for (const node of nodes) {
    if (node === at) at = at.nextSibling;
    else box.insertBefore(node, at);
  }
  while (at) {
    const next = at.nextSibling;
    at.remove();
    at = next;
  }
  const anchor = anchorId && rows.get(anchorId)?.row;
  if (anchor) {
    const delta = anchor.getBoundingClientRect().top - oldY;
    if (delta) box.scrollTop += delta;
  } else if (atTop) box.scrollTop = box.scrollHeight - height;
  if (!keepScroll) settleAtBottom(box);
  syncJumpBar(box);
  if (!paging && box.scrollTop < OLDER_ZONE_PX) box.older?.(); // экран не заполнен — листать нечего, догружаем сами
}

// Столько пикселей до верха ленты — пора догружать старые сообщения
const OLDER_ZONE_PX = 400;

const nearBottom = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 40;

/** Открыли чат: доводим ленту вниз несколько раз, пока вёрстка «доезжает» (шрифты, картинки, большой экран). Человек начал листать — не трогаем */
function settleAtBottom(box) {
  box.openAt = Date.now();
  box.userScrolled = false;
  stickToBottom(box);
  const settle = () => {
    if (box.userScrolled) return;
    if (box.stick || Date.now() - box.openAt < 1200) {
      box.stick = true;
      scrollDown(box);
    }
  };
  requestAnimationFrame(settle);
  setTimeout(settle, 120);
  setTimeout(settle, 420);
  setTimeout(settle, 900);
}

function stickToBottom(box) {
  box.stick = true;
  scrollDown(box);
}

/** Прокрутить вниз самим — и запомнить, куда поставили: это событие прокрутки не от человека */
function scrollDown(box) {
  box.scrollTop = box.scrollHeight;
  box.autoTop = box.scrollTop;
}

// «Перейти к последним»: полоса над полем ввода, пока ленту листают вверх; ниже есть новые — она яркая
function jumpBar(box) {
  if (box.jumpBar) return box.jumpBar;
  const bar = document.createElement('button');
  bar.type = 'button';
  bar.className = 'jump-bar hidden';
  bar.innerHTML = '<span></span><b>Перейти к последним <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12l7 7 7-7"/></svg></b>';
  bar.onclick = () => {
    box.pendingSeek = null;
    const h = box.feed?.history;
    if (h?.open() && box.feed.detached) {
      returnToLatest(h.map.get(h.key));
      box.stick = true;
      h.render();
    }
    stickToBottom(box);
    syncJumpBar(box);
    if (document.hasFocus() && h?.open()) readOpenChat();
  };
  box.after(bar);
  box.stick = true;
  // Прокрутку делает человек (колесо, полоса, клавиши) — запоминаем, внизу он или нет. Браузер присылает
  // событие и на нашу собственную прокрутку, причём с опозданием: к нему лента могла вырасти (картинка узнала
  // размер раньше «load»). Лента стоит там, куда её поставили мы, — человек не листал, решение не меняем
  box.addEventListener('scroll', () => {
    if (box.stick && box.scrollTop === box.autoTop) return;
    // Прокрутка не наша — значит человек листает сам, дожатие вниз прекращаем
    box.userScrolled = true;
    box.stick = !box.feed?.detached && nearBottom(box);
    box.style.overflowAnchor = box.stick ? '' : 'auto'; // читает историю — картинки выше экрана не должны двигать текст
    syncJumpBar(box);
    if (box.stick && document.hasFocus() && box.feed?.history?.open()) readOpenChat();
    if (box.scrollTop < OLDER_ZONE_PX) box.older?.();
    else if (box.feed?.detached && box.scrollHeight - box.scrollTop - box.clientHeight < OLDER_ZONE_PX)
      loadNewer(box.feed.history);
  });
  // Колесо, тач и клавиши — тоже «человек листает»
  for (const name of ['wheel', 'touchstart', 'touchmove', 'keydown']) {
    box.addEventListener(name, () => (box.userScrolled = true), { passive: true });
  }
  // Догрузилась картинка, видео или превью — если человек был внизу, держим его внизу
  const keepDown = () => box.stick && scrollDown(box);
  box.addEventListener('load', keepDown, true);
  box.addEventListener('loadedmetadata', keepDown, true);
  new ResizeObserver(keepDown).observe(box);
  // Превью ссылок, расшифрованные вложения и реакции дописываются в ленту позже, без «load»
  new MutationObserver(keepDown).observe(box, { childList: true, subtree: true });
  box.jumpBar = bar;
  return bar;
}

function syncJumpBar(box) {
  const bar = jumpBar(box);
  const atBottom = box.stick;
  if (atBottom) bar.classList.remove('fresh');
  bar.classList.toggle('hidden', atBottom);
  bar.firstChild.textContent = bar.classList.contains('fresh') ? 'Ниже новые сообщения' : 'Вы смотрите старые сообщения';
}

function addMessage(m) {
  const peerId = m.fromId === state.me.id ? m.toId : m.fromId;
  stopTyping(`dm:${peerId}`, m.fromId);
  let list = state.history.get(peerId);
  // При первом открытии начальная история ещё может загружаться; не теряем live-сообщение в этом окне.
  if (!list && state.selectedId === peerId) {
    list = [];
    state.history.set(peerId, list);
  }
  // Ответы параллельных отправок могут приходить не по ID; сохраняем серверный порядок и дедупликацию.
  m = addLiveMessage(dmHistory(peerId), m, $('messages'));
  const history = state.history;
  decryptMessages([m], dmConvOf(peerId)).then(() => {
    if (state.me && history === state.history) showNewMessage(m, peerId);
  });
}

function showNewMessage(m, peerId) {
  if (m.fromId === state.me.id) {
    if (peerId === state.selectedId) renderMessages();
    return;
  }

  const viewing = peerId === state.selectedId;
  if (viewing) renderMessages();
  const inHistory = viewing && readingAboveLatest();
  if (m.id <= (readThrough.get(`dm:${peerId}`) || 0)) return;
  if (viewing && document.hasFocus() && !inHistory) markRead(`dm:${peerId}`, m.id);
  else {
    if (!viewing || inHistory) state.unread.set(peerId, (state.unread.get(peerId) || 0) + 1);
    noteUnread(`dm:${peerId}`, m.id);
    renderContacts();
    renderRail();
    notify(state.contacts.get(peerId)?.displayName || 'Новое сообщение', messageSummary(m), { kind: 'message', open: { contact: peerId, message: m.id } });
  }
}

// ---------- События с сервера ----------

const END_REASONS = {
  declined: 'Собеседник отклонил звонок',
  timeout: 'Собеседник не ответил',
  hangup: 'Звонок завершён',
  disconnected: 'Собеседник отключился',
  'old-version': 'Это групповой звонок — обновите Созвон, чтобы к нему присоединиться',
};

// Почему не получилось позвать человека в звонок
const ADD_FAILED = {
  'not-contact': 'Позвать в звонок можно только друга',
  offline: 'не в сети',
  busy: 'уже разговаривает',
  full: 'В звонке уже 10 человек — больше не поместится',
  'old-version': 'У кого-то в звонке старая версия Созвона — пусть обновится, и тогда можно будет звать',
};

const UNAVAILABLE_REASONS = {
  offline: 'Друг не в сети',
  busy: 'Друг сейчас разговаривает',
  'not-contact': 'Этот человек не в списке друзей',
};

function handleEvent(msg) {
  switch (msg.type) {
    case 'moderation:notification':
      return window.receiveModerationNotification?.(msg.notification);
    case 'presence':
      return updateUser(msg.userId, { online: msg.online, status: msg.status || (msg.online ? 'online' : 'offline') });
    case 'me:status':
      return onMyStatus(msg.status);
    case 'contact:added':
      // accepted — это вы сами приняли заявку (с этого или другого устройства)
      dropRequest(msg.user.id);
      state.contacts.set(msg.user.id, msg.user);
      renderContacts();
      if (!msg.accepted)
        notify('Новый друг', `${msg.user.displayName} принял(а) вашу заявку в друзья`, { kind: 'friend', open: { contact: msg.user.id } });
      return;
    case 'sovon:history':
      return window.SovonChat?.sync();
    case 'friend:request':
      return onFriendRequest(msg.user);
    case 'friend:request:removed':
      return onFriendRequestRemoved(msg.userId);
    case 'contact:removed':
      state.contacts.delete(msg.userId);
      state.history.delete(msg.userId);
      if (state.selectedId === msg.userId) selectContact(null);
      else renderContacts();
      return;
    case 'chat:theme':
      return onChatTheme(msg);
    case 'chat:wallpaper':
      return onChatWallpaper(msg);
    case 'user:updated':
      if (msg.user.id === state.me.id) {
        // Свой профиль (с этого или другого устройства): и себя, и свои копии в участниках комнат и каналов
        Object.assign(state.me, msg.user);
        renderMe();
        renderVoice();
      } else onUserKey(msg.user);
      return updateUser(msg.user.id, msg.user);
    case 'read':
      return receiveRead(msg.conv, msg.lastId);
    case 'typing':
      return showTyping(msg);
    case 'key-backup:updated':
      return pendingBackup?.refresh();
    case 'keys:updated':
      return refreshConv(msg.conv);
    case 'message':
      return addMessage(msg.message);
    case 'message:deleted': {
      const peerId = msg.fromId === state.me.id ? msg.toId : msg.fromId;
      if (dropMessage(state.history, peerId, msg.id) && peerId === state.selectedId) renderMessages();
      return;
    }
    case 'message:edited': {
      const peerId = msg.message.fromId === state.me.id ? msg.message.toId : msg.message.fromId;
      const found = replaceEditedMessage(state.history.get(peerId), msg.message);
      if (found) {
        decryptMessages([found], dmConvOf(peerId)).then(() => {
          if (peerId === state.selectedId) renderMessages();
        });
      }
      return;
    }
    case 'message:reactions': {
      const found = historyMessage(state.history.get(msg.peerId), msg.id);
      if (found) found.reactions = msg.reactions;
      if (msg.peerId === state.selectedId) renderMessages();
      return;
    }
    case 'message:pinned': {
      const found = historyMessage(state.history.get(msg.peerId), msg.id);
      if (found) found.pinned = msg.pinned;
      if (msg.peerId === state.selectedId) {
        renderMessages();
      }
      return;
    }
    case 'call:incoming':
      return onIncoming(msg);
    case 'call:ringing':
    case 'call:unavailable':
      return onInviteResult(msg);
    case 'call:accepted':
      if (state.call?.callId !== msg.callId) return;
      tone.stop();
      state.call.phase = 'connecting';
      state.call.session.addPeer(state.call.peerId, true);
      renderVoice();
      return;
    case 'call:ended':
      return onCallEnded(msg);
    case 'call:resumed': {
      // Сервер подтвердил: мы снова в том же звонке, разговор продолжается
      const c = state.call;
      if (c?.callId !== msg.callId) return;
      clearTimeout(c.resumeTimer);
      c.resumeTimer = null;
      if (c.phase === 'reconnecting') c.phase = c.connectedAt ? 'connected' : 'connecting';
      renderVoice();
      renderChatHeader();
      return;
    }
    case 'signal':
      // from есть у сервера 2.2+; без него сигнал — от единственного собеседника
      if (state.call?.callId === msg.callId) state.call.session.handleSignal(msg.from ?? state.call.peerId, msg.data);
      return;
    case 'call:joined':
      return onCallJoined(msg);
    case 'call:member':
      return onCallMember(msg);
    case 'call:add:failed': {
      const who = userById(msg.to)?.displayName || 'Друг';
      const text = ADD_FAILED[msg.reason] || 'Не удалось позвать';
      return toast(/^[а-яё]/.test(text) ? `${who} ${text}` : text);
    }
    default:
      if (msg.type.startsWith('room:') || msg.type.startsWith('event:')) handleRoomEvent(msg);
      else if (msg.type.startsWith('hub:')) handleHubEvent(msg);
  }
}

// ---------- Звонки один на один ----------

function newCall(peer, callId, phase) {
  // people — все, кто в звонке или кому звонят: имена и аватарки для плиток
  const call = { peerId: peer.id, peer: { ...peer }, people: new Map([[peer.id, peer]]), callId, phase, connectedAt: null, failTimer: null };
  // Сигналы уходят, только когда сервер уже выдал номер звонка; to — кому из участников
  call.session = newSession((id, data) => call.callId && socket?.send({ type: 'signal', callId: call.callId, to: id, data }));
  state.call = call;
  renderVoice();
  renderChatHeader();
  renderContacts();
  renderRail();
  return call;
}

async function callContact(id) {
  const session = state.history;
  await selectContact(id);
  if (session === state.history && state.selectedId === id) return startCall();
}

async function startCall() {
  const peer = state.contacts.get(state.selectedId);
  if (!peer || state.call || state.incoming) return;
  if (!isAvailable(peer)) return toast('Друг не в сети');
  if (state.room) {
    if (!(await ask('Вы в голосовой комнате. Выйти из неё и позвонить?', { title: 'Позвонить?', ok: 'Выйти и позвонить' }))) return;
    if (state.selectedId !== peer.id || !state.contacts.has(peer.id) || state.call || state.incoming) return;
    leaveRoomVoice();
  }

  const call = newCall(peer, null, 'calling');
  try {
    await call.session.start(audioFlags());
  } catch (err) {
    if (state.call !== call) return;
    return finishCall(mediaErrorText(err));
  }
  if (state.call !== call) return; // отменили, пока ждали микрофон
  sendInvite(call);
}

function sendInvite(call) {
  // В ответе call:unavailable нет номера. На одном сокете ждём только один
  // ответ за раз, чтобы при быстром повторе сначала отменить предыдущий вызов.
  call.waitingToInvite = Boolean(socket.pendingInvite);
  if (call.waitingToInvite) return;
  // group: эта версия умеет групповые звонки — в такой звонок можно будет позвать ещё людей
  if (!socket.send({ type: 'call:invite', to: call.peerId, group: true })) return finishCall('Нет связи с сервером');
  socket.pendingInvite = call;
  tone.loop('ringback');
}

function onInviteResult(msg) {
  const pending = socket.pendingInvite;
  socket.pendingInvite = null;
  if (pending && state.call === pending) {
    if (msg.type === 'call:ringing') pending.callId = msg.callId;
    else finishCall(UNAVAILABLE_REASONS[msg.reason] || 'Не удалось позвонить');
    return;
  }
  if (msg.type === 'call:ringing' && state.call?.callId !== msg.callId) {
    socket.send({ type: 'call:hangup', callId: msg.callId });
  }
  if (state.call?.waitingToInvite) sendInvite(state.call);
}

function onIncoming({ callId, from, group = false, others = [] }) {
  if (!callId || state.incoming?.callId === callId || state.call?.callId === callId) return;
  if (state.call || state.incoming) return socket.send({ type: 'call:decline', callId });
  state.incoming = { callId, from, group, others };
  const peer = state.contacts.get(from.id) || from;
  const av = $('incoming-avatar');
  av.replaceChildren();
  fillAvatar(av, peer);
  $('incoming-name').textContent = peer.displayName;
  // Групповой звонок: кто уже разговаривает
  const names = others.filter((u) => u.id !== from.id).map((u) => u.displayName);
  $('incoming-sub').textContent = group
    ? `Зовёт в звонок${names.length ? ` — там уже ${names.join(', ')}` : ''}`
    : 'Входящий звонок…';
  $('incoming').classList.remove('hidden');
  renderChatHeader();
  if (doNotDisturb()) return;
  tone.loop('ring');
  window.desktop?.focus();
}

function hideIncoming() {
  const confirmation = state.incoming?.confirmation;
  state.incoming = null;
  if (confirmation && dialogDone === confirmation) closeDialog(false);
  $('incoming').classList.add('hidden');
  tone.stop();
  renderChatHeader();
}

async function acceptIncoming() {
  const inc = state.incoming;
  if (!inc || inc.confirmation) return;
  // Звонящий может застать нас в голосовом канале: предлагаем выйти из него и принять
  const room = state.room;
  if (room) {
    const answer = ask('Вы в голосовом канале. Выйти из него и принять звонок?', {
      title: 'Принять звонок?',
      ok: 'Выйти и принять',
    });
    inc.confirmation = dialogDone;
    const ok = await answer;
    inc.confirmation = null;
    if (!ok || state.incoming !== inc || state.room !== room) return;
    leaveRoomVoice();
  }
  hideIncoming();
  const peer = state.contacts.get(inc.from.id) || inc.from;
  const call = newCall(peer, inc.callId, 'connecting');
  call.incoming = true;
  call.awaitingMicrophone = true;
  for (const u of inc.others) call.people.set(u.id, state.contacts.get(u.id) || u);
  if (state.contacts.has(peer.id)) selectContact(peer.id);
  try {
    await call.session.start(audioFlags());
  } catch (err) {
    if (state.call !== call) return;
    socket.send({ type: 'call:decline', callId: inc.callId });
    return finishCall(mediaErrorText(err));
  }
  if (state.call !== call) return;
  // В звонок на двоих предложение соединения пришлёт звонивший — ждём его.
  // В групповой — сервер скажет, с кем соединяться (call:joined), и предлагаем мы
  if (!inc.group) call.session.addPeer(peer.id, false);
  call.awaitingMicrophone = false;
  socket.send({ type: 'call:accept', callId: inc.callId, group: true });
}

/** Нас добавили в групповой звонок: соединяемся с каждым, кто уже там */
function onCallJoined({ callId, peers }) {
  const call = state.call;
  if (call?.callId !== callId) return;
  for (const id of peers) call.session.addPeer(id, true);
  renderVoice();
  renderRail();
}

/** Кто-то вошёл в звонок, вышел, ему звонят или он отказался */
function onCallMember({ callId, userId, state: st, user }) {
  const call = state.call;
  if (call?.callId !== callId) return;
  if (user) call.people.set(userId, state.contacts.get(userId) || user);
  const name = userById(userId)?.displayName || 'Собеседник';
  if (st === 'joined') {
    tone.blip('join');
    toast(`${name} в звонке`);
  } else if (st === 'left') {
    call.session.removePeer(userId);
    tone.blip('leave');
    toast(`${name} вышел из звонка`);
  } else if (st === 'reconnecting') {
    toast(`Связь с ${name} прервалась, ждём…`);
  } else if (st === 'ringing') {
    toast(`Звоним ${name}…`);
  } else if (st === 'declined' || st === 'missed') {
    toast(st === 'declined' ? `${name} не может присоединиться` : `${name} не ответил`);
  }
  renderVoice();
  renderRail();
  if (!$('call-add-modal').classList.contains('hidden')) renderCallAdd();
}

// ---------- Позвать в звонок ----------

function openCallAdd() {
  if (!state.call) return;
  $('call-add-search').value = '';
  renderCallAdd();
  $('call-add-modal').classList.remove('hidden');
  $('call-add-search').focus();
}

function renderCallAdd() {
  const call = state.call;
  if (!call) return $('call-add-modal').classList.add('hidden');
  const q = $('call-add-search').value.trim().toLowerCase();
  const inCall = new Set([...call.session.peers.keys(), call.peerId]);
  const friends = [...state.contacts.values()]
    .filter((c) => !q || `${c.displayName} ${c.username}`.toLowerCase().includes(q))
    .sort((a, b) => isAvailable(b) - isAvailable(a) || a.displayName.localeCompare(b.displayName, 'ru'));
  const list = $('call-add-list');
  list.replaceChildren();
  if (!friends.length) list.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: state.contacts.size ? 'Никого не нашли' : 'Позвать можно только друзей, а их пока нет' }));
  for (const f of friends) {
    const row = document.createElement('div');
    row.className = 'member-row';
    const info = document.createElement('div');
    info.className = 'grow ellipsis';
    info.innerHTML = '<div class="ellipsis"></div><div class="muted small"></div>';
    info.firstChild.textContent = f.displayName;
    info.lastChild.textContent = inCall.has(f.id) ? 'Уже в звонке' : STATUS[presenceOf(f)].sub;
    row.append(makeAvatar(f, presenceOf(f), 'small'), info);
    if (!inCall.has(f.id)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn primary';
      b.textContent = 'Позвать';
      b.disabled = !isAvailable(f);
      b.onclick = () => {
        socket.send({ type: 'call:add', callId: call.callId, to: f.id });
        call.people.set(f.id, f);
        b.disabled = true;
        b.textContent = 'Звоним…';
      };
      row.append(b);
    }
    list.append(row);
  }
}

$('call-add').onclick = openCallAdd;
$('call-add-search').oninput = renderCallAdd;
$('call-add-close').onclick = () => $('call-add-modal').classList.add('hidden');
$('call-add-x').onclick = () => $('call-add-modal').classList.add('hidden');

function declineIncoming() {
  if (!state.incoming) return;
  socket?.send({ type: 'call:decline', callId: state.incoming.callId });
  hideIncoming();
}

function onCallEnded({ callId, reason }) {
  if (!callId) return;
  const handled = reason === 'answered-elsewhere' || reason === 'declined';
  if (state.incoming?.callId === callId) {
    const { from } = state.incoming;
    const name = from.displayName;
    hideIncoming();
    if (!handled) {
      toast(`Пропущенный звонок от ${name}`);
      notify('Пропущенный звонок', name, { kind: 'missed', open: { contact: state.contacts.has(from.id) ? from.id : null } });
    }
    return;
  }
  const call = state.call;
  if (call?.callId !== callId) return;
  // Решение о приглашении не завершает уже установленный разговор.
  // Исключение — отказ сервера вернуть это устройство в звонок после обрыва.
  if (handled && call.connectedAt && !(reason === 'answered-elsewhere' && call.resumeTimer)) return;
  // На другом ПК успели ответить или отклонить, пока здесь открывался микрофон.
  if (handled && call.incoming) return finishCall(null, { silent: true });
  finishCall(END_REASONS[reason] || 'Звонок завершён');
}

function hangup(message) {
  const c = state.call;
  if (!c) return;
  // До call:accept сервер ещё ждёт решения по приглашению на всех устройствах.
  if (c.callId) socket?.send({ type: c.awaitingMicrophone ? 'call:decline' : 'call:hangup', callId: c.callId });
  finishCall(message);
}

// Связь вернулась: просим сервер вернуть нас в тот же звонок. Если за 25 секунд он не подтвердит,
// значит звонок уже завершён — тогда честно показываем это человеку
function resumeCall() {
  const c = state.call;
  if (!c?.callId) return;
  socket.send({ type: 'call:resume', callId: c.callId });
  clearTimeout(c.resumeTimer);
  c.resumeTimer = setTimeout(() => {
    if (state.call === c) finishCall('Связь с сервером не восстановилась, звонок завершён');
  }, 25_000);
}

function finishCall(message, { silent = false } = {}) {
  const c = state.call;
  if (!c) return;
  state.call = null;
  clearTimeout(c.failTimer);
  clearTimeout(c.resumeTimer);
  c.session.close();
  applyAudioState();
  $('call-add-modal').classList.add('hidden');
  renderRail();
  tone.stop();
  if (!silent) tone.blip('end');
  renderVoice();
  renderChatHeader();
  renderContacts();
  if (message) toast(message);
}

// ---------- Микрофон и звук ----------

function applyAudioState() {
  const { muted: micOff, deafened } = audioFlags();
  activeSession()?.setMuted(micOff, deafened);
  window.OwlOnline?.deafen(deafened);
  for (const id of ['mic-btn', 'call-mute']) {
    $(id).innerHTML = micOff ? ICONS.micOff : ICONS.mic;
    $(id).classList.toggle('off', micOff);
    if (forcedMute()) $(id).title = 'В этой комнате вам нельзя говорить';
    else if (activeSession()?.local.micUnavailable) $(id).title = 'Подключить микрофон повторно (Ctrl+Shift+M)';
    else $(id).title = micOff ? 'Включить микрофон (Ctrl+Shift+M)' : 'Выключить микрофон (Ctrl+Shift+M)';
  }
  for (const id of ['deafen-btn', 'call-deafen']) {
    $(id).innerHTML = deafened ? ICONS.soundOff : ICONS.sound;
    $(id).classList.toggle('off', deafened);
    $(id).title = deafened ? 'Включить звук (Ctrl+Shift+D)' : 'Выключить звук — вы перестанете слышать остальных (Ctrl+Shift+D)';
  }
  store.set('muted', state.muted);
  store.set('deafened', state.deafened);
}

async function toggleMute() {
  if (forcedMute()) return toast('В этой комнате вам нельзя говорить');
  const session = activeSession();
  if (session?.local.micUnavailable) {
    const local = session.local;
    if (local.retrying) return;
    local.retrying = true;
    try {
      await session.switchMic(state.settings);
      if (activeSession()?.local !== local || local.micUnavailable) return;
      if (local.muted) toast('Микрофон подключён. Передача голоса по-прежнему выключена.');
      else tone.blip('unmute');
    } catch (error) {
      if (activeSession()?.local === local) toast(mediaErrorText(error));
    } finally {
      local.retrying = false;
    }
    return;
  }
  if (state.deafened) {
    state.deafened = false;
    state.muted = false;
  } else {
    state.muted = !state.muted;
  }
  tone.blip(state.muted ? 'mute' : 'unmute');
  applyAudioState();
}

function toggleDeafen() {
  state.deafened = !state.deafened;
  tone.blip(state.deafened ? 'mute' : 'unmute');
  applyAudioState();
}

function applySpeaker() {
  tone.sinkId = state.settings.speakerId || '';
  activeSession()?.setSink(tone.sinkId);
}

// ---------- Настройки ----------

let pickedColor = null;
let pickedBanner = null;
let pickedName = null;

function fillDeviceSelect(select, devices, kind, selected) {
  select.replaceChildren(new Option('По умолчанию', ''));
  let n = 0;
  for (const d of devices) {
    if (d.kind !== kind || !d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue;
    n++;
    select.append(new Option(d.label || (kind === 'videoinput' ? `Камера ${n}` : 'Устройство'), d.deviceId));
  }
  if (selected && ![...select.options].some(o => o.value === selected)) {
    if (select.id === 'set-mic') select.append(new Option('Выбранный микрофон недоступен', selected));
    if (select.id === 'set-cam') select.append(new Option('Выбранная камера недоступна', selected));
  }
  select.value = selected || '';
  if (select.selectedIndex < 0) select.value = '';
  if (select.id === 'set-cam') updateCamLabel();
}

function updateCamLabel() {
  const select = $('set-cam');
  const btn = $('cam-picker-btn');
  if (!select || !btn) return;
  btn.textContent = select.selectedOptions[0]?.textContent || 'По умолчанию';
}

/** Ряд кружков с цветами; null — «как у аватара» */
/** #abc → #AABBCC, мусор → null */
function normalizeHex(value) {
  let v = String(value).trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(v)) v = v.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(v)) return null;
  return `#${v.toUpperCase()}`;
}

/** Цвет текста на плашке: светлый на тёмном, тёмный на светлом */
function readableText(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  // WCAG: выбираем тот цвет, у которого контраст к фону выше.
  const linear = (v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return lum > 0.179 ? '#11131a' : '#ffffff';
}

let colorResolve = null;
function closeColor(value) {
  $('color-modal').classList.add('hidden');
  const done = colorResolve;
  colorResolve = null;
  done?.(value);
}

/** Окно «Свой цвет»: палитра, поле HEX и системный выбор. Возвращает цвет или null */
function askColor(current) {
  if (colorResolve) closeColor(null);
  const start = normalizeHex(current) || normalizeHex(pickedColor) || '#7B6CFF';
  const input = $('color-hex');
  const native = $('color-native');
  input.value = start;
  native.value = start.toLowerCase();
  $('color-error').textContent = '';
  const preview = (hex) => {
    const box = $('color-preview');
    box.style.background = hex;
    box.style.color = readableText(hex);
    $('color-preview-hex').textContent = hex;
  };
  preview(start);
  $('color-modal').classList.remove('hidden');
  setTimeout(() => { input.focus(); input.select(); }, 30);
  return new Promise((resolve) => {
    colorResolve = resolve;
  });
}

// Поле HEX: принимаем и #abc, и abc, и с решёткой; пока ввод неверный — подсказываем
$('color-hex').oninput = () => {
  const hex = normalizeHex($('color-hex').value);
  $('color-error').textContent = hex ? '' : 'Нужен код вида #7B6CFF';
  if (!hex) return;
  $('color-preview').style.background = hex;
  $('color-preview').style.color = readableText(hex);
  $('color-preview-hex').textContent = hex;
  $('color-native').value = hex.toLowerCase();
};
$('color-hex').onkeydown = (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('color-ok').click();
  }
};
$('color-native').oninput = () => {
  const hex = normalizeHex($('color-native').value);
  if (!hex) return;
  $('color-hex').value = hex;
  $('color-hex').oninput();
};
$('color-native-btn').onclick = () => $('color-native').click();
$('color-cancel').onclick = () => closeColor(null);
$('color-ok').onclick = () => {
  const hex = normalizeHex($('color-hex').value);
  if (!hex) {
    $('color-error').textContent = 'Нужен код вида #7B6CFF';
    $('color-hex').focus();
    return;
  }
  closeColor(hex);
};

function colorChoices(box, colors, current, onPick) {
  box.replaceChildren();
  for (const color of colors) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `color${color === current ? ' selected' : ''}${color ? '' : ' auto'}`;
    b.dataset.color = color || '';
    b.style.background = color || pickedColor;
    if (!color) b.title = 'Как у аватара';
    b.onclick = () => onPick(color);
    box.append(b);
  }
  // Свой цвет: если он уже выбран и не совпал с готовыми — кружок показывает его же
  const own = current && !colors.includes(current) ? current : null;
  const custom = document.createElement('button');
  custom.type = 'button';
  custom.className = `color custom${own ? ' selected' : ''}`;
  custom.title = own ? `Свой цвет ${own}` : 'Свой цвет';
  if (own) custom.style.background = own;
  custom.onclick = async () => {
    const hex = await askColor(own);
    if (hex) onPick(hex);
  };
  box.append(custom);
}

function renderColorPicker() {
  window.studio?.previewProfile();
  colorChoices($('color-picker'), COLORS, pickedColor, (color) => {
    pickedColor = color;
    renderColorPicker();
  });
  colorChoices($('banner-picker'), [null, ...BANNER_COLORS], pickedBanner, (color) => {
    pickedBanner = color;
    renderColorPicker();
  });
  colorChoices($('name-picker'), [null, ...COLORS], pickedName, (color) => {
    pickedName = color;
    renderColorPicker();
  });
}

// Навели на цвет баннера — показываем, как будет выглядеть карточка профиля.
// Слушаем весь ряд: кружки перерисовываются под мышью, и ухода с них браузер уже не сообщит
$('banner-picker').addEventListener('mouseover', (e) => {
  const swatch = e.target.closest('.color');
  if (swatch) showBannerPeek(swatch);
});
$('banner-picker').addEventListener('mouseleave', hideBannerPeek);

function hideBannerPeek() {
  $('banner-peek').classList.add('hidden');
}

/** Мини-карточка профиля с цветом баннера из наведённого кружка */
function showBannerPeek(swatch) {
  const peek = $('banner-peek');
  const bannerColor = swatch.dataset.color || pickedColor; // «как у аватара» — цвет аватара
  peek.querySelector('.pc-banner').style.setProperty('--banner', bannerColor);
  const name = $('set-display').value.trim() || state.me.displayName;
  const avatar = $('banner-peek-avatar');
  avatar.textContent = name.trim().charAt(0).toUpperCase();
  avatar.style.background = pickedColor;
  $('banner-peek-name').textContent = name;
  peek.classList.remove('hidden');
  // Ставим карточку над кружком, а если места нет — под ним
  const r = swatch.getBoundingClientRect();
  const box = peek.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left - 8, innerWidth - box.width - 8));
  const top = r.top - box.height - 8 < 8 ? r.bottom + 8 : r.top - box.height - 8;
  peek.style.left = `${left}px`;
  peek.style.top = `${top}px`;
}

async function setupFirstPassword(password) {
  const current = currentIdentitySession();
  await initialE2eeSetup;
  if (!current()) return false;
  initialE2eeSetup = setupE2EE(password);
  return initialE2eeSetup;
}

let phoneLink = null;
let phoneLinkTimer = null;
let phoneLinkRevision = 0;

function resetPhoneLink() {
  phoneLinkRevision++;
  if (phoneLinkTimer) clearTimeout(phoneLinkTimer);
  phoneLinkTimer = null;
  phoneLink = null;
  $('link-phone-password').value = '';
  $('phone-link-form').classList.add('hidden');
  $('link-phone-pending').classList.add('hidden');
  $('link-phone-hint').textContent = '';
  $('link-phone-link').textContent = '';
  showTelegramQR('link-phone-qr', '');
  $('link-phone').disabled = false;
  $('link-phone-start').disabled = false;
  $('link-phone-start').classList.remove('hidden');
}

const openPhoneLink = async () => {
  if (!phoneLink) return;
  const link = window.SozvonTelegramLinks?.validateTelegramBotLink(phoneLink.deepLink, phoneLink.botUsername) || '';
  if (!link) { $('link-phone-status').textContent = 'Сервер вернул небезопасную ссылку Telegram. Запустите привязку заново.'; return; }
  if (window.desktop?.openTelegram && (await window.desktop.openTelegram(link))?.ok) return;
  try { window.open(link, '_blank', 'noopener'); } catch {}
};

async function pollPhoneLink() {
  const pending = phoneLink;
  if (!pending) return;
  const current = currentIdentitySession();
  try {
    const result = await Api.post('/me/phone/status', { id: pending.id, secret: pending.secret });
    if (!current() || pending !== phoneLink) return;
    if (result.status === 'ready') {
      if (result.user?.id !== state.me.id) throw new Error('Профиль изменился. Войдите заново.');
      state.me = result.user;
      resetPhoneLink();
      const backupSaved = !pending.needsPassword || await setupFirstPassword(pending.password);
      if (!current()) return;
      renderIdentities();
      renderPasswordSection();
      if (backupSaved) toast('Телефон привязан');
      else notifyKeyBackupFailure('Телефон привязан');
      return;
    }
    if (result.status === 'expired') {
      resetPhoneLink();
      $('phone-link-form').classList.remove('hidden');
      $('link-phone-hint').textContent = 'Срок истёк. Начните заново.';
      return;
    }
    phoneLinkTimer = setTimeout(pollPhoneLink, 2000);
  } catch (err) {
    if (pending === phoneLink) $('link-phone-status').textContent = err.message;
  }
}

function phoneIdentityRow() {
  const row = document.createElement('div');
  row.className = 'identity-row';
  const info = document.createElement('div');
  const name = document.createElement('div');
  name.textContent = 'Телефон';
  const sub = document.createElement('div');
  sub.className = 'muted small ellipsis';
  const linkedFlag = typeof state.me?.hasPhone === 'boolean'
    ? state.me.hasPhone
    : typeof state.me?.phoneLinked === 'boolean'
      ? state.me.phoneLinked
      : null;
  const linked = linkedFlag ?? (state.me?.phoneNumber || state.me?.phone
    ? true
    : state.me?.identities?.some((identity) => identity.provider === 'phone') ? true : null);
  sub.textContent = linked === true
    ? 'привязан через Telegram'
    : linked === false
      ? 'не привязан'
      : 'статус не предоставлен сервером';
  info.append(name, sub);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn';
  button.textContent = linked === true ? 'Привязан' : linked === false ? 'Привязать' : 'Статус недоступен';
  button.disabled = linked !== false || state.phoneAuth === false;
  button.onclick = () => {
    if (linked !== false || state.phoneAuth === false) return;
    resetPhoneLink();
    $('phone-link-form').classList.remove('hidden');
    $('link-phone-password-field').classList.toggle('hidden', Boolean(state.me?.hasPassword));
    $('link-phone').focus();
  };
  row.append(providerBadge('phone'), info, button);
  return row;
}

$('link-phone-start').onclick = async () => {
  const phone = $('link-phone').value.trim();
  const password = $('link-phone-password').value;
  const needsPassword = !state.me?.hasPassword;
  if (!phone) return ($('link-phone-hint').textContent = 'Введите номер');
  const passwordError = needsPassword && newPasswordError(password);
  if (passwordError) return ($('link-phone-hint').textContent = passwordError);
  const revision = ++phoneLinkRevision;
  $('link-phone-start').disabled = true;
  $('link-phone-hint').textContent = '';
  try {
    const result = await Api.post('/me/phone/start', { phone, newPassword: needsPassword ? password : '' });
    if (revision !== phoneLinkRevision) {
      if (result?.id && result?.secret) await Api.post('/phone/signup/cancel', { id: result.id, secret: result.secret });
      return;
    }
    const deepLink = window.SozvonTelegramLinks?.validateTelegramBotLink(result?.deepLink, result?.botUsername) || '';
    if (!result?.id || !result?.secret || !deepLink || !Number.isFinite(Number(result.expiresAt))) {
      throw new Error('Сервер вернул неполную или небезопасную ссылку Telegram. Начните привязку заново.');
    }
    phoneLink = { ...result, deepLink, password: needsPassword ? password : '', needsPassword };
    $('link-phone-password').value = '';
    $('link-phone-link').textContent = deepLink;
    showTelegramQR('link-phone-qr', deepLink);
    $('link-phone-pending').classList.remove('hidden');
    $('link-phone-start').classList.add('hidden');
    $('link-phone').disabled = true;
    $('link-phone-status').textContent = 'Ожидаем подтверждение в Telegram…';
    phoneLinkTimer = setTimeout(pollPhoneLink, 1500);
  } catch (err) {
    if (revision !== phoneLinkRevision) return;
    $('link-phone-start').disabled = false;
    $('link-phone-hint').textContent = err.message;
  }
};
$('link-phone-open').onclick = openPhoneLink;
$('link-phone-copy').onclick = async () => {
  if (!phoneLink) return;
  if (window.desktop?.copy) await window.desktop.copy(phoneLink.deepLink);
  else await navigator.clipboard.writeText(phoneLink.deepLink);
  $('link-phone-status').textContent = 'Ссылка скопирована.';
};
$('link-phone-cancel').onclick = async () => {
  const current = phoneLink;
  resetPhoneLink();
  if (current) {
    try { await Api.post('/phone/signup/cancel', { id: current.id, secret: current.secret }); } catch {}
  }
};

function renderIdentities() {
  const list = $('identity-list');
  list.replaceChildren();
  list.append(emailIdentityRow());
  list.append(phoneIdentityRow());

  for (const p of state.providers) {
    const linked = state.me.identities.find((i) => i.provider === p.id);
    const row = document.createElement('div');
    row.className = 'identity-row';
    const info = document.createElement('div');
    const name = document.createElement('div');
    name.textContent = p.name;
    const sub = document.createElement('div');
    sub.className = 'muted small ellipsis';
    sub.textContent = linked ? linked.email || 'привязан' : 'не привязан';
    info.append(name, sub);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = linked ? 'btn danger-outline' : 'btn';
    button.textContent = linked ? 'Отвязать' : 'Привязать';
    button.onclick = async () => {
      button.disabled = true;
      $('settings-error').textContent = '';
      try {
        const checkSession = Api.sessionGuard();
        const profile = linked ? await Api.del(`/me/identities/${p.id}`) : await runOAuth(p.id, 'link');
        checkSession();
        state.me = profile;
        renderIdentities();
        renderPasswordSection();
      } catch (err) {
        $('settings-error').textContent = cleanError(err);
        button.disabled = false;
      }
    };
    row.append(providerBadge(p.id), info, button);
    list.append(row);
  }
}

// Почта: привязать (адрес + код из письма) или отвязать. По почте входят с паролем профиля
function emailIdentityRow() {
  const email = state.me.email;
  const row = document.createElement('div');
  row.className = 'identity-row';
  const info = document.createElement('div');
  const name = document.createElement('div');
  name.textContent = 'Почта';
  const sub = document.createElement('div');
  sub.className = 'muted small ellipsis';
  sub.textContent = email
    ? state.me.hasPassword
      ? email
      : `${email} — чтобы входить по почте, задайте пароль ниже`
    : 'не привязана';
  info.append(name, sub);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = email ? 'btn danger-outline' : 'btn';
  button.textContent = email ? 'Отвязать' : 'Привязать';
  button.onclick = async () => {
    $('settings-error').textContent = '';
    if (!email) {
      const form = $('email-link');
      form.classList.toggle('hidden');
      linkCodeForm.clear();
      $('link-new-password').value = '';
      $('link-password-field').classList.toggle('hidden', Boolean(state.me?.hasPassword));
      if (!form.classList.contains('hidden')) $('link-email').focus();
      return;
    }
    if (!(await ask(`Входить по почте ${email} будет нельзя.`, { title: 'Отвязать почту?', ok: 'Отвязать', danger: true }))) return;
    const credentials = await emailChangeCredentials();
    if (!credentials) return;
    button.disabled = true;
    try {
      state.me = await Api.del('/me/email', credentials);
      renderIdentities();
    } catch (err) {
      $('settings-error').textContent = err.message;
      button.disabled = false;
    }
  };
  row.append(providerBadge('email'), info, button);
  return row;
}

$('link-send').onclick = () => {
  if ($('link-confirm').disabled) return false;
  const email = $('link-email').value.trim();
  if (!email) return ($('settings-error').textContent = 'Введите почту');
  return linkCodeForm.send('/me/email/code', { email },
    `Код отправлен на ${email}. Если письма нет, проверьте папку «Спам».`);
};

async function emailChangeCredentials() {
  const credentials = {};
  if (state.me?.hasPassword) {
    credentials.currentPassword = await askText('Подтвердите текущий пароль', '', {
      hint: 'Пароль нужен для защиты почты и восстановления доступа.',
      type: 'password', autocomplete: 'current-password', maxlength: 256
    });
    if (credentials.currentPassword === null || !credentials.currentPassword) return null;
  }
  // A passwordless OAuth account must use a recently authenticated session.
  if (state.me?.twoFactor) {
    credentials.totpCode = await askText('Код двухфакторной аутентификации', '', {
      hint: 'Введите текущий код из приложения-аутентификатора.',
      autocomplete: 'one-time-code', maxlength: 8
    });
    if (credentials.totpCode === null || !credentials.totpCode) return null;
  }
  return credentials;
}

$('link-confirm').onclick = async () => {
  if (linkCodeForm.pending() || $('link-confirm').disabled) return;
  const current = currentIdentitySession();
  const email = $('link-email').value.trim();
  const code = $('link-code').value.trim();
  const newPassword = $('link-new-password').value;
  const needsPassword = !state.me.hasPassword;
  if (!email || !code) return ($('settings-error').textContent = 'Введите почту и код из письма');
  const passwordError = needsPassword && newPasswordError(newPassword);
  if (passwordError) return ($('settings-error').textContent = passwordError);
  const credentials = await emailChangeCredentials();
  if (!credentials || !current()) return;
  $('link-confirm').disabled = true;
  $('settings-error').textContent = '';
  try {
    state.me = await Api.put('/me/email', { email, code, ...credentials, ...(state.me.hasPassword ? {} : { newPassword }) });
    $('link-new-password').value = '';
    const backupSaved = !needsPassword || await setupFirstPassword(newPassword);
    if (!current()) return;
    linkCodeForm.clear();
    $('email-link').classList.add('hidden');
    renderIdentities();
    if (backupSaved) toast('Почта привязана');
    else notifyKeyBackupFailure('Почта привязана');
  } catch (err) {
    $('settings-error').textContent = err.message;
  } finally {
    $('link-confirm').disabled = false;
  }
};

// ---------- Аватарка ----------

const AVATAR_SIZE = 256;

async function makeAvatarBlob(file, { title = 'Выберите область', round = true, width = AVATAR_SIZE, height = width, limit = 280 * 1024 } = {}) {
  if (file.size > 15 * 1024 * 1024) throw Error('Выберите изображение до 15 МБ');
  const bitmap = await createImageBitmap(file).catch(() => { throw Error('Не удалось открыть картинку. Выберите JPG, PNG или WebP'); });
  const canvas = document.createElement('canvas');
  try {
    const area = await askCrop(bitmap, { title, round, aspect: width / height });
    if (!area) return null;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, area.x, area.y, area.width ?? area.side, area.height ?? area.side, 0, 0, width, height);
  } finally {
    bitmap.close();
  }
  for (const quality of [0.92, 0.8, 0.6]) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
    if (blob && blob.size <= limit) return blob;
  }
  throw Error('Не удалось сжать изображение до нужного размера');
}

// Фон комнаты: уменьшаем до 1920 по большей стороне и сжимаем в WebP до 1,9 МБ
const BACKGROUND_SIDE = 1920;
async function makeBackgroundBlob(file) {
  if (file.size > 15 * 1024 * 1024) throw Error('Выберите изображение до 15 МБ');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('Не получилось открыть картинку. Попробуйте JPG или PNG');
  }
  const scale = Math.min(1, BACKGROUND_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.82, 0.68, 0.5]) {
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', quality));
    if (blob && blob.size < 1.9 * 1024 * 1024) return blob;
  }
  throw new Error('Картинка получилась слишком большой');
}

function applyMe(me) {
  state.me = me;
  renderMe();
  renderAvatarEditor();
  renderMessages();
  renderVoice();
}

function renderAvatarEditor() {
  const el = $('set-avatar');
  el.replaceChildren();
  fillAvatar(el, state.me);
  $('avatar-remove-btn').classList.toggle('hidden', !state.me.avatarUrl);
  $('banner-remove-btn').classList.toggle('hidden', !state.me.bannerUrl);
  if (settingsOpen()) window.studio?.previewProfile();
}

async function uploadAvatar(file) {
  $('settings-error').textContent = '';
  const current = currentIdentitySession();
  $('avatar-upload-btn').disabled = true;
  try {
    const blob = await makeAvatarBlob(file, { title: 'Фото профиля' });
    if (!blob || !current()) return;
    const saved = await Api.upload('PUT', '/me/avatar', blob);
    if (!current()) return;
    applyMe(saved);
    toast('Фото профиля обновлено');
  } catch (err) {
    $('settings-error').textContent = err.message;
  } finally {
    $('avatar-upload-btn').disabled = false;
  }
}

$('avatar-upload-btn').onclick = () => $('avatar-input').click();
$('avatar-input').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) uploadAvatar(file);
};
$('avatar-remove-btn').onclick = async () => {
  try {
    applyMe(await Api.del('/me/avatar'));
  } catch (err) {
    $('settings-error').textContent = err.message;
  }
};

function renderPasswordSection() {
  $('password-title').textContent = state.me.hasPassword ? 'Сменить пароль' : 'Задать пароль';
  $('cur-pass-field').classList.toggle('hidden', !state.me.hasPassword);
}

// Разделы настроек: какой открыт и как он называется в шапке
const SETTINGS_TABS = {
  profile: 'Профиль',
  look: 'Оформление',
  sound: 'Звук и видео',
  services: 'Музыкальные сервисы',
  training: 'Обучение',
  notify: 'Уведомления',
  account: 'Аккаунт',
  privacy: 'Данные и приватность',
  about: 'О приложении',
  admin: 'Администрирование',
};

function showSettingsTab(tab, { loadAdmin = true, section } = {}) {
  if (!state.me) return;
  const current = SETTINGS_TABS[tab] ? tab : 'profile';
  $('set-title').textContent = SETTINGS_TABS[current];
  if (current === 'services') window.OwlSurface?.refreshServices();
  for (const b of document.querySelectorAll('#set-nav [data-tab]')) b.classList.toggle('active', b.dataset.tab === current);
  window.sozvonGlassTabs?.refresh('set-nav');
  for (const p of document.querySelectorAll('#settings .set-pane')) p.classList.toggle('hidden', p.dataset.pane !== current);
  document.getElementById('privacy-subnav')?.classList.toggle('hidden', current !== 'privacy');
  document.getElementById('settings')?.classList.toggle('privacy-mode', current === 'privacy');
  // Оформление: подложка без размытия — видно, как выбранная тема ложится на приложение
  document.getElementById('settings')?.classList.toggle('look-preview', current === 'look');
  document.getElementById('settings')?.classList.toggle('admin-mode', current === 'admin');
  $('settings').querySelector('.set-body').scrollTop = 0;
  if (settingsOpen()) syncSettingsMedia();
  if (current === 'privacy') {
    showPrivacyPage(section || window.privacyPage || 'data');
    renderPrivacySettings();
    const nav = $('set-nav');
    const subnav = $('privacy-subnav');
    const parent = nav.querySelector('[data-tab="privacy"]');
    const overflow = subnav.getBoundingClientRect().bottom - nav.getBoundingClientRect().bottom + 14;
    if (overflow > 0) nav.scrollTop += Math.min(overflow, Math.max(0, parent.getBoundingClientRect().top - nav.getBoundingClientRect().top - 8));
  }
  if (current === 'account') {
    renderDevices();
    renderTwoFactor();
  }
  if (current === 'admin' && loadAdmin) window.openAdminTab?.(section);
  window.syncSettingsNav?.();
}

for (const b of document.querySelectorAll('#set-nav [data-tab]')) b.onclick = () => showSettingsTab(b.dataset.tab);

/** tab — раздел, который открыть (по кнопке настроек приходит событие щелчка — тогда «Профиль») */
async function openSettings(tab, options) {
  if (!state.me) return;
  if (settingsOpen()) closeSettings();
  soundSelection = { ...state.settings };
  showSettingsTab(typeof tab === 'string' ? tab : 'profile', options);
  // Компоненты стекла перерисовываем после того, как вкладка показана
  setTimeout(() => {
    window.initGlassControls?.();
  }, 0);
  window.studio?.syncAppearance();
  renderPttSettings();
  renderNotifySettings();
  renderSoundSettings();
  $('email-link').classList.add('hidden');
  $('link-email').value = '';
  renderIdentities();
  renderPasswordSection();
  renderAvatarEditor();
  $('set-display').value = state.me.displayName;
  pickedColor = state.me.avatarColor;
  pickedBanner = state.me.bannerColor || null;
  pickedName = state.me.nameColor || null;
  $('set-bio').value = state.me.bio || '';
  renderColorPicker();
  $('set-ns-level').value = String(noiseLevelOf());
  if ($('set-ns-value')) $('set-ns-value').textContent = NOISE_LEVELS.find((l) => l.value === noiseLevelOf())?.name || '';
  $('mic-test-btn').textContent = 'Проверить микрофон';
  $('mic-test-btn').disabled = false;
  $('set-cur-pass').value = '';
  $('set-new-pass').value = '';
  $('settings-error').textContent = '';
  $('set-speaker').closest('.field').classList.toggle('hidden', !HTMLMediaElement.prototype.setSinkId);
  $('settings').classList.remove('hidden');
  window.OwlPlaylist?.refresh(state.room);
  window.syncSettingsNav?.();
  window.sozvonGlassTabs?.refresh('set-nav');
  await syncSettingsMedia();
}

function closeSettings() {
  linkCodeForm.clear();
  $('link-new-password').value = '';
  window.studio?.resetCover();
  $('settings').classList.add('hidden');
  window.OwlPlaylist?.refresh(state.room);
  window.endSettingsNav?.();
  hideVisiblePasswords($('settings'));
  $('set-cur-pass').value = '';
  $('set-new-pass').value = '';
  hideBannerPeek();
  stopSettingsMedia();
}

// ---------- Проверка микрофона, динамиков и камеры ----------

const settingsOpen = () => !$('settings').classList.contains('hidden');
const soundOpen = () => settingsOpen() && !!document.querySelector('#settings .set-pane[data-pane="sound"]:not(.hidden)');
let soundSelection = {};
let mediaTabRequest = 0;
let devicesRequest = 0;

async function refreshSoundDevices() {
  const request = ++devicesRequest;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    if (request !== devicesRequest || !soundOpen()) return;
    fillDeviceSelect($('set-mic'), devices, 'audioinput', soundSelection.micId);
    fillDeviceSelect($('set-speaker'), devices, 'audiooutput', soundSelection.speakerId);
    fillDeviceSelect($('set-cam'), devices, 'videoinput', soundSelection.camId);
    if ($('camera-picker').open) renderCameraList();
  } catch (err) {
    if (request === devicesRequest) console.warn(err);
  }
}

navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (soundOpen()) void refreshSoundDevices();
});

function stopSettingsMedia() {
  stopSoundPreview();
  mediaTabRequest++;
  devicesRequest++;
  stopMicMeter();
  closeCameraPicker();
}

async function syncSettingsMedia() {
  if (!soundOpen()) return stopSettingsMedia();
  const request = ++mediaTabRequest;
  await refreshSoundDevices();
  if (request === mediaTabRequest && !micTest && soundOpen()) await startMicMeter();
}

const formAudioSettings = () => ({ micId: $('set-mic').value, noiseLevel: Number($('set-ns-level').value) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let micTest = null; // { stream, meter } — живая полоска громкости в настройках
let micTestRequest = 0;

// Полоска двигается, когда говоришь: сразу видно, что микрофон выбран правильный
async function startMicMeter() {
  if (!soundOpen()) return;
  const listening = Boolean(micMonitor);
  stopMicMeter();
  const request = micTestRequest;
  let input;
  $('mic-test-hint').textContent = '';
  try {
    const settings = formAudioSettings();
    input = await openMicrophone(settings);
    if (request !== micTestRequest || !soundOpen()) return input.stop();
    const stream = new MediaStream([input.track]);
    if (settings.noiseLevel) {
      input.onFallback = fallback => {
        if (request === micTestRequest) $('mic-test-hint').textContent = noiseFallbackHint(fallback);
      };
      if (input.fallback) input.onFallback(input.fallback);
    }
    const fill = $('mic-meter');
    const meter = new LevelMeter(stream, null, (level) => {
      fill.style.width = `${Math.round(level * 100)}%`;
      fill.classList.toggle('loud', level > 0.9);
    });
    micTest = { stream, meter, input };
    input.sourceTrack.onended = () => {
      if (micTest?.input !== input) return;
      stopMicMeter();
      $('mic-test-hint').textContent = 'Микрофон отключён. Подключите его или выберите другой.';
      void refreshSoundDevices();
    };
    void refreshSoundDevices();
    if (listening) startMicMonitor();
  } catch (err) {
    if (input && micTest?.input !== input) input.stop();
    if (request === micTestRequest) $('mic-test-hint').textContent = mediaErrorText(err);
  }
}

function stopMicMeter() {
  micTestRequest++;
  micTest?.cancelPlayback?.();
  $('mic-test-btn').textContent = 'Проверить микрофон';
  $('mic-test-btn').disabled = false;
  stopMicMonitor();
  micTest?.meter.stop();
  micTest?.input.stop();
  micTest = null;
  $('mic-meter').style.width = '0';
}

// «Слушать себя»: микрофон сразу звучит в выбранных наушниках — слышно и качество, и шумоподавление
let micMonitor = null; // { ctx, source }

function startMicMonitor() {
  if (!micTest) return;
  if (typeof AudioContext === 'undefined') {
    $('mic-test-hint').textContent = 'В этом браузере нет живого прослушивания. Попробуйте «Проверить микрофон».';
    return;
  }
  stopMicMonitor();
  const ctx = newAudioContext($('set-speaker').value);
  const source = ctx.createMediaStreamSource(micTest.stream);
  source.connect(ctx.destination);
  ctx.resume().catch(() => {});
  micMonitor = { ctx, source };
  $('mic-monitor-btn').textContent = 'Перестать слушать';
  $('mic-monitor-btn').classList.add('on');
}

function stopMicMonitor() {
  if (!micMonitor) return;
  micMonitor.source.disconnect();
  micMonitor.ctx.close();
  micMonitor = null;
  $('mic-monitor-btn').textContent = 'Слушать себя';
  $('mic-monitor-btn').classList.remove('on');
}

async function toggleMicMonitor() {
  if (micMonitor) return stopMicMonitor();
  if (!micTest) await startMicMeter();
  startMicMonitor();
}

// Записываем 5 секунд и проигрываем — человек слышит себя так же, как его слышат друзья
async function recordMicTest() {
  if (!micTest) await startMicMeter();
  if (!micTest) return;
  const test = micTest;
  const btn = $('mic-test-btn');
  if (btn.disabled) return;
  btn.disabled = true;
  let url;
  stopMicMonitor(); // иначе запись наложится на живой звук
  try {
    const recorder = new MediaRecorder(micTest.stream);
    const chunks = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise((r) => (recorder.onstop = r));
    recorder.start();
    for (let i = 5; i > 0; i--) {
      btn.textContent = `Говорите… ${i}`;
      await sleep(1000);
      if (micTest !== test) return;
    }
    recorder.stop();
    await stopped;
    if (micTest !== test) return;
    btn.textContent = 'Слушаем запись…';
    url = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType }));
    const audio = new Audio(url);
    if ($('set-speaker').value && audio.setSinkId) await audio.setSinkId($('set-speaker').value).catch(() => {});
    if (micTest !== test) return;
    const ended = new Promise((resolve) => {
      audio.onended = audio.onerror = resolve;
      test.cancelPlayback = () => { audio.pause(); resolve(); };
    });
    await audio.play();
    await ended;
  } catch (err) {
    if (micTest === test) $('mic-test-hint').textContent = 'Не получилось записать: ' + err.message;
  } finally {
    if (url) URL.revokeObjectURL(url);
    test.cancelPlayback = null;
    if (micTest === test) {
      btn.textContent = 'Проверить микрофон';
      btn.disabled = false;
    }
  }
}

let camPreviewRequest = 0;
let camPreview = null;

async function startCameraPreview(deviceId = '') {
  if (!soundOpen() || !$('camera-picker').open) return;
  stopCamPreview();
  const request = camPreviewRequest;
  $('camera-error').textContent = '';
  try {
    const stream = await navigator.mediaDevices.getUserMedia(cameraConstraints({ camId: deviceId }));
    if (request !== camPreviewRequest || !soundOpen() || !$('camera-picker').open) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const [track] = stream.getVideoTracks();
    if (!track || track.readyState === 'ended') throw new DOMException('Камера отключена', 'NotFoundError');
    track.onended = () => {
      if (camPreview !== stream) return;
      stopCamPreview();
      $('camera-error').textContent = 'Камера отключена. Подключите её или выберите другую.';
      void refreshSoundDevices();
    };
    camPreview = stream;
    for (const id of ['cam-preview', 'camera-preview']) {
      const el = $(id);
      if (!el) continue;
      el.srcObject = camPreview;
      el.classList.remove('hidden');
    }
    $('cam-test-btn').textContent = 'Закрыть камеру';
    await refreshSoundDevices();
  } catch (err) {
    if (request !== camPreviewRequest) return;
    stopCamPreview();
    $('camera-error').textContent = mediaErrorText(err, 'камера');
    $('camera-hint').textContent = 'Камера недоступна. Проверьте, что она не занята другим приложением и разрешение выдано.';
  }
}

function stopCamPreview() {
  camPreviewRequest++;
  camPreview?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  camPreview = null;
  for (const id of ['cam-preview', 'camera-preview']) {
    const el = $(id);
    if (el) { el.srcObject = null; el.classList.add('hidden'); }
  }
  $('cam-test-btn').textContent = 'Проверить камеру';
}

function renderCameraList() {
  const select = $('set-cam');
  const list = $('camera-list');
  if (!select || !list) return;
  list.replaceChildren();
  const options = [...select.options];
  for (const option of options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'camera-option' + (option.value === select.value ? ' active' : '');
    const dot = document.createElement('span');
    dot.className = 'dot';
    const label = document.createElement('span');
    label.textContent = option.textContent;
    button.append(dot, label);
    button.onclick = async () => {
      soundSelection.camId = select.value = option.value;
      updateCamLabel();
      renderCameraList();
      await startCameraPreview(option.value);
    };
    list.append(button);
  }
  $('camera-hint').textContent = options.length <= 1
    ? 'Камеры не найдены — проверьте подключение и разрешение Windows/macOS.'
    : 'Выберите камеру — картинка обновится сразу.';
}

async function openCameraPicker() {
  if (!soundOpen()) return;
  const dialog = $('camera-picker');
  dialog.classList.remove('hidden');
  if (typeof dialog.showModal === 'function' && !dialog.open) {
    try { dialog.showModal(); } catch { /* уже открыт */ }
  }
  renderCameraList();
  await startCameraPreview($('set-cam').value);
}

function closeCameraPicker() {
  const dialog = $('camera-picker');
  if (dialog.open) dialog.close();
  dialog.classList.add('hidden');
  stopCamPreview();
}

$('set-mic').onchange = () => {
  soundSelection.micId = $('set-mic').value;
  startMicMeter();
};
// Шумоподавление переключается сразу — и в разговоре тоже
$('set-ns-level').oninput = () => {
  if ($('set-ns-value')) $('set-ns-value').textContent = NOISE_LEVELS.find((l) => l.value === Number($('set-ns-level').value))?.name || '';
};
$('set-ns-level').onchange = () => {
  setNoiseLevel(Number($('set-ns-level').value));
};
$('set-speaker').onchange = () => {
  soundSelection.speakerId = $('set-speaker').value;
  if (micMonitor) startMicMonitor();
};
$('mic-monitor-btn').onclick = toggleMicMonitor;
$('mic-test-btn').onclick = recordMicTest;
$('speaker-test-btn').onclick = () => {
  stopSoundPreview();
  soundPreview.blip('test', $('set-speaker').value, 0.15);
};
$('cam-test-btn').onclick = openCameraPicker;
$('cam-picker-btn').onclick = openCameraPicker;
$('camera-close').onclick = closeCameraPicker;
$('camera-picker').addEventListener('close', () => {
  if ($('camera-picker').open) return;
  $('camera-picker').classList.add('hidden');
  stopCamPreview();
});
$('set-cam').onchange = () => {
  soundSelection.camId = $('set-cam').value;
  updateCamLabel();
  if (!$('camera-picker').classList.contains('hidden')) startCameraPreview($('set-cam').value);
};

// Удаление аккаунта: мягкое удаление на 30 дней с восстановлением.
const deleteAccountModal = document.getElementById('delete-account-modal');
const deleteAccountOpen = document.getElementById('delete-account-btn');
const deleteAccountClose = () => {
  deleteAccountModal.classList.add('hidden');
  $('delete-password').value = '';
  $('delete-confirm').value = '';
  hideVisiblePasswords(deleteAccountModal);
};
const deletePasswordField = document.getElementById('delete-password-field');
const resetDeleteModal = () => {
  document.getElementById('delete-account-error').textContent = '';
  document.getElementById('delete-password').value = '';
  document.getElementById('delete-confirm').value = '';
  deletePasswordField.classList.toggle('hidden', !state.me?.hasPassword);
};
deleteAccountOpen.onclick = () => {
  resetDeleteModal();
  deleteAccountModal.classList.remove('hidden');
  (state.me?.hasPassword ? document.getElementById('delete-password') : document.getElementById('delete-confirm')).focus();
};
document.getElementById('delete-account-cancel').onclick = deleteAccountClose;
deleteAccountModal.addEventListener('click', (event) => { if (event.target === deleteAccountModal) deleteAccountClose(); });
document.getElementById('delete-account-confirm').onclick = async () => {
  const button = document.getElementById('delete-account-confirm');
  const password = document.getElementById('delete-password').value;
  const confirm = document.getElementById('delete-confirm').value.trim();
  const error = document.getElementById('delete-account-error');
  error.textContent = '';
  if (confirm !== 'УДАЛИТЬ') {
    error.textContent = 'Введите слово УДАЛИТЬ';
    return;
  }
  if (state.me?.hasPassword && !password) {
    error.textContent = 'Введите текущий пароль';
    return;
  }
  button.disabled = true;
  try {
    const result = await Api.post('/account/delete', { password, confirm });
    deleteAccountClose();
    closeSettings();
    if (state.me && !state.me.deletedAt) showRecovery({ ...state.me, deletedAt: result.deletedAt });
  } catch (err) {
    error.textContent = err.message;
  } finally {
    button.disabled = false;
  }
};

$('settings-form').onsubmit = async (e) => {
  e.preventDefault();
  $('settings-error').textContent = '';

  const body = {};
  const displayName = $('set-display').value.trim();
  if (displayName !== state.me.displayName) body.displayName = displayName;
  if (pickedColor !== state.me.avatarColor) body.avatarColor = pickedColor;
  if (pickedBanner !== (state.me.bannerColor || null)) body.bannerColor = pickedBanner || '';
  if (pickedName !== (state.me.nameColor || null)) body.nameColor = pickedName || '';
  const bio = $('set-bio').value.trim();
  if (bio !== (state.me.bio || '')) body.bio = bio;
  if ($('set-new-pass').value) {
    body.currentPassword = $('set-cur-pass').value;
    body.newPassword = $('set-new-pass').value;
    const passwordError = newPasswordError(body.newPassword);
    if (passwordError) return ($('settings-error').textContent = passwordError);
  }

  try {
    if (Object.keys(body).length) {
      const current = currentIdentitySession();
      if (body.newPassword) {
        await initialE2eeSetup;
        if (!current()) return;
        if (state.me.publicKey) {
          if (!e2eeReady() || state.me.publicKey !== e2ee.identity?.publicKey) {
            openKeyUnlock();
            return;
          }
          body.publicKey = state.me.publicKey;
          body.keyBackup = await identityProvider().wrapBackup(identityContext(), body.newPassword, state.me.id);
          if (!current()) return;
          if (body.keyBackup.publicKey !== body.publicKey) throw new Error('Ключ аккаунта изменился. Войдите заново.');
        }
        if (state.me.twoFactor) {
          body.totpCode = await askText('Код двухфакторной аутентификации', '', {
            hint: 'Введите код из приложения-аутентификатора или резервный код.',
            autocomplete: 'one-time-code', maxlength: 12
          });
          if (!current() || !body.totpCode) return;
        }
      }
      // Отдельный маршрут не позволит старому серверу молча проигнорировать новую копию.
      const { token, ...me } = await Api.patch(body.newPassword ? '/me/password' : '/me', body);
      if (!current()) return;
      await rememberToken(token);
      if (!current()) return;
      state.me = me;
      renderMe();
      renderMessages();
      renderVoice();
      if (body.newPassword) {
        $('set-cur-pass').value = '';
        $('set-new-pass').value = '';
        if (!body.keyBackup) await setupE2EE(body.newPassword);
        toast('Пароль сохранён');
      }
    }
  } catch (err) {
    $('settings-error').textContent = err.message;
    return;
  }

  const prev = state.settings;
  state.settings = {
    micId: soundSelection.micId,
    speakerId: soundSelection.speakerId,
    camId: soundSelection.camId,
    noiseLevel: Number($('set-ns-level').value),
    ptt: document.querySelector('input[name="mic-mode"]:checked')?.value === 'ptt' && Boolean(pickedPtt),
    pttBinding: pickedPtt,
  };
  store.set('audio', state.settings);
  applyPtt();
  applySpeaker();
  const micChanged = prev.micId !== state.settings.micId || prev.noiseLevel !== state.settings.noiseLevel;
  const session = activeSession();
  if (session) session.settings = state.settings;
  if (session && micChanged && (!session.local.micUnavailable || prev.micId !== state.settings.micId)) {
    void applyLiveMic(session, prev);
  }
  closeSettings();
};

// ---------- Обновления ----------

// Новая версия → окно со списком изменений и кнопками «Обновить», «Позже», «Пропустить эту версию»

let updateStatus = { state: 'idle' };
let updateRequested = false; // нажали «Обновить»: после загрузки сразу ставим
let approvedCall = null;
let installTimer = null;
let installWatchdog = null;
let manualCheck = false; // проверка по кнопке показывает окно даже для пропущенной версии

const UPDATE_TEXT = {
  checking: () => 'Проверяем обновления…',
  available: (s) => `Доступна версия ${s.version}`,
  downloading: (s) => `Скачивается версия ${s.version} (${s.percent ?? 0}%)`,
  unpacking: (s) => `Распаковываем версию ${s.version}…`,
  ready: (s) => s.message || `Версия ${s.version} скачана и готова к установке`,
  installing: () => 'Устанавливаем обновление…',
  latest: () => 'У вас последняя версия',
  error: s => s.installFailed ? 'Не удалось установить обновление' : 'Не удалось проверить обновления',
  unsupported: () => 'Обновления работают только в установленной версии',
};

const isSkipped = (version) => store.get('skippedUpdate', null) === version;
const updateModalOpen = () => !$('update-modal').classList.contains('hidden');

// Сервер ответил 426: версия ниже минимальной. Показываем блокирующий экран,
// а не даём человеку ходить по пустому интерфейсу с ошибками.
let versionGateInfo = null;
function showVersionGate(info = {}) {
  versionGateInfo = { ...info };
  const current = window.desktop?.version || info.current || '';
  const min = info.minClient || '';
  $('version-gate-meta').textContent = [
    current && `Ваша версия — ${current}`,
    min && `Требуется ${min} или новее`,
  ].filter(Boolean).join(' · ');
  // Several in-flight API calls can report 426 while the update dialog is open.
  if (!$('updating').classList.contains('hidden')) return;
  if (updateModalOpen()) {
    if (!$('update-modal').classList.contains('latest')) {
      $('update-modal').classList.add('required');
      $('update-releases').classList.remove('hidden');
      return;
    }
    $('update-modal').classList.add('hidden');
  }
  $('version-gate').classList.remove('hidden');
  document.body.classList.add('version-blocked');
  renderVersionGate();
  if (!$('version-gate').contains(document.activeElement)) {
    const button = $('version-gate-update');
    (button.disabled ? $('version-gate-link') : button).focus({ preventScroll: true });
  }
}

function renderVersionGate() {
  const button = $('version-gate-update');
  const { state: stage } = updateStatus;
  if (!window.desktop?.update) {
    button.textContent = 'Обновить страницу';
    $('version-gate-hint').textContent = 'Перезагрузите страницу, чтобы получить актуальную версию.';
    return;
  }
  button.disabled = ['checking', 'downloading', 'unpacking', 'installing'].includes(stage);
  button.textContent = button.disabled ? UPDATE_TEXT[stage](updateStatus)
    : stage === 'ready' ? 'Перезапустить и обновить'
    : stage === 'latest' ? 'Проверить ещё раз' : 'Обновить Созвон';
  $('version-gate-hint').textContent = stage === 'latest'
    ? 'Нужной версии пока нет в ленте обновлений. Повторите проверку позже.'
    : stage === 'ready' && updateStatus.message ? updateStatus.message
    : stage === 'unsupported' ? UPDATE_TEXT.unsupported() : 'После установки Созвон откроется снова.';
}

function hideVersionGate() {
  $('version-gate').classList.add('hidden');
  document.body.classList.remove('version-blocked');
}

function updateFromGate() {
  if (!window.desktop?.update) return location.reload();
  if (updateStatus.state === 'ready') return startUpdate();
  if (updateStatus.state === 'available') return openUpdateModal();
  retryUpdateCheck();
}

// Описание релиза приходит в HTML — превращаем в простой текст, ничего из него не выполняя
function notesToText(html) {
  const fallback = 'Исправления и улучшения.';
  if (!html) return fallback;
  const prepared = html.replace(/<li[^>]*>/gi, '• ').replace(/<\/(li|p|h[1-6]|ul|ol)>|<br\s*\/?>/gi, '\n');
  const text = new DOMParser().parseFromString(prepared, 'text/html').body.textContent || '';
  return text.replace(/\n{3,}/g, '\n\n').trim() || fallback;
}

// Только заголовок выпуска. Для сравнения версий и диагностики сохраняем полный номер сборки.
const releaseTitleVersion = version => version === '4.0.1' ? '4.0' : version;

/** mode: 'available' | 'latest' | 'error'.
 *  latest — версия уже последняя: показываем, что нового в ней, без кнопок обновления.
 *  error — проверка не удалась: объясняем, даём повторить и ссылку на релизы */
function openUpdateModal(mode = 'available') {
  const s = updateStatus;
  const latest = mode === 'latest';
  const failed = mode === 'error';
  const notes = failed ? '' : notesToText(s.notes);
  const changed = $('update-notes').textContent !== notes;
  const resetScroll = changed || !updateModalOpen();
  const required = Boolean(versionGateInfo);
  $('update-modal').classList.toggle('latest', latest);
  $('update-modal').classList.toggle('failed', failed);
  $('update-modal').classList.toggle('required', required);
  if (required) hideVersionGate();
  $('update-notes').classList.toggle('hidden', failed);
  $('update-notes-title').classList.toggle('hidden', failed);
  $('update-title').textContent = failed
    ? UPDATE_TEXT.error(s)
    : latest
      ? `У вас последняя версия ${releaseTitleVersion(s.current)}`
      : `Доступно обновление ${releaseTitleVersion(s.version)}`;
  $('update-current').textContent = failed
    ? s.installFailed ? `Вы продолжаете работать в версии ${s.current}.`
      : `Сейчас у вас версия ${s.current}. Повторите проверку, когда соединение восстановится.`
    : latest
      ? 'Обновлений нет — вот что появилось в этой версии'
      : `Сейчас у вас версия ${s.current}`;
  if (changed) $('update-notes').textContent = notes;
  $('update-error').textContent = failed ? s.message || 'Проверьте интернет и попробуйте ещё раз' : '';
  // Кнопки: при ошибке вместо «Пропустить» — повтор проверки и ссылка на релизы
  $('update-skip').classList.toggle('hidden', failed);
  $('update-releases').classList.toggle('hidden', !failed && !required);
  $('update-now').textContent = failed ? 'Повторить' : s.state === 'ready' ? 'Перезапустить и обновить' : 'Обновить';
  $('update-now').onclick = failed ? retryUpdateCheck : startUpdate;
  $('update-modal').classList.remove('hidden');
  renderUpdate();
  if (resetScroll) {
    $('update-notes').scrollTop = 0;
    $('update-modal').querySelector('.update-card').scrollTop = 0;
  }
}

/** Повторная проверка по кнопке из окна с ошибкой */
function retryUpdateCheck() {
  if (['checking', 'downloading', 'unpacking', 'installing'].includes(updateStatus.state)) return;
  $('update-error').textContent = '';
  manualCheck = true;
  updateStatus = { ...updateStatus, state: 'checking' };
  renderUpdate();
  window.desktop.update.check();
}

function closeUpdateModal() {
  manualCheck = false;
  $('update-modal').classList.add('hidden');
  if (versionGateInfo) showVersionGate(versionGateInfo);
  renderUpdate();
}



function renderUpdate() {
  const s = updateStatus;
  if (versionGateInfo) renderVersionGate();
  $('update-now').disabled = s.state === 'checking';
  $('update-skip').disabled = s.state !== 'available';
  if (s.state === 'checking' && updateModalOpen()) {
    $('update-title').textContent = UPDATE_TEXT.checking();
    $('update-current').textContent = s.current ? `Сейчас у вас версия ${s.current}` : '';
    $('update-error').textContent = '';
  }
  const busy = ['downloading', 'unpacking', 'installing'].includes(s.state) || (s.state === 'ready' && updateRequested);

  // Окно обновления: во время загрузки вместо кнопок — прогресс
  $('update-progress').classList.toggle('hidden', !busy);
  $('update-actions').classList.toggle('hidden', busy);
  $('update-progress-fill').style.width = `${s.state === 'ready' ? 100 : (s.percent ?? 0)}%`;
  $('update-progress-text').textContent = s.state === 'ready' ? 'Перезапускаем…' : UPDATE_TEXT[s.state]?.(s) || '';

  // Плашка внизу слева и точка на кнопке обновлений: вышла новая версия — само окно не выскакивает
  const pending =
    !versionGateInfo && !updateModalOpen() &&
    ((s.state === 'available' && !isSkipped(s.version)) || s.state === 'downloading' || s.state === 'ready');
  $('update-bar').classList.toggle('hidden', !pending);

  $('update-text').textContent =
    s.state === 'downloading' ? `Обновление: ${s.percent ?? 0}%` : s.state === 'ready' ? 'Обновление готово' : s.version?.includes('-test.') ? 'Тестовая сборка '+s.version.split('-test.')[1] : `Вышла версия ${s.version}`;
  $('update-btn').classList.toggle('hidden', s.state === 'downloading');
  $('update-btn').textContent = 'Обновить';
  $('update-bar').title = s.state === 'ready' && s.message ? s.message : `Версия ${s.version ?? ''}`;
  $('update-later-bar').classList.toggle('hidden', s.state !== 'available');
  $('sidebar-update-check').classList.toggle('has-dot', pending);
  $('sidebar-update-check').title = pending ? `Вышла версия ${s.version}` : 'Проверить обновления';

  // Версия и кнопки «Проверить обновления»: экран входа, шапка боковой панели, настройки
  $('app-version').textContent = s.current || '';
  $('auth-version').textContent = s.current ? `Версия ${s.current}` : '';
  $('auth-version-row').classList.toggle('hidden', !s.current);
  $('sidebar-update-check').classList.toggle('spinning', s.state === 'checking' && manualCheck);
  // Когда проверяли в последний раз: сегодня — только время, раньше — с датой
  const checked = s.checkedAt && s.state !== 'checking'
    ? ` · проверено ${formatDay(s.checkedAt) === formatDay(Date.now()) ? 'в' : formatDay(s.checkedAt)} ${formatTime(s.checkedAt)}`
    : '';
  $('update-status').textContent = (UPDATE_TEXT[s.state]?.(s) ?? '') + checked;
  $('update-status').title = s.state === 'error' ? s.message || '' : '';
  $('update-check-btn').textContent =
    s.state === 'ready' ? 'Перезапустить и обновить' : s.state === 'available' ? 'Обновить…' : 'Проверить обновления';
  $('update-check-btn').disabled = s.state === 'checking' || busy;
  window.UpdateBar?.place();
}

// Сначала говорим, что происходит: иначе окно просто исчезает, и человек жмёт на ярлык,
// пока установщик меняет файлы, — Windows отвечает «Отсутствует ярлык»
function installUpdate() {
  if (installTimer) return;
  // The download can outlast the call the user agreed to end.
  if ((activeSession() && activeSession() !== approvedCall) || state.incoming) {
    updateRequested = false;
    approvedCall = null;
    closeUpdateModal();
    return;
  }
  approvedCall = null;
  if (versionGateInfo) hideVersionGate();
  hangup();
  leaveRoomVoice();
  for (const el of document.querySelectorAll('.modal')) el.classList.add('hidden');
  $('updating').classList.remove('hidden');
  installTimer = setTimeout(() => {
    if (updateStatus.state !== 'ready' || !updateRequested || activeSession() || state.incoming) {
      cancelUpdateInstall();
      return;
    }
    window.desktop.update.install();
  }, 1500);
  // Если установка не закрыла приложение за 25 секунд — не оставляем человека на экране-заглушке.
  installWatchdog = setTimeout(() => {
    if (updateStatus.state !== 'ready') return;
    if (!installTimer) return;
    cancelUpdateInstall();
    toast('Не удалось установить обновление. Повторите попытку в настройках.');
  }, 25000);
}

function cancelUpdateInstall() {
  clearTimeout(installTimer);
  clearTimeout(installWatchdog);
  installTimer = null;
  installWatchdog = null;
  approvedCall = null;
  updateRequested = false;
  $('updating').classList.add('hidden');
  if (versionGateInfo && !updateModalOpen()) showVersionGate(versionGateInfo);
  renderUpdate();
}

async function startUpdate() {
  if (updateRequested || state.incoming || !['available', 'ready'].includes(updateStatus.state)) return;
  const version = updateStatus.version;
  const session = activeSession();
  if (session && !(await ask('После загрузки приложение перезапустится, и звонок завершится.', { title: 'Сейчас идёт звонок', ok: 'Обновить' })))
    return;
  if (updateRequested || state.incoming || (activeSession() && activeSession() !== session)) return;
  if (version !== updateStatus.version || !['available', 'ready'].includes(updateStatus.state)) return;
  approvedCall = session;
  // На обеих платформах установка запускается после проверки загруженного файла.
  updateRequested = true;
  $('update-error').textContent = '';
  if (updateStatus.state === 'ready') return installUpdate();
  window.desktop.update.download(Api.base);
  renderUpdate();
}

function onUpdateStatus({ recovered, ...s }) {
  if (recovered) {
    toast(`Обновление не установлено. Восстановлена версия ${s.current}. Повторить можно в настройках «О приложении».`, 10000);
  }
  const cancelled = updateStatus.state === 'installing' && s.state === 'ready';
  updateStatus = { ...updateStatus, installFailed: false, ...s };
  if (cancelled) {
    cancelUpdateInstall();
    if (s.message && !versionGateInfo) toast(s.message, 8000);
    return;
  }
  const stage = updateStatus.state;
  const showResult = manualCheck || updateModalOpen() || updateRequested || s.installFailed;
  const result = ['available', 'latest', 'error', 'unsupported', 'ready'].includes(stage);
  if (result) manualCheck = false;
  if (stage === 'ready' && updateRequested) {
    installUpdate();
  } else if (showResult && result) {
    if (updateRequested) cancelUpdateInstall();
    if (versionGateInfo && (stage === 'latest' || stage === 'unsupported')) {
      closeUpdateModal();
    } else if (stage === 'unsupported') {
      closeUpdateModal();
      toast(UPDATE_TEXT.unsupported());
    } else {
      openUpdateModal(stage === 'ready' ? 'available' : stage);
    }
    return;
  }
  renderUpdate();
}

$('version-gate-update').onclick = updateFromGate;
if (window.desktop?.update) {
  $('about-section').classList.remove('hidden');
  const initialStatus = updateStatus;
  window.desktop.update.onStatus(onUpdateStatus);
  window.desktop.update.status().then(snapshot => {
    // An event may already have delivered a newer state during the IPC round trip.
    if (updateStatus === initialStatus) onUpdateStatus(snapshot);
    else if (!updateStatus.current && snapshot.current) {
      updateStatus.current = snapshot.current;
      renderUpdate();
    }
  }).catch(() => {});

  $('update-now').onclick = startUpdate;
  $('update-later').onclick = closeUpdateModal;
  $('update-close').onclick = closeUpdateModal;
  $('update-skip').onclick = () => {
    store.set('skippedUpdate', updateStatus.version);
    closeUpdateModal();
  };
  $('update-btn').onclick = () => (updateStatus.state === 'ready' ? startUpdate() : openUpdateModal());
  // «Не сейчас» прячет плашку до следующей версии; точка на кнопке тоже гаснет
  $('update-later-bar').onclick = () => {
    store.set('skippedUpdate', updateStatus.version);
    renderUpdate();
  };

  // Ручная проверка: если новая версия уже известна — сразу показываем окно
  const checkUpdatesManually = () => {
    if (updateStatus.state === 'ready') return startUpdate();
    if (updateStatus.state === 'available') return openUpdateModal();
    if (['checking', 'downloading', 'unpacking', 'installing'].includes(updateStatus.state)) return;
    retryUpdateCheck();
  };
  $('update-check-btn').onclick = checkUpdatesManually;
  $('sidebar-update-check').classList.remove('hidden');
  $('sidebar-update-check').onclick = checkUpdatesManually;
  $('auth-update-check').onclick = (e) => {
    e.preventDefault();
    checkUpdatesManually();
  };
}

// ---------- Кнопки ----------

$('call-btn').onclick = startCall;
$('accept-btn').onclick = acceptIncoming;
$('decline-btn').onclick = declineIncoming;
$('mic-btn').onclick = toggleMute;
$('call-mute').onclick = toggleMute;
$('deafen-btn').onclick = toggleDeafen;
$('call-deafen').onclick = toggleDeafen;
$('settings-btn').onclick = openSettings;
$('settings-cancel').onclick = closeSettings;
$('settings-close').onclick = closeSettings;
async function signOutDevice() {
  const revoked = Api.revokeCurrentSession().then(() => true, err => err.status === 401);
  await logout();
  if (!(await revoked) && !Api.token && !state.me && !$('auth-error').textContent) {
    $('auth-error').textContent = 'Вы вышли на этом устройстве. Сервер не подтвердил завершение сеанса. Проверьте список устройств в настройках аккаунта.';
  }
}
$('logout-btn').onclick = signOutDevice;

if (isWeb) window.addEventListener('storage', (event) => {
  if (event.storageArea !== localStorage || (event.key !== null && event.key !== 'session')) return;
  if (!Api.token || sessionStorage.getItem('session') !== null) return;
  if (localStorage.getItem('session') !== savedBrowserSession) {
    void logout('Вход изменился в другой вкладке. Войдите заново.');
  }
});

window.desktop?.onHotkey((name) => (name === 'toggle-mute' ? toggleMute() : toggleDeafen()));

window.addEventListener('focus', () => {
  readSeenNotifs();
  if (state.me) readOpenChat();
  renderContacts();
});

window.addEventListener('beforeunload', () => {
  hangup();
  leaveRoomVoice();
});

// ---------- Связь с сервером ----------
// Windows с включённым VPN может считать, что интернет есть, хотя до сервера не достучаться.
// Поэтому проверяем именно сервер: раз в 15 секунд спрашиваем /api/health, а также сразу —
// при смене сети, возврате к окну и по кнопке «Проверить ещё раз».

const net = {
  reachable: null, // null — ещё проверяем, true/false — последний ответ сервера
  socketOk: false,
  pendingBoot: false, // сеть пропала во время запуска: продолжим, когда появится
  timer: null,
};

let startupReported = false;
let startupCheck;
function reportStartup() {
  if (startupReported || startupCheck || !window.desktop?.window?.started) return;
  // Layout can still be changing while the window resizes after sign-in.
  let attempts = 0;
  function checkControl() {
    startupCheck = null;
    const screen = document.querySelector('.screen:not(.hidden)');
    // The title bar owns the settings button after the shell is mounted.
    const button = $('net-overlay').classList.contains('hidden')
      ? $({ auth: 'auth-submit', main: 'settings-btn', recovery: 'recovery-btn' }[screen?.id])
      : $('net-retry');
    if (button && !button.disabled && button.checkVisibility()) {
      const rect = button.getBoundingClientRect();
      const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      if (target && button.contains(target)) {
        startupReported = true;
        window.desktop.window.started();
        return;
      }
    }
    if (++attempts < 12) startupCheck = setTimeout(() => requestAnimationFrame(checkControl), 100);
  }
  startupCheck = requestAnimationFrame(checkControl);
}

function renderNetOverlay() {
  const overlay = $('net-overlay');
  if (!overlay) return;
  // A healthy endpoint does not mean that providers and the saved session
  // have loaded. Keep the spinner until there is a screen behind it.
  const hasScreen = Boolean(document.querySelector('.screen:not(.hidden)'));
  const checking = net.reachable !== false;
  overlay.classList.toggle('hidden', net.reachable === true && hasScreen);
  $('net-title').textContent = checking ? 'Подключаемся к серверу' : 'Нет соединения с сервером';
  $('net-text').textContent = checking
    ? 'Проверяем соединение…'
    : 'Проверьте интернет — подключимся автоматически.';
  $('net-icon').classList.toggle('waiting', checking);
  overlay.classList.toggle('boot-wait',checking && !hasScreen);
  $('net-spinner').classList.toggle('hidden', !checking);
  $('net-retry').classList.toggle('hidden', checking);
  if (net.reachable === false || (net.reachable === true && hasScreen)) reportStartup();
}

function renderConnDot() {
  Api.online = Boolean(net.socketOk && net.reachable !== false);
  const dot = $('conn-dot');
  if (!dot) return;
  dot.classList.toggle('ok', Api.online);
  dot.title =
    net.reachable === false
      ? 'Нет связи с сервером'
      : Api.online
        ? 'Подключено к серверу'
        : 'Подключаемся к серверу…';
}

async function probeServer(timeout = 4000) {
  if (!Api.base) return false;
  try {
    const res = await fetch(`${Api.base}/api/health`, {
      headers: Api.versionHeaders?.() || {},
      cache: 'no-store',
      signal: AbortSignal.timeout(timeout),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Сервер ответил или перестал отвечать: обновляем карточку, точку и переподключаемся */
function setServerReachable(ok) {
  const recovered = net.reachable !== true && ok;
  net.reachable = ok;
  renderNetOverlay();
  renderConnDot();
  if (!ok) {
    // Сокет мог «зависнуть» вместе с сетью: сообщаем о разрыве (звонок перейдёт
    // в «переподключаемся») и закрываем, подключимся заново после ответа сервера
    if (socket) {
      socket.onStatus?.(false);
      socket.close();
    }
    return;
  }
  if (!recovered) return;
  if (net.pendingBoot) {
    return resumeBoot();
  }
  if (!state.providers.length) loadProviders(Api.base);
  if (state.me && socket && !socket.ws) socket.connect();
}

/** Ручная проверка по кнопке: показываем «проверяем…», затем результат */
async function checkServerNow() {
  net.reachable = null;
  renderNetOverlay();
  await refreshReachability();
}

let probeRevision = 0;
async function refreshReachability() {
  const revision = ++probeRevision;
  const base = Api.base;
  const ok = await probeServer();
  if (revision !== probeRevision || base !== Api.base) return;
  return setServerReachable(ok);
}

function watchConnection() {
  if (net.timer) return;
  const tick = refreshReachability;
  net.timer = setInterval(tick, 15_000);
  for (const event of ['online', 'offline']) window.addEventListener(event, tick);
  window.addEventListener('focus', tick);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) tick();
  });
}

$('net-retry').onclick = () => checkServerNow();

// ---------- Запуск ----------

// Возврат из сервиса входа в браузере: в адресе одноразовый код, токен в адрес не попадает
async function completeWebOAuth() {
  if (!isWeb) return false;
  const params = new URLSearchParams(location.search);
  const code = params.get('oauth_code');
  const error = params.get('oauth_error');
  if (!code && !error) return false;
  history.replaceState(null, '', location.pathname);
  if (error) {
    $('auth-error').textContent = error;
    return false;
  }
  Api.base = normalizeServer(location.origin);
  if (!Api.base) throw new Error('Для входа требуется защищённое HTTPS-соединение');
  try {
    const result = await Api.post('/oauth/web/exchange', { code });
    if (result.ticket) {
      showPendingSignup(result.ticket, 'yandex');
      return false;
    }
    await finishLogin(Api.base, result);
    return true;
  } catch (err) {
    $('auth-error').textContent = err.message || 'Не удалось войти через сервис';
    return false;
  }
}

async function bootAfterConnection() {
  // Провайдеры входа и политику версий спрашиваем заново: при запуске без сети
  // первый раз они не ответили, а после восстановления должны появиться
  await loadProviders(isWeb ? normalizeServer(location.origin) : Api.base);
  Api.get('/version')
    .then((policy) => {
      if (policy?.updateRequired) showVersionGate(policy);
    })
    .catch(() => {});

  // Вернулись из Яндекса — входим сразу, экран авторизации не показываем
  if (await completeWebOAuth()) return;

  let session;
  try {
    session = await store.getSecret('session', null, true);
  } catch (err) {
    // Preserve ciphertext so a transient OS-keychain failure or copied profile
    // never destroys the saved account; explain why we returned to sign-in.
    $('auth-error').textContent = err.message || 'Не удалось открыть сохранённый вход. Войдите снова.';
    showScreen('auth');
    return;
  }
  // «Запомнить меня» снят на странице входа: сессия живёт только в этой вкладке
  if (session && session.remember === false && !sessionStorage.getItem('sozvon.tab')) {
    await store.setSecret('session', null);
    session = null;
  }
  if (session && !isWeb && session.base === SAME_SERVER_OLD) {
    session = { ...session, base: DEFAULT_SERVER };
    await store.setSecret('session', session);
  }
  if (session && !isWeb && LEGACY_SERVERS.includes(session.base)) {
    await store.setSecret('session', null);
    session = null;
  }
  if (session) {
    const safeBase = normalizeServer(session.base);
    if (!safeBase || (isWeb && safeBase !== normalizeServer(location.origin))) {
      await store.setSecret('session', null);
      session = null;
    } else if (safeBase !== session.base) {
      session = { ...session, base: safeBase };
      await store.setSecret('session', session);
    }
  }
  if (session && (!isWeb || session.base === normalizeServer(location.origin))) {
    Api.base = session.base;
    Api.token = session.token;
    $('server-current-main').textContent = session.base.replace(/^https?:\/\//, '');
    try {
      const profile = await Api.get('/me');
      if (!Number.isSafeInteger(profile?.id) || profile.id <= 0) throw Api.networkError();
      return enterMain(profile, '', undefined, true);
    } catch (err) {
      if (Api.base !== session.base || Api.token !== session.token) return;
      // Keep the saved credential for a retry, but never use it on the sign-in screen.
      Api.token = '';
      if (err.status === 401) {
        resetE2EE();
        await store.setSecret('session', null);
      }
      if (err.network || [502, 503, 504].includes(err.status)) {
        // Сеть пропала между проверкой и запросом: возвращаемся к карточке «нет соединения»
        net.pendingBoot = true;
        showScreen('boot');
        setServerReachable(false);
        return;
      }
      $('auth-error').textContent = err.status === 401 ? 'Сессия истекла, войдите заново' : err.message;
    }
  }
  showScreen('auth');
}

/** Запуск продолжился после появления сети: доводим вход или показываем авторизацию */
async function resumeBoot() {
  if (!net.pendingBoot) return;
  net.pendingBoot = false;
  try {
    await bootAfterConnection();
  } catch (error) {
    if (document.querySelector('.screen:not(.hidden)')) throw error;
    // Keep saved credentials on disk if storage was temporarily unavailable.
    if (state.me) closeActiveProfile();
    Api.token = '';
    $('auth-error').textContent = 'Не удалось восстановить вход. Перезапустите приложение или войдите снова.';
    showScreen('auth');
  }
}

async function boot() {
  setAuthMode(false);
  applySpeaker();
  Api.onUpdateRequired = showVersionGate;
  // Сервер по умолчанию общий; свой адрес настраивается в разделе сервера приложения.
  const applyServer = () => {
    const url = isWeb ? normalizeServer(location.origin) : normalizeServer($('server-url').value) || DEFAULT_SERVER;
    if (!url) return '';
    const host = url.replace(/^https?:\/\//, '');
    $('server-current-main').textContent = host;
    return url;
  };
  $('server-url').value = (!isWeb && store.get('customServer', '')) || DEFAULT_SERVER;
  $('server-url').onchange = () => {
    if (isWeb) return;
    const url = normalizeServer($('server-url').value);
    if (!url || Api.token) return;
    if (Api.base && url !== Api.base) {
      // Pending codes and credentials belong to the server that issued them.
      sessionWrite++;
      setAuthMode('login');
      $('auth-submit').disabled = false;
      hideVisiblePasswords($('auth'));
      for (const id of ['auth-password', 'auth-email', 'auth-display', 'auth-invite', 'auth-username', 'phone-reset-code']) $(id).value = '';
    }
    store.set('customServer', url === DEFAULT_SERVER ? '' : url);
    $('server-url').value = url;
    applyServer();
    Api.base = url;
    loadProviders(url);
    checkServerNow();
  };
  const startServer = applyServer() || DEFAULT_SERVER;
  Api.base = startServer;

  // Пока не знаем, отвечает ли сервер, не показываем ни вход, ни приложение:
  // иначе при запуске без сети мелькает форма входа без кнопки Яндекса
  showScreen('boot');
  renderConnDot();
  net.pendingBoot = true;
  watchConnection();
  await refreshReachability();
}

window.addEventListener('DOMContentLoaded', boot);
// ---------- Баннер профиля картинкой или GIF ----------

async function uploadBanner(file, preset = false) {
  const current = currentIdentitySession();
  $('settings-error').textContent = '';
  $('banner-upload-btn').disabled = true;
  try {
    const limit = 2 * 1024 * 1024;
    const gif = file.type === 'image/gif';
    if (gif && file.size > limit) throw Error('GIF — не больше 2 МБ');
    const blob = gif || preset ? file : await makeAvatarBlob(file, { title:'Обложка профиля', round:false, width:1200, height:600, limit });
    if (!blob || !current()) return;
    const saved = await Api.upload('PUT', '/me/banner', blob);
    if (!current()) return;
    applyMe(saved);
    toast('Баннер профиля обновлён');
    return true;
  } catch (err) {
    $('settings-error').textContent = err.message;
  } finally {
    $('banner-upload-btn').disabled = false;
  }
}

$('banner-upload-btn').onclick = () => $('banner-input').click();
$('banner-input').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) uploadBanner(file);
};
$('banner-remove-btn').onclick = async () => {
  try {
    applyMe(await Api.del('/me/banner'));
    toast('Баннер убран');
  } catch (err) {
    $('settings-error').textContent = err.message;
  }
};

const passwordControls = new WeakMap();

function hideVisiblePasswords(root) {
  for (const input of root.querySelectorAll('input.password-visible[data-password-eye]')) {
    passwordControls.get(input)?.(false);
  }
}

// Кнопка «показать пароль» для всех полей с паролем.
function enhancePasswordFields() {
  const eye = '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
  const eyeOff = '<svg viewBox="0 0 24 24"><path d="m3 3 18 18M10.6 6.2A10.8 10.8 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.2 3.7M6.2 6.2C3.6 8.1 2 12 2 12s3.5 6 10 6a10.7 10.7 0 0 0 4.8-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  document.querySelectorAll('input[type="password"]').forEach((input) => {
    if (input.dataset.passwordEye) return;
    input.dataset.passwordEye = '1';
    const host = input.parentElement;
    if (!host) return;
    const wrap = document.createElement('span');
    wrap.className = 'password-eye-wrap';
    host.insertBefore(wrap, input);
    wrap.append(input);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'password-eye';
    const showPassword = (show) => {
      input.type = show ? 'text' : 'password';
      input.classList.toggle('password-visible', show);
      button.innerHTML = show ? eye : eyeOff;
      button.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
      button.title = show ? 'Скрыть пароль' : 'Показать пароль';
    };
    passwordControls.set(input, showPassword);
    showPassword(false);
    button.onclick = () => showPassword(input.type === 'password');
    wrap.append(button);
  });
}
enhancePasswordFields();
