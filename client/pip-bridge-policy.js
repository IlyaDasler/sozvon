'use strict';

const MAX_PIP_FRAME_DATA_URL_LENGTH = 8 * 1024 * 1024;

function isExpectedSender(sender, expected) {
  return Boolean(expected && sender === expected);
}

function canOpenPip(sender, mainContents) {
  return isExpectedSender(sender, mainContents);
}

function canSendPipFrame(sender, mainContents) {
  return isExpectedSender(sender, mainContents);
}

function isSafePipFrameData(value) {
  if (typeof value !== 'string' || value.length > MAX_PIP_FRAME_DATA_URL_LENGTH) return false;
  const match = /^data:image\/(?:jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  return Boolean(match && match[1].length % 4 === 0);
}

function canClosePip(sender, mainContents, pipContents) {
  return isExpectedSender(sender, mainContents) || isExpectedSender(sender, pipContents);
}

module.exports = { canOpenPip, canSendPipFrame, canClosePip, isSafePipFrameData };
