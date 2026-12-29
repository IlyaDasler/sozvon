// Комнаты: голосовые (общий голосовой канал с видео и демонстрацией экрана + чат) и текстовые (только чат).
// Каждая комната — в канале (hubs.js); в боковой панели видны комнаты открытого канала

const ROOM_ERRORS = {
  'not-member': 'Вы не участник этой комнаты',
  'no-access': 'Вам нельзя заходить в голосовой канал этой комнаты',
  'in-call': 'Сначала завершите звонок',
  full: 'В голосовом канале уже нет мест',
  'old-version': 'В этой комнате голос идёт через медиасервер — обновите Созвон',
};

// Почему сервер отключил от голоса
const VOICE_LEFT = {
  moved: 'Вы подключились к голосу с другого устройства',
  'no-access': 'У вас больше нет права заходить в этот голосовой канал',
  disconnected: 'Вас отключили от голосового канала',
  'not-member': 'Вы больше не участник этой комнаты',
  kicked: 'Вас отключили от голосового канала',
  banned: 'Вам закрыли доступ к голосовой комнате',
  deleted: 'Голосовая комната удалена',
  moderated: 'Доступ к комнате ограничен',
};

const roomIcon = (room) => (room.kind === 'voice' ? ICONS.speaker : room.kind === 'forum' ? '<svg viewBox="0 0 24 24"><path d="M16 12H8l-5 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v5a2 2 0 0 1-1 2zM9 16v1a1 1 0 0 0 1 1h7l4 3V9"/></svg>' : ICONS.hash);
const roomById = (id) => state.rooms.get(id);
const ROOM_TOOLS = {
  chat: '<svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-8 8H7l-4 3V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z"/></svg>', voice: '<svg viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v4M8 21h8"/></svg>', settings: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>', invite: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M19 8v6M16 11h6"/></svg>' };

// ---------- Права (те же числа, что на сервере) ----------

const PERMS = { connect: 1, speak: 2, video: 4, write: 8, invite: 16, kick: 32, ban: 64, manage: 128, admin: 256, packs: 512, playlists: 1024, tracks: 2048 };
const ALL_PERMS = 511;
const memberOf = (room, userId) => room?.members.find((m) => m.id === userId);

// Как на сервере (rooms.standing): создатель комнаты и создатель её канала могут всё, управляющий каналом — как администратор
const isRoomOwner = (room, userId) => room.ownerId === userId || state.hubs.get(room.hubId)?.ownerId === userId;
const managesHubOf = (room, userId) => Boolean(state.hubs.get(room.hubId)?.members.find((m) => m.id === userId)?.manager);
// Удалить комнату может её создатель и тот, кто управляет каналом
const canRemoveRoom = (room) => isRoomOwner(room, state.me.id) || managesHubOf(room, state.me.id);

/** До какого момента участник кикнут на время (создателя не кикают), или null */
function timeoutOf(room, userId = state.me.id) {
  const until = memberOf(room, userId)?.timeoutUntil;
  return !isRoomOwner(room, userId) && until > Date.now() ? until : null;
}
const roleOf = (room, userId) => {
  const m = memberOf(room, userId);
  return (m?.roleId && room.roles?.find((r) => r.id === m.roleId)) || null;
};

/** Права по роли (кик на время не учитывается) */
const rolePermsIn = (room, userId) =>
  (roleOf(room, userId)?.perms ?? room.defaultPerms ?? ALL_PERMS) | (managesHubOf(room, userId) ? PERMS.admin : 0);

function permsIn(room, userId = state.me.id) {
  if (!room || isRoomOwner(room, userId)) return ALL_PERMS;
  if (!memberOf(room, userId)) return 0;
  // Кикнутый на время только читает чат
  if (timeoutOf(room, userId)) return 0;
  const perms = rolePermsIn(room, userId);
  return perms & PERMS.admin ? ALL_PERMS : perms;
}

const can = (room, perm, userId) => Boolean(permsIn(room, userId) & perm);

// Старшинство: создатель > администратор > модератор > остальные — как на сервере
function rankIn(room, userId) {
  if (isRoomOwner(room, userId)) return 4;
  const perms = rolePermsIn(room, userId);
  return perms & PERMS.admin ? 3 : perms & (PERMS.kick | PERMS.ban | PERMS.manage) ? 2 : 1;
}

const outranks = (room, userId) => rankIn(room, state.me.id) > rankIn(room, userId);

/** Что собеседнику можно в текущем голосовом канале (в звонке один на один — всё) */
function voiceAllowed(id) {
  const room = state.room && roomById(state.room.roomId);
  return room ? { speak: can(room, PERMS.speak, id), video: can(room, PERMS.video, id) } : { speak: true, video: true };
}

/** Самому говорить нельзя — микрофон принудительно выключен (до входа — некому и нечего запрещать) */
const forcedMute = () => Boolean(state.me) && !voiceAllowed(state.me.id).speak;

// Часы сервера: у каждого компьютера свои, поэтому таймер разговора считаем по серверному времени.
// Поправку берём из любого ответа, где сервер прислал своё «сейчас»
let serverClockOffset = 0;
const noteServerNow = (now) => {
  if (Number.isFinite(now)) serverClockOffset = now - Date.now();
};
const serverNow = () => Date.now() + serverClockOffset;

// Only keep deltas for the current request. A late HTTP snapshot must not
// undo a newer WebSocket update or restore access to a removed channel.
let roomRefresh = null;
async function refreshRooms({ reconnect = false } = {}) {
  const voice = (reconnect || roomRefresh?.voice === state.room) ? state.room : null;
  const request = { previous: state.rooms, changed: new Set(), removedHubs: new Set(), voices: new Map(), voice };
  roomRefresh = request;
  let list;
  try {
    list = await Api.get('/rooms');
    if (roomRefresh !== request || state.rooms !== request.previous) return;
  } catch (err) {
    if (roomRefresh !== request || state.rooms !== request.previous) return;
    if (voice && state.room === voice && voice.session instanceof SfuSession) {
      leaveRoomVoice();
      return toast('Не удалось проверить доступ к комнате после обрыва связи. Подключитесь снова.', 6000);
    }
    return toast(err.message);
  } finally {
    if (roomRefresh === request) roomRefresh = null;
  }
  try {
    noteServerNow(list[0]?.now);
    const rooms = new Map(list.filter(r => !request.removedHubs.has(r.hubId)).map(r => [r.id, r]));
    for (const id of request.changed) {
      if (state.rooms.has(id)) rooms.set(id, roomById(id));
      else rooms.delete(id);
    }
    for (const [id, voiceState] of request.voices) {
      if (rooms.has(id)) Object.assign(rooms.get(id), voiceState);
    }
    state.rooms = rooms;
    for (const id of request.previous.keys()) if (!rooms.has(id)) clearRoomData(id);
    // Медиасервер мог оставаться на связи, пока события состава и ключей были недоступны.
    if (voice && state.room === voice) {
      const room = roomById(voice.roomId);
      if (!room || !can(room, PERMS.connect)) {
        leaveRoomVoice();
        toast('У вас больше нет доступа к голосовой комнате');
      } else {
        applyRoomPerms();
        if (voice.session instanceof SfuSession) {
          if (Array.isArray(room.voice)) voice.session.applyVoiceState(room.voice);
          refreshConv(roomConvOf(room.id));
        }
      }
    }
    scheduleRoomHistoryBackfill();
    renderRooms();
    scheduleKickExpiry();
    if (state.selectedRoomId && !state.rooms.has(state.selectedRoomId)) leaveSelectedRoom();
    else if (state.selectedRoomId) renderRoomView();
    if (manageRoomId && !$('room-manage').classList.contains('hidden')) renderRoomManage();
    if (inviteRoomId && !$('room-invite').classList.contains('hidden')) renderRoomInvite();
    renderMembers();
  } catch (err) {
    toast(err.message);
  }
}

