const { isTrustedAppUrl } = require('./permissions');

function canGrantDisplayCapture(request, mainFrame, choice) {
  if (!request || !mainFrame || !choice?.source || !request.videoRequested || request.frame !== mainFrame) return false;
  if (!Number.isFinite(choice.expiresAt) || choice.expiresAt <= Date.now()) return false;
  if (!isTrustedAppUrl(request.frame.url)) return false;
  try {
    const origin = new URL(String(request.securityOrigin || ''));
    return origin.protocol === 'file:';
  } catch {
    return false;
  }
}

function canGrantDisplayAudio(request, choice) {
  return request?.audioRequested === true && choice?.audio === true;
}

function shouldClearDisplayChoiceAfterNativeCapture(result, source, choice) {
  return Boolean(result && choice?.source === source && !choice.audio);
}

module.exports = { canGrantDisplayCapture, canGrantDisplayAudio, shouldClearDisplayChoiceAfterNativeCapture };
