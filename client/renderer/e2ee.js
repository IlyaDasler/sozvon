// Сквозное шифрование переписки в приложении: свой ключ, ключи переписок, отправка и расшифровка.
// Шифры и ключи — в e2ee-crypto.js; здесь — когда и что с ними делать.
// - Свой ключ создаётся при первом входе. Для аккаунтов с паролем он автоматически сохраняется
//   на сервере запечатанным паролем; на новом устройстве вход тем же паролем открывает его сам.
//   Ручных кодов переноса нет: если копия не открылась, клиент просит пароль аккаунта.
// - Ключ переписки грузится один раз, открывается своим ключом; тем, у кого его ещё нет (новичок, сменил
//   ключ), делимся сами. Выгнали участника — при следующей отправке ключ меняем.
// - Сообщение и файлы шифруются перед отправкой; входящие расшифровываются, файлы — когда их показывают.

const LOCKED_TEXT = '🔒 Зашифрованное сообщение — обновите Созвон, чтобы прочитать';

const e2ee = {
  identity: null, // { publicKey, privateJwk } — свой ключ на этом устройстве
  privateKey: null,
  convs: new Map(), // переписка -> { keys: Map<epoch, ключ>, epoch, missing, rotate, loading }
  files: new Map(), // id вложения -> Promise<адрес расшифрованного файла>
  accountCopySync: new Set(), // legacy v4 message keys currently being migrated
  accountCopyPending: new Map(), // migration key -> queued server write
  roomHistoryBackfillRuns: new Map(), // server/account scope -> background legacy-history scan
  sessionEpoch: 0,
  openRetry: null,
  openedEnvelopes: new Map(),
};
const serializeRatchetDecrypt = createRatchetDecryptQueue();

