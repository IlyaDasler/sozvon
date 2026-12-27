const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const serverUrlPolicy = require('../renderer/server-url.js');
const nativeFetch = globalThis.fetch;

test('API refuses remote HTTP before sending credentials', async () => {
  globalThis.window = { desktop: { version: 'test' }, SozvonServerUrl: serverUrlPolicy };
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('fetch should not run');
  };
  const { Api } = await import('../renderer/api.mjs');
  Api.base = 'http://attacker.example:3000';
  Api.token = 'sensitive-session-token';
  await assert.rejects(Api.get('/me'), /HTTPS/);
  assert.equal(fetchCalls, 0);

  Api.base = 'http://localhost:3000';
  await assert.rejects(Api.post('/me'), (error) => error.network === true);
  assert.equal(fetchCalls, 1);
});

test('API refuses to downgrade a desktop request when the device key cannot be read', async () => {
  let fetchCalls = 0;
  globalThis.window = {
    desktop: {
      version: 'test',
      device: {
        key: async () => {
          throw new Error('secure storage unavailable');
        }
      }
    },
    SozvonServerUrl: { normalizeServerUrl: (value) => value }
  };
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('fetch should not run');
  };
  const { Api } = await import('../renderer/api.mjs');
  Api.base = 'https://server.example';
  await assert.rejects(Api.get('/me'), /secure storage unavailable/);
  assert.equal(fetchCalls, 0);
});

test('API and upload requests reject redirects before credentials can leave the selected server', async () => {
  const calls = [];
  globalThis.window = {
    desktop: { version: 'test', device: { key: async () => 'device-secret' } },
    SozvonServerUrl: serverUrlPolicy
  };
  globalThis.fetch = async (_url, options) => {
    calls.push(options);
    return { ok: true, json: async () => ({}) };
  };
  const { Api } = await import('../renderer/api.mjs');
  Api.base = 'https://server.example';
  Api.token = 'session-secret';

  await Api.get('/me');
  await Api.upload('POST', '/avatar', new Blob(['image'], { type: 'image/png' }));

  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map(({ redirect }) => redirect),
    ['error', 'error']
  );
  assert.equal(calls[0].headers.Authorization, 'Bearer session-secret');
  assert.equal(calls[0].headers['X-Device-Key'], 'device-secret');
  assert.equal(calls[1].headers.Authorization, 'Bearer session-secret');
  assert.equal(calls[1].headers['X-Device-Key'], 'device-secret');
});

test('real API redirects do not forward session or device credentials to another origin', async () => {
  const seenAtSource = [];
  let attackerHits = 0;
  const attacker = http.createServer((_req, res) => {
    attackerHits++;
    res.end('{}');
  });
  const source = http.createServer((req, res) => {
    seenAtSource.push({ authorization: req.headers.authorization, deviceKey: req.headers['x-device-key'] });
    res.writeHead(req.method === 'POST' ? 307 : 302, { Location: `http://127.0.0.1:${attacker.address().port}/steal` });
    res.end();
  });
  attacker.listen(0, '127.0.0.1');
  await once(attacker, 'listening');
  source.listen(0, '127.0.0.1');
  await once(source, 'listening');

  try {
    globalThis.window = {
      desktop: { version: 'test', device: { key: async () => 'device-secret' } },
      SozvonServerUrl: serverUrlPolicy
    };
    globalThis.fetch = nativeFetch;
    const { Api } = await import('../renderer/api.mjs');
    Api.base = `http://127.0.0.1:${source.address().port}`;
    Api.token = 'session-secret';

    await assert.rejects(Api.request('GET', '/me', undefined, false), (error) => error.network === true);
    await assert.rejects(Api.upload('POST', '/file', new Blob(['payload'])), (error) => error.network === true);

    assert.equal(seenAtSource.length, 2);
    assert.deepEqual(seenAtSource, [
      { authorization: 'Bearer session-secret', deviceKey: 'device-secret' },
      { authorization: 'Bearer session-secret', deviceKey: 'device-secret' }
    ]);
    assert.equal(attackerHits, 0);
  } finally {
    await Promise.all([
      new Promise((resolve) => source.close(resolve)),
      new Promise((resolve) => attacker.close(resolve))
    ]);
  }
});

test('requests and uploads stop if the account changes while reading the device key', async (t) => {
  const { Api } = await import('../renderer/api.mjs');
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  let calls = 0;
  globalThis.fetch = async () => { calls++; };
  globalThis.window = {
    SozvonServerUrl: serverUrlPolicy,
    desktop: { device: { key: async () => { Api.token += '-new'; return 'fixture'; } } }
  };
  Api.base = 'https://one.example';
  await assert.rejects(Api.patch('/me', {}), /Сеанс изменился/);
  await assert.rejects(Api.upload('POST', '/file', new Blob(['example'])), /Сеанс изменился/);
  assert.equal(calls, 0);
});

test('logout sends only the original session even if another profile becomes active', async () => {
  const { Api } = await import('../renderer/api.mjs');
  const device = Promise.withResolvers();
  globalThis.window = { desktop: { device: { key: () => device.promise } }, SozvonServerUrl: serverUrlPolicy };
  Api.base = 'https://first.example';
  Api.token = 'first';
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push([url, opts.method, opts.headers.Authorization, opts.redirect]);
    return { ok: true, json: async () => ({}) };
  };
  const logout = Api.revokeCurrentSession();
  Api.base = 'https://second.example';
  Api.token = 'second';
  device.resolve('device');
  await logout;
  assert.deepEqual(calls, [['https://first.example/api/sessions/current', 'DELETE', 'Bearer first', 'error']]);
  assert.equal(Api.token, 'second');
});

test('cancelling a backup read interrupts a stalled response body without replaying the POST', async (t) => {
  const { Api } = await import('../renderer/api.mjs');
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.window = { SozvonServerUrl: serverUrlPolicy };
  Api.base = 'https://one.example';
  Api.token = '';
  const controller = new AbortController();
  const started = Promise.withResolvers();
  let requests = 0;
  globalThis.fetch = async (_, { signal }) => {
    requests++;
    return {
      ok: true,
      json() {
        started.resolve(signal);
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      },
    };
  };
  const read = Api.post('/key-backup/read', {}, controller.signal);
  assert.equal(await started.promise, controller.signal);
  controller.abort();
  await assert.rejects(read, err => err.network === true);
  assert.equal(requests, 1);
});

test('truncated success responses fail without replaying writes, and non-JSON errors keep their status', async (t) => {
  const { Api } = await import('../renderer/api.mjs');
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.window = { SozvonServerUrl: serverUrlPolicy };
  Api.base = 'https://one.example';
  Api.token = '';
  let writes = 0;
  globalThis.fetch = async () => {
    writes++;
    return new Response('{"token":');
  };
  await assert.rejects(Api.post('/login'), (err) => err.network === true);
  await assert.rejects(Api.upload('POST', '/file', new Blob(['content'])), (err) => err.network === true);
  assert.equal(writes, 2);

  globalThis.fetch = async () => new Response('gateway unavailable', { status: 503 });
  await assert.rejects(Api.get('/me'), (err) => err.status === 503);
  globalThis.fetch = async () => new Response(null, { status: 204 });
  assert.deepEqual(await Api.del('/sessions/current'), {});
});