// ---------- Список в боковой панели ----------

// ---------- Перетаскивание комнат: свой порядок внутри раздела ----------

const compareRoomPositions = (a, b) => (a.position ?? a.id) - (b.position ?? b.id) || a.name.localeCompare(b.name, 'ru');

// Сервер принимает все комнаты одного типа. Меняем только места своей
// группы, сохраняя остальные комнаты и порядок предыдущих перетаскиваний.
function roomDropOrder(rooms, source, target, after) {
  const section = rooms.filter(x => x.kind === source.kind && x.hubId === source.hubId).sort(compareRoomPositions);
  const sameGroup = x => (x.groupId || null) === (source.groupId || null);
  const group = section.filter(sameGroup).map(x => x.id);
  const start = group.indexOf(source.id);
  if (start < 0) return null;
  group.splice(start, 1);
  const index = group.indexOf(target.id);
  if (index < 0) return null;
  group.splice(after ? index + 1 : index, 0, source.id);
  let slot = 0;
  return section.map(x => sameGroup(x) ? group[slot++] : x.id);
}

// Each request replaces a whole section. Serialize writes per section and
// keep only the latest full order while a previous drag is being saved.
const roomOrderWrites = new Map();
async function saveRoomOrder({ hubId, kind }, order) {
  const key = hubId + ':' + kind;
  const current = roomOrderWrites.get(key);
  if (current?.active()) {
    current.next = order;
    return;
  }
  const { base, token } = Api;
  const active = () => Api.base === base && Api.token === token && roomOrderWrites.get(key) === entry;
  const entry = { active, next: order };
  roomOrderWrites.set(key, entry);
  try {
    while (entry.next && active()) {
      const ids = entry.next;
      entry.next = null;
      try {
        await Api.put(`/hubs/${hubId}/rooms/order`, { ids });
      } catch (err) {
        if (active() && !entry.next) {
          toast(err.message);
          refreshRooms();
        }
      }
    }
  } finally {
    if (roomOrderWrites.get(key) === entry) roomOrderWrites.delete(key);
  }
}

let roomDragId = null;
let roomDragBound = false;

const clearRoomDropMarks = () => {
  for (const node of document.querySelectorAll('#room-list .drop-before, #room-list .drop-after, #room-list .dragging, #room-list .drop-into'))
    node.classList.remove('drop-before', 'drop-after', 'dragging', 'drop-into');
};

/** Край комнаты — переставить, середина — собрать группу (или переложить в готовую) */
function roomDropClass(e, hit) {
  const r = hit.item.getBoundingClientRect();
  if (!hit.canGroup) return e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after';
  if (!hit.sameGroup) return 'drop-into';
  const rel = (e.clientY - r.top) / r.height;
  if (rel < 0.3) return 'drop-before';
  if (rel > 0.7) return 'drop-after';
  return 'drop-into';
}
/** Куда можно бросить: комната того же типа, либо заголовок раздела — чтобы вынуть из группы */
function roomDropTarget(e) {
  const section = e.target.closest('#room-list .room-section[data-section]');
  if (section && roomDragId != null) {
    const source = state.rooms.get(roomDragId);
    if (source?.groupId) return { section, ungroup: true };
  }
  const item = e.target.closest('#room-list .room-item[draggable="true"]');
  if (!item || roomDragId == null) return null;
  const target = state.rooms.get(Number(item.dataset.roomId));
  const source = state.rooms.get(roomDragId);
  if (!target || !source || target.id === source.id) return null;
  if (target.kind !== source.kind) return null;
  const sameGroup = (target.groupId || null) === (source.groupId || null);
  // Собирать группу можно всегда, кроме случая, когда обе комнаты уже в одной готовой группе
  const canGroup = !sameGroup || !target.groupId;
  return { item, room: target, sameGroup, canGroup };
}

function ensureRoomDrag() {
  if (roomDragBound) return;
  const list = $('room-list');
  if (!list) return;
  roomDragBound = true;

  list.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.room-item[draggable="true"]');
    if (!item) return;
    roomDragId = Number(item.dataset.roomId);
    item.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(roomDragId));
  });

  list.addEventListener('dragend', () => {
    roomDragId = null;
    clearRoomDropMarks();
  });

  list.addEventListener('dragover', (e) => {
    if (roomDragId == null) return;
    const hit = roomDropTarget(e);
    clearRoomDropMarks();
    if (!hit) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (hit.ungroup) {
      hit.section.classList.add('drop-into');
      return;
    }
    hit.item.classList.add(roomDropClass(e, hit));
  });

  list.addEventListener('drop', (e) => {
    if (roomDragId == null) return;
    const hit = roomDropTarget(e);
    if (!hit) return;
    e.preventDefault();
    const source = state.rooms.get(roomDragId);
    // Бросок на заголовок раздела — вынимаем комнату из группы
    if (hit.ungroup) {
      roomDragId = null;
      clearRoomDropMarks();
      return ungroupRoomByDrop(source);
    }
    const zone = roomDropClass(e, hit);
    // Бросок в середину комнаты — собираем группу или перекладываем в готовую
    if (zone === 'drop-into') {
      roomDragId = null;
      clearRoomDropMarks();
      return groupRoomByDrop(source, hit.room);
    }
    const order = roomDropOrder(roomsOfHub(source.hubId), source, hit.room, zone === 'drop-after');
    if (!order) return;
    // Сначала показываем новый порядок, потом сохраняем
    order.forEach((id, i) => {
      const room = state.rooms.get(id);
      if (room) room.position = i + 1;
    });
    roomDragId = null;
    clearRoomDropMarks();
    renderRooms();
    saveRoomOrder(source, order);
  });
}

