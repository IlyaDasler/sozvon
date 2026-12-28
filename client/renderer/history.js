// История переписок: одна для личных чатов и комнат. Сервер отдаёт по 50 сообщений от новых к старым;
// последняя страница приходит при открытии чата и после обрыва связи, старые — при прокрутке вверх.

const HISTORY_PAGE = 50;
const historyLoading = new WeakSet(); // переписки, чьи старые сообщения сейчас грузятся
const historyLoadGate = createHistoryLoadGate();
const historyFailures = new WeakMap();

function historyFailed(h) {
  return historyFailures.get(h.map)?.has(h.key) || false;
}

// Где лежит история переписки и как её показать
const dmHistory = (peerId) => ({
  map: state.history,
  key: peerId,
  conv: dmConvOf(peerId),
  url: `/messages/${peerId}`,
  open: () => state.selectedId === peerId,
  render: renderMessages,
  anchor: () => historyAnchor($('messages')),
});

const roomHistory = (roomId) => ({
  map: state.roomHistory,
  key: roomId,
  conv: roomConvOf(roomId),
  url: `/rooms/${roomId}/messages`,
  open: () => state.selectedRoomId === roomId,
  render: renderRoomMessages,
  anchor: () => historyAnchor($('room-messages')),
});

/** Страница с сервера, расшифрованная, от старых к новым */
async function fetchPage(h, query, current) {
  const session = state.historyEnd;
  const page = await Api.get(h.url + query);
  if (state.historyEnd !== session || !current()) return [];
  await decryptMessages(page, h.conv);
  return page.sort((a, b) => a.id - b.id);
}

/** Ключ мог восстановиться, пока страница загружалась. Повторяем расшифровку
 *  после помещения сообщений в общую историю, чтобы redecryptAll уже их видел. */
async function decryptPageAfterIdentityReady(page, conv) {
  if (!e2eeReady()) return;
  const locked = page.filter((message) => message.enc && message.locked && !message.plain);
  if (locked.length) await decryptMessages(locked, conv);
}

function historyAnchor(box, retained) {
  const top = box.getBoundingClientRect().top;
  for (const row of box.querySelectorAll('[data-msg-id]')) {
    if (retained && !retained.has(Number(row.dataset.msgId))) continue;
    if (row.getBoundingClientRect().bottom > top) return row;
  }
}

async function historyAround(h, target) {
  const [left, right] = await Promise.all([
    Api.get(h.url + '?before=' + target),
    Api.get(h.url + '?after=' + (target - 1)),
  ]);
  return { rows: left.concat(right), start: left.length < HISTORY_PAGE, found: right[0]?.id === target };
}

/** Последняя страница: при открытии чата и после обрыва связи */
async function loadHistory(h) {
  const requestId = historyLoadGate.begin(h.conv);
  const session = state.historyEnd;
  const isCurrent = () => session === state.historyEnd && historyLoadGate.isCurrent(h.conv, requestId);
  if (historyFailures.get(h.map)?.delete(h.key) && h.open()) h.render();
  try {
    const knownBeforeFetch = [...(h.map.get(h.key) || [])];
    const page = await fetchPage(h, '', isCurrent);
    if (!isCurrent()) return;
    const previous = h.map.get(h.key);
    const view = readingWindows.get(previous);
    let restored;
    if (view && h.open() && page.length === HISTORY_PAGE) {
      const before = new Set(view.rows.map(m => m.id));
      const anchor = Number(h.anchor?.()?.dataset.msgId) || view.rows[Math.floor(view.rows.length / 2)].id;
      try {
        restored = await historyAround(h, anchor);
      } catch (error) {
        if (!isCurrent()) return;
        // A temporary failure on an older page must not lose new socket messages.
        if (!error.network) throw error;
        restored = view;
        if (h.open()) toast(error.message);
      }
      if (!isCurrent()) return;
      // A reconnect may restore a neighbour if the anchor was deleted while
      // offline. Explicit jumps still require an exact match in seekHistory.
      if (restored !== view) {
        await decryptMessages(restored.rows, h.conv);
        if (!isCurrent()) return;
        const current = new Map(view.rows.map(m => [m.id, m]));
        restored.rows = reconcileHistoryPage(restored.rows, current, before);
        if (!restored.rows.some(m => current.has(m.id))) restored = null;
      }
    }
    const { list, older } = mergeLatestHistory(h.map.get(h.key) || [], page, knownBeforeFetch);
    trimLiveHistory(h, list, false);
    h.map.set(h.key, list);
    if (page.length < HISTORY_PAGE) state.historyEnd.add(h.conv);
    else if (!older) state.historyEnd.delete(h.conv);
    if (view && h.open() && readingWindows.get(previous) && page.length === HISTORY_PAGE) {
      const latest = readingWindows.get(previous);
      if (latest !== view || restored === view) readingWindows.set(list, latest);
      else if (restored) showHistoryWindow(h, list, restored.rows, restored.start, false);
    }
    await decryptPageAfterIdentityReady(list, h.conv);
    if (!isCurrent()) return;
    if (readingWindows.has(list)) await decryptPageAfterIdentityReady(visibleHistory(list), h.conv);
    if (isCurrent() && h.open()) h.render();
  } catch (err) {
    if (!isCurrent()) return;
    if (!h.map.has(h.key)) {
      if (!historyFailures.has(h.map)) historyFailures.set(h.map, new Set());
      historyFailures.get(h.map).add(h.key);
      if (h.open()) h.render();
    } else if (h.open()) toast(err.message);
  }
}

