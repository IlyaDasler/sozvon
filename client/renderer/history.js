// История переписок: одна для личных чатов и комнат. Сервер отдаёт по 50 сообщений от новых к старым;
// последняя страница приходит при открытии чата и после обрыва связи, старые — при прокрутке вверх.

const HISTORY_PAGE = 50;
const historyLoading = new Set(); // переписки, чьи старые сообщения сейчас грузятся
const historyLoadGate = createHistoryLoadGate();

// Где лежит история переписки и как её показать
const dmHistory = (peerId) => ({
  map: state.history,
  key: peerId,
  conv: dmConvOf(peerId),
  url: `/messages/${peerId}`,
  open: () => state.selectedId === peerId,
  render: renderMessages,
});

const roomHistory = (roomId) => ({
  map: state.roomHistory,
  key: roomId,
  conv: roomConvOf(roomId),
  url: `/rooms/${roomId}/messages`,
  open: () => state.selectedRoomId === roomId,
  render: renderRoomMessages,
});

/** Страница с сервера, расшифрованная, от старых к новым */
async function fetchPage(h, before) {
  const page = await Api.get(before ? `${h.url}?before=${before}` : h.url);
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

/** Последняя страница: при открытии чата и после обрыва связи */
async function loadHistory(h) {
  const requestId = historyLoadGate.begin(h.conv);
  const isCurrent = () => historyLoadGate.isCurrent(h.conv, requestId);
  try {
    const knownBeforeFetch = [...(h.map.get(h.key) || [])];
    const page = await fetchPage(h);
    if (!isCurrent()) return;
    const { list, older } = mergeLatestHistory(h.map.get(h.key) || [], page, knownBeforeFetch);
    h.map.set(h.key, list);
    await decryptPageAfterIdentityReady(list, h.conv);
    if (!isCurrent()) return;
    if (page.length < HISTORY_PAGE) state.historyEnd.add(h.conv);
    else if (!older) state.historyEnd.delete(h.conv);
    if (h.open()) h.render();
  } catch (err) {
    if (isCurrent()) toast(err.message);
  }
}

/** Страница постарше; false — дальше нечего показывать */
async function loadOlder(h) {
  const first = h.map.get(h.key)?.[0];
  if (!first || state.historyEnd.has(h.conv) || historyLoading.has(h.conv)) return false;
  historyLoading.add(h.conv);
  try {
    const page = await fetchPage(h, first.id);
    if (page.length < HISTORY_PAGE) state.historyEnd.add(h.conv);
    const list = h.map.get(h.key);
    if (list?.length) {
      const older = findOlderHistory(list, page);
      if (!older.length) {
        // A server response that repeats the current boundary must not trigger
        // the same request on every scroll. Keep the loaded history intact.
        state.historyEnd.add(h.conv);
        return false;
      }
      list.unshift(...older);
      await decryptPageAfterIdentityReady(older, h.conv);
    }
    if (h.open()) h.render();
    return page.length > 0;
  } catch (err) {
    toast(err.message);
    return false;
  } finally {
    historyLoading.delete(h.conv);
  }
}

/** Связь вернулась: открытая переписка догоняет сервер, остальные загрузятся заново, когда их откроют */
function catchUpHistory() {
  for (const [map, open, of] of [
    [state.history, state.selectedId, dmHistory],
    [state.roomHistory, state.selectedRoomId, roomHistory],
  ]) {
    for (const key of [...map.keys()]) if (key !== open) map.delete(key);
    if (map.has(open)) loadHistory(of(open));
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

function readOpenChat() {
  const conv = state.selectedId ? `dm:${state.selectedId}` : state.selectedRoomId ? `room:${state.selectedRoomId}` : null;
  if (state.readMarks.has(conv)) markRead(conv); // без отметки — читать нечего
}
