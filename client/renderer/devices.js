// Настройки → Аккаунт → «Устройства»: где выполнен вход, отключить чужое или забытое устройство, выйти везде.

const seenAgo = (time) => (Date.now() - time < 10 * 60_000 ? 'сейчас в сети' : `был в сети ${formatDay(time).toLowerCase()}, ${formatTime(time)}`);
const REVOKE_OTHERS_MIN_AGE = 24 * 60 * 60_000;
const REVOKE_OTHERS_TOO_EARLY = 'Нельзя завершить другие сессии в течение 24 часов после входа на этом устройстве. Попробуйте позже.';
const REVOKE_OTHERS_UNKNOWN_AGE = 'Не удалось проверить время входа на этом устройстве. Обновите список устройств и попробуйте снова.';
let revokeOthersAllowedAt = 0;
let revokeOthersAgeKnown = false;

/** Сервер выдал новый токен (вместо токена версии до сессий) */
async function rememberToken(token) {
  if (!token) return;
  const checkSession = Api.sessionGuard();
  try {
    const session = await store.getSecret('session', null);
    checkSession();
    if (!session || session.token !== Api.token || session.base !== Api.base) {
      throw new Error('Сохранённый сеанс изменился. Войдите заново.');
    }
    await store.setSecret('session', { ...session, token });
    checkSession();
    Api.token = token;
  } catch (err) {
    checkSession();
    // The server may already have rotated/revoked the previous token. Do not
    // keep using an unpersisted replacement or the now-stale credential.
    await logout('Сервер обновил сессию, но не удалось сохранить её в защищённом хранилище. Войдите снова.');
    throw err;
  }
}

function deviceRow(session) {
  const row = document.createElement('div');
  row.className = 'identity-row';
  const info = document.createElement('div');
  const name = document.createElement('div');
  // Текущее устройство всегда подписано установленной версией, даже если
  // сессия была создана старой версией и сервер ещё не обновил запись.
  let label = session.device;
  const version = Api.clientVersion || window.sozvonAppVersion || window.desktop?.version || '';
  if (session.current && version) {
    const ua = navigator.userAgent;
    const native = window.Capacitor?.isNativePlatform?.() === true;
    const platform = native ? window.Capacitor.getPlatform?.() : '';
    const os = platform === 'android' ? 'Android'
      : platform === 'ios' ? 'iOS'
      : /Windows/.test(ua) ? 'Windows'
      : /Mac OS/.test(ua) ? 'macOS'
      : /Linux/.test(ua) ? 'Linux' : '';
    label = `Созвон ${version}${os ? ` · ${os}` : ''}`;
  }
  name.textContent = session.current ? `${label} — это устройство` : label;
  const sub = document.createElement('div');
  sub.className = 'muted small ellipsis';
  sub.textContent = session.current ? `вход ${formatDay(session.createdAt).toLowerCase()}` : seenAgo(session.lastSeen);
  info.append(name, sub);
  row.append(info);
  if (!session.current) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn danger-outline';
    button.textContent = 'Отключить';
    button.onclick = async () => {
      if (!(await ask(`Отключить «${session.device}»? Там придётся войти заново.`, { title: 'Отключить устройство?', ok: 'Отключить', danger: true }))) return;
      await Api.del(`/sessions/${session.id}`).catch((err) => toast(err.message));
      renderDevices();
    };
    row.append(button);
  }
  return row;
}

async function renderDevices() {
  const error = $('devices-load-error');
  let list;
  try {
    list = await Api.get('/sessions');
    if (!Array.isArray(list) || !list.some((session) => session.current)) {
      throw new Error('Сервер не подтвердил текущую сессию. Обновите список устройств и проверьте подключение.');
    }
  } catch (err) {
    revokeOthersAgeKnown = false;
    revokeOthersAllowedAt = 0;
    error.textContent = `Не удалось загрузить список устройств: ${err.message || 'ошибка сервера'}`;
    error.classList.remove('hidden');
    return;
  }
  error.textContent = '';
  error.classList.add('hidden');
  const current = list.find((session) => session.current);
  const createdAt = Number(current?.createdAt);
  // Mirror Telegram's fresh-login restriction in the UI as well as on the
  // server. The backend remains authoritative if this legacy field is absent.
  revokeOthersAllowedAt = Number.isFinite(createdAt) && createdAt > 0
    ? createdAt + REVOKE_OTHERS_MIN_AGE
    : 0;
  revokeOthersAgeKnown = Number.isFinite(createdAt) && createdAt > 0;
  $('devices-revoke-error').classList.add('hidden');
  $('device-list').replaceChildren(...list.map(deviceRow));
  $('devices-revoke').classList.toggle('hidden', !list.some((s) => !s.current));
}

function showRevokeOthersError(message) {
  const error = $('devices-revoke-error');
  error.textContent = message;
  error.classList.remove('hidden');
}

$('devices-revoke').onclick = async () => {
  if (!revokeOthersAgeKnown) {
    showRevokeOthersError(REVOKE_OTHERS_UNKNOWN_AGE);
    return;
  }
  if (revokeOthersAllowedAt && Date.now() < revokeOthersAllowedAt) {
    showRevokeOthersError(REVOKE_OTHERS_TOO_EARLY);
    return;
  }
  $('devices-revoke-error').classList.add('hidden');
  if (!(await ask('На всех остальных устройствах придётся войти заново.', { title: 'Выйти на других устройствах?', ok: 'Выйти', danger: true }))) return;
  try {
    await rememberToken((await Api.post('/sessions/revoke-others')).token);
    renderDevices();
  } catch (err) {
    showRevokeOthersError(err.message);
  }
};