// The live tail stays contiguous. An older reading window is separate so a
// socket event can never bridge a gap of thousands of unread rows.
const HISTORY_WINDOW = 4 * HISTORY_PAGE;
const readingWindows = new WeakMap();
function visibleHistory(live) {
  return readingWindows.get(live)?.rows || live;
}

function returnToLatest(live) {
  readingWindows.delete(live);
}

function addLiveMessage(h, message, box) {
  const live = h.map.get(h.key);
  const added = insertMessageChronologically(live, message);
  if (!live) return added;
  const mine = added.fromId === state.me.id;
  const reading = h.open() && !mine && !box.stick;
  if (mine) {
    if (h.open()) {
      box.stick = true;
      box.pendingSeek = null;
    }
    returnToLatest(live);
  }
  trimLiveHistory(h, live, reading);
  if (reading && readingWindows.has(live)) jumpBar(box).classList.add('fresh');
  return added;
}

// Replace, rather than mutate, the object being decrypted. A late decrypt
// of a previous edit must never overwrite the new message.
function replaceEditedMessage(live, message) {
  const found = historyMessage(live, message.id);
  if (!found || (found.editedAt && message.editedAt && found.editedAt > message.editedAt)) return null;
  const edited = { ...found, ...message, plain: null };
  for (const list of new Set([live, visibleHistory(live)])) {
    const index = list.findIndex(m => m.id === message.id);
    if (index >= 0) list[index] = edited;
  }
  return edited;
}

function historyMessage(live, id) {
  return visibleHistory(live)?.find(m => m.id === id) || live?.find(m => m.id === id);
}

function trimLiveHistory(h, live, keepPosition) {
  if (live.length <= HISTORY_WINDOW) return;
  if (readingWindows.has(live)) keepPosition = false;
  if (keepPosition) {
    readingWindows.set(live, { rows: live.slice(0, HISTORY_WINDOW), start: state.historyEnd.has(h.conv) });
  }
  live.splice(0, live.length - (keepPosition ? HISTORY_PAGE : HISTORY_WINDOW));
  state.historyEnd.delete(h.conv);
}

// Join only at a shared message, never on a guess about consecutive IDs.
// Prefer the live object at the overlap (edits, reactions and decrypted text).
function showHistoryWindow(h, live, rows, start, forward) {
  const overlap = rows.findIndex(m => m.id === live[0]?.id);
  if (overlap >= 0) {
    const joined = rows.slice(0, overlap).concat(live);
    if (joined.length <= HISTORY_WINDOW || (forward && joined.length <= HISTORY_WINDOW + HISTORY_PAGE)) {
      const dropped = Math.max(0, joined.length - HISTORY_WINDOW);
      live.splice(0, live.length, ...joined.slice(dropped));
      if (start && !dropped) state.historyEnd.add(h.conv);
      else state.historyEnd.delete(h.conv);
      returnToLatest(live);
      return;
    }
  }
  if (live.length > HISTORY_PAGE && (overlap >= 0 || !readingWindows.has(live))) {
    live.splice(0, live.length - HISTORY_PAGE);
    state.historyEnd.delete(h.conv);
  }
  const cached = new Map(live.map(m => [m.id, m]));
  rows = rows.map(m => cached.get(m.id) || m);
  const clipped = rows.length > HISTORY_WINDOW;
  readingWindows.set(live, {
    rows: forward ? rows.slice(-HISTORY_WINDOW) : rows.slice(0, HISTORY_WINDOW),
    start: start && !(clipped && forward),
  });
}