function renderRooms() {
  renderRail();
  ensureRoomDrag();
  const list = $('room-list');
  list.replaceChildren();
  const hub = currentHub();
  if (!hub) return;
  // Порядок — как человек расставил перетаскиванием (новые комнаты в конце)
  const rooms = roomsOfHub(hub.id);
  const term = sidebarSearch(rooms.length);
  const sorted = rooms.filter(r => !term || r.name.toLowerCase().includes(term)).sort(compareRoomPositions);

  if (term && !sorted.length) {
    const empty = document.createElement('li');
    empty.className = 'muted small pad';
    empty.textContent = 'Комнаты не найдены';
    list.append(empty);
    return;
  }
  const groups = hub.groups || [];
  const groupIds = new Set(groups.map((g) => g.id));
  const inGroup = (r) => groupIds.has(r.groupId);

  // Разделы «Голосовые» и «Текстовые»; кто управляет каналом, создаёт комнаты прямо отсюда
  for (const [kind, title] of [['voice', 'Голосовые'], ['text', 'Текстовые'], ['forum', 'Форумы']]) {
    const loose = sorted.filter(r => r.kind === kind && !inGroup(r));
    if ((term || kind === 'forum') && !loose.length) continue;
    const head = document.createElement('li');
    head.className = 'list-title with-action room-section';
    head.dataset.section = kind;
    head.append(Object.assign(document.createElement('span'), { textContent: title }));
    if (canManageHub(hub)) {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'icon-btn';
      add.title = kind === 'voice' ? 'Создать голосовую комнату' : kind === 'forum' ? 'Создать форум' : 'Создать текстовую комнату';
      add.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
      add.onclick = () => openRoomCreate(kind);
      head.append(add);
    }
    list.append(head);
    if (!loose.length && !groups.length) {
      const li = document.createElement('li');
      li.className = 'muted small pad room-none';
      li.textContent = kind === 'voice' ? 'Голосовых комнат нет' : 'Текстовых комнат нет';
      list.append(li);
    }
    for (const room of loose) list.append(roomItem(room));
  }
  for (const group of groups) {
    const groupRooms = sorted.filter((r) => r.groupId === group.id);
    if (!groupRooms.length) continue;
    renderRoomGroup(list, hub, group, groupRooms, Boolean(term));
  }
}

// ---------- Группы комнат ----------

const groupClosedKey = (id) => `roomGroup:closed:${id}`;

function renderRoomGroup(list, hub, group, rooms, searching) {
  const closed = !searching && Boolean(store.get(groupClosedKey(group.id), false));
  const head = document.createElement('li');
  head.className = `list-title with-action room-section room-group${closed ? ' closed' : ''}`;
  head.dataset.group = group.id;
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'room-group-title';
  title.innerHTML = '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>';
  title.append(Object.assign(document.createElement('span'), { className: 'ellipsis', textContent: group.name }));
  title.disabled = searching;
  title.onclick = () => {
    store.set(groupClosedKey(group.id), !closed);
    renderRooms();
  };
  head.append(title);
  if (canManageHub(hub)) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'icon-btn';
    add.title = 'Создать комнату в группе';
    add.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
    add.onclick = () => openRoomCreate('voice', hub.id, group.id);
    head.append(add);
    head.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      showMenu(e.clientX, e.clientY, [
        { label: 'Создать комнату', onclick: () => openRoomCreate('voice', hub.id, group.id) },
        { label: 'Переименовать', onclick: () => renameRoomGroup(hub, group) },
        'sep',
        { label: 'Удалить группу', danger: true, onclick: () => deleteRoomGroup(hub, group) },
      ]);
    };
  }
  list.append(head);
  // В свёрнутой группе остаётся то, что сейчас важно: открытая комната и идущий разговор
  for (const room of rooms) {
    if (closed && room.id !== state.selectedRoomId && !room.voice?.length) continue;
    const item = roomItem(room);
    item.dataset.inGroup = group.id;
    list.append(item);
  }
}

/** Комнату бросили на комнату: в существующую группу или в новую, с названием.
 *  Раскладку комнат делаем сами через PATCH: так работает и со старым сервером,
 *  который ещё не знает про roomIds при создании группы */
async function groupRoomByDrop(source, target) {
  if (!source || !target) return;
  if (target.groupId) return moveRoomToGroup(source, target.groupId);
  const hub = hubById(source.hubId);
  if (!hub) return;
  const name = await askText('Название группы', '', { hint: 'Enter — сохранить, Esc — отмена' });
  if (!name) return;
  let created = null;
  try {
    const res = await Api.post(`/hubs/${hub.id}/groups`, { name, roomIds: [target.id, source.id] });
    const groups = res?.groups || [];
    created = groups.find((g) => g.name === name) || groups[groups.length - 1] || null;
  } catch (err) {
    return toast(err.message);
  }
  // Сервер мог уже разложить комнаты (новый код) — тогда просто ждём обновления.
  // Если нет — перекладываем сами, иначе группа останется пустой
  const pending = [target.id, source.id].filter((id) => !roomById(id)?.groupId);
  for (const id of pending) {
    if (created?.id) await Api.patch(`/rooms/${id}`, { groupId: created.id }).catch(() => {});
    else await Api.patch(`/rooms/${id}`, { groupId: created?.id ?? null }).catch(() => {});
  }
  // На всякий случай перечитаем список: у старых серверов нет события о смене группы
  if (pending.length) setTimeout(() => refreshRooms().catch(() => {}), 300);
}

/** Убрать комнату из группы: бросок на заголовок раздела («Голосовые», «Текстовые») */
async function ungroupRoomByDrop(room) {
  if (!room?.groupId) return;
  await Api.patch(`/rooms/${room.id}`, { groupId: null }).catch((err) => toast(err.message));
}

async function renameRoomGroup(hub, group) {
  const name = (await askText('Название группы', group.name))?.trim();
  if (name && name !== group.name) await Api.patch(`/hubs/${hub.id}/groups/${group.id}`, { name }).catch((err) => toast(err.message));
}

async function deleteRoomGroup(hub, group) {
  if (!(await ask(`Комнаты из «${group.name}» останутся в канале.`, { title: 'Удалить группу?', ok: 'Удалить', danger: true }))) return;
  await Api.del(`/hubs/${hub.id}/groups/${group.id}`).catch((err) => toast(err.message));
}

function moveRoomToGroup(room, groupId) {
  Api.patch(`/rooms/${room.id}`, { groupId }).catch((err) => toast(err.message));
}

// ---------- Сколько идёт разговор ----------

// Формат живёт в room-utils.mjs; fallback — на случай старого кэша.
const formatVoiceTime = (ms) => {
  if (window.RoomUtils?.formatVoiceTime) return window.RoomUtils.formatVoiceTime(ms);
  const total = Math.max(0, Math.floor(ms / 1000));
  const two = (n) => String(n).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const clock = `${two(Math.floor(total / 60) % 60)}:${two(total % 60)}`;
  return hours ? `${hours}:${clock}` : clock;
};

function tickVoiceTimers() {
  const now = serverNow();
  for (const el of document.querySelectorAll('.voice-timer')) el.textContent = formatVoiceTime(now - Number(el.dataset.since));
}
setInterval(tickVoiceTimers, 1000);

