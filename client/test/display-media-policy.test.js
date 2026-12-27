const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  activeDisplaySource,
  canGrantDisplayCapture,
  canGrantDisplayAudio,
  shouldClearDisplayChoiceAfterNativeCapture,
} = require('../display-media-policy');

test('only the trusted top-level renderer may consume the user-selected display source', () => {
  const mainFrame = { url: 'file:///C:/Program%20Files/Sozvon/renderer/index.html' };
  const choice = { source: { id: 'screen:1' }, audio: false, expiresAt: Date.now() + 10_000 };
  const request = { frame: mainFrame, securityOrigin: 'file://', videoRequested: true };
  assert.equal(canGrantDisplayCapture(request, mainFrame, choice), true);
  assert.equal(canGrantDisplayCapture({ ...request, frame: { ...mainFrame } }, mainFrame, choice), false);
  assert.equal(canGrantDisplayCapture({ ...request, frame: null }, mainFrame, choice), false);
  assert.equal(canGrantDisplayCapture({ ...request, videoRequested: false }, mainFrame, choice), false);
  assert.equal(canGrantDisplayCapture({ ...request, securityOrigin: 'https://attacker.example' }, mainFrame, choice), false);
  assert.equal(canGrantDisplayCapture({ ...request, frame: { url: 'file:///tmp/renderer/index.html' } }, mainFrame, choice), false);
  assert.equal(canGrantDisplayCapture(request, mainFrame, null), false);
  assert.equal(canGrantDisplayCapture(request, mainFrame, { ...choice, expiresAt: Date.now() }), false);
  assert.equal(canGrantDisplayCapture(request, mainFrame, { ...choice, expiresAt: undefined }), false);
  assert.equal(canGrantDisplayAudio({ audioRequested: true }, { audio: true }), true);
  assert.equal(canGrantDisplayAudio({ audioRequested: false }, { audio: true }), false);
  assert.equal(canGrantDisplayAudio({ audioRequested: true }, { audio: false }), false);
});

test('native and browser capture share one source expiry deadline', () => {
  const source = { id: 'screen:1' };
  assert.equal(activeDisplaySource({ source, expiresAt: Date.now() + 10000 }), source);
  assert.equal(activeDisplaySource({ source, expiresAt: Date.now() }), null);
  assert.equal(activeDisplaySource({ source, expiresAt: Infinity }), null);
  assert.equal(activeDisplaySource(null), null);
});

test('successful silent native capture discards the one-use source selection', () => {
  const source = { id: 'screen:1' };
  const choice = { source, audio: false };
  assert.equal(shouldClearDisplayChoiceAfterNativeCapture({ id: 1 }, source, choice), true);
  assert.equal(shouldClearDisplayChoiceAfterNativeCapture(null, source, choice), false);
  assert.equal(shouldClearDisplayChoiceAfterNativeCapture({ id: 1 }, { id: 'screen:2' }, choice), false);
  assert.equal(shouldClearDisplayChoiceAfterNativeCapture({ id: 1 }, source, { ...choice, audio: true }), false);
});
