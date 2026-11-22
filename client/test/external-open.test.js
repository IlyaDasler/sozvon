const test = require('node:test');
const assert = require('node:assert/strict');
const { openExternalSafely } = require('../external-open');

test('external link launcher allows web/mail links but rejects unsafe schemes and credentials', async () => {
  const opened = [];
  const shell = { openExternal: async (url) => opened.push(url) };
  assert.equal(openExternalSafely(shell, 'https://example.com/path'), true);
  assert.equal(openExternalSafely(shell, 'mailto:help@example.com'), true);
  assert.equal(openExternalSafely(shell, 'javascript:alert(1)'), false);
  assert.equal(openExternalSafely(shell, 'file:///C:/secret'), false);
  assert.equal(openExternalSafely(shell, 'https://user:pass@example.com'), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(opened, ['https://example.com/path', 'mailto:help@example.com']);
});

test('external link launcher catches rejected and synchronous OS launch failures', async () => {
  const errors = [];
  assert.equal(
    openExternalSafely(
      {
        openExternal: async () => {
          throw new Error('browser unavailable');
        }
      },
      'https://example.com',
      { onError: (error) => errors.push(error.message) }
    ),
    true
  );
  assert.equal(
    openExternalSafely(
      {
        openExternal: () => {
          throw new Error('shell unavailable');
        }
      },
      'https://example.com',
      { onError: (error) => errors.push(error.message) }
    ),
    false
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(errors.sort(), ['browser unavailable', 'shell unavailable']);
});

test('OAuth external links only allow HTTPS', () => {
  assert.equal(openExternalSafely({ openExternal() {} }, 'https://example.com', { allowMailto: false }), true);
  assert.equal(openExternalSafely({ openExternal() {} }, 'mailto:help@example.com', { allowMailto: false }), false);
});
