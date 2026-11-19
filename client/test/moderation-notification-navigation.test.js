const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openModerationNotification } = require('../renderer/moderation-notification-navigation');

test('moderation notification waits for settings before opening the target report', async () => {
  const calls = [];
  let releaseSettings;
  const settings = new Promise((resolve) => {
    releaseSettings = resolve;
  });
  const navigation = openModerationNotification('42', {
    openSettings: async (...args) => {
      calls.push(['settings-start', ...args]);
      await settings;
      calls.push(['settings-ready']);
    },
    openReport: async (id) => calls.push(['report', id])
  });

  await Promise.resolve();
  assert.deepEqual(calls, [['settings-start', 'admin', { loadAdmin: false }]]);
  releaseSettings();
  assert.equal(await navigation, true);
  assert.deepEqual(calls, [['settings-start', 'admin', { loadAdmin: false }], ['settings-ready'], ['report', 42]]);
});

test('moderation notification rejects malformed report ids without navigation', async () => {
  let opened = false;
  const result = await openModerationNotification('42,1', {
    openSettings: async () => {
      opened = true;
    },
    openReport: async () => {
      opened = true;
    }
  });
  assert.equal(result, false);
  assert.equal(opened, false);
});
