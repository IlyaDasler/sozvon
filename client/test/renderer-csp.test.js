'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('renderer CSP limits insecure connections to loopback', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
  assert.ok(csp, 'main renderer must declare a Content Security Policy');
  const connectSrc = /(?:^|;\s*)connect-src ([^;]+)/.exec(csp)?.[1];
  assert.ok(connectSrc, 'CSP must declare connect-src');
  assert.match(connectSrc, /(?:^|\s)https:/);
  assert.match(connectSrc, /(?:^|\s)wss:/);
  assert.doesNotMatch(connectSrc, /\[::1\]/);
  assert.match(connectSrc, /http:\/\/localhost:\*/);
  assert.match(connectSrc, /ws:\/\/localhost:\*/);
  assert.doesNotMatch(connectSrc, /(?:^|\s)http:(?:\s|$)/);
  assert.doesNotMatch(connectSrc, /(?:^|\s)ws:(?:\s|$)/);
  const imgSrc = /(?:^|;\s*)img-src ([^;]+)/.exec(csp)?.[1];
  assert.ok(imgSrc, 'main renderer must declare img-src');
  assert.match(imgSrc, /(?:^|\s)https:/);
  assert.match(imgSrc, /http:\/\/localhost:\*/);
  assert.match(imgSrc, /http:\/\/127\.0\.0\.1:\*/);
  assert.doesNotMatch(imgSrc, /(?:^|\s)http:(?:\s|$)/);
});
