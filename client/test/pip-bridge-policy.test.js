'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { canOpenPip, canSendPipFrame, canClosePip, isSafePipFrameData } = require('../pip-bridge-policy');

const main = {};
const pip = {};
const untrusted = {};

test('only the main renderer can open PiP and send captured frames', () => {
  assert.equal(canOpenPip(main, main), true);
  assert.equal(canOpenPip(pip, main), false);
  assert.equal(canOpenPip(untrusted, main), false);
  assert.equal(canSendPipFrame(main, main), true);
  assert.equal(canSendPipFrame(pip, main), false);
  assert.equal(canSendPipFrame(untrusted, main), false);
  assert.equal(canOpenPip(main, null), false);
});

test('only the main renderer and PiP renderer can close the PiP window', () => {
  assert.equal(canClosePip(main, main, pip), true);
  assert.equal(canClosePip(pip, main, pip), true);
  assert.equal(canClosePip(untrusted, main, pip), false);
  assert.equal(canClosePip(pip, main, null), false);
});

test('PiP frame payload accepts bounded base64 images and rejects unsafe or oversized data', () => {
  assert.equal(isSafePipFrameData('data:image/jpeg;base64,/9j/'), true);
  assert.equal(isSafePipFrameData('data:image/png;base64,iVBORw=='), true);
  assert.equal(isSafePipFrameData('https://example.com/frame.jpg'), false);
  assert.equal(isSafePipFrameData('data:text/html;base64,PHNjcmlwdD4='), false);
  assert.equal(isSafePipFrameData('data:image/jpeg;base64,%%%='), false);
  assert.equal(isSafePipFrameData('data:image/jpeg;base64,AA='), false);
  assert.equal(isSafePipFrameData(`data:image/jpeg;base64,${'A'.repeat(8 * 1024 * 1024)}`), false);
  assert.equal(isSafePipFrameData(null), false);
});
