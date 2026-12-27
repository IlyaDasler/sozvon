(() => {
  const HISTORY_PAGE = 50;

  // A page may take time to decrypt. Keep newer edits and removals from the socket.
  function reconcileHistoryPage(page, current, before) {
    const rows = [];
    for (const row of page) {
      const live = current.get(row.id);
      if (!live && before.has(row.id)) continue;
      rows.push((live?.editedAt || 0) > (row.editedAt || 0) ? live : row);
    }
    return rows;
  }

  /** Reconcile the cached history with an authoritative latest page. */
  function mergeLatestHistory(known, page, knownBeforeFetch = known) {
    const before = new Set(knownBeforeFetch.map(m => m.id));
    const current = new Map(known.map(m => [m.id, m]));
    const first = page[0]?.id;
    const last = page.at(-1)?.id;

    // Only a shared pre-request row proves continuity across a disconnect.
    // A socket event can be newer than an entire missing page.
    const joins = page.length === HISTORY_PAGE && page.some(m => before.has(m.id) && current.has(m.id));
    const older = joins ? known.filter(m => m.id < first) : [];
    const list = older.concat(reconcileHistoryPage(page, current, before));
    for (const row of known) {
      if (!before.has(row.id) && (last == null || row.id > last)) list.push(row);
    }
    return { list, older: older.length > 0 };
  }

  /** Insert a live message by its server-assigned ID and collapse response/event duplicates. */
  function insertMessageChronologically(list, incoming) {
    if (!list) return incoming;
    const id = Number(incoming.id);
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const currentId = Number(list[middle].id);
      if (currentId < id) low = middle + 1;
      else high = middle;
    }
    const existing = list[low];
    if (existing && Number(existing.id) === id) {
      existing.plain ??= incoming.plain;
      return existing;
    }
    list.splice(low, 0, incoming);
    return incoming;
  }

  /** Keep only rows that actually advance the older-history cursor. */
  function findOlderHistory(known, page) {
    const firstId = Number(known?.[0]?.id);
    if (!Number.isFinite(firstId)) return [];
    return page.filter((message) => Number(message.id) < firstId);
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

  /** Apply only a complete server snapshot; a failed/partial response must not erase unread state. */
  function applyUnreadSnapshot(state, snapshot) {
    if (!snapshot || !Array.isArray(snapshot.dm) || !Array.isArray(snapshot.rooms)) return false;
    state.unread = new Map(snapshot.dm.map((c) => [c.peerId, c.count]));
    state.roomUnread = new Map(snapshot.rooms.map((c) => [c.roomId, c.count]));
    state.readMarks = new Map([
      ...snapshot.dm.map((c) => [`dm:${c.peerId}`, c.lastRead]),
      ...snapshot.rooms.map((c) => [`room:${c.roomId}`, c.lastRead]),
    ]);
    return true;
  }

  globalThis.reconcileHistoryPage = reconcileHistoryPage;
  globalThis.mergeLatestHistory = mergeLatestHistory;
  globalThis.insertMessageChronologically = insertMessageChronologically;
  globalThis.findOlderHistory = findOlderHistory;
  globalThis.createHistoryLoadGate = createHistoryLoadGate;
  globalThis.applyUnreadSnapshot = applyUnreadSnapshot;
  if (typeof module !== 'undefined' && module.exports)
    module.exports = { reconcileHistoryPage, mergeLatestHistory, insertMessageChronologically, findOlderHistory, createHistoryLoadGate, applyUnreadSnapshot };
})();