function roomItem(room) {
  const li = document.createElement('li');
  li.className = 'room-item';
  li.dataset.roomId = room.id;
  // Перетаскивать порядок может тот, кто управляет каналом
  if (canManageHub(hubById(room.hubId))) li.draggable = true;
  const row = document.createElement('div');
  row.className = `contact room-row${room.id === state.selectedRoomId ? ' active' : ''}`;
  row.dataset.room = room.id;
  const tool = (kind, title, onclick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `room-tool ${kind}`;
    b.title = title;
    b.innerHTML = ROOM_TOOLS[kind];
    b.onclick = (e) => {
      e.stopPropagation();
      onclick();
    };
    return b;
  };
  const tools = document.createElement('span');
  tools.className = 'room-tools';
  if (room.kind === 'voice' && can(room, PERMS.connect) && state.room?.roomId !== room.id)
    if (room.kind === 'voice') tools.append(tool('chat', 'Открыть чат без голоса', () => openRoomChat(room.id)));
  tools.append(tool('settings', 'Настройки комнаты', () => openRoomManage(room.id)));
  if (can(room, PERMS.invite)) tools.append(tool('invite', 'Пригласить друзей', () => openRoomInvite(room.id)));
  row.append(tools);
  row.insertAdjacentHTML('beforeend', `<span class="room-icon">${roomIcon(room)}</span>`);
  // Приватная комната: видна только приглашённым — помечаем замком
  if (room.private) row.insertAdjacentHTML('beforeend', '<span class="room-lock" title="Приватная комната">🔒</span>');
  const name = document.createElement('div');
  name.className = 'name ellipsis';
  name.textContent = room.name;
  row.append(name);
  const unread = state.roomUnread.get(room.id);
  if (unread) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = unread > 99 ? '99+' : unread;
    row.append(badge);
  }
  if (room.voiceSince && room.voice?.length) {
    const timer = document.createElement('span');
    timer.className = 'voice-timer';
    timer.dataset.since = room.voiceSince;
    timer.textContent = formatVoiceTime(serverNow() - room.voiceSince);
    row.append(timer);
  }
  // Голосовая комната: щелчок открывает переписку, в голос — кнопкой с микрофоном
  row.onclick = () => (room.kind === 'voice' ? openRoom(room.id) : openRoomChat(room.id));
  row.title = `Подключиться к каналу «${room.name}»`;
  li.append(row);

  // Кто сейчас в голосовом канале
  if (room.voice?.length) {
    const users = document.createElement('ul');
    users.className = 'voice-users';
    for (const p of room.voice) {
      const member = room.members.find((m) => m.id === p.userId);
      const user = member || userById(p.userId);
      if (!user) continue;
      const shownName = member?.nickname || user.displayName;
      const item = document.createElement('li');
      item.dataset.voiceUser = p.userId;
      item.dataset.profile = p.userId;
      item.title = shownName;
      if (speaking.get(p.userId === state.me.id ? 'me' : p.userId)) item.classList.add('speaking');
      item.append(makeAvatar(user, undefined, 'tiny'));
      const n = document.createElement('span');
      n.className = 'ellipsis';
      n.textContent = shownName;
      const role = roleOf(room, p.userId);
      // Цвет роли важнее, без роли — свой цвет ника
      if (role || user.nameColor) n.style.color = role?.color || user.nameColor;
      item.append(n);
      if (p.screen) item.insertAdjacentHTML('beforeend', '<b class="live">В ЭФИРЕ</b>');
      if (p.screen && p.userId !== state.me.id) {
        item.dataset.liveRoom = room.id;
        item.removeAttribute('title'); // имя не должно ложиться на карточку трансляции
      }
      if (p.video) item.insertAdjacentHTML('beforeend', ICONS.cam);
      item.insertAdjacentHTML('beforeend', voiceStateIcons(p));
      users.append(item);
    }
    li.append(users);
  }
  return li;
}

/** Свежие данные комнаты: список, страница, голос и открытые окна */
function rememberRoom(room) {
  roomRefresh?.changed.add(room.id);
  roomRefresh?.voices.delete(room.id);
  state.rooms.set(room.id, room);
}

function applyRoomUpdate(room) {
  rememberRoom(room);
  renderRooms();
  if (state.selectedRoomId === room.id) {
    renderRoomView();
    // Карточки событий живут в сообщениях — после смены готовности их нужно перерисовать
    renderRoomMessages();
    refreshEventCards();
  }
  if (state.room?.roomId === room.id) applyRoomPerms();
  if (manageRoomId === room.id) renderRoomManage();
  if (inviteRoomId === room.id && !$('room-invite').classList.contains('hidden')) renderRoomInvite();
  renderMembers();
  scheduleKickExpiry();
}

function forgetRoomKeys(id) {
  e2ee.convs.delete(roomConvOf(id));
  e2ee.openedEnvelopes.delete(roomConvOf(id));
}

function clearRoomData(id) {
  forgetRoomKeys(id);
  discardRoomHistory(id);
  if (state.room?.roomId === id) leaveRoomVoice();
  if (manageRoomId === id) closeRoomManage();
  if (inviteRoomId === id) $('room-invite').classList.add('hidden');
}

/** Комнаты больше нет (вышли, убрали, удалили) */
function forgetRoom(id) {
  roomRefresh?.changed.add(id);
  state.rooms.delete(id);
  clearRoomData(id);
  if (state.selectedRoomId === id) leaveSelectedRoom();
  renderRooms();
  renderMembers();
}

// Когда кик закончится, права вернутся сами: перерисовываем всё к ближайшему окончанию
let kickTimer = null;
function scheduleKickExpiry() {
  clearTimeout(kickTimer);
  const now = Date.now();
  const next = Math.min(
    ...[...state.rooms.values()].flatMap((r) => r.members.map((m) => m.timeoutUntil).filter((t) => t > now))
  );
  if (!Number.isFinite(next)) return;
  kickTimer = setTimeout(() => {
    for (const room of state.rooms.values()) applyRoomUpdate(room);
  }, Math.min(next - now + 50, 2 ** 31 - 1));
}

// ---------- Страница комнаты ----------

// Открыть переписку комнаты, не входя в голосовой канал
function openRoomChat(id) {
  if (roomById(id)) selectRoom(id);
}

// Явное подключение к голосу: контекстное меню и кнопки «Подключиться»
function openRoom(id) {
  const room = roomById(id);
  if (room?.kind === 'voice' && state.room?.roomId !== id && can(room, PERMS.connect)) joinRoomVoice(id);
  else selectRoom(id);
}

function selectRoom(id) {
  window.SovonChat?.toggle(false);
  const room = roomById(id);
  if (state.selectedRoomId !== room?.id) {
    hideReactionWho();
    window.closeThread?.();
  }
  if (room) {
    state.view = room.hubId;
    lastRoomOf.set(room.hubId, room.id);
  }
  state.selectedRoomId = room ? id : null;
  state.selectedId = null;
  if (room) {
    openUnread(`room:${id}`);
    readNotifsOf({ room: id });
  } else state.newLine = null;
  dmComposer.openDraft(null);
  roomComposer.openDraft(room ? `room:${id}` : null);
  $('room-messages').pendingSeek = null;
  returnToLatest(state.roomHistory.get(id));
  $('room-messages').stick = true; // открыли комнату — на последнем сообщении
  renderContacts();
  renderRooms();

  $('chat').classList.add('hidden');
  $('room-view').classList.toggle('hidden', !room);
  $('empty-state').classList.toggle('hidden', Boolean(room) || state.view !== 'home');
  renderHubChrome();
  window.sozvonGlassTabs?.refresh('rail');
  renderVoice();
  renderTyping();
  if (!room) return;

  renderRoomView();
  renderRoomMessages();
  roomComposer.focus();
  if (!state.roomHistory.has(room.id)) return loadHistory(roomHistory(room.id));
}

