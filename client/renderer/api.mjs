// Работа с сервером: REST-запросы и WebSocket для событий в реальном времени
import './server-url.js';

const Api = {
  base: '',
  token: '',
  // Версию присылает preload; сервер отклоняет старые Electron-клиенты с 426
  clientVersion: window.desktop?.version || '',
  onUpdateRequired: null,
  online: false, // живо ли соединение с сервером (WebSocket) — его показывает точка в шапке

  versionHeaders() {
    return this.clientVersion ? { 'X-Client-Version': this.clientVersion } : {};
  },

  async deviceHeaders() {
    const key = await (window.desktop?.device?.key?.() ?? window.SozvonBrowser?.deviceKey());
    return key ? { 'X-Device-Key': key } : {};
  },

  // Local logout must finish even while the device key or network is slow.
  // Never pick up the token or endpoint of a later login.
  async revokeCurrentSession({ base = this.base, token = this.token } = {}) {
    const session = { ...this, base, token };
    if (!session.token) return;
    await session.request('DELETE', '/sessions/current', undefined, false, AbortSignal.timeout(8000));
  },

  sessionGuard() {
    const { base, token } = this;
    return () => {
      if (base !== this.base || token !== this.token) throw new Error('Сеанс изменился. Повторите действие.');
    };
  },

  async responseData(res, checkSession) {
    let data;
    try {
      data = res.status === 204 ? {} : await res.json();
    } catch {
      checkSession();
      if (res.ok) throw this.networkError();
      data = {};
    }
    checkSession();
    if (!res.ok) {
      if (res.status === 426 || data?.updateRequired) this.onUpdateRequired?.(data);
      const err = new Error(data?.error || `Ошибка сервера (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  },

  async request(method, path, body, retry = method === 'GET', signal) {
    this.base = window.SozvonServerUrl.normalizeServerUrl(this.base);
    // A device-key read/decrypt failure is a local storage error, not a
    // network outage. Never silently downgrade a bound desktop request.
    const checkSession = this.sessionGuard();
    const deviceHeaders = await this.deviceHeaders();
    checkSession();
    let res;
    try {
      res = await fetch(`${this.base}/api${path}`, {
        method,
        signal,
        headers: {
          ...this.versionHeaders(),
          ...deviceHeaders,
          ...(body && { 'Content-Type': 'application/json' }),
          ...(this.token && { Authorization: `Bearer ${this.token}` })
        },
        body: body && JSON.stringify(body),
        // API endpoints must never forward the session/device credentials to a redirect target.
        redirect: 'error'
      });
    } catch (err) {
      // Запрос оборвался в дороге (смена сети, VPN). Чтение безопасно повторить; запись — нет, её повторит человек
      console.warn('Запрос не дошёл до сервера:', method, path, err.message);
      if (retry) {
        await new Promise((r) => setTimeout(r, 500));
        checkSession();
        return this.request(method, path, body, false);
      }
      throw this.networkError();
    }
    return this.responseData(res, checkSession);
  },

  // Связь с сервером живая (точка зелёная) — не дошёл только этот запрос; иначе — сервер правда недоступен
  netError() {
    return this.online
      ? 'Запрос не дошёл до сервера — попробуйте ещё раз'
      : 'Сервер недоступен. Проверьте адрес и интернет.';
  },

  // Ошибка «до сервера не дошли»: по ней экран запуска понимает, что нужно ждать сеть,
  // а не показывать «сессия истекла» или другую ошибку сервера
  networkError() {
    const err = new Error(this.netError());
    err.network = true;
    return err;
  },

  // Отправка файла как есть (например, картинки аватарки)
  async upload(method, path, blob) {
    this.base = window.SozvonServerUrl.normalizeServerUrl(this.base);
    const checkSession = this.sessionGuard();
    const deviceHeaders = await this.deviceHeaders();
    checkSession();
    let res;
    try {
      res = await fetch(`${this.base}/api${path}`, {
        method,
        headers: { 'Content-Type': blob.type, Authorization: `Bearer ${this.token}`, ...this.versionHeaders(), ...deviceHeaders },
        body: blob,
        redirect: 'error'
      });
    } catch (err) {
      console.warn('Файл не дошёл до сервера:', method, path, err.message);
      throw this.networkError();
    }
    return this.responseData(res, checkSession);
  },

  get: (path) => Api.request('GET', path),
  post: (path, body = {}, signal) => Api.request('POST', path, body, false, signal),
  patch: (path, body = {}) => Api.request('PATCH', path, body),
  put: (path, body = {}) => Api.request('PUT', path, body),
  del: (path, body) => Api.request('DELETE', path, body)
};

// Постоянное соединение с сервером; при обрыве переподключается само
class ServerSocket {
  constructor({ onMessage, onStatus, onUnauthorized, onDeleted, inConversation }) {
    this.inConversation = inConversation;
    this.nextFastRetry = 0;
    this.onDeleted = onDeleted;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.onUnauthorized = onUnauthorized;
    this.ws = null;
    this.connecting = false;
    this.connectAttempt = 0;
    this.retry = 0;
    this.retryTimer = null;
    this.closed = false;
  }

  async connect() {
    this.closed = false;
    // Server recovery and the retry timer can race while the ticket request is
    // pending. Do not open two sockets for one session.
    if (this.connecting || this.retryTimer || [WebSocket.CONNECTING, WebSocket.OPEN].includes(this.ws?.readyState)) return;
    this.connecting = true;
    const attempt = ++this.connectAttempt;
    // Билет вместо токена: адрес соединения может осесть в журналах, а билет живёт полминуты и один раз
    let ticket;
    try {
      ({ ticket } = await Api.post('/ws-ticket'));
    } catch (error) {
      if (attempt !== this.connectAttempt) return;
      this.connecting = false;
      if (this.closed) return;
      if (error.status === 403 && error.data?.deletedAt && this.onDeleted) return this.onDeleted(error.data.deletedAt);
      return error.status === 401 ? this.onUnauthorized() : this.retryLater();
    }
    if (attempt !== this.connectAttempt) return;
    if (this.closed) {
      this.connecting = false;
      return;
    }
    const url = `${Api.base.replace(/^http/, 'ws')}/ws?ticket=${encodeURIComponent(ticket)}`;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      if (attempt !== this.connectAttempt) return;
      this.connecting = false;
      return this.retryLater();
    }
    this.ws = ws;
    this.connecting = false;

    let opened = false;
    ws.onopen = () => {
      if (this.ws !== ws || this.closed) return;
      opened = true;
      this.retry = 0;
      this.onStatus(true);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws || this.closed) return;
      try {
        this.onMessage(JSON.parse(e.data));
      } catch (err) {
        console.error(err);
      }
    };
    ws.onclose = async () => {
      if (this.ws !== ws) return;
      this.onStatus(false);
      if (this.closed) return;
      // Проверяем, не истёк ли токен, прежде чем переподключаться
      try {
        const me = await Api.get('/me');
        if (this.ws !== ws || this.closed) return;
        if (me?.deletedAt && this.onDeleted) return this.onDeleted(me.deletedAt);
        // A live call can miss room events while the media server is still connected.
        // Only expedite one retry after a successful session check, never a failed handshake.
        const now = performance.now();
        if (opened && this.inConversation?.() && now >= this.nextFastRetry) {
          this.nextFastRetry = now + 15000;
          return this.retryLater(120 + Math.random() * 100);
        }
      } catch (err) {
        if (this.ws !== ws || this.closed) return;
        if (err.status === 401) return this.onUnauthorized();
      }
      if (this.ws === ws && !this.closed) this.retryLater();
    };
  }

  retryLater(delay = Math.min(1000 * 2 ** this.retry++, 15000)) {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.closed) this.connect();
    }, delay);
  }

  send(message) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  close() {
    this.closed = true;
    this.connectAttempt += 1;
    this.connecting = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.ws?.close();
    this.ws = null;
  }
}

if (typeof window !== 'undefined') {
  window.Api = Api;
  window.ServerSocket = ServerSocket;
}

export { Api, ServerSocket };
