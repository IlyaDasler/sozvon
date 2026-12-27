const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../renderer/url-policy.js'), 'utf8');
const context = { URL, window: {} };
vm.runInNewContext(source, context);
const policy = context.window.sozvonUrlPolicy;

test('preview URLs accept canonical HTTP and HTTPS only', () => {
  assert.equal(policy.safeHttpUrl('https://EXAMPLE.com/a'), 'https://example.com/a');
  assert.equal(policy.safeHttpUrl('http://example.com/a'), 'http://example.com/a');
});

test('preview URLs reject executable, local, relative, malformed and credential URLs', () => {
  for (const value of [
    'javascript:alert(1)', 'data:image/svg+xml,hello', 'blob:https://example.com/id',
    'file:///etc/passwd', 'mailto:user@example.com', '/relative/path', 'not a URL',
    'https://user:pass@example.com/', 'https://example.com/\n@evil.test',
  ]) assert.equal(policy.safeHttpUrl(value), null, value);
});

test('preview URLs reject private, reserved and local-network destinations', () => {
  for (const value of [
    'http://localhost/', 'https://router.local/', 'http://service.internal/', 'http://nas.lan/',
    'http://127.0.0.1/', 'http://127.1/', 'http://10.0.0.5/', 'http://172.20.0.1/',
    'http://192.168.1.1/', 'http://169.254.169.254/', 'http://100.64.0.1/',
    'http://192.0.2.1/', 'http://192.88.99.1/', 'http://198.51.100.1/', 'http://203.0.113.1/',
    'http://[::1]/', 'http://[::ffff:7f00:1]/', 'http://[fd00::1]/',
    'http://[fe80::1]/', 'http://[fec0::1]/', 'http://[2001:db8::1]/',
    'http://[2001:2::1]/', 'http://[2001:10::1]/', 'http://[2001:20::1]/',
    'http://[100:0:0:1::1]/', 'http://[5f00::1]/',
  ]) assert.equal(policy.safeHttpUrl(value), null, value);
  assert.equal(policy.safeHttpUrl('https://[2606:4700:4700::1111]/image.png'), 'https://[2606:4700:4700::1111]/image.png');
  assert.equal(policy.safeHttpUrl('https://[2001:3::1]/image.png'), 'https://[2001:3::1]/image.png');
});

test('preview metadata drops unsafe destinations and sanitizes media separately', () => {
  assert.equal(policy.normalizeLinkPreview({ url: 'javascript:alert(1)', image: 'https://cdn.test/a.png' }), null);
  assert.deepEqual(
    JSON.parse(JSON.stringify(policy.normalizeLinkPreview({
      url: 'https://example.com/post', image: 'data:image/png;base64,AA', video: 'https://cdn.test/video.mp4',
    }))),
    { url: 'https://example.com/post', image: null, video: 'https://cdn.test/video.mp4' },
  );
});

test('external preview media gets only the internal checked scheme', () => {
  assert.equal(policy.previewMediaUrl('https://cdn.example/image.png', 'image'),
    'sozvon-preview://media/?url=https%3A%2F%2Fcdn.example%2Fimage.png&kind=image');
  assert.equal(policy.previewMediaUrl('http://127.0.0.1/private.png', 'image'), null);
  assert.equal(policy.previewMediaUrl('https://cdn.example/clip.m3u8', 'playlist'), null);
});