async function seekHistory(h, target, active) {
  const live = h.map.get(h.key);
  const session = state.historyEnd;
  const current = () => active() && h.open() && session === state.historyEnd && h.map.get(h.key) === live;
  if (!live || !current()) return null;
  if (live.some(m => m.id === target)) {
    returnToLatest(live);
    h.render();
    return true;
  }
  try {
    const { rows, start, found } = await historyAround(h, target);
    if (!current()) return null;
    if (!found) return false;
    await decryptMessages(rows, h.conv);
    if (!current()) return null;
    showHistoryWindow(h, live, rows, start, false);
    await decryptPageAfterIdentityReady(rows, h.conv);
    if (!current()) return null;
    h.render();
    return true;
  } catch (err) {
    if (current()) toast(err.message);
    return null;
  }
}

function loadOlder(h) {
  return extendHistory(h, false);
}

function loadNewer(h) {
  return extendHistory(h, true);
}

async function extendHistory(h, forward) {
  const live = h.map.get(h.key);
  const view = readingWindows.get(live);
  const list = view?.rows || live;
  const session = state.historyEnd;
  if (!list?.length || !h.open() || historyLoading.has(list)) return false;
  if (forward ? !view : (view ? view.start : session.has(h.conv))) return false;
  const boundary = forward ? list.at(-1).id : list[0].id;
  const current = () => h.open() && session === state.historyEnd && live === h.map.get(h.key) &&
    view === readingWindows.get(live) && (forward ? list.at(-1)?.id : list[0]?.id) === boundary;
  historyLoading.add(list);
  try {
    // Include the boundary in the forward request. A legacy server that
    // ignores "after" must never splice the last page into the middle.
    const page = await fetchPage(h, forward ? '?after=' + (boundary - 1) : '?before=' + boundary, current);
    if (!current()) return false;
    if (forward && page[0]?.id !== boundary) {
      toast('Не удалось продолжить историю. Перейдите к последним сообщениям.');
      return false;
    }
    const extra = forward ? page.slice(1) : findOlderHistory(list, page);
    const start = forward ? view.start : page.length < HISTORY_PAGE || !extra.length;
    if (forward && !extra.length) {
      returnToLatest(live);
      await loadHistory(h);
      return false;
    }
    if (!extra.length) {
      if (view) view.start = true;
      else session.add(h.conv);
      return false;
    }
    const rows = forward ? list.concat(extra) : extra.concat(list);
    showHistoryWindow(h, live, rows, start, forward);
    await decryptPageAfterIdentityReady(extra, h.conv);
    if (session !== state.historyEnd || live !== h.map.get(h.key)) return false;
    if (h.open()) h.render();
    return true;
  } catch (err) {
    if (current()) toast(err.message);
    return false;
  } finally {
    historyLoading.delete(list);
  }
}

/** Связь вернулась: открытая переписка догоняет сервер, остальные загрузятся заново, когда их откроют */
function catchUpHistory() {
  for (const [map, open, of] of [
    [state.history, state.selectedId, dmHistory],
    [state.roomHistory, state.selectedRoomId, roomHistory],
  ]) {
    for (const key of [...map.keys()]) if (key !== open) map.delete(key);
    if (open && (map.has(open) || historyFailures.get(map)?.has(open))) loadHistory(of(open));
  }
}

// ---------- Что прочитано ----------
// Хранит сервер: счётчики переживают перезапуск и совпадают на всех устройствах человека.

/** Счётчики с сервера: при входе и после обрыва */
let unreadFetch = null;
let unreadLatest = new Map();
const readThrough = new Map();

function resetUnreadTracking() {
  unreadFetch = null;
  unreadLatest.clear();
  readThrough.clear();
}

// Invalidate outstanding history and unread loads before a removed room
// can be reopened. A later invitation must start with a fresh server response.
function discardRoomHistory(id) {
  const conv = roomConvOf(id);
  historyLoadGate.begin(conv);
  state.roomHistory.delete(id);
  historyFailures.get(state.roomHistory)?.delete(id);
  state.historyEnd.delete(conv);
  unreadFetch?.add(conv);
  unreadLatest.delete(conv);
  readThrough.delete(conv);
  state.readMarks.delete(conv);
  state.roomUnread.delete(id);
}

