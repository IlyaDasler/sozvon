(() => {
  function createRatchetDecryptQueue() {
    const queues = new Map();
    return (conversation, work) => {
      const previous = queues.get(conversation) || Promise.resolve();
      const current = previous.catch(() => {}).then(work);
      queues.set(conversation, current);
      current.finally(() => {
        if (queues.get(conversation) === current) queues.delete(conversation);
      }).catch(() => {});
      return current;
    };
  }

  globalThis.createRatchetDecryptQueue = createRatchetDecryptQueue;
  if (typeof module !== 'undefined' && module.exports) module.exports = createRatchetDecryptQueue;
})();
