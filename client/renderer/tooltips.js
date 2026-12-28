// Подсказки при наведении: вместо системной прямоугольной рамки — своя, в стиле приложения.
// Работает для любых элементов с title (у иконок, кнопок, полей), у столбца каналов — своя подсказка.
(() => {
  let tip = null;
  let timer = 0;
  let current = null;

  function ensureTip() {
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'app-tip hidden';
      document.body.append(tip);
    }
    return tip;
  }

  function hide() {
    clearTimeout(timer);
    current = null;
    if (tip) tip.classList.add('hidden');
  }

  function place(el) {
    // title свежее: подпись кнопки могла поменяться (например, «Друг не в сети» у звонка)
    const text = el.getAttribute('title') || el.dataset.tip;
    if (!text) return;
    // Системную подсказку убираем, чтобы не появлялась вторая, прямоугольная
    if (el.hasAttribute('title')) {
      el.dataset.tip = text;
      el.removeAttribute('title');
    }
    // Пока открыто контекстное меню, подсказки не показываем: иначе
    // «Меню канала» всплывает поверх самого меню.
    if (!document.getElementById('popup-menu')?.classList.contains('hidden')) return;
    const box = ensureTip();
    box.textContent = text;
    box.classList.remove('hidden');
    const r = el.getBoundingClientRect();
    // A native media surface can cover anything outside the sidebar.
    const side = el.closest('.sidebar')?.getBoundingClientRect();
    const start = Math.max(0, side?.left ?? 0) + 8;
    const end = Math.min(innerWidth, side?.right ?? innerWidth) - 8;
    box.style.maxWidth = side ? Math.max(0, end - start) + 'px' : '';
    box.style.whiteSpace = side ? 'normal' : '';
    box.style.overflowWrap = side ? 'anywhere' : '';
    const t = box.getBoundingClientRect();
    const left = Math.max(start, Math.min(r.left + r.width / 2 - t.width / 2, end - t.width));
    const below = r.bottom + 8;
    const above = el.classList.contains('player-action') && r.top >= t.height + 16;
    const top = above || below + t.height > innerHeight - 8 ? Math.max(8, r.top - t.height - 8) : below;
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  }

  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest?.('[title], [data-tip]');
    // У столбца каналов подсказка своя — она справа от иконки
    if (!el || el.closest('#rail, .rail-tip, .app-tip')) return;
    if (el === current) return;
    current = el;
    clearTimeout(timer);
    timer = setTimeout(() => place(el), 350);
  });

  document.addEventListener('mouseout', (e) => {
    if (!current) return;
    if (e.relatedTarget && current.contains(e.relatedTarget)) return;
    hide();
  });

  document.addEventListener('focusin', e => {
    if (!e.target.matches?.('.player-action:focus-visible')) return;
    hide();
    current = e.target;
    place(current);
  });
  document.addEventListener('focusout', e => {
    if (e.target === current && e.target.classList.contains('player-action')) hide();
  });
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('scroll', hide, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });
  window.addEventListener('blur', hide);
})();