function renderRoomView() {
  window.ChannelOwl?.refresh();
  const room = roomById(state.selectedRoomId);
  if (!room) return;
  $('room-icon').innerHTML = roomIcon(room);
  // Свой фон комнаты — под перепиской и разговором
  $('room-view').classList.toggle('has-bg', Boolean(room.backgroundUrl));
  $('room-view').style.setProperty('--room-bg', room.backgroundUrl ? `url("${Api.base}${room.backgroundUrl}")` : 'none');
  $('room-title').textContent = room.name;
  const count = room.members.length;
  $('room-sub').textContent = `${room.kind === 'voice' ? 'Голосовая комната' : room.kind === 'forum' ? 'Форум' : 'Текстовая комната'} · ${count} ${plural(count, 'участник', 'участника', 'участников')}`;
  renderRoomEventsBadge();

  const isVoice = room.kind === 'voice';
  const here = state.room?.roomId === room.id;

  // Писать в чат можно не всем
  const canWrite = can(room, PERMS.write);
  const kickedUntil = timeoutOf(room);
  roomComposer.setDisabled(
    !canWrite,
    canWrite ? (room.kind === 'forum' ? 'Начать новую тему…' : 'Написать в комнату')
    : kickedUntil ? `Вас кикнули до ${timeText(kickedUntil)} — пока можно только читать`
    : 'Вам нельзя писать в этой комнате'
  );

  // Кто сидит в голосе, пока ты сам не подключился
  const lobby = $('room-lobby');
  lobby.classList.add('hidden');
  if (isVoice && !here) {
    lobby.replaceChildren();
    const people = (room.voice || []).map((p) => room.members.find((m) => m.id === p.userId)).filter(Boolean);
    const text = document.createElement('div');
    text.className = 'muted';
    const status = people.length
      ? `В голосе: ${people.length}`
      : 'В голосе никого';
    const allowed = can(room, PERMS.connect);
    const note = allowed
      ? '— вы пока в чате'
      : kickedUntil ? `— вернуться можно после ${timeText(kickedUntil)}`
      : '— вход в голос закрыт';
    text.textContent = `${status} ${note}`;
    const avatars = document.createElement('div');
    avatars.className = 'lobby-people';
    for (const u of people) {
      const p = document.createElement('div');
      p.className = 'lobby-person';
      p.dataset.voiceUser = u.id;
      p.dataset.profile = u.id;
      const n = document.createElement('span');
      n.className = 'ellipsis';
      n.textContent = u.nickname || u.displayName;
      p.append(makeAvatar(u), n);
      avatars.append(p);
    }
    lobby.append(text, avatars);
    if (allowed) {
      const join = document.createElement('button');
      join.type = 'button';
      join.id = 'room-voice-join';
      join.className = 'btn primary room-voice-join';
      join.textContent = 'Войти в голос';
      join.onclick = () => joinRoomVoice(room.id);
      lobby.append(join);
    }
  }
}

function renderRoomMessages() {
  const id = state.selectedRoomId;
  const room = roomById(id);
  const forum = room?.kind === 'forum';
  $('room-messages').classList.toggle('forum-feed', forum);
  state.roomActions = {
    forum,
    chat: { kind: 'room', roomId: id },
    canDelete: (m) => m.fromId === state.me.id || (can(room, PERMS.manage) && outranks(room, m.fromId)),
    remove: (m) => Api.del(`/rooms/${id}/messages/${m.id}`),
  };
  renderMessageList(
    $('room-messages'),
    state.roomHistory.get(id) || [],
    state.roomHistory.has(id),
    forum ? 'Начните первую тему. Ответы появятся в её обсуждении.' : 'Сообщений пока нет. Напишите первым!',
    { ...state.roomActions, history: id ? roomHistory(id) : null }
  );
  refreshPinned(state.roomActions.chat);
}

function addRoomMessage(m) {
  stopTyping(`room:${m.roomId}`, m.fromId);
  // Комната снова активна: обновляем время и перерисовываем список
  const room = roomById(m.roomId);
  if (room) {
    room.lastActivity = Math.max(Number(room.lastActivity || 0), Number(m.createdAt || 0));
    renderRooms();
  }
  let list = state.roomHistory.get(m.roomId);
  // Не теряем сообщение, если первое открытие комнаты ещё ждёт начальную страницу истории.
  if (!list && state.selectedRoomId === m.roomId) {
    list = [];
    state.roomHistory.set(m.roomId, list);
  }
  m = addLiveMessage(roomHistory(m.roomId), m, $('room-messages'));
  const history = state.roomHistory;
  decryptMessages([m], roomConvOf(m.roomId)).then(() => {
    if (state.me && history === state.roomHistory) showNewRoomMessage(m);
  });
}

function showNewRoomMessage(m) {
  const viewing = m.roomId === state.selectedRoomId;
  if (viewing) renderRoomMessages();
  if (m.fromId === state.me.id) return;
  if (m.id <= (readThrough.get(`room:${m.roomId}`) || 0)) return;
  const inHistory = viewing && readingAboveLatest();
  if (viewing && document.hasFocus() && !inHistory) markRead(`room:${m.roomId}`, m.id);
  else {
    if (!viewing || inHistory) state.roomUnread.set(m.roomId, (state.roomUnread.get(m.roomId) || 0) + 1);
    noteUnread(`room:${m.roomId}`, m.id);
    renderRooms();
    renderRail();
    const room = roomById(m.roomId);
    const who = userById(m.fromId)?.displayName || '?';
    // Упомянули — так и говорим в заголовке
    const title = mentionsMe(m) ? `${who} упоминает вас в «${room?.name || 'комнате'}»` : room?.name || 'Комната';
    // Сообщение-событие отмечаем отдельно: у него своя иконка и подсветка
    const eventTitle = m.plain?.eventId
      ? roomById(m.roomId)?.events?.find((e) => e.id === m.plain.eventId)?.title || 'новое событие'
      : null;
    if (eventTitle) {
      notify(`Событие: ${eventTitle}`, `${who} в «${room?.name || 'комнате'}»`, {
        kind: 'event',
        open: { room: m.roomId },
        hub: room?.hubId,
      });
    } else {
      const filtered = window.RoomAssistant?.flags(m.roomId,state.roomHistory.get(m.roomId) || [])?.has(m.id);
      notify(title, filtered ? 'Совон скрыл сообщение' : `${who}: ${messageSummary(m)}`, { kind: 'room', open: { room: m.roomId, message: m.id }, hub: room?.hubId });
    }
  }
}

// ---------- События с сервера ----------

