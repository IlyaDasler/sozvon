// Слои поверх окна: всплывающие меню и панели, окна (modal), просмотр картинки и трансляции.
// Одно место решает, что закрывается: Esc закрывает только верхний слой, а открытое окно
// убирает все всплывающие меню, чтобы они не висели поверх него.

// Всплывающие меню и панели — закрываются все разом
const POPOVERS = [
  () => hideMenu(),
  () => closeReactionPicker(),
  () => $('room-events-menu').classList.add('hidden'),
  () => {
    for (const menu of document.querySelectorAll('.picker-pop:not(.hidden), .multi-list:not(.hidden)')) {
      menu.classList.add('hidden');
      menu.parentElement.querySelector('.picker-toggle, .multi-toggle')?.classList.remove('open');
    }
  },
  () => closeProfileCard(),
  () => $('status-menu').classList.add('hidden'),
  () => closeNotifPanel(),
  () => window.mediaPicker?.close(),
  () => hideRailTip(),
  () => $('chat-theme-pop').classList.add('hidden'),
];

const POPOVER_SELECTOR = ':is(#popup-menu, #profile-card, #status-menu, #notif-panel, .media-picker, #chat-theme-pop, ' +
  '#room-events-menu, .reaction-pop, .picker-pop, .multi-list):not(.hidden)';
const anyPopoverOpen = () => [...document.querySelectorAll(POPOVER_SELECTOR)].some(el => el.checkVisibility({ visibilityProperty: true }));

function closePopovers() {
  for (const close of POPOVERS) close();
}

// Окна со своим закрытием (сбрасывают состояние); остальные просто прячутся.
// Входящий звонок и установка обновления Esc не закрывает — там нужен осознанный выбор
const MODAL_CLOSE = {
  'sticker-packs': () => window.stickerPacks.close(),
  'camera-picker': () => closeCameraPicker(),
  'color-modal': () => closeColor(null),
  'delete-account-modal': () => deleteAccountClose(),
  'update-modal': () => closeUpdateModal(),
  crop: () => closeCrop(null),
  'e2ee-setup': () => $('e2ee-later-btn').click(),
  'screen-picker': () => closeScreenPicker(),
  'room-manage': () => closeRoomManage(),
  'hub-settings': () => closeHubSettings(),
  dialog: () => closeDialog(false),
};
const MODAL_KEEP = new Set(['incoming', 'updating']);

// Порядок в HTML не совпадает с порядком открытия. Сохраняем формы в DOM,
// включая прокрутку и выбор файлов. Все изменения применяем до отрисовки.
const popupLayers = (() => {
  const stack = [];
  const focus = new WeakMap();
  const directory = $('directory');
  const settings = $('settings');
  const isOpen = el => el.isConnected && (el === directory ? el.open : !el.classList.contains('hidden'));
  const current = () => stack.findLast(el => el.matches(':modal')) || stack.at(-1);
  const scope = el => el.closest('.modal:not(#settings), #directory') || document.body;

  function rememberFocus(target) {
    if (target !== document.body) focus.set(scope(target), target);
  }
  document.addEventListener('focusin', e => rememberFocus(e.target));
  // В неактивном окне Electron focusin может не прийти до возврата в приложение.
  document.addEventListener('click', () => rememberFocus(document.activeElement), true);

  function cover(el, covered) {
    el.toggleAttribute('data-covered', covered);
    el.inert = covered;
  }

  function activate(el) {
    const owner = el || document.body;
    if (document.activeElement !== document.body && scope(document.activeElement) === owner) return;
    const previous = focus.get(owner);
    if (previous?.isConnected) previous.focus({ preventScroll: true });
    if (!el || el.contains(document.activeElement)) return;
    const card = el.querySelector('.modal-card') || el;
    card.tabIndex = -1;
    card.focus({ preventScroll: true });
  }

  function labelDialog(el) {
    const card = el.querySelector('.modal-card');
    if (!card) return;
    const dialog = el.tagName === 'DIALOG' ? el : card;
    if (dialog === card && !card.hasAttribute('role')) card.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const title = card.querySelector('h2, h3');
    if (!title || dialog.hasAttribute('aria-labelledby')) return;
    if (!title.id) title.id = (el.id || 'popup-' + (++nextId)) + '-heading';
    dialog.setAttribute('aria-labelledby', title.id);
  }

  let nextId = 0;
  function update(records) {
    const before = current();
    const changed = new Set();
    for (const record of records) {
      if (record.type === 'attributes') {
        changed.add(record.target);
      } else {
        for (const el of [...record.addedNodes, ...record.removedNodes]) {
          if (el.nodeType === 1 && el.matches('.modal')) changed.add(el);
        }
      }
    }
    if (!changed.size) return;
    rememberFocus(document.activeElement);
    for (const el of changed) {
      if (el === settings) {
        if (isOpen(el)) closePopovers();
        continue;
      }
      const index = stack.indexOf(el);
      if (isOpen(el) && index < 0) {
        stack.push(el);
        closePopovers();
        labelDialog(el);
      } else if (!isOpen(el) && index >= 0) {
        stack.splice(index, 1);
        cover(el, false);
        focus.delete(el);
      }
    }
    const top = current();
    for (const el of stack) cover(el, el !== top);
    if (before !== top) {
      document.dispatchEvent(new Event('popupchange'));
      activate(top);
    }
  }

  const observer = new MutationObserver(update);
  observer.observe(document.body, { childList: true });
  observer.observe(directory, { attributeFilter: ['open'] });
  const modals = document.querySelectorAll('body > .modal');
  for (const el of modals) observer.observe(el, { attributeFilter: ['class'] });
  update([...modals, directory].filter(isOpen).map(target => ({ type: 'attributes', target })));

  return () => {
    update(observer.takeRecords());
    return current();
  };
})();

function closeTopLayer() {
  if (anyPopoverOpen()) return closePopovers();
  const top = popupLayers();
  if (top) {
    if (MODAL_KEEP.has(top.id) || top.classList.contains('required')) return;
    if (top.id === 'directory') return top.close();
    if (MODAL_CLOSE[top.id]) return MODAL_CLOSE[top.id]();
    const cancel = top.querySelector('[data-cancel]');
    return cancel ? cancel.click() : top.classList.add('hidden');
  }
  if (!$('image-viewer').classList.contains('hidden')) return closeImageViewer();
  if (document.querySelector('.fullview:not(.hidden)')) return closeFullView();
  if (!$('stream-float').classList.contains('hidden')) return closeFloating();
  if (settingsOpen()) closeSettings();
}

window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  const gate = $('version-gate');
  const blocked = !gate.classList.contains('hidden');
  if (blocked && e.key !== 'Tab') return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (!e.repeat) closeTopLayer();
    return;
  }
  if (e.key !== 'Tab' || (!blocked && anyPopoverOpen())) return;
  const top = blocked ? gate : popupLayers();
  if (!top) return;
  const items = [...top.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
    .filter(el => el.tabIndex >= 0 && !el.matches(':disabled, .gs-native') &&
      el.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  const first = items[0], last = items.at(-1);
  if (!items.includes(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
    e.preventDefault();
    (e.shiftKey ? last : first)?.focus();
  }
});
