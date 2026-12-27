// «Назад» и «Вперёд», как в браузере: кнопки в полосе окна, боковые кнопки мыши, Alt+← и Alt+→.
// Вложенные вызовы (openHub → selectRoom) записываем как один шаг.

const navBack = [];
const navForward = [];
let navDepth = 0;
let navReplaying = false;
let settingsPlace = null;
let navigationRevision = 0;

function cancelPendingNavigation() {
  navigationRevision++;
}

// Only the latest navigation in the same login may resume after a slow list.
async function resolveChatTarget({ contact, room }) {
  if (!state.me) return false;
  const revision = ++navigationRevision;
  const session = state.history;
  if (contact) await refreshContacts();
  else if (room) await refreshRooms();
  if (revision !== navigationRevision || session !== state.history) return false;
  return contact ? state.contacts.has(contact) : state.rooms.has(room);
}

function currentPlace() {
  if (settingsPlace) return settingsPlace;
  if (state.sovonOpen) return { sovon: true };
  if (state.selectedRoomId) return { room: state.selectedRoomId };
  if (state.selectedId) return { contact: state.selectedId };
  if (state.view && state.view !== 'home') return { hub: state.view };
  return { home: true };
}

const samePlace = (a, b) =>
  a.sovon === b.sovon && a.room === b.room && a.contact === b.contact && a.hub === b.hub && a.home === b.home &&
  a.settings === b.settings && a.section === b.section;

function recordNavigation(from) {
  if (navDepth || navReplaying || samePlace(from, currentPlace())) return;
  navBack.push(from);
  navForward.length = 0;
  renderNav();
}

// Храним только имена разделов. Поля формы остаются на месте при переходе между вкладками.
function syncSettingsNav() {
  if (!settingsOpen()) return;
  const from = currentPlace();
  const settings = $('set-nav').querySelector('[data-tab].active').dataset.tab;
  let section;
  if (settings === 'privacy') section = window.privacyPage;
  if (settings === 'admin') section = $('admin-tabs').querySelector('.active[data-admin-tab]')?.dataset.adminTab;
  settingsPlace = { settings, section };
  if (!from.settings) cancelPendingNavigation();
  recordNavigation(from);
}

function endSettingsNav() {
  if (!settingsPlace) return;
  settingsPlace = null;
  if (navReplaying) return;
  // Закрытие крестиком, Esc или сохранением выходит сразу из всех подразделов.
  while (navBack.at(-1)?.settings) navBack.pop();
  if (navBack.length && samePlace(navBack.at(-1), currentPlace())) navBack.pop();
  navForward.length = 0;
  renderNav();
}

function resetNavigation() {
  cancelPendingNavigation();
  settingsPlace = null;
  navBack.length = navForward.length = 0;
  renderNav();
}

/** Место ещё существует (чат не удалён, из комнаты не выгнали) */
function placeExists(p) {
  if (p.settings === 'admin') {
    return !$('settings-admin-tab').classList.contains('hidden') &&
      Boolean($('admin-tabs').querySelector(`[data-admin-tab="${p.section}"]:not(.hidden)`));
  }
  if (p.contact) return state.contacts.has(p.contact);
  if (p.room) return Boolean(roomById(p.room));
  if (p.hub) return Boolean(hubById(p.hub));
  return true;
}

function goPlace(p) {
  navReplaying = true;
  try {
    if (p.settings) {
      const options = { section: p.section };
      if (settingsOpen()) showSettingsTab(p.settings, options);
      else openSettings(p.settings, options);
      $('set-nav').querySelector('[data-tab].active')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (settingsOpen()) {
      closeSettings();
      if (samePlace(p, currentPlace())) return;
    }
    if (p.contact) selectContact(p.contact);
    else if (p.room) selectRoom(p.room);
    else if (p.hub) openHub(p.hub);
    else if (p.sovon) selectContact(null, { sovon: true });
    else selectContact(null);
  } finally {
    navReplaying = false;
    renderNav();
  }
}

function navStep(from, to) {
  if (!state.me || document.querySelector('.modal:not(.hidden):not(#settings), dialog[open], .fullview:not(.hidden)')) return;
  let p;
  while ((p = from.pop()) && !placeExists(p));
  if (!p) return renderNav();
  to.push(currentPlace());
  goPlace(p);
}

const goBack = () => navStep(navBack, navForward);
const goForward = () => navStep(navForward, navBack);

function renderNav() {
  $('nav-back').disabled = !navBack.length;
  $('nav-forward').disabled = !navForward.length;
}

for (const name of ['selectContact', 'selectRoom', 'openHub']) {
  const fn = window[name];
  window[name] = function (...args) {
    cancelPendingNavigation();
    const from = currentPlace();
    navDepth++;
    try {
      return fn.apply(this, args);
    } finally {
      navDepth--;
      recordNavigation(from);
    }
  };
}

$('nav-back').onclick = goBack;
$('nav-forward').onclick = goForward;
window.addEventListener('mouseup', (e) => {
  if (e.button === 3) goBack();
  if (e.button === 4) goForward();
});
window.addEventListener('keydown', (e) => {
  if (!e.altKey || e.ctrlKey || e.shiftKey) return;
  if (e.key === 'ArrowLeft') goBack();
  else if (e.key === 'ArrowRight') goForward();
  else return;
  e.preventDefault();
});
renderNav();
