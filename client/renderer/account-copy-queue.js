(function attachAccountCopyQueue(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SozvonAccountCopyQueue = api;
})(typeof globalThis === 'object' ? globalThis : this, function createAccountCopyQueueModule() {
  function create({ intervalMs = 550, now = () => Date.now(), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    let tail = Promise.resolve();
    let lastStartedAt = 0;
    return function enqueue(work) {
      const task = tail.catch(() => {}).then(async () => {
        const delay = Math.max(0, intervalMs - (now() - lastStartedAt));
        if (delay) await wait(delay);
        lastStartedAt = now();
        return work();
      });
      tail = task.catch(() => {});
      return task;
    };
  }

  return { create };
});