function handleRoomEvent(msg) {
  switch (msg.type) {
    // Меня позвали на событие канала — отметить в колокольчике
    case 'event:invite': {
      const when = `${formatDay(msg.startsAt)} · ${formatTime(msg.startsAt)}`;
      const who = msg.from?.displayName || 'Кто-то';
      notify(msg.title, `${who} зовёт: ${when} · #${msg.roomName}`, {
        kind: 'event',
        open: { room: msg.roomId },
        hub: msg.hubId,
      });
      break;
    }
    // Событие изменили: время, название или повтор — говорим всем участникам
    case 'event:changed': {
      const who = msg.from?.displayName || 'Кто-то';
      const changes = [];
      if (msg.startsAt !== msg.beforeStartsAt) {
        changes.push(
          `время: ${formatDay(msg.beforeStartsAt)} ${formatTime(msg.beforeStartsAt)} → ${formatDay(msg.startsAt)} ${formatTime(msg.startsAt)}`
        );
      }
      if (msg.title !== msg.beforeTitle) changes.push(`название: «${msg.beforeTitle}» → «${msg.title}»`);
      notify(`Событие изменено: ${msg.title}`, `${who}: ${changes.join('; ') || 'обновил событие'} · #${msg.roomName}`, {
        kind: 'event',
        open: { room: msg.roomId },
        hub: msg.hubId,
      });
      break;
    }
    // Напоминание о событии: за N минут до начала
    case 'event:remind': {
      const minutes = Number(msg.minutes) || 0;
      const lead = minutes >= 60 ? `${Math.round(minutes / 60)} ч` : `${minutes} мин`;
      notify(`Скоро событие: ${msg.title}`, `Через ${lead} · ${formatTime(msg.startsAt)} · #${msg.roomName}`, {
        kind: 'event',
        open: { room: msg.roomId },
        hub: msg.hubId,
      });
      break;
    }
    case 'room:updated': {
      const room = msg.room;
      const old = roomById(room.id);
      // Комнаты канала появляются у всех его участников сами — об этом не шумим
      if (!old && room.ownerId !== state.me.id && !room.hubId) {
        toast(`Вас добавили в комнату «${room.name}»`);
        notify('Новая комната', `Вас добавили в «${room.name}»`, { kind: 'room-invite', open: { room: room.id } });
      }
      // Меня кикнули на время — скажем, до какого момента
      const until = timeoutOf(room);
      if (until && (!old || timeoutOf(old) !== until)) {
        const text = `Вас кикнули в «${room.name}» до ${timeText(until)} — пока можно только читать чат`;
        toast(text);
        notify('Комната', text, { kind: 'room-removed', open: { room: room.id } });
      } else if (old && timeoutOf(old) && !until) toast(`Кик в «${room.name}» снят — права вернулись`);
      const membershipChanged = roomMembershipChanged(old, room);
      applyRoomUpdate(room);
      // Текст/права/настройки комнаты не меняют ключ переписки. Перечитываем его
      // только при реальном изменении состава, чтобы параллельные обновления не
      // запускали повторные открытия ключей и гонки смены ключа голоса.
      if (membershipChanged) refreshConv(roomConvOf(room.id));
      return;
    }
    case 'room:removed': {
      const room = roomById(msg.roomId);
      forgetRoom(msg.roomId);
      // hub — ушли из канала целиком: об этом скажет hub:removed
      if (!room || msg.reason === 'left' || msg.reason === 'hub') return;
      if (msg.reason === 'moderated') {
        toast(`Комната «${room.name}» заблокирована модерацией`);
      } else if (msg.reason === 'banned' || msg.reason === 'kicked') {
        const text = msg.reason === 'banned' ? `Вас забанили в комнате «${room.name}»` : `Вас убрали из комнаты «${room.name}»`;
        toast(text);
        notify('Комната', text, { kind: 'room-removed' });
      }
      else if (room.ownerId !== state.me.id) toast(`Комната «${room.name}» вам больше недоступна`);
      return;
    }
    case 'room:message':
      return addRoomMessage(msg.message);
    case 'room:thread:new': {
      bumpThreadReplies(msg.rootId, msg.roomId, {
        replies: msg.replies,
        participants: msg.participants,
        message: msg.message ? { ...msg.message, roomId: msg.roomId } : null,
      });
      // Событие о треде приходит только его участникам и упомянутым.
      // Участник треда получает уведомление об ответе, упомянутый — отдельный текст.
      const fromMe = msg.message?.fromId === state.me.id;
      const mentioned = Array.isArray(msg.mentions) && msg.mentions.includes(state.me.id);
      const inThread = Array.isArray(msg.participants) && msg.participants.includes(state.me.id);
      if (!fromMe && (mentioned || inThread)) {
        const room = roomById(msg.roomId);
        const who = userById(msg.message.fromId)?.displayName || '?';
        notify(
          mentioned ? `${who} упоминает вас в обсуждении` : `${who} ответил в обсуждении`,
          room?.name || 'Комната',
          { kind: 'room', open: { room: msg.roomId, thread: msg.rootId, message: msg.message.id }, hub: room?.hubId }
        );
      }
      return;
    }
    case 'room:message:deleted':
      if (dropMessage(state.roomHistory, msg.roomId, msg.id) && msg.roomId === state.selectedRoomId) renderRoomMessages();
      // Удалили сообщение в открытом обсуждении — убираем строку точечно, без перезагрузки
      if (typeof window.threadMessageRemoved === 'function') window.threadMessageRemoved(msg.id);
      return;
    case 'room:message:edited': {
      const found = replaceEditedMessage(state.roomHistory.get(msg.message.roomId), msg.message);
      if (found) {
        decryptMessages([found], roomConvOf(msg.message.roomId)).then(() => {
          if (msg.message.roomId === state.selectedRoomId) renderRoomMessages();
        });
      }
      // Ответы треда не входят в основной roomHistory, а открытая панель
      // держит собственный кеш. Передаём событие независимо от наличия строки
      // в ленте комнаты, чтобы миграция ключа обновила и открытое обсуждение.
      window.threadMessageEdited?.(msg.message);
      return;
    }
    case 'room:message:reactions': {
      const found = historyMessage(state.roomHistory.get(msg.roomId), msg.id);
      if (found) found.reactions = msg.reactions;
      window.threadReactionChanged?.(msg.roomId,msg.id,msg.reactions);
      if (msg.roomId === state.selectedRoomId) renderRoomMessages();
      return;
    }
    case 'room:message:pinned': {
      const found = historyMessage(state.roomHistory.get(msg.roomId), msg.id);
      if (found) found.pinned = msg.pinned;
      if (msg.roomId === state.selectedRoomId) {
        renderRoomMessages();
      }
      return;
    }
    case 'room:queue':
    case 'room:pick':
    case 'room:transport':
    case 'room:online':
    case 'room:online:denied':
      if (state.room?.roomId === msg.roomId) window.OwlOnline?.receive(state.room,msg);
      return;
    case 'room:music':
      if (state.room?.joined && state.room.roomId === msg.roomId && Array.isArray(msg.hosts)) {
        state.room.owlPaused = new Set(Array.isArray(msg.paused) ? msg.paused : []);
        state.room.owlHosts = msg.hosts.filter(id => Number.isSafeInteger(id) && id !== state.me.id);
        window.ChannelOwl?.refresh();
      }
      return;
    case 'room:voice':
      onRoomVoice(msg);
      return syncStreamPeek();
    case 'room:preview':
      return onRoomPreview(msg);
    case 'room:joined':
      return onRoomJoined(msg);
    case 'room:resumed': {
      // Сервер подтвердил: мы снова в том же голосовом канале
      const v = state.room;
      if (v?.roomId !== msg.roomId) return;
      v.reconnecting = false;
      v.sentState = '';
      sendRoomState();
      renderVoice();
      return;
    }
    case 'room:resume:failed': {
      // Место уже не держат — заходим заново, как в первый раз
      const v = state.room;
      if (v?.roomId !== msg.roomId) return;
      v.reconnecting = false;
      v.joined = false;
      sendRoomJoin(v.roomId);
      return;
    }
    case 'room:signal':
      if (state.room?.roomId === msg.roomId && state.room.joined) state.room.session.handleSignal(msg.from, msg.data);
      return;
    case 'room:left':
      // Выгнали или забанили — об этом скажет room:removed
      if (state.room?.roomId === msg.roomId) {
        const until = msg.reason === 'no-access' && timeoutOf(roomById(msg.roomId));
        finishRoomVoice(until ? `Вас кикнули до ${timeText(until)} — голос вернётся вместе с правами` : VOICE_LEFT[msg.reason]);
      }
      return;
    case 'room:error':
      if (state.room?.roomId === msg.roomId) finishRoomVoice(ROOM_ERRORS[msg.reason] || 'Не удалось подключиться');
      return;
  }
}

