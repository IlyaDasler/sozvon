(() => {
  'use strict';

  async function sendTracked(conversation, entry, send) {
    entry.shareFailed = false;
    try {
      return await send(conversation, entry);
    } catch (error) {
      entry.shareFailed = true;
      throw error;
    }
  }

  async function retryFailed(entries, send) {
    const pending = [...entries]
      .filter(([, entry]) => entry.shareFailed)
      .map(([conversation, entry]) => sendTracked(conversation, entry, send));
    return Promise.allSettled(pending);
  }

  const api = { sendTracked, retryFailed };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.E2EEShareRetry = api;
})();