// Ключи храним отдельно для каждого сервера: id пользователей уникальны только внутри сервера,
// и на двух серверах под одним номером могут быть разные люди. Без привязки к серверу при его
// смене подхватился бы чужой ключ
const serverScope = () => {
  const base = String(Api.base || '')
    .replace(/^https?:\/\//i, '')
    .replace(/[^a-z0-9.-]/gi, '_')
    .toLowerCase();
  return base || 'local';
};
const enqueueRoomAccountCopy = window.SozvonAccountCopyQueue.create({ intervalMs: 550 });
const scopedKey = (name, id = state.me.id) => `e2ee:${serverScope()}:${name}:${id}`;
const legacyKey = (name, id = state.me.id) => `e2ee:${name}:${id}`;

// В старых профилях отметки о смене публичных ключей могли быть запечатаны.
// Перенос завершаем до первой синхронизации контактов. При недоступном
// хранилище следующая попытка входа должна получить исходную запись.
function validKeyNotes(name, value) {
  return name === 'changed' ? Array.isArray(value) : value && typeof value === 'object' && !Array.isArray(value) && !value.vault;
}

async function prepareKeyNotes() {
  const current = currentIdentitySession();
  for (const name of ['changed', 'seen']) {
    if (!current()) return;
    const target = scopedKey(name);
    try {
      const existing = localStorage.getItem(target);
      const source = existing === null && Api.base === DEFAULT_SERVER ? legacyKey(name) : target;
      const raw = localStorage.getItem(source);
      if (raw === null) continue;
      let value = JSON.parse(raw);
      if (value?.vault) {
        const opened = await secretVault()?.open(value.vault, source);
        if (!opened?.ok) continue;
        value = JSON.parse(opened.value);
      } else if (source === target) continue;
      if (!current() || !validKeyNotes(name, value)) continue;
      if (localStorage.getItem(target) !== existing || localStorage.getItem(source) !== raw) continue;
      localStorage.setItem(target, JSON.stringify(value));
      if (source !== target) localStorage.removeItem(source);
    } catch (error) {
      console.warn('Не удалось перенести отметки о ключах собеседников', error.name);
    }
  }
}

function readKeyNotes(name, fallback) {
  try {
    const raw = localStorage.getItem(scopedKey(name));
    if (raw === null) {
      if (Api.base === DEFAULT_SERVER && localStorage.getItem(legacyKey(name)) !== null) return null;
      return fallback;
    }
    const value = JSON.parse(raw);
    return validKeyNotes(name, value) ? value : null;
  } catch {
    return null;
  }
}

const identityProvider = () => window.desktop?.identity || window.SozvonBrowser?.identity;
const keyBackupPath = (path) => window.SozvonBrowser ? path + '?capability=web-key-backup-v1' : path;
const identityContext = () => ({ server: serverScope(), userId: Number(state.me?.id) || 0 });
let cachedDeviceHash = '';
async function deviceHash() {
  if (cachedDeviceHash) return cachedDeviceHash;
  const key = String(await (window.desktop?.device?.key?.() ?? window.SozvonBrowser?.deviceKey()) || '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  cachedDeviceHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return cachedDeviceHash;
}

function currentIdentitySession() {
  const { server, userId } = identityContext();
  const epoch = e2ee.sessionEpoch;
  return () => epoch === e2ee.sessionEpoch && userId === Number(state.me?.id) && server === serverScope();
}

/** За операции с privateJwk отвечает отдельный worker. Renderer получает
 *  только publicKey; legacy-ключ из localStorage импортируется один раз и стирается. */
async function readLocalIdentity() {
  const current = currentIdentitySession();
  const context = identityContext();
  const loaded = await identityProvider()?.load(context);
  if (!current()) return null;
  if (loaded?.publicKey) return { publicKey: loaded.publicKey };
  const id = context.userId;
  if (!id) return null;
  // Never import or erase the identity of a different server with the same numeric user id.
  for (const key of [scopedKey('identity', id), legacyKey('identity', id)]) {
    const raw = localStorage.getItem(key);
    let stored;
    try { stored = JSON.parse(raw); } catch { continue; }
    const value = stored?.vault ? await store.getSecret(key, null) : stored;
    if (!current()) return null;
    if (!value?.publicKey || !value?.privateJwk) {
      if (stored?.vault) throw new Error('Не удалось открыть сохранённый ключ');
      continue;
    }
    if (key === legacyKey('identity', id) && value.publicKey !== state.me?.publicKey) continue;
    await identityProvider().import(context, value);
    localStorage.removeItem(key);
    return { publicKey: value.publicKey };
  }
  const raw = await window.desktop?.vault?.loadIdentity();
  if (raw && current()) {
    const saved = JSON.parse(raw);
    if (saved?.server === serverScope() && Number(saved?.userId) === Number(id) && saved.identity?.privateJwk) {
      await identityProvider().import(context, saved.identity);
      return { publicKey: saved.identity.publicKey };
    }
  }
  return null;
}

const dmConvOf = (peerId) => `dm:${Math.min(state.me.id, peerId)}-${Math.max(state.me.id, peerId)}`;
const roomConvOf = (roomId) => `room:${roomId}`;
const e2eeReady = () => Boolean(e2ee.privateKey);

/** Участники переписки, как их знает приложение: личная — двое, комнатная — её участники */
function convMembersLocal(conv) {
  const dm = /^dm:(\d+)-(\d+)$/.exec(conv);
  if (dm) return [Number(dm[1]), Number(dm[2])];
  const room = roomById(Number(conv.slice(5)));
  return room ? room.members.map((m) => m.id) : [];
}

const publicKeyOf = (userId) => (userId === state.me.id ? e2ee.identity?.publicKey : userById(userId)?.publicKey) || null;

// ---------- Свой ключ ----------

async function publishPrekey() {
  try {
    if (!state.me?.publicKey) return;
    const current = currentIdentitySession();
    const prekey = await identityProvider()?.ensurePrekey(identityContext());
    if (current() && prekey?.publicKey) {
      await Api.put('/me/prekey', { signedPrekeyPublic: prekey.publicKey });
    }
  } catch (err) {
    console.warn('Prekey не опубликован:', err.message);
  }
}

async function useIdentity(identity) {
  if (identity?.privateJwk) {
    await identityProvider()?.import(identityContext(), identity);
  }
  e2ee.identity = { publicKey: identity.publicKey };
  e2ee.privateKey = true;
  e2ee.convs.clear();
  e2ee.openedEnvelopes.clear();
  $('e2ee-setup').classList.add('hidden');
  redecryptAll();
  await publishPrekey();
  scheduleRoomHistoryBackfill();
}

async function publishIdentity(identity, password = '', totpCode = '', keyBackup) {
  const current = currentIdentitySession();
  const body = { publicKey: identity.publicKey, initialOnly: true, keyBackup };
  if (password) body.password = password;
  if (totpCode) body.totpCode = totpCode;
  try {
    const me = await Api.put('/me/key', body);
    if (!current()) return;
    if (me.publicKey !== identity.publicKey) throw new Error('Ключ аккаунта изменился во время входа');
    state.me = me;
  } catch (err) {
    if (err.data?.needTotp && !totpCode && typeof askText === 'function') {
      const code = await askText('Введите код из приложения-аутентификатора', '', {
        label: 'Код подтверждения',
        autocomplete: 'one-time-code',
        hint: '6 цифр — приложение-аутентификатор',
        maxlength: 6,
      });
      if (!code || !current()) throw err;
      return publishIdentity(identity, password, code, keyBackup);
    }
    throw err;
  }
}

/** При входе: свой ключ есть и совпадает — работаем; нет нигде — создаём; на сервере другой — спрашиваем */
let lastKeyBackupError = '';

function temporaryKeyError(err) {
  return Boolean(err.network || [502, 503, 504].includes(err.status));
}

let backupSession;

function backupReadSignal(signal) {
  // Give each read its own deadline so a stalled request can't block a reconnect.
  return AbortSignal.any([signal, AbortSignal.timeout(8000)]);
}

async function fetchKeyBackup(password, loginBackup) {
  if (!password || !state.me?.hasPassword) return null;
  lastKeyBackupError = '';
  if (typeof loginBackup?.ct === 'string' && loginBackup.ct && loginBackup.salt && loginBackup.iv && Number.isInteger(loginBackup.iterations)) {
    return loginBackup;
  }
  const current = currentIdentitySession();
  backupSession ??= new AbortController();
  const { signal } = backupSession;
  const read = () => Api.post(keyBackupPath('/key-backup/read'), { password }, backupReadSignal(signal));
  try {
    const backup = await read().catch(async (err) => {
      if (!current() || !temporaryKeyError(err)) throw err;
      await new Promise(resolve => setTimeout(resolve, 500));
      if (!current()) throw err;
      return read();
    });
    if (!backup?.ct) throw new Error('В ответе нет данных резервной копии');
    return backup;
  } catch (err) {
    if (!current()) return null;
    if (err.status === 404) return { missing: true };
    if (err.status === 401) lastKeyBackupError = 'Неверный пароль аккаунта.';
    else {
      lastKeyBackupError = 'Не удалось проверить резервную копию ключа. Проверьте соединение и попробуйте снова.';
      console.warn('Резервная копия ключа:', err.message);
    }
    return { readFailed: true, retryable: temporaryKeyError(err) };
  }
}

// The first device publishes the identity and its encrypted backup together.
// A simultaneous login must adopt that identity before sending any messages.
async function initializeIdentity(identity, password) {
  const current = currentIdentitySession();
  const atomic = state.me.atomicKeySetup === true;
  const backup = atomic ? await identityProvider().wrapBackup(identityContext(), password, state.me.id) : undefined;
  if (!current()) return false;
  if (atomic && (!backup?.ct || backup.publicKey !== identity.publicKey)) throw new Error('Локальный ключ изменился во время входа');
  for (let attempt = 0; ; attempt++) {
    try {
      await publishIdentity(identity, password, '', backup);
      break;
    } catch (err) {
      if (!current() || !atomic || (err.status !== 409 && !temporaryKeyError(err))) throw err;
      const me = await Api.get('/me');
      if (!current() || me.id !== state.me.id) throw err;
      if (me.publicKey) {
        state.me = me;
        return setupE2EE(password);
      }
      // Only retry the same initial-only write, once, after confirming no key exists.
      if (attempt || err.status === 409 || me.atomicKeySetup !== true || me.publicKey !== null) throw err;
      await new Promise(resolve => setTimeout(resolve, 500));
      if (!current() || state.me.publicKey) return false;
    }
  }
  if (!current()) return false;
  await useIdentity(identity);
  if (!current()) return false;
  if (atomic) return true;
  const saved = await uploadKeyBackup(password, '', identity.publicKey);
  if (!saved && current()) notifyKeyBackupFailure();
  return saved;
}

/** Сохранить ключ профиля на сервере, запечатав его паролем. Сервер не может его открыть. */
async function uploadKeyBackup(password, totpCode = '', expectedPublicKey = '') {
  if (!password || !state.me?.hasPassword) return false;
  const current = currentIdentitySession();
  const publicKey = e2ee.identity?.publicKey;
  if (!publicKey || state.me.publicKey !== publicKey || (expectedPublicKey && expectedPublicKey !== publicKey)) return false;
  try {
    const blob = await identityProvider().wrapBackup(identityContext(), password, state.me.id);
    if (!current() || state.me.publicKey !== publicKey || blob.publicKey !== publicKey) return false;
    await Api.put(keyBackupPath('/key-backup'), { password, totpCode, ...blob, expectedPublicKey: publicKey });
    return true;
  } catch (err) {
    if (err.data?.needTotp && !totpCode && typeof askText === 'function') {
      const code = await askText('Подтвердите резервную копию ключа', '', {
        hint: 'Введите код двухфакторной аутентификации',
        maxlength: 12,
      });
      if (!code || !current()) return false;
      return uploadKeyBackup(password, code, publicKey);
    }
    console.warn('Не удалось сохранить резервную копию ключа:', err.message);
    return false;
  }
}

/** Смена пароля: старый blob больше не откроется, сразу перезапечатываем текущий ключ. */
async function backupKeyWithPassword(password) {
  return uploadKeyBackup(password);
}

function notifyKeyBackupFailure(context = '') {
  const prefix = context ? `${context}: ` : '';
  toast(`${prefix}ключ шифрования работает на этом устройстве, но резервная копия не сохранена. Откройте Настройки → Аккаунт → Сквозное шифрование и нажмите «Сохранить под текущим паролем».`, 10000);
}

// Another device can finish creating or resealing the backup after login.
// Only the login attempt can wait for it. Never persist the password or send
// backup contents over the socket.
let pendingBackup;

function cancelBackupWait() {
  pendingBackup?.cancel();
}

function waitForMatchingBackup(password, serverKey, recoveryError) {
  const current = currentIdentitySession();
  const controller = new AbortController();
  const { signal } = controller;
  let reading = false;
  let queued = false;
  let attempts = 0;
  const expiresAt = Date.now() + 60000;
  const needsKey = () => current() && state.me?.publicKey === serverKey && !e2eeReady();
  const active = () => !signal.aborted && Date.now() < expiresAt && needsKey() && !$('e2ee-password').value;
  let prompted = false;
  let promptDue = false;
  const showRecovery = () => {
    if (prompted || !needsKey() || $('e2ee-password').value) return;
    prompted = true;
    showKeyUnlock('restore');
    $('e2ee-setup-error').textContent = recoveryError;
  };
  const cancel = () => {
    if (signal.aborted) return;
    pendingBackup = null;
    clearTimeout(prompt);
    clearTimeout(early);
    clearTimeout(late);
    clearTimeout(expiry);
    password = '';
    controller.abort();
  };
  function fallback() {
    if (signal.aborted) return;
    cancel();
    showRecovery();
  }
  async function refresh() {
    if (!active()) return fallback();
    if (reading) {
      queued = true;
      return;
    }
    if (++attempts > 4) return fallback();
    reading = true;
    try {
      const updated = await Api.request('POST', keyBackupPath('/key-backup/read'), { password }, false, backupReadSignal(signal));
      if (!active()) return fallback();
      if (updated?.previousPassword) return fallback();
      if (updated?.needsRewrap !== false || !updated.ct) return;
      const provider = identityProvider();
      const context = identityContext();
      const key = await provider.unwrapBackup(context, updated, password, context.userId);
      if (!active() || key.publicKey !== serverKey) {
        await provider.discardBackup(key.candidateToken);
        return fallback();
      }
      await provider.acceptBackup(context, key.candidateToken);
      if (!active()) return fallback();
      cancel();
      if (!current() || state.me.publicKey !== serverKey) return;
      await useIdentity(key);
      if (current()) await window.retryThreadKeys?.();
    } catch (err) {
      if (!active()) return fallback();
      if (!err.network && ![404, 502, 503, 504].includes(err.status)) fallback();
      // Leave manual recovery available on network or vault failure.
    } finally {
      reading = false;
      if (queued && active()) {
        queued = false;
        void refresh();
      } else if (active() && promptDue && Api.online) {
        showRecovery();
      }
    }
  }
  // Cover a notification just before socket connection or during a reconnect.
  const prompt = setTimeout(() => {
    promptDue = true;
    if (Api.online && !reading) showRecovery();
  }, 2500);
  const early = setTimeout(refresh, 1500);
  const late = setTimeout(refresh, 55000);
  const expiry = setTimeout(fallback, 60000);
  pendingBackup = {
    cancel, refresh,
    onConnected() {
      // The first timer already handles a normal, fast initial connection.
      if (attempts > 0) void refresh();
    },
  };
}

async function setupE2EE(password = '', loginBackup, { login = false } = {}) {
  cancelBackupWait();
  const current = currentIdentitySession();
  let local;
  try {
    local = await readLocalIdentity();
    if (!current()) return false;
  } catch (err) {
    console.error('Локальный ключ шифрования не удалось безопасно открыть:', err);
    toast('Не удалось открыть локальный ключ шифрования. Ключи переписки сохранены; повторите запуск приложения.', 10000);
    return false;
  }
  const server = state.me.publicKey;
  try {
    // Пароль есть только в момент входа. По нему открываем серверную копию
    // автоматически — без кодов переноса и второго устройства.
    if (password && state.me.hasPassword) {
      const backup = await fetchKeyBackup(password, loginBackup);
      if (!current()) return false;
      const readFailed = backup?.readFailed === true;
      // A server-confirmed reset leaves the old backup encrypted with the
      // previous password. Only the matching device can reseal it directly.
      const afterReset = backup?.needsRewrap === true && server && local?.publicKey === server;
      let fromBackup = null;
      if (backup?.ct && !afterReset) {
        try {
          fromBackup = await identityProvider().unwrapBackup(identityContext(), backup, password, state.me.id);
        } catch {
          lastKeyBackupError = 'Резервная копия найдена, но не открылась. Если пароль менялся, введите прежний пароль.';
        }
      }
      if (!current()) {
        if (fromBackup?.candidateToken) await identityProvider().discardBackup(fromBackup.candidateToken).catch(() => {});
        return false;
      }
      const recovery = chooseIdentityRecovery({
        serverKey: server,
        backup: fromBackup,
        local,
        backupPresent: Boolean(backup?.ct),
        backupReadFailed: readFailed,
      });
      if (recovery === 'backup') {
        await identityProvider().acceptBackup(identityContext(), fromBackup.candidateToken);
        if (!current()) return false;
        if (!server) await publishIdentity(fromBackup, password);
        if (!current()) return false;
        await useIdentity(fromBackup);
        if (!current()) return false;
        // A previous password only unlocks the existing backup. Confirm today's
        // password in the existing save dialog before changing that backup.
        if (backup.previousPassword) openKeyUnlock('rebind');
        return true;
      }
      if (fromBackup?.candidateToken) await identityProvider().discardBackup(fromBackup.candidateToken).catch(() => {});
      if (!current()) return false;
      if (recovery === 'local') {
        if (!server) return await initializeIdentity(local, password);
        await useIdentity(local);
        if (!current()) return false;
        if (readFailed || (backup?.ct && !afterReset)) {
          notifyKeyBackupFailure();
          return false;
        }
        // Обновляем/создаём копию: при следующем входе новое устройство
        // подхватит ключ само.
        const saved = await uploadKeyBackup(password, '', server);
        if (!saved) notifyKeyBackupFailure();
        return saved;
      }
      if (recovery === 'generate') {
        const generated = await identityProvider().generate(identityContext());
        if (!current()) return false;
        return await initializeIdentity({ publicKey: generated.publicKey }, password);
      }
      // Пароль аккаунта сам по себе не доказывает, что другой локальный ключ
      // относится к опубликованной идентичности. Preserve both key and backup.
      if (!lastKeyBackupError) {
        lastKeyBackupError = server
          ? 'Локальный ключ не совпадает с ключом аккаунта. Восстановите резервную копию, прежде чем продолжить.'
          : 'Резервную копию не удалось открыть. Введите пароль, которым она была создана.';
      }
      if (state.me.hasPassword) {
        if (login && server && (backup?.missing || backup?.retryable || (backup?.needsRewrap && !backup.previousPassword))) {
          waitForMatchingBackup(password, server, lastKeyBackupError);
        } else {
          openKeyUnlock();
          $('e2ee-setup-error').textContent = lastKeyBackupError;
        }
      }
      else toast(lastKeyBackupError, 8000);
      return false;
    }
    // Пароля нет (вход через Яндекс) или серверная копия не открылась.
    // Локальный ключ всё равно используем — он уже есть на этом устройстве.
    if (local && (!server || server === local.publicKey)) {
      await useIdentity(local);
      if (!current()) return false;
      if (!server) {
        if (state.me?.hasPassword) {
          openKeyUnlock();
          return false;
        }
        await publishIdentity(local);
      }
    } else if (!local && !server) {
      if (!state.me?.hasPassword) {
        toast('Сначала задайте пароль аккаунта — без него ключ нельзя восстановить на новом устройстве.', 8000);
        openSettings('account');
        return false;
      }
      if (identityCreationNeedsPassword({ hasPassword: state.me.hasPassword, password, serverKey: server, localKey: local?.publicKey })) {
        openKeyUnlock();
        return false;
      }
      const generated = await identityProvider().generate(identityContext());
      if (!current()) return false;
      const identity = { publicKey: generated.publicKey };
      await useIdentity(identity);
      if (!current()) return false;
      await publishIdentity(identity);
    } else if (state.me?.hasPassword) {
      // Это уже авторизованное устройство с потерянным localStorage или новое
      // устройство. Вместо кода переноса просим пароль — серверная копия
      // открывается автоматически.
      openKeyUnlock();
      return false;
    } else {
      toast('Ключ шифрования этого аккаунта сохранён на другом устройстве. Задайте пароль в настройках, чтобы включить автовосстановление.');
      return false;
    }
    return e2eeReady();
  } catch (err) {
    if (!current()) return false;
    toast(`Шифрование: ${err.message}`);
    return false;
  }
}

let keyUnlockMode = 'restore';

function openKeyUnlock(mode = 'restore') {
  cancelBackupWait();
  showKeyUnlock(mode);
}

function showKeyUnlock(mode) {
  keyUnlockMode = mode;
  const rebind = mode === 'rebind';
  $('e2ee-setup-title').textContent = rebind ? 'Сохраните ключ под текущим паролем' : 'Восстановите ключ шифрования';
  $('e2ee-setup-text').textContent = rebind
    ? 'Введите текущий пароль аккаунта. Ключ с этого устройства будет заново сохранён под ним; старые копии больше не нужны.'
    : 'Введите пароль от аккаунта — ключ шифрования восстановится автоматически. Если пароль недавно меняли, введите прежний: копия могла быть зашифрована им.';
  $('e2ee-unlock-btn').textContent = rebind ? 'Сохранить' : 'Восстановить';
  $('e2ee-password').value = '';
  $('e2ee-setup-error').textContent = '';
  $('e2ee-setup').classList.remove('hidden');
  $('e2ee-password').focus();
}

// ---------- Ключи переписок ----------

// Keep the vault limit in force and retry locked messages once per window.
const vaultBusy = (error) => error?.message?.includes('Слишком много открытий ключей');

async function openEnvelope(context, sealed) {
  const current = currentIdentitySession();
  try {
    return await identityProvider().open(context, sealed);
  } catch (error) {
    if (vaultBusy(error) && current() && !e2ee.openRetry) {
      e2ee.openRetry = setTimeout(async () => {
        if (!current()) return;
        e2ee.openRetry = null;
        try {
          await redecryptAll();
          if (current()) await window.retryThreadKeys?.();
        } catch (err) {
          if (current()) console.warn('Не удалось перечитать историю:', err.message);
        }
      }, 61_000);
    }
    throw error;
  }
}

// The chat socket may have missed keys:updated while LiveKit kept running.
// Read only our new envelope over the authenticated API. Never rotate or
// share from a possibly outdated membership list during reconnection.
async function recoverVoiceKey(voice, session) {
  const identity = e2ee.identity;
  const sameSession = currentIdentitySession();
  const current = () => sameSession() && identity === e2ee.identity && e2eeReady() &&
    state.room === voice && voice.session === session && !session.closed && voice.reconnecting;
  if (!current() || session.checkingVoiceKey || Date.now() < (session.nextVoiceCheck || 0)) return;
  session.checkingVoiceKey = true;
  session.nextVoiceCheck = Date.now() + 1500;
  try {
    const path = `/keys/${roomConvOf(voice.roomId)}`;
    let data;
    try {
      data = await Api.get(path);
    } catch (error) {
      // LiveKit may stop reporting the same mismatch. Retry a transient read
      // once, keeping the in-flight lock and checking the session again.
      if (!current() || !(error.network || error.status >= 500)) throw error;
      await new Promise(resolve => setTimeout(resolve, 250));
      if (!current()) return;
      data = await Api.get(path);
    }
    const epoch = data.epoch;
    if (!current() || data.rotate || !Number.isSafeInteger(epoch) || epoch <= session.keyEpoch) return;
    const sealed = data.mine?.[epoch];
    if (typeof sealed !== 'string' || !sealed) return;
    const key = await openEnvelope(identityContext(), sealed);
    if (!current()) return;
    await session.setKey({ epoch, key });
  } catch (error) {
    if (!current()) return;
    if ([401, 403, 404].includes(error.status)) {
      leaveRoomVoice();
      toast('Нет доступа к голосовой комнате. Проверьте подключение и права.', 6000);
    } else if (!error.network && !vaultBusy(error) && !(error.status >= 500)) {
      leaveRoomVoice();
      toast('Не удалось обновить ключ голосовой комнаты. Подключитесь снова.', 6000);
    }
  } finally {
    session.checkingVoiceKey = false;
  }
}

function loadConv(conv) {
  const identity = e2ee.identity;
  const sameSession = currentIdentitySession();
  const current = () => sameSession() && identity === e2ee.identity;
  const context = identityContext();
  const cached = e2ee.convs.get(conv);
  if (cached) return cached.loading;
  const c = { keys: new Map(), epoch: 0, missing: [], rotate: false, unreadableEpochs: [] };
  c.loading = (async () => {
    const data = await Api.get(`/keys/${conv}`);
    if (!current()) throw new Error('Сеанс изменился');
    // A membership event changes who may receive a key. Only reuse the local
    // result for an identical envelope still present in this server response.
    const previous = e2ee.openedEnvelopes.get(conv);
    const opened = new Map();
    const remember = () => {
      if (current() && e2ee.convs.get(conv) === c) e2ee.openedEnvelopes.set(conv, opened);
    };
    for (const [epoch, sealed] of Object.entries(data.mine || {})) {
      if (!current()) throw new Error('Сеанс изменился');
      try {
        const old = previous?.get(epoch);
        const key = old && old.sealed === sealed ? old.key : await openEnvelope(context, sealed);
        c.keys.set(Number(epoch), key);
        opened.set(epoch, { sealed, key });
      } catch (error) {
        if (vaultBusy(error)) {
          // A conversation can span more epochs than fit in one minute.
          remember();
          throw error;
        }
        c.unreadableEpochs.push(Number(epoch));
        console.warn(`Не удалось открыть конверт ключа переписки ${conv}, версия ${epoch}:`, error?.message || error);
      }
    }
    Object.assign(c, { epoch: Number(data.epoch) || 0, missing: data.missing || [], rotate: Boolean(data.rotate) });
    if (!current()) throw new Error('Сеанс изменился');
    remember();
    if (e2ee.convs.get(conv) === c) E2EEShareRetry.sendTracked(conv, c, shareKeys).catch(() => {});
    return c;
  })();
  c.loading.catch(() => { if (e2ee.convs.get(conv) === c) e2ee.convs.delete(conv); });
  e2ee.convs.set(conv, c);
  return c.loading;
}

/** Делимся ключами (всеми версиями, что есть у нас) с теми, у кого последней версии нет */
async function shareKeys(conv, c) {
  const current = currentIdentitySession();
  const targets = c.missing.filter((id) => id !== state.me.id && publicKeyOf(id));
  if (!targets.length || !c.keys.has(c.epoch)) return;
  for (const [epoch, key] of c.keys) {
    const sealed = {};
    const keyHashes = {};
    for (const id of targets) {
      const publicKey = publicKeyOf(id);
      sealed[id] = await E2EE.seal(key, publicKey);
      keyHashes[id] = await sha256Hex(publicKey);
    }
    if (!current()) return;
    await Api.post(`/keys/${conv}`, { epoch, sealed, keyHashes });
  }
}

/** Refresh cached recipient identities after the server rejects an envelope as stale. */
async function refreshConversationRecipientKeys(conv) {
  for (const id of new Set(convMembersLocal(conv))) {
    if (id === state.me.id) continue;
    const member = userById(id);
    if (!member) continue;
    const current = await Api.get(`/users/${id}/prekeys`);
    if (current?.identityPublic) member.publicKey = current.identityPublic;
  }
}

/** Ключ для отправки: последняя версия, если она у нас есть и её не пора менять; иначе — новая версия */
async function sendKey(conv, retry = true) {
  const checkSession = Api.sessionGuard();
  const c = await loadConv(conv);
  checkSession();
  if (c.epoch && !c.rotate && c.keys.has(c.epoch)) return { epoch: c.epoch, key: c.keys.get(c.epoch) };
  if (c.epoch && c.unreadableEpochs.includes(c.epoch)) {
    throw new Error('Сохранённый ключ переписки не удалось открыть на этом устройстве. Восстановите ключ аккаунта; новый ключ не создавайте, чтобы сохранить доступ к истории.');
  }
  const key = E2EE.newConvKey();
  const sealed = {};
  const keyHashes = {};
  for (const id of new Set([state.me.id, ...convMembersLocal(conv)])) {
    const pub = publicKeyOf(id);
    if (pub) {
      sealed[id] = await E2EE.seal(key, pub);
      keyHashes[id] = await sha256Hex(pub);
    }
  }
  let acceptedSealed = '';
  try {
    checkSession();
    const response = await Api.post(`/keys/${conv}`, { epoch: c.epoch + 1, sealed, keyHashes });
    if (Number(response?.acceptedEpoch) === c.epoch + 1 && typeof response.acceptedSealed === 'string') {
      acceptedSealed = response.acceptedSealed;
    }
  } catch (err) {
    checkSession();
    // Кто-то успел раньше — берём его версию
    e2ee.convs.delete(conv);
    if (retry && err.status === 409 && err.message.includes('Ключ участника изменился')) {
      await refreshConversationRecipientKeys(conv);
      return sendKey(conv, false);
    }
    if (retry && (err.status === 409 || err.status === 403)) return sendKey(conv, false);
    throw err;
  }

  // Новые серверы возвращают канонический envelope прямо из записи. Это
  // исключает гонку между записью и отдельным GET; старые серверы используют fallback.
  let acceptedKey = null;
  if (acceptedSealed) {
    try {
      acceptedKey = await openEnvelope(identityContext(), acceptedSealed);
    } catch (err) {
      console.error('Принятый ключ переписки сохранён, но не открылся на этом устройстве:', err);
    }
  }

  checkSession();
  e2ee.convs.delete(conv);
  let accepted = null;
  try {
    accepted = await loadConv(conv);
  } catch (err) {
    if (!acceptedKey) throw err;
    console.warn('Не удалось обновить состояние ключей переписки после записи:', err);
  }

  checkSession();
  const acceptedEpoch = c.epoch + 1;
  if (!acceptedKey) acceptedKey = accepted?.keys.get(acceptedEpoch) ?? null;
  if (!acceptedKey) throw new Error('Сервер не вернул ключ для этого устройства. Проверьте синхронизацию ключа аккаунта и повторите отправку.');

  if (accepted) {
    accepted.keys.set(acceptedEpoch, acceptedKey);
    accepted.missing = accepted.missing.filter((id) => id !== state.me.id);
    if (accepted.epoch === acceptedEpoch) accepted.rotate = false;
  } else {
    accepted = {
      ...c,
      keys: new Map(c.keys),
      epoch: acceptedEpoch,
      missing: c.missing.filter((id) => id !== state.me.id),
      rotate: false,
      loading: null,
    };
    accepted.keys.set(acceptedEpoch, acceptedKey);
    accepted.loading = Promise.resolve(accepted);
    e2ee.convs.set(conv, accepted);
  }

  const latestEpoch = accepted.epoch > acceptedEpoch && !accepted.rotate && accepted.keys.has(accepted.epoch)
    ? accepted.epoch
    : acceptedEpoch;
  const latestKey = accepted.keys.get(latestEpoch) ?? acceptedKey;
  return { epoch: latestEpoch, key: latestKey };
}

// ---------- Отправка ----------

const IMAGE_MIME = /^image\/(png|jpe?g|gif|webp)$/;
const VIDEO_MIME = /^video\/(mp4|webm|ogg)$/;
const AUDIO_MIME = /^audio\/(mpeg|mp3|ogg|wav|webm|aac|mp4|x-m4a)$/;
/** Как показывать файл: картинкой, видео, звуком или карточкой */
const kindOfMime = (mime) => (IMAGE_MIME.test(mime) ? 'image' : VIDEO_MIME.test(mime) ? 'video' : AUDIO_MIME.test(mime) ? 'audio' : 'file');

/** Файл перед загрузкой: шифруем его ключом; ключ, имя и тип уйдут внутри сообщения */
async function encryptForUpload(file) {
  const { data, key, iv } = await E2EE.encryptFile(await file.arrayBuffer());
  // Серверу — безымянные байты: имя и тип файла уходят только внутри зашифрованного сообщения
  const blob = new File([data], 'encrypted.bin', { type: 'application/octet-stream' });
  return { blob, secret: { key, iv, name: file.name || 'файл', mime: file.type || 'application/octet-stream', size: file.size, kind: kindOfMime(file.type) } };
}

/** Тело запроса для отправки: конверт вместо текста; plain — то, что увидит отправитель сразу */
async function encryptV2Outgoing(conv, peerId, plain) {
  if (!identityProvider()?.x3dhInitiator) return null;
  const checkSession = Api.sessionGuard();
  let list;
  try { list = await Api.get(`/users/${peerId}/prekeys`); } catch { return null; }
  if (!list?.identityPublic || !Array.isArray(list.devices) || !list.devices.length) return null;
  const serverKey = await (window.desktop?.update || window.SozvonBrowser)?.publicKey?.();
  if (!serverKey) return null;
  checkSession();
  const context = identityContext();
  const role = state.me.id < peerId ? 'a' : 'b';
  const myDevice = await deviceHash();
  const copies = [];
  const accountCopies = [];
  for (const device of list.devices) {
    if (!device?.deviceHash || !device?.signature || !device?.signedPrekeyPublic) continue;
    const bundle = {
      identityPublic: list.identityPublic,
      signedPrekeyPublic: device.signedPrekeyPublic,
      signature: device.signature,
      createdAt: device.createdAt,
    };
    if (!(await identityProvider().x3dhVerify(bundle, serverKey))) continue;
    checkSession();
    const init = await identityProvider().x3dhInitiator(context, bundle);
    const stateKey = `${conv}|to:${device.deviceHash}`;
    await identityProvider().ratchetEnsureStatic(context, stateKey, init.root, role, bundle.identityPublic);
    await identityProvider().ratchetRotate(context, stateKey);
    const { envelope: ratchet, messageKey } = await identityProvider().ratchetEncryptWithKey(context, stateKey, plain, `${conv}|v3|${device.deviceHash}`);
    copies.push({
      deviceHash: device.deviceHash,
      fromDevice: myDevice,
      x3dh: { identityPublic: e2ee.identity.publicKey, ephemeralPublic: init.ephemeralPublic },
      ratchet,
    });
    accountCopies.push({ userId: Number(peerId), deviceHash: device.deviceHash, sealedKey: await E2EE.seal(messageKey, list.identityPublic) });
  }
  if (!copies.length) return null;
  checkSession();
  const { epoch, key } = await sendKey(conv);
  const self = await E2EE.encryptMessage(key, plain, { conv, epoch, from: state.me.id });
  return { v: 3, conv, from: state.me.id, fromDevice: myDevice, copies, accountCopies, self };
}

async function wrapWithRoot(rootB64, bytes) {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(rootB64), (c) => c.charCodeAt(0)), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
  return { iv: btoa(String.fromCharCode(...iv)), ct: btoa(String.fromCharCode(...new Uint8Array(ct))) };
}

async function unwrapWithRoot(rootB64, sealed) {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(rootB64), (c) => c.charCodeAt(0)), 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Uint8Array.from(atob(sealed.iv), (c) => c.charCodeAt(0)) },
    key,
    Uint8Array.from(atob(sealed.ct), (c) => c.charCodeAt(0))
  ));
}

