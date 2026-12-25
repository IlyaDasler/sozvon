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
