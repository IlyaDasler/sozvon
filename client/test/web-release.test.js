'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { checkWebRelease } = require('../scripts/check-web-release');
const { version } = require('../package.json');

test('web release requires the same marker and complete assets throughout deployment', async t => {
  const renderer = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-web-check-'));
  t.after(() => fs.rmSync(renderer, { recursive: true, force: true }));
  const files = {
    '/': ['text/html', 'web\r\n'],
    '/app.js': ['application/javascript', 'app'],
    '/web-refresh.js': ['text/javascript', 'refresh'],
    '/voice-filter.js': ['text/javascript', 'worklet'],
    '/vendor/noise.wasm': ['application/wasm', Buffer.from([0, 128, 10, 255])],
  };
  for (const [url, [, data]] of Object.entries(files)) {
    const file = path.join(renderer, url === '/' ? 'index.html' : url);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }

  const marker = ['text/plain', 'v' + version + '\n', 'no-store'];
  let changes, markers;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url.origin, 'https://web.invalid');
    assert.equal(opts.redirect, 'error');
    const name = url.pathname;
    const fallback = name === '/.release' ? (++markers === 2 ? changes.end || marker : marker) : files[name];
    const [mime, data, cache = ''] = changes[name] || fallback;
    return new Response(data, { headers: { 'Content-Type': mime + '; charset=utf-8', 'Cache-Control': cache } });
  });

  function check(overrides) {
    changes = overrides;
    markers = 0;
    return checkWebRelease('https://web.invalid', renderer);
  }
  await check({ '/': ['text/html', 'web\n'] });
  assert.equal(markers, 2);
  await assert.rejects(check({ '/.release': files['/'] }), /text\/html/);
  await assert.rejects(check({ '/.release': ['text/plain', marker[1], 'public'] }), /no-store/);
  await assert.rejects(check({ end: ['text/plain', 'v0.0.0', 'no-store'] }), /Unexpected/);
  await assert.rejects(check({ '/app.js': ['text/javascript', 'old'] }), /differs.*app.js/);
  await assert.rejects(check({ '/voice-filter.js': ['text/plain', 'worklet'] }), /text\/plain/);
  await assert.rejects(check({ '/vendor/noise.wasm': ['application/wasm', Buffer.from([0, 129, 10, 255])] }), /differs.*noise.wasm/);
  await assert.rejects(check({ '/web-refresh.js': ['text/javascript', 'oversized'.repeat(10)] }), /Oversized/);
  await assert.rejects(checkWebRelease('http://web.invalid', renderer), /HTTPS/);
});
