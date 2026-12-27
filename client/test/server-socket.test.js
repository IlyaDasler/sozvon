const assert = require('node:assert/strict');
const { test } = require('node:test');

test('concurrent recovery signals create only one WebSocket connection', async (t) => {
  const previousWindow = global.window;
  const previousWebSocket = global.WebSocket;
  global.window = { desktop: {} };
  let resolveTicket;
  let ticketRequests = 0;
  let socketCount = 0;
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = FakeWebSocket.CONNECTING;
    constructor() {
      socketCount += 1;
    }
    close() {
      this.readyState = 3;
    }
    send() {}
  }
  global.WebSocket = FakeWebSocket;
  t.after(() => {
    global.window = previousWindow;
    global.WebSocket = previousWebSocket;
  });

  const { Api, ServerSocket } = await import('../renderer/api.mjs');
  const originalPost = Api.post;
  Api.base = 'https://example.test';
  Api.post = () => {
    ticketRequests += 1;
    return new Promise((resolve) => {
      resolveTicket = resolve;
    });
  };
  t.after(() => {
    Api.post = originalPost;
  });

  const socket = new ServerSocket({ onMessage() {}, onStatus() {}, onUnauthorized() {} });
  const first = socket.connect();
  const second = socket.connect();
  assert.equal(ticketRequests, 1);
  resolveTicket({ ticket: 'single-use-ticket' });
  await Promise.all([first, second]);
  assert.equal(socketCount, 1);
  socket.close();
});

test('closing during ticket acquisition prevents a stale socket from opening', async (t) => {
  const previousWindow = global.window;
  const previousWebSocket = global.WebSocket;
  global.window = { desktop: {} };
  let resolveTicket;
  let socketCount = 0;
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = FakeWebSocket.CONNECTING;
    constructor() {
      socketCount += 1;
    }
    close() {
      this.readyState = 3;
    }
    send() {}
  }
  global.WebSocket = FakeWebSocket;
  t.after(() => {
    global.window = previousWindow;
    global.WebSocket = previousWebSocket;
  });

  const { Api, ServerSocket } = await import('../renderer/api.mjs');
  const originalPost = Api.post;
  Api.base = 'https://example.test';
  Api.post = () =>
    new Promise((resolve) => {
      resolveTicket = resolve;
    });
  t.after(() => {
    Api.post = originalPost;
  });

  const socket = new ServerSocket({ onMessage() {}, onStatus() {}, onUnauthorized() {} });
  const pending = socket.connect();
  socket.close();
  resolveTicket({ ticket: 'stale-ticket' });
  await pending;
  assert.equal(socketCount, 0);
});

test('a synchronous WebSocket constructor failure schedules retry instead of escaping', async (t) => {
  const previousWindow = global.window;
  const previousWebSocket = global.WebSocket;
  global.window = { desktop: {} };
  class BrokenWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor() {
      throw new TypeError('invalid WebSocket URL');
    }
  }
  global.WebSocket = BrokenWebSocket;
  t.after(() => {
    global.window = previousWindow;
    global.WebSocket = previousWebSocket;
  });

  const { Api, ServerSocket } = await import('../renderer/api.mjs');
  const originalPost = Api.post;
  Api.base = 'https://example.test';
  Api.post = async () => ({ ticket: 'ticket' });
  t.after(() => {
    Api.post = originalPost;
  });

  const socket = new ServerSocket({ onMessage() {}, onStatus() {}, onUnauthorized() {} });
  await assert.doesNotReject(socket.connect());
  assert.ok(socket.retryTimer);
  socket.close();
});

test('late messages and delayed unauthorized responses from a closed socket are ignored', async (t) => {
  const { Api, ServerSocket } = await import('../renderer/api.mjs');
  const previous = { WebSocket: global.WebSocket, post: Api.post, get: Api.get, base: Api.base };
  t.after(() => {
    global.WebSocket = previous.WebSocket;
    Api.post = previous.post;
    Api.get = previous.get;
    Api.base = previous.base;
  });
  global.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    close() {}
  };
  const pending = Promise.withResolvers();
  Api.base = 'https://example.test';
  Api.post = async () => ({ ticket: 'ticket' });
  Api.get = () => pending.promise;
  const events = [];
  const socket = new ServerSocket({
    onMessage: () => events.push('message'),
    onStatus: (status) => events.push(status),
    onUnauthorized: () => events.push('logout')
  });
  await socket.connect();
  const old = socket.ws;
  const closing = old.onclose();
  socket.close();
  old.onopen();
  old.onmessage({ data: '{}' });
  pending.reject({ status: 401 });
  await closing;
  assert.deepEqual(events, [false]);
  assert.equal(socket.retryTimer, null);
});

test('pending deletion stops reconnecting even when the device was offline at deletion time', async t => {
  const { Api, ServerSocket } = await import('../renderer/api.mjs');
  const previous = { WebSocket: global.WebSocket, post: Api.post, get: Api.get };
  t.after(() => {
    global.WebSocket = previous.WebSocket;
    Api.post = previous.post;
    Api.get = previous.get;
  });
  global.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    close() {}
  };
  const notices = [];
  const socket = new ServerSocket({ onStatus() {}, onDeleted: time => notices.push(time) });
  Api.post = async () => { throw Object.assign(Error('pending'), { status: 403, data: { deletedAt: 123 } }); };
  await socket.connect();
  assert.equal(socket.retryTimer, null);
  Api.post = async () => ({ ticket: 'ticket' });
  Api.get = async () => ({ deletedAt: 456 });
  await socket.connect();
  await socket.ws.onclose();
  assert.equal(socket.retryTimer, null);
  assert.deepEqual(notices, [123, 456]);
  socket.close();
});

test('active voice gets one short retry only after a healthy socket and successful session check', async t => {
  const { Api, ServerSocket } = await import('../renderer/api.mjs');
  const previous = global.WebSocket;
  global.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    close() {}
  };
  t.after(() => { global.WebSocket = previous; });
  t.mock.method(Api, 'post', async () => ({ ticket: 'ticket' }));
  let offline = false;
  t.mock.method(Api, 'get', async () => {
    if (offline) throw Error('offline');
    return {};
  });
  const delays = [];
  t.mock.method(global, 'setTimeout', (_, delay) => { delays.push(delay); return null; });
  let active = false;
  const socket = new ServerSocket({ onStatus() {}, inConversation: () => active });
  const disconnect = async (opened = true) => {
    await socket.connect();
    if (opened) socket.ws.onopen();
    await socket.ws.onclose();
  };
  await disconnect();
  active = true;
  await disconnect(false);
  offline = true;
  await disconnect();
  offline = false;
  await disconnect();
  await disconnect();
  await disconnect(false);
  assert.deepEqual(delays.slice(0, 3), [1000, 2000, 1000]);
  assert.ok(delays[3] >= 120 && delays[3] <= 220);
  assert.deepEqual(delays.slice(4), [1000, 2000]);
  socket.close();
});
