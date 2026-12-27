const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');
const { fetchSignedManifest, isSafeReleaseVersion, updateInfoMatchesSignedManifest } = require('../update-signature');

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function response({ ok = true, status = 200, body, contentLength } = {}) {
  return {
    ok,
    status,
    body,
    headers: { get: (name) => (name === 'content-length' ? contentLength || null : null) }
  };
}

function cancellableBody(onCancel) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('response body'));
    },
    cancel() {
      onCancel();
    }
  });
}

const signedFeed = `version: 3.9.0\nfiles:\n  - url: Sozvon-Setup-3.9.0.exe\n    sha512: ${'a'.repeat(86)}==\n    size: 130000000\npath: Sozvon-Setup-3.9.0.exe\nsha512: ${'a'.repeat(86)}==\n`;
const updateInfo = {
  version: '3.9.0',
  files: [{ url: 'Sozvon-Setup-3.9.0.exe', sha512: `${'a'.repeat(86)}==`, size: 130000000 }],
  path: 'Sozvon-Setup-3.9.0.exe',
  sha512: `${'a'.repeat(86)}==`,
};

test('updater candidate must match the signed version, URL, checksum, and size before download', () => {
  assert.equal(updateInfoMatchesSignedManifest(updateInfo, signedFeed), true);
  assert.equal(updateInfoMatchesSignedManifest({ ...updateInfo, version: '9.9.9' }, signedFeed), false);
  assert.equal(updateInfoMatchesSignedManifest({ ...updateInfo, files: [{ ...updateInfo.files[0], url: 'https://evil.test/payload.exe' }] }, signedFeed), false);
  assert.equal(updateInfoMatchesSignedManifest({ ...updateInfo, files: [{ ...updateInfo.files[0], sha512: `${'b'.repeat(86)}==` }] }, signedFeed), false);
  assert.equal(updateInfoMatchesSignedManifest({ ...updateInfo, files: [{ ...updateInfo.files[0], size: 1 }] }, signedFeed), false);
  assert.equal(updateInfoMatchesSignedManifest({ ...updateInfo, files: [{ ...updateInfo.files[0], url: '../payload.exe' }] }, signedFeed), false);
  assert.equal(updateInfoMatchesSignedManifest({ version: '3.9.0' }, signedFeed), false);
});

test('release versions reject path separators and accept normal prerelease/build suffixes', () => {
  assert.equal(isSafeReleaseVersion('3.9.0'), true);
  assert.equal(isSafeReleaseVersion('3.9.0-rc.1+build.7'), true);
  assert.equal(isSafeReleaseVersion('../3.9.0'), false);
  assert.equal(isSafeReleaseVersion('3.9.0/../../outside'), false);
  const maliciousFeed = signedFeed.replace('version: 3.9.0', 'version: ../3.9.0');
  assert.equal(updateInfoMatchesSignedManifest(updateInfo, maliciousFeed), false);
});

test('failed manifest response cancels both response bodies', async () => {
  let cancelled = 0;
  const bodies = [cancellableBody(() => cancelled++), cancellableBody(() => cancelled++)];
  global.fetch = async (_url, options) => {
    assert.equal(options.redirect, 'error');
    return response({ ok: false, status: 503, body: bodies.shift() });
  };

  await assert.rejects(
    fetchSignedManifest('https://updates.example/feed', 'latest-mac.yml'),
    /Не удалось проверить подпись/
  );
  assert.equal(cancelled, 2);
});

test('oversized manifest response cancels its body and its paired signature body', async () => {
  let cancelled = 0;
  const bodies = [cancellableBody(() => cancelled++), cancellableBody(() => cancelled++)];
  global.fetch = async () => response({ body: bodies.shift(), contentLength: String(300 * 1024) });

  await assert.rejects(
    fetchSignedManifest('https://updates.example/feed', 'latest-mac.yml'),
    /Список обновлений слишком большой/
  );
  assert.equal(cancelled, 2);
});

test('a failed parallel request aborts the other request and cancels its response body', async () => {
  let cancelled = 0;
  let observedSignal;
  const body = cancellableBody(() => cancelled++);
  global.fetch = async (_url, options) => {
    observedSignal = options.signal;
    if (String(_url).endsWith('.sig')) throw new Error('signature endpoint failed');
    return response({ body });
  };

  await assert.rejects(
    fetchSignedManifest('https://updates.example/feed', 'latest-mac.yml'),
    /signature endpoint failed/
  );
  assert.equal(observedSignal.aborted, true);
  assert.equal(cancelled, 1);
});