async function refreshUnread() {
  const changed = new Set();
  unreadFetch = changed;
  let snapshot;
  try {
    snapshot = await Api.get('/unread');
    if (unreadFetch !== changed) return;
  } catch {
    return;
  } finally {
    if (unreadFetch === changed) unreadFetch = null;
  }
  // A live event in one conversation must not discard the rest of the snapshot.
  const next = {};
  if (!applyUnreadSnapshot(next, snapshot)) return;
  const latest = new Map();
  for (const item of snapshot.dm) latest.set(`dm:${item.peerId}`, item.lastId);
  for (const item of snapshot.rooms) latest.set(`room:${item.roomId}`, item.lastId);
  for (const conv of changed) {
    const [kind, id] = conv.split(':');
    const key = Number(id);
    const field = kind === 'dm' ? 'unread' : 'roomUnread';
    next[field].delete(key);
    next.readMarks.delete(conv);
    latest.delete(conv);
    if (state[field].has(key)) next[field].set(key, state[field].get(key));
    if (state.readMarks.has(conv)) next.readMarks.set(conv, state.readMarks.get(conv));
    if (unreadLatest.has(conv)) latest.set(conv, unreadLatest.get(conv));
  }
  Object.assign(state, next);
  unreadLatest = latest;
  // Открытый чат человек и так видит
  if (document.hasFocus()) readOpenChat();
  if (typeof syncDirectNotifs === 'function') syncDirectNotifs(unreadLatest);
  renderContacts();
  renderRooms();
  renderRail();
}

/** Пришло непрочитанное: линия «Новые сообщения» встанет перед первым таким сообщением */
function noteUnread(conv, id) {
  unreadFetch?.add(conv);
  unreadLatest.set(conv, Math.max(unreadLatest.get(conv) || 0, id));
  state.readMarks.set(conv, Math.min(state.readMarks.get(conv) ?? id - 1, id - 1));
}

function receiveRead(conv, lastId) {
  if (!/^(dm|room):\d+$/.test(conv)) return;
  if (!Number.isSafeInteger(lastId) || lastId <= 0) return void refreshUnread();
  if (lastId <= (readThrough.get(conv) || 0)) return;
  readThrough.set(conv, lastId);
  if (lastId < unreadLatest.get(conv)) {
    if (lastId > state.readMarks.get(conv)) void refreshUnread();
    return;
  }
  forgetUnread(conv);
  if (conv.startsWith('dm:') && typeof readNotifsOf === 'function') readNotifsOf({contact: Number(conv.slice(3))});
  renderContacts();
  renderRooms();
}

function forgetUnread(conv) {
  unreadFetch?.add(conv);
  unreadLatest.delete(conv);
  const [, kind, id] = /^(dm|room):(\d+)$/.exec(conv);
  (kind === 'dm' ? state.unread : state.roomUnread).delete(Number(id));
  state.readMarks.delete(conv);
  // Отметка снята — сразу убираем полоску непрочитанного в рейле
  if (typeof renderRail === 'function') renderRail();
}

/** Человек прочитал переписку до конца */
function markRead(conv, messageId) {
  const lastId = Math.max(messageId || 0, unreadLatest.get(conv) || 0);
  forgetUnread(conv);
  if (lastId) readThrough.set(conv, Math.max(lastId, readThrough.get(conv) || 0));
  Api.post('/read', lastId ? { conv, lastId } : { conv }).catch(() => {});
}

/** Открыть чат: снять отметку и запомнить, где поставить линию «Новые сообщения» */
function openUnread(conv) {
  const lastRead = state.readMarks.get(conv);
  state.newLine = lastRead === undefined ? null : { conv, lastRead };
  if (lastRead !== undefined) markRead(conv);
}

function readingAboveLatest() {
  if (!state.selectedId && !state.selectedRoomId) return false;
  const live = state.selectedId ? state.history.get(state.selectedId) : state.roomHistory.get(state.selectedRoomId);
  const box = $(state.selectedId ? 'messages' : 'room-messages');
  return readingWindows.has(live) || box.stick === false;
}

function readOpenChat() {
  if (readingAboveLatest()) return;
  const conv = state.selectedId ? `dm:${state.selectedId}` : state.selectedRoomId ? `room:${state.selectedRoomId}` : null;
  if (state.readMarks.has(conv)) markRead(conv); // без отметки — читать нечего
}
