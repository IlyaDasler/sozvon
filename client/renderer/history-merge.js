(() => {
  const HISTORY_PAGE = 50;

  /** Reconcile the cached history with an authoritative latest page. */
  function mergeLatestHistory(known, page, knownBeforeFetch = known) {
    if (!page.length) {
      // Keep only live events that arrived while the empty server page was loading.
      const beforeFetch = new Set(knownBeforeFetch.map((message) => message.id));
      return { list: known.filter((message) => !beforeFetch.has(message.id)), older: false };
    }
    const first = page[0].id;
    const last = page.at(-1).id;
    const joins = page.length < HISTORY_PAGE || known.some((message) => message.id >= first);
    const older = joins && page.length === HISTORY_PAGE ? known.filter((message) => message.id < first) : [];
    return { list: [...older, ...page, ...known.filter((message) => message.id > last)], older: older.length > 0 };
  }

  function createHistoryLoadGate() {
    const latest = new Map();
    return {
      begin(key) {
        const id = (latest.get(key) || 0) + 1;
        latest.set(key, id);
        return id;
      },
      isCurrent(key, id) {
        return latest.get(key) === id;
      },
    };
  }

  globalThis.mergeLatestHistory = mergeLatestHistory;
  globalThis.createHistoryLoadGate = createHistoryLoadGate;
  if (typeof module !== 'undefined' && module.exports) module.exports = { mergeLatestHistory, createHistoryLoadGate };
})();