function onRoomVoice({ roomId, participants, since = null, now = null }) {
  roomRefresh?.voices.set(roomId, { voice: participants, voiceSince: since });
  noteServerNow(now);
  const room = roomById(roomId);
  if (room) {
    room.voice = participants;
    room.voiceSince = since;
  }
  const v = state.room;
  if (v?.roomId === roomId && v.joined) {
    const ids = new Set(participants.map((p) => p.userId));
    for (const id of [...v.session.peers.keys()]) if (!ids.has(id)) v.session.removePeer(id);
    v.session.applyVoiceState(participants);
    // Звуки входа и выхода других участников
    if (v.lastIds) {
      const joined = [...ids].some((id) => !v.lastIds.has(id));
      const left = [...v.lastIds].some((id) => !ids.has(id));
      if (joined) tone.blip('join');
      else if (left) tone.blip('leave');
    }
    v.lastIds = ids;
  }
  renderRooms();
  if (state.selectedRoomId === roomId) renderRoomView();
}

// ---------- Голосовой канал ----------

async function joinRoomVoice(roomId) {
  const room = roomById(roomId);
  if (!room || room.kind !== 'voice' || state.room?.roomId === roomId) return;
  if (state.call) {
    if (!(await ask('Звонок завершится, и вы подключитесь к комнате.', { title: 'Сейчас идёт звонок', ok: 'Завершить и подключиться' }))) return;
    hangup();
  }
  if (state.room) leaveRoomVoice();

  const v = { roomId, joined: false, connectedAt: null, lastIds: null, sentState: '' };
  v.session = newSession((to, data) => socket?.send({ type: 'room:signal', roomId, to, data }));
  state.room = v;
  if (state.selectedRoomId !== roomId) selectRoom(roomId);
  renderVoice();
  renderRoomView();
  try {
    await v.session.start(audioFlags());
  } catch (err) {
    if (state.room === v) finishRoomVoice(mediaErrorText(err));
    return;
  }
  if (state.room !== v) return;
  if (!sendRoomJoin(roomId)) finishRoomVoice('Нет связи с сервером');
}

// sfu — умеем голос через медиасервер (большие комнаты)
const sendRoomJoin = (roomId) => socket?.send({ type: 'room:join', roomId, sfu: true, roomVideo: true, ...audioFlags() });

// Каждый с каждым соединения рвутся вместе с сервером; медиасервер живёт своей связью — его собеседников не трогаем
function dropP2pPeers(v) {
  if (v.session instanceof SfuSession) return;
  for (const id of [...v.session.peers.keys()]) v.session.removePeer(id);
}

// Сервер прислал, кто уже в канале: новичок сам соединяется с каждым.
// Большая комната — подключаемся к медиасерверу, забрав уже открытый микрофон
async function onRoomJoined({ roomId, peers, media, livekit, roomVideo }) {
  const v = state.room;
  if (!v || v.roomId !== roomId) return;
  if (v.connectingSfu) return;
  v.roomVideo = roomVideo === true;
  if (media === 'sfu' && !(v.session instanceof SfuSession)) {
    v.connectingSfu = true;
    try {
      await startSfu(v, livekit);
    } catch (err) {
      if (state.room !== v) return;
      leaveRoomVoice();
      return toast(err.message, 6000);
    } finally {
      v.connectingSfu = false;
    }
    if (state.room !== v) return;
  }
  dropP2pPeers(v);
  v.joined = true;
  v.reconnecting = false;
  v.connectedAt ??= Date.now();
  window.OwlOnline?.resume(v);
  v.lastIds = null;
  v.sentState = '';
  for (const id of peers) v.session.addPeer(id, true);
  const participants = roomById(roomId)?.voice;
  if (Array.isArray(participants)) v.session.applyVoiceState(participants);
  applyAudioState();
  sendRoomState();
  tone.blip('join');
  renderVoice();
  renderRooms();
}

/** Голос через медиасервер, зашифрованный ключом комнаты (его же ключом шифруется переписка комнаты) */
async function startSfu(v, grant) {
  if (!e2eeReady()) throw new Error('Для голоса в большой комнате нужен ключ шифрования — перенесите его на это устройство (Настройки → Аккаунт)');
  const session = new SfuSession(sessionOptions(), v.session);
  session.onDisconnected = () => state.room === v && finishRoomVoice('Связь с медиасервером прервалась');
  session.onKeyMismatch = () => { if (v.reconnecting) recoverVoiceKey(v, session); };
  session.onPublishError = slot => {
    if (state.room !== v || v.session !== session) return;
    if (slot === 'roomVideo' || (slot === 'roomMusic' && session.local.tracks.roomVideo)) {
      window.OwlOnline?.stopVideo?.(v);
      toast('Не удалось передать видео в комнату. Запустите просмотр ещё раз.', 6000);
    } else if (slot === 'roomMusic') {
      window.OwlOnline?.endShared();
      toast('Не удалось передать музыку в комнату. Запустите подборку ещё раз.', 6000);
    } else if (slot === 'screenAudio') toast('Звук трансляции недоступен. Чтобы повторить, запустите показ заново.', 6000);
    else if (slot === 'screen') toast('Не удалось передать экран. Запустите показ ещё раз.', 6000);
    else toast('Не удалось передать видео. Включите камеру ещё раз.', 6000);
  };
  v.session = session;
  await session.connect(grant, () => sendKey(roomConvOf(v.roomId)));
}

function leaveRoomVoice() {
  const v = state.room;
  if (!v) return;
  socket?.send({ type: 'room:leave', roomId: v.roomId });
  finishRoomVoice();
}

function finishRoomVoice(message) {
  const v = state.room;
  if (!v) return;
  window.OwlOnline?.reset();
  window.ChannelOwl?.dismiss();
  state.room = null;
  v.session.close();
  tone.blip('leave');
  applyAudioState();
  renderVoice();
  renderRooms();
  if (state.selectedRoomId === v.roomId) renderRoomView();
  if (message) toast(message);
}