function backfillRoomAccountCopy(m, conv, rawKey) {
  const userId = Number(state.me?.id);
  const identityPublic = e2ee.identity?.publicKey;
  const sessionEpoch = e2ee.sessionEpoch;
  if (!m?.id || !userId || !identityPublic || (m.enc.accountCopies || []).some((copy) => Number(copy.userId) === userId)) return null;
  const syncKey = `${serverScope()}:${userId}:${conv}:${m.id}`;
  if (e2ee.accountCopySync.has(syncKey)) return e2ee.accountCopyPending.get(syncKey) || null;
  e2ee.accountCopySync.add(syncKey);
  const keyB64 = btoa(String.fromCharCode(...rawKey));
  const roomId = Number(conv.slice(5));
  const isCurrent = () => e2ee.sessionEpoch === sessionEpoch && Number(state.me?.id) === userId && e2ee.identity?.publicKey === identityPublic;
  const task = enqueueRoomAccountCopy(async () => {
    const sealedKey = await E2EE.seal(keyB64, identityPublic);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!isCurrent()) throw new Error('Account changed during room-key migration');
      try {
        await Api.post(`/rooms/${roomId}/messages/${m.id}/account-copy`, { sealedKey });
        if (!isCurrent()) throw new Error('Account changed during room-key migration');
        m.enc.accountCopies ||= [];
        if (!m.enc.accountCopies.some((copy) => Number(copy.userId) === userId)) {
          m.enc.accountCopies.push({ userId, sealedKey });
        }
        return;
      } catch (error) {
        const retryable = error?.network || error?.status === 429 || error?.status >= 500;
        if (!retryable || attempt === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
  });
  e2ee.accountCopyPending.set(syncKey, task);
  task.finally(() => {
    e2ee.accountCopySync.delete(syncKey);
    e2ee.accountCopyPending.delete(syncKey);
  }).catch(() => {});
  return task;
}

const ROOM_KEY_BACKFILL_PAGE = 50;
const roomKeyBackfillCursor = (server, userId, roomId) =>
	`e2ee:room-copy-backfill:v3:${server}:${Number(userId)}:${Number(roomId)}`;

/**
 * Normal room history loads only fetch the latest page until the user scrolls
 * upward. Migrate older v4 per-device key copies in the background so the
 * account-level recovery key is not dependent on manually visiting every page.
 */
function scheduleRoomHistoryBackfill() {
  const userId = Number(state.me?.id);
  const server = serverScope();
  if (!userId || !e2eeReady() || !state.rooms?.size) return;
  const runKey = `${server}:${userId}`;
  if (e2ee.roomHistoryBackfillRuns.has(runKey)) return;
  const sessionEpoch = e2ee.sessionEpoch;
  const isCurrent = () => e2ee.sessionEpoch === sessionEpoch && Number(state.me?.id) === userId && serverScope() === server && e2eeReady();
  const task = (async () => {
    // Keep login and the visible chat responsive before starting bulk history IO.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    for (const roomId of [...state.rooms.keys()]) {
      if (!isCurrent()) return;
      const cursorKey = roomKeyBackfillCursor(server, userId, roomId);
      const savedCursor = Number(localStorage.getItem(cursorKey)) || 0;
      let newestScanned = 0;
      let roomComplete = false;
      const conv = roomConvOf(roomId);
      let localDeviceHash = null;
      let before;
      while (isCurrent() && state.rooms.has(roomId)) {
        const query = new URLSearchParams({ limit: String(ROOM_KEY_BACKFILL_PAGE), includeThreads: '1' });
        if (before) query.set('before', String(before));
        let page;
        try {
          page = await Api.get(`/rooms/${roomId}/messages?${query}`);
        } catch {
          // Do not advance this room's cursor on offline/revoked access. The
          // next run restarts from the previous complete scan boundary.
          break;
        }
        if (!Array.isArray(page)) break;
        if (!page.length) {
          roomComplete = true;
          break;
        }
        const ids = page.map((message) => Number(message.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
        if (!ids.length) break;
        const oldest = Math.min(...ids);
        newestScanned = Math.max(newestScanned, ...ids);
        const reachedCursor = Boolean(savedCursor && oldest <= savedCursor);

        let pageComplete = true;
        for (const message of page) {
          if (!isCurrent() || !state.rooms.has(roomId)) return;
          if (savedCursor && Number(message.id) <= savedCursor) continue;
          if (message?.enc?.v !== 4 || !message.id) continue;
          const hasAccountCopy = (message.enc.accountCopies || []).some((copy) => Number(copy.userId) === userId);
          if (hasAccountCopy) continue;
          localDeviceHash ||= await deviceHash();
          const hasLocalDeviceCopy = (message.enc.copies || []).some((copy) => Number(copy.userId) === userId && copy.deviceHash === localDeviceHash);
          if (!hasLocalDeviceCopy) continue;
          try {
            await decryptV4Room(message, conv, { awaitBackfill: true });
          } catch {
            // Keep the cursor behind an unreadable message or a failed upload.
            pageComplete = false;
            break;
          }
        }
        if (!pageComplete) break;
        if (reachedCursor) {
          roomComplete = true;
          break;
        }
        before = oldest;
        if (page.length < ROOM_KEY_BACKFILL_PAGE) {
          roomComplete = true;
          break;
        }
        // The account-copy queue itself enforces the server rate limit. This
        // small gap also bounds read traffic for rooms with no legacy envelopes.
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      // Persist the newest ID observed only after a complete pass. On later
      // runs, scan new IDs until reaching this high-water mark, avoiding a full
      // history walk on every startup. The v3 key intentionally ignores older
      // cursor versions because this pass now includes previously unscanned
      // thread replies as well as root messages.
      if (roomComplete && isCurrent() && state.rooms.has(roomId) && newestScanned > savedCursor) {
        localStorage.setItem(cursorKey, String(newestScanned));
      }
    }
  })();
  e2ee.roomHistoryBackfillRuns.set(runKey, task);
  task.finally(() => {
    if (e2ee.roomHistoryBackfillRuns.get(runKey) === task) e2ee.roomHistoryBackfillRuns.delete(runKey);
  }).catch(() => {});
}

async function encryptV4Room(conv, room, plain) {
  if (!identityProvider()?.x3dhInitiator) return null;
  const checkSession = Api.sessionGuard();
  const members = room?.members?.map((m) => Number(m.id)).filter(Boolean) || [];
  if (!members.length) return null;
  const serverKey = await (window.desktop?.update || window.SozvonBrowser)?.publicKey?.();
  if (!serverKey) return null;
  const context = identityContext();
  const myDevice = await deviceHash();
  const msgKey = crypto.getRandomValues(new Uint8Array(32));
  const msgAes = await crypto.subtle.importKey('raw', msgKey, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payloadCT = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`${conv}|v4`) },
    msgAes,
    new TextEncoder().encode(JSON.stringify(plain))
  );
  const copies = [];
  const accountCopies = [];
  const msgKeyB64 = btoa(String.fromCharCode(...msgKey));
  for (const memberId of members) {
    checkSession();
    let list;
    try { list = await Api.get(`/users/${memberId}/prekeys`); } catch { return null; }
    if (!list?.identityPublic || !Array.isArray(list.devices) || !list.devices.length) return null;
    accountCopies.push({ userId: memberId, sealedKey: await E2EE.seal(msgKeyB64, list.identityPublic) });
    for (const device of list.devices) {
      if (!device?.deviceHash || !device?.signature || !device?.signedPrekeyPublic) return null;
      const bundle = { identityPublic: list.identityPublic, signedPrekeyPublic: device.signedPrekeyPublic, signature: device.signature, createdAt: device.createdAt };
      if (!(await identityProvider().x3dhVerify(bundle, serverKey))) return null;
      checkSession();
      const init = await identityProvider().x3dhInitiator(context, bundle);
      const sealedKey = await wrapWithRoot(init.root, msgKey);
      copies.push({
        userId: memberId,
        deviceHash: device.deviceHash,
        fromDevice: myDevice,
        x3dh: { identityPublic: e2ee.identity.publicKey, ephemeralPublic: init.ephemeralPublic },
        sealedKey,
      });
    }
  }
  return {
    v: 4,
    conv,
    from: state.me.id,
    fromDevice: myDevice,
    payload: { iv: btoa(String.fromCharCode(...iv)), ct: btoa(String.fromCharCode(...new Uint8Array(payloadCT))) },
    copies,
    accountCopies,
  };
}

async function encryptOutgoing(conv, { text, files = [], preview = null, reply = null, forward = null, eventId = null, sovonAnswer = null, sovonTopic = null }) {
  if (!e2eeReady()) throw new Error('Сначала настройте шифрование на этом устройстве');
  const checkSession = Api.sessionGuard();
  const plain = {
    text,
    files: files.map(({ id, key, iv, name, mime, size, kind }) => ({ id, key, iv, name, mime, size, kind })),
    preview,
    // Ответ целиком внутри конверта: сервер видит только id, текст цитаты остаётся зашифрованным
    reply: reply ? { id: reply.id, fromId: reply.fromId, text: reply.text || '' } : null,
    // Автор пересланного: снимок, потому что получатель может его не знать
    forward,
    // Событие канала: в сообщении только id, само событие приходит вместе с комнатой
    ...(eventId ? { eventId } : {}),
    ...(sovonAnswer ? { sovonAnswer } : {}),
    ...(sovonAnswer && sovonTopic ? { sovonTopic } : {}),
  };
  const dm = /^dm:(\d+)-(\d+)$/.exec(conv);
  if (dm) {
    const a = Number(dm[1]);
    const b = Number(dm[2]);
    const peer = a === state.me.id ? b : a;
    try {
      const wire = await encryptV2Outgoing(conv, peer, plain);
      checkSession();
      if (wire) {
        return {
          body: { text: LOCKED_TEXT, enc: wire, attachmentIds: files.map((f) => f.id), replyToId: reply?.id ?? null },
          plain,
        };
      }
    } catch (err) {
      console.warn('v2 не отправлен, используется v1:', err.message);
    }
  }
  const roomMatch = /^room:(\d+)$/.exec(conv);
  if (roomMatch) {
    const room = roomById(Number(roomMatch[1]));
    if (room) {
      try {
        const wire = await encryptV4Room(conv, room, plain);
        checkSession();
        if (wire) {
          return { body: { text: LOCKED_TEXT, enc: wire, attachmentIds: files.map((f) => f.id), replyToId: reply?.id ?? null }, plain };
        }
      } catch (err) {
        console.warn('v4 room не отправлен, используется v1:', err.message);
      }
    }
  }
  checkSession();
  const { epoch, key } = await sendKey(conv);
  checkSession();
  const enc = await E2EE.encryptMessage(key, plain, { conv, epoch, from: state.me.id });
  checkSession();
  return {
    body: { text: LOCKED_TEXT, enc, attachmentIds: files.map((f) => f.id), replyToId: reply?.id ?? null },
    plain,
  };
}

/** Файл ушёл на сервер зашифрованным; attachment — { id, url } от сервера и { key, iv, name, mime, size, kind } для сообщения */
function uploadEncrypted(file, onProgress) {
  const current = currentIdentitySession();
  const controller = new AbortController();
  const done = encryptForUpload(file).then(async ({ blob, secret }) => {
    if (!current()) throw new Error('Загрузка отменена');
    const stored = await uploadFile(blob, onProgress, controller.signal);
    if (!current()) throw new Error('Загрузка отменена');
    return { ...secret, id: stored.id, url: stored.url };
  });
  return { done, abort: () => controller.abort(new Error('Загрузка отменена')) };
}

// ---------- Расшифровка ----------

/** Расшифровать сообщения переписки: m.plain — содержимое, m.locked — почему не получилось */
async function decryptV2(m, conv) {
  if (m.enc.self) {
    const c = await loadConv(conv).catch(() => null);
    const key = c?.keys.get(m.enc.self.epoch);
    if (!key) throw new Error('Нет ключа для собственной копии');
    return E2EE.decryptMessage(key, m.enc.self, { conv, epoch: m.enc.self.epoch, from: m.fromId });
  }
  const current = currentIdentitySession();
  const context = identityContext();
  const myHash = await deviceHash();
  const copies = m.enc.copies || [];
  const copy = copies.find((c) => c.deviceHash === myHash);
  const identity = identityProvider();
  if (copy && current()) {
    try {
      const root = await identity.x3dhResponder(context, copy.x3dh.identityPublic, copy.x3dh.ephemeralPublic);
      const role = context.userId < Number(m.fromId) ? 'a' : 'b';
      const stateKey = `${conv}|peer:${copy.fromDevice}`;
      await identity.ratchetEnsureStatic(context, stateKey, root.root, role, copy.x3dh.identityPublic);
      const opened = await identity.ratchetDecryptWithKey(context, stateKey, copy.ratchet, `${conv}|v3|${myHash}`);
      if (current()) {
        backfillDMAccountCopy(m, conv, opened.messageKey, myHash);
        return opened.payload;
      }
    } catch (error) {
      if (!m.enc.accountCopies?.length) throw error;
    }
  }
  for (const account of m.enc.accountCopies || []) {
    if (!current() || Number(account.userId) !== context.userId || !account.sealedKey) continue;
    const archived = copies.find((c) => c.deviceHash === account.deviceHash);
    if (!archived) continue;
    try {
      const key = await openEnvelope(context, account.sealedKey);
      const payload = await identity.ratchetDecryptWithMessageKey(archived.ratchet, `${conv}|v3|${account.deviceHash}`, key);
      if (current()) return payload;
    } catch {
      // Another device may already have preserved a readable copy.
    }
  }
  throw new Error('Нет доступной копии для этого устройства');
}

function backfillDMAccountCopy(m, conv, messageKey, deviceHashValue) {
  const userId = Number(state.me?.id);
  const peerId = Number(m?.fromId);
  const identityPublic = e2ee.identity?.publicKey;
  const sessionEpoch = e2ee.sessionEpoch;
  if (!m?.id || !userId || Number(m.toId) !== userId || !peerId || !identityPublic || !deviceHashValue ||
      (m.enc.accountCopies || []).some((copy) => Number(copy.userId) === userId && copy.deviceHash === deviceHashValue)) return null;
  const syncKey = `${serverScope()}:${userId}:${conv}:${m.id}:${deviceHashValue}`;
  if (e2ee.accountCopySync.has(syncKey)) return e2ee.accountCopyPending.get(syncKey) || null;
  e2ee.accountCopySync.add(syncKey);
  const isCurrent = () => e2ee.sessionEpoch === sessionEpoch && Number(state.me?.id) === userId && e2ee.identity?.publicKey === identityPublic;
  const task = enqueueRoomAccountCopy(async () => {
    const sealedKey = await E2EE.seal(messageKey, identityPublic);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!isCurrent()) throw new Error('Account changed during DM-key migration');
      try {
        const updated = await Api.post(`/messages/${peerId}/${m.id}/account-copy`, { deviceHash: deviceHashValue, sealedKey });
        if (!isCurrent()) throw new Error('Account changed during DM-key migration');
        if (updated?.enc) m.enc = updated.enc;
        else {
          m.enc.accountCopies ||= [];
          m.enc.accountCopies.push({ userId, deviceHash: deviceHashValue, sealedKey });
        }
        return;
      } catch (error) {
        const retryable = error?.network || error?.status === 429 || error?.status >= 500;
        if (!retryable || attempt === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
  });
  e2ee.accountCopyPending.set(syncKey, task);
  task.finally(() => {
    e2ee.accountCopySync.delete(syncKey);
    e2ee.accountCopyPending.delete(syncKey);
  }).catch(() => {});
  return task;
}

async function decryptV4Room(m, conv, { awaitBackfill = false } = {}) {
  const current = currentIdentitySession();
  const context = identityContext();
  const myHash = await deviceHash();
  const device = (m.enc.copies || []).find((c) => Number(c.userId) === context.userId && c.deviceHash === myHash);
  const account = (m.enc.accountCopies || []).find((c) => Number(c.userId) === context.userId && c.sealedKey);
  if (device && current()) {
    try {
      const root = await identityProvider().x3dhResponder(context, device.x3dh.identityPublic, device.x3dh.ephemeralPublic);
      const msgKey = await unwrapWithRoot(root.root, device.sealedKey);
      const payload = await decryptRoomPayload(m, conv, msgKey);
      if (!current()) throw new Error('Аккаунт изменился');
      const pending = backfillRoomAccountCopy(m, conv, msgKey);
      if (awaitBackfill) await pending;
      return payload;
    } catch (error) {
      if (!account) throw error;
    }
  }
  if (!account || !current()) throw new Error('Нет копии сообщения для этого аккаунта');
  const raw = await openEnvelope(context, account.sealedKey);
  const payload = await decryptRoomPayload(m, conv, Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)));
  if (!current()) throw new Error('Аккаунт изменился');
  return payload;
}

