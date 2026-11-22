'use strict';

/** Open a user-requested external link without leaking OS launch failures as unhandled rejections. */
function openExternalSafely(shell, rawUrl, { allowMailto = true, onError = () => {} } = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || ''));
  } catch {
    return false;
  }
  const web = url.protocol === 'http:' || url.protocol === 'https:';
  if ((!web && !(allowMailto && url.protocol === 'mailto:')) || (web && (!url.hostname || url.username || url.password))) return false;

  try {
    Promise.resolve(shell.openExternal(url.href)).catch((error) => {
      try { onError(error); } catch {}
    });
    return true;
  } catch (error) {
    try { onError(error); } catch {}
    return false;
  }
}

module.exports = { openExternalSafely };