// Права в комнате поменялись: заново решаем, кого слышно и видно, и что можно самому
function applyRoomPerms() {
  const v = state.room;
  const session = v?.session;
  if (!session) return;
  const mine = voiceAllowed(state.me.id);
  if ((!mine.speak || !mine.video) && session.local.tracks.roomVideo) {
    window.OwlOnline?.stopVideo?.(v);
    toast('Прав для совместного просмотра больше нет.');
  }
  if (!mine.video) {
    const { tracks, cameraRequest, screenRequest } = session.local;
    const wasSharing = tracks.cam || tracks.screen || cameraRequest || screenRequest || screenPickerSession === session;
    if (screenPickerSession === session) closeScreenPicker();
    session.local.stopCamera();
    session.stopScreen();
    if (wasSharing) toast('В этой комнате вам больше нельзя включать камеру и показывать экран');
  }
  applyAudioState();
  session.applyAllowed();
}

// Микрофон, звук, камера и экран — чтобы другие видели значки в списке
function sendRoomState() {
  const v = state.room;
  if (!v?.joined) return;
  const st = {...v.session.mediaState(), music: !!v.session.local?.music, musicPaused: v.session.local?.music?.audio.paused === true};
  const key = JSON.stringify(st);
  if (key === v.sentState) return;
  v.sentState = key;
  socket?.send({ type: 'room:state', roomId: v.roomId, ...st });
}

// Связь с сервером пропала: сервер держит наше место в комнате, голос идёт напрямую.
// Вернулась — просим вернуть нас в тот же канал, а не заходим заново
function onVoiceSocketStatus(ok) {
  const v = state.room;
  if (!v) return;
  if (!ok) {
    if (v.joined && !v.reconnecting) {
      v.reconnecting = true;
      window.OwlOnline?.reset();
      toast('Связь с сервером прервалась, переподключаемся…');
      renderVoice();
    }
    return;
  }
  if (!v.joined) return sendRoomJoin(v.roomId);
  if (v.reconnecting) socket?.send({ type: 'room:resume', roomId: v.roomId });
}

// ---------- Создание комнаты ----------

let createHubId = null;
let createGroupId = null;

function openRoomCreate(kind = 'voice', hubId = state.view, groupId = null) {
  const hub = hubById(hubId);
  if (!hub) return;
  createHubId = hub.id;
  createGroupId = groupId;
  $('room-name').value = '';
  $('room-create-error').textContent = '';
  $('room-private').checked = false;
  $('rc-search').value = '';
  $('rc-options').replaceChildren();
  $('rc-symbols').classList.add('hidden');
  $('rc-emoji').setAttribute('aria-expanded', 'false');
  document.querySelector(`input[name="room-kind"][value="${kind}"]`).checked = true;
  updateRoomKind();
  updateRoomAccess();
  $('room-create-form').scrollTop = 0;
  $('room-create').classList.remove('hidden');
  $('room-name').focus();
}

function updateRoomKind() {
  const radio = document.querySelector('input[name="room-kind"]:checked');
  $('rc-symbol').replaceChildren(radio.nextElementSibling.cloneNode(true));
  $('room-name').placeholder = { voice: 'Например, Киноклуб', text: 'Например, Общий чат', forum: 'Например, Идеи и предложения' }[radio.value];
}

function updateRoomAccess() {
  const hub = hubById(createHubId);
  const privateRoom = $('room-private').checked;
  $('rc-access').classList.toggle('hidden', !privateRoom);
  $('room-create-hint').textContent = privateRoom
    ? 'Комнату увидите вы, выбранные участники и обладатели выбранных ролей.'
    : 'Комнату увидят все участники канала «' + hub.name + '».';
  if (!privateRoom || $('rc-options').children.length) return;
  const list = $('rc-options');
  function addGroup(title, name, entries) {
    if (!entries.length) return;
    const group = el('div', {}, el('b', { textContent: title }));
    for (const [id, label] of entries) {
      group.append(el('label', {}, el('input', { type: 'checkbox', name, value: id }), el('span', { textContent: label })));
    }
    list.append(group);
  }
  addGroup('Роли', 'roleIds', (hub.roles || []).map(role => [role.id, role.name]));
  addGroup('Участники', 'memberIds', hub.members.filter(m => m.id !== state.me.id)
    .map(m => [m.id, [m.displayName, m.username && '@' + m.username].filter(Boolean).join(' · ')]));
  list.append(el('small', { textContent: list.children.length ? 'Ничего не найдено' : 'Пока нет других участников и ролей.' }));
  $('rc-search').oninput();
}

$('rc-search').oninput = () => {
  const term = $('rc-search').value.trim().toLowerCase();
  const list = $('rc-options');
  for (const label of list.querySelectorAll('label')) label.hidden = !label.textContent.toLowerCase().includes(term);
  for (const group of list.querySelectorAll('div')) group.hidden = !group.querySelector('label:not([hidden])');
  list.lastElementChild.hidden = !!list.querySelector('div:not([hidden])');
};
$('room-private').onchange = updateRoomAccess;
for (const radio of document.querySelectorAll('[name="room-kind"]')) radio.onchange = updateRoomKind;
$('rc-emoji').onclick = () => {
  const symbols = $('rc-symbols');
  if (!symbols.children.length) {
    for (const textContent of ['💬','🎙️','🎧','🎵','🎮','🎬','💡','✨','🔥','🌙','🌲','🦉']) {
      symbols.append(el('button', { type: 'button', textContent, onclick() {
        const input = $('room-name');
        if (input.value.length + textContent.length - (input.selectionEnd - input.selectionStart) <= input.maxLength) {
          input.setRangeText(textContent, input.selectionStart, input.selectionEnd, 'end');
        }
        $('rc-emoji').click();
        input.focus();
      } }));
    }
  }
  $('rc-emoji').setAttribute('aria-expanded', String(!symbols.classList.toggle('hidden')));
};

$('room-create-cancel').onclick = () => $('room-create').classList.add('hidden');
$('room-create-x').onclick = () => $('room-create').classList.add('hidden');
$('room-create-form').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('room-name').value.trim();
  if (!name) return ($('room-create-error').textContent = 'Придумайте название');
  const kind = document.querySelector('input[name="room-kind"]:checked').value;
  const button = $('room-create-submit');
  button.disabled = true;
  try {
    const isPrivate = $('room-private').checked;
    const selected = field => Array.from($('rc-options').querySelectorAll('input[name="' + field + '"]:checked'), input => Number(input.value));
    const access = isPrivate ? { roleIds: selected('roleIds'), memberIds: selected('memberIds') } : {};
    const room = await Api.post('/rooms', { hubId: createHubId, groupId: createGroupId, name, kind, private: isPrivate, ...access });
    rememberRoom(room);
    $('room-create').classList.add('hidden');
    selectRoom(room.id);
  } catch (err) {
    $('room-create-error').textContent = err.message;
  } finally {
    button.disabled = false;
  }
};