async function decryptRoomPayload(m, conv, msgKey) {
  const key = await crypto.subtle.importKey('raw', msgKey, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Uint8Array.from(atob(m.enc.payload.iv), (c) => c.charCodeAt(0)), additionalData: new TextEncoder().encode(`${conv}|v4`) },
    key,
    Uint8Array.from(atob(m.enc.payload.ct), (c) => c.charCodeAt(0))
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

// Old caches shared a name across all accounts on a server. Only migrate
// a record once the active device has authenticated and opened it.
async function decryptCachedMessage(m, conv, current) {
  if (!current()) return;
  const context = identityContext();
  const room = m.enc.v === 4;
  const prefix = `e2ee:${room ? 'v4' : 'v2'}plain:${context.server}`;
  const suffix = `${m.id}:${m.editedAt || 0}`;
  const cacheKey = `${prefix}:${context.userId}:${conv}:${suffix}`;
  const legacyKey = `${prefix}:${suffix}`;
  const identity = identityProvider();
  for (const key of [cacheKey, legacyKey]) {
    if (!current()) return;
    let cached;
    try {
      cached = localStorage.getItem(key);
      if (!cached) continue;
      const opened = await identity.cacheOpen(context, cached);
      if (!current()) return;
      if (opened === null) continue;
      m.plain = JSON.parse(opened);
    } catch {
      continue;
    }
    delete m.locked;
    if (key === legacyKey) {
      try {
        localStorage.setItem(cacheKey, cached);
        if (localStorage.getItem(key) === cached) localStorage.removeItem(key);
      } catch {
        // Keep the readable legacy record if storage is full.
      }
    }
    if (room && !m.enc.accountCopies?.some((copy) => Number(copy.userId) === context.userId)
        && m.enc.copies?.some((copy) => Number(copy.userId) === context.userId)) {
      decryptV4Room(m, conv).catch(() => {});
    }
    return;
  }

  if (!current()) return;
  try {
    const plain = room ? await decryptV4Room(m, conv) : await decryptV2(m, conv);
    if (!current()) return;
    m.plain = plain;
    delete m.locked;
    try {
      const sealed = await identity.cacheSeal(context, JSON.stringify(plain));
      if (current()) localStorage.setItem(cacheKey, sealed);
    } catch {
      // A cache write failure must not hide a successfully opened message.
    }
  } catch {
    if (current()) m.locked = 'broken';
  }
}

async function decryptMessages(list, conv) {
  const encrypted = list.filter((m) => m.enc && !m.plain);
  if (!encrypted.length) return;
  if (!e2eeReady()) {
    for (const m of encrypted) m.locked = 'no-identity';
    return;
  }
  const v2 = encrypted.filter((m) => m.enc.v === 2 || m.enc.v === 3).sort((a, b) => Number(a.id) - Number(b.id));
  const v4 = encrypted.filter((m) => m.enc.v === 4);
  const v1 = encrypted.filter((m) => m.enc.v !== 2 && m.enc.v !== 3 && m.enc.v !== 4);
  const current = currentIdentitySession();
  let c = v1.length ? await loadConv(conv).catch(() => null) : null;
  if (!current()) return;
  // Ключа нужной версии нет — возможно, им только что поделились: перечитываем один раз
  if (c && v1.some((m) => !c.keys.has(m.enc.epoch))) {
    e2ee.convs.delete(conv);
    c = await loadConv(conv).catch(() => null);
  }
  if (!current()) return;
  let freshConvPromise;
  const refreshConvKeys = () => {
    if (!freshConvPromise) {
      // A failed decryption warrants a fresh open, even for an identical envelope.
      e2ee.openedEnvelopes.delete(conv);
      e2ee.convs.delete(conv);
      freshConvPromise = loadConv(conv);
    }
    return freshConvPromise;
  };
  await Promise.all([
    ...v1.map(async (m) => {
      const epoch = Number(m.enc.epoch);
      const key = c?.keys.get(epoch);
      if (!key) return (m.locked = c?.unreadableEpochs.includes(epoch) ? 'key-open-failed' : 'no-key');
      try {
        const plain = await E2EE.decryptMessage(key, m.enc, { conv, epoch: m.enc.epoch, from: m.fromId });
        if (!current()) return;
        m.plain = plain;
        delete m.locked;
      } catch {
        try {
          if (!current()) return;
          const fresh = await refreshConvKeys();
          if (!current()) return;
          const freshKey = fresh.keys.get(epoch);
          if (!freshKey) {
            m.locked = fresh.unreadableEpochs.includes(epoch) ? 'key-open-failed' : 'no-key';
            return;
          }
          const plain = await E2EE.decryptMessage(freshKey, m.enc, { conv, epoch: m.enc.epoch, from: m.fromId });
          if (!current()) return;
          m.plain = plain;
          delete m.locked;
        } catch {
          m.locked = 'broken';
        }
      }
    }),
    ...v2.map((m) => serializeRatchetDecrypt(conv, () => decryptCachedMessage(m, conv, current))),
    ...v4.map((m) => decryptCachedMessage(m, conv, current)),
  ]);
}

/** Переписки, которые сейчас в памяти, и их сообщения */
function* knownConvs() {
  for (const [map, convOf] of [[state.history, dmConvOf], [state.roomHistory, roomConvOf]]) {
    for (const [id, list] of map) {
      yield [convOf(id), list];
      const visible = visibleHistory(list);
      if (visible !== list) yield [convOf(id), visible];
    }
  }
}

/** Заново пробуем то, что не расшифровалось (появился свой ключ или поделились ключом переписки) */
async function redecryptAll(onlyConv = null) {
  const current = currentIdentitySession();
  for (const [conv, list] of knownConvs()) {
    if (!current()) return;
    if (onlyConv && conv !== onlyConv) continue;
    const locked = list.filter((m) => m.locked);
    if (!locked.length) continue;
    for (const m of locked) delete m.locked;
    await decryptMessages(locked, conv);
  }
  if (!current()) return;
  renderMessages();
  if (state.selectedRoomId) renderRoomMessages();
}

/** Расшифрованный файл вложения (адрес blob:) — один раз на вложение */
function decryptedFileUrl(a) {
  if (!e2ee.files.has(a.id)) {
    const p = (async () => {
      const res = await fetch(`${Api.base}${a.url}`);
      if (!res.ok) throw new Error('Файл не найден');
      const plain = await E2EE.decryptFile(await res.arrayBuffer(), a.key, a.iv);
      return URL.createObjectURL(new Blob([plain], { type: a.mime }));
    })();
    p.catch(() => e2ee.files.delete(a.id));
    e2ee.files.set(a.id, p);
  }
  return e2ee.files.get(a.id);
}

// ---------- Ключи собеседников: смена ключа и код проверки ----------

const seenKeysStore = () => scopedKey('seen');
const changedKeysStore = () => scopedKey('changed');
const keyChanged = (userId) => readKeyNotes('changed', [])?.includes(userId) ?? true;

const keyHistoryRootKey = (userId) => `e2ee:${serverScope()}:keyhistory:${userId}`;
const KEY_WITNESS_URL = 'https://cdn.jsdelivr.net/gh/IlyaDasler/sozvon@main/transparency/key-history.json';
let keyWitnessCache = null;
async function witnessedKeyHistory(entryHash) {
  if (!entryHash) return null;
  try {
    if (!keyWitnessCache) {
      const res = await fetch(KEY_WITNESS_URL, { cache: 'no-store' });
      if (!res.ok) return null;
      keyWitnessCache = await res.json();
    }
    const users = Array.isArray(keyWitnessCache?.users) ? keyWitnessCache.users : [];
    return users.some((user) => (user.entries || []).some((entry) => entry.entryHash === entryHash));
  } catch {
    return null;
  }
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyKeyHistory(userId, items) {
  const result = await validateKeyHistory(userId, items, {
    hashEntry: (prevHash, id, publicKey, at) => sha256Hex(`${prevHash}|${id}|${publicKey}|${at}`),
    verifySignature: (window.desktop?.update || window.SozvonBrowser)?.verifyKeyHistory,
  });
  if (!result.valid) {
    const detail = result.reason === 'invalid-signature' ? 'Подпись истории ключей неверна или отсутствует.' :
      result.reason === 'signature-unavailable' ? 'Не удалось проверить подпись истории ключей.' :
        'История ключей не прошла проверку целостности.';
    toast(`${detail} Не доверяйте новому ключу без сверки кода.`, 10000);
    return [];
  }
  const { ordered, latest, oldestPreviousHash } = result;
  if (latest) {
    const cached = store.get(keyHistoryRootKey(userId), '');
    if (cached && !ordered.some((item) => item.entryHash === cached) && oldestPreviousHash !== cached) {
      toast('История ключей переписана сервером — сверьте ключ вручную.', 10000);
      return [];
    }
    store.set(keyHistoryRootKey(userId), latest);
    const witnessed = await witnessedKeyHistory(latest);
    if (witnessed === false) console.warn('История ключей ещё не подтверждена внешним журналом');
    if (witnessed === true) store.set(`${keyHistoryRootKey(userId)}:witnessed`, latest);
  }
  return items;
}

async function fetchKeyHistory(userId) {
  try {
    const data = await Api.get(`/users/${userId}/key-history`);
    const items = Array.isArray(data?.items) ? data.items : [];
    return await verifyKeyHistory(userId, items);
  } catch {
    return [];
  }
}

function setKeyChanged(userId, changed) {
  const ids = readKeyNotes('changed', []);
  if (!ids) return false;
  if (ids.includes(userId) === changed) return true;
  try {
    localStorage.setItem(changedKeysStore(), JSON.stringify(changed ? [...ids, userId] : ids.filter((id) => id !== userId)));
    return true;
  } catch {
    return false;
  }
}

/** Запоминаем ключи людей; ключ, отличный от виденного раньше, отмечаем — стоит сверить код. Возвращает сменившихся */
function noteKeys(users) {
  const seen = readKeyNotes('seen', {});
  if (!seen) return [];
  let updated = false;
  const changed = [];
  for (const u of users) {
    if (!u?.publicKey || u.id === state.me.id || seen[u.id] === u.publicKey) continue;
    if (seen[u.id]) {
      if (!setKeyChanged(u.id, true)) continue;
      changed.push(u);
    }
    seen[u.id] = u.publicKey;
    updated = true;
  }
  if (updated) store.set(seenKeysStore(), seen);
  return changed;
}

/** Человек обновил профиль. Сменился его ключ — копии ключей переписок для него пропали: делимся заново.
    Сменился мой — значит, на другом устройстве создали новый: здесь его нужно восстановить по паролю */
function onUserKey(user) {
  if (!state.me || !user.publicKey || !e2eeReady()) return;
  if (user.id === state.me.id) {
    state.me.publicKey = user.publicKey;
    if (e2ee.identity.publicKey === user.publicKey) return;
    e2ee.identity = e2ee.privateKey = null;
    e2ee.convs.clear();
    e2ee.openedEnvelopes.clear();
    if (!state.me?.hasPassword) { toast('Ключ шифрования этого аккаунта сохранён на другом устройстве.'); return; }
    return openKeyUnlock();
  }
  if (userById(user.id)?.publicKey === user.publicKey) return;
  for (const u of noteKeys([user])) toast(`У ${u.displayName} сменился ключ шифрования — сверьте код в его профиле`, 6000);
  fetchKeyHistory(user.id).then((items) => {
    if (items.length > 1) toast(`В истории ключей ${user.displayName}: ${items.length} записей. Проверьте последнюю смену.`, 8000);
  });
  for (const conv of [...e2ee.convs.keys()]) if (convMembersLocal(conv).includes(user.id)) refreshConv(conv);
}

/** Ключи переписки поменялись (поделились, сменили версию, изменился состав): перечитываем и делимся сами */
function refreshConv(conv) {
  if (!e2eeReady()) return;
  const used = e2ee.convs.has(conv);
  e2ee.convs.delete(conv);
  if (used) loadConv(conv).catch(() => {});
  redecryptAll(conv);
  // Голос большой комнаты зашифрован её ключом — сменился ключ, меняем и в разговоре
  const sfu = state.room?.session;
  if (sfu instanceof SfuSession && conv === roomConvOf(state.room.roomId)) {
    sfu.refreshKey(() => sendKey(conv)).catch(() => {
      if (state.room?.session !== sfu || sfu.closed) return;
      leaveRoomVoice();
      toast('Не удалось обновить ключ голосовой комнаты. Подключитесь снова.', 6000);
    });
  }
}

/** Повторно делимся ключами переписок, если сеть оборвалась во время отправки. */
function retryFailedKeyShares() {
  if (!e2eeReady()) return;
  E2EEShareRetry.retryFailed(e2ee.convs, shareKeys);
}

/** Выход из аккаунта: ключи и расшифрованные файлы — из памяти */
function resetE2EE() {
  cancelBackupWait();
  backupSession?.abort();
  backupSession = null;
  e2ee.sessionEpoch++;
  window.SozvonBrowser?.stop();
  window.desktop?.identity?.clear?.().catch(() => console.warn('Не удалось закрыть локальное хранилище ключей'));
  $('e2ee-password').value = '';
  if (e2ee.openRetry) clearTimeout(e2ee.openRetry);
  e2ee.openRetry = null;
  e2ee.identity = e2ee.privateKey = null;
  e2ee.convs.clear();
  e2ee.openedEnvelopes.clear();
  e2ee.accountCopySync.clear();
  e2ee.accountCopyPending.clear();
  e2ee.roomHistoryBackfillRuns.clear();
  for (const p of e2ee.files.values()) p.then(URL.revokeObjectURL, () => {});
  e2ee.files.clear();
  $('e2ee-setup').classList.add('hidden');
}

// ---------- Восстановление ключа паролем ----------

$('e2ee-unlock-btn').onclick = async () => {
  const current = currentIdentitySession();
  const password = $('e2ee-password').value;
  if (!password) return ($('e2ee-setup-error').textContent = 'Введите пароль аккаунта');
  $('e2ee-unlock-btn').disabled = true;
  $('e2ee-setup-error').textContent = '';
  lastKeyBackupError = '';
  try {
    if (keyUnlockMode === 'rebind' && e2eeReady()) {
      const saved = await uploadKeyBackup(password);
      if (!current()) return;
      if (saved) {
        $('e2ee-password').value = '';
        $('e2ee-setup').classList.add('hidden');
        toast('Ключ сохранён под текущим паролем');
        return;
      }
      $('e2ee-setup-error').textContent = 'Неверный пароль аккаунта.';
      return;
    }
    await setupE2EE(password);
    if (!current() || keyUnlockMode === 'rebind') return;
    if (e2eeReady()) {
      $('e2ee-setup').classList.add('hidden');
      $('e2ee-password').value = '';
      toast('Ключ шифрования восстановлен');
    } else {
      $('e2ee-setup-error').textContent = lastKeyBackupError || 'Не удалось открыть резервную копию. Проверьте пароль.';
    }
  } catch (err) {
    if (current()) $('e2ee-setup-error').textContent = err.message;
  } finally {
    $('e2ee-unlock-btn').disabled = false;
  }
};

$('e2ee-password').oninput = cancelBackupWait;
$('e2ee-password').onkeydown = (e) => {
  if (e.key === 'Enter') $('e2ee-unlock-btn').click();
};
$('e2ee-later-btn').onclick = () => {
  cancelBackupWait();
  $('e2ee-password').value = '';
  $('e2ee-setup').classList.add('hidden');
};
$('e2ee-restore-btn').onclick = () => openKeyUnlock('restore');
$('e2ee-rebind-btn').onclick = () => openKeyUnlock('rebind');

// ---------- Код проверки ключей в карточке профиля ----------

/** Код ключей с человеком: у вас и у него одинаковый — значит, ключи никто не подменил */
function keyCodeBox(user) {
  const box = document.createElement('div');
  box.className = 'pc-keycode';
  const code = document.createElement('div');
  code.className = 'pc-keycode-value';
  code.textContent = '…';
  E2EE.keyCode(e2ee.identity.publicKey, user.publicKey).then((c) => (code.textContent = c ? `${c.emoji.join(' ')}   ${c.digits}` : '—'));
  const hint = document.createElement('div');
  hint.className = 'muted small';
  hint.textContent = 'Сравните с кодом в его карточке — лично или в звонке. Совпадает — переписку никто не подменил.';
  box.append(code, hint);
  if (keyChanged(user.id)) {
    const current = currentIdentitySession();
    const publicKey = user.publicKey;
    box.classList.add('changed');
    const warn = document.createElement('div');
    warn.className = 'pc-keycode-warn small';
    warn.textContent = `Ключ ${user.displayName} недавно сменился (новое устройство?) — сверьте код заново.`;
    fetchKeyHistory(user.id).then((items) => {
      if (items.length > 1) warn.textContent += ` В журнале ${items.length} смен ключа.`;
    });
    const ok = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: 'Код совпал' });
    ok.onclick = () => {
      if (!current() || readKeyNotes('seen', {})?.[user.id] !== publicKey || !setKeyChanged(user.id, false)) return;
      box.classList.remove('changed');
      warn.remove();
      ok.remove();
    };
    box.append(warn, ok);
  }
  return box;
}
