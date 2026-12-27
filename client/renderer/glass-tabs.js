// Анимированный указатель вкладок для темы «Жидкое стекло».
// Одна стеклянная плашка на группу: двигается только transform'ом (220 мс),
// ширина и высота применяются одним кадром. Никаких подложек, которые
// пересоздаются на каждом кадре — отсюда не бывает дёрганья и артефактов.
(() => {
  const instances = new Map();
  const GROUPS = [
    { id: 'friend-tabs', vertical: false },
    { id: 'admin-tabs', vertical: false },
    { id: 'set-nav', vertical: true },
    { id: 'privacy-subnav', vertical: true },
    // Один указатель на весь рейл: верхний раздел, папки и каналы
    // перетекают друг в друга, а не живут двумя отдельными плашками.
    { id: 'rail', vertical: true, selector: '.rail-item.active .rail-tile', inflate: 7, scrollRoot: 'rail-list' },
  ];

  const themeName = () => document.documentElement.dataset.theme || '';
  const themeId = () => document.documentElement.dataset.themeId || themeName();
  // Плашка-указатель живёт в «Стекле» и в тёмной теме (там только у вкладок друзей).
  // В «Глубине» и «Фуджи» она обязана двигаться и по рейлу каналов, включая
  // выделенный раздел-папку, а не только по вкладкам друзей.
  const usesTabs = (root) =>
    (themeName() === 'studio' && root.id !== 'rail') ||
    themeName() === 'glass' ||
    themeName() === 'glass2' ||
    (root.id === 'rail' && (themeId() === 'sozvon' || themeId() === 'fuji')) ||
    (['sozvon', 'dark', 'midnight', 'light', 'frost', 'cold', 'neutron', 'silenthill'].includes(themeName()) &&
      root.id === 'friend-tabs');
  const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function activeOf(root, selector) {
    if (selector) return root.querySelector(selector);
    const buttons = [...root.querySelectorAll(':scope > button')];
    return buttons.find((b) => b.classList.contains('active') || b.getAttribute('aria-selected') === 'true') || null;
  }

  function create(root, vertical, selector, inflate = 0, scrollRoot = null) {
    if (root.dataset.glassTabs === '1') return null;
    root.dataset.glassTabs = '1';
    root.classList.add('glass-tabs');
    const indicator = document.createElement('span');
    indicator.className = `glass-tab-indicator${vertical ? ' vertical' : ''}`;
    indicator.setAttribute('aria-hidden', 'true');
    indicator.hidden = true;
    root.prepend(indicator);

    let shown = false;
    let last = '';
    let frame = 0;
    let pending = false;
    let pendingAnimate = true;

    const hide = () => {
      indicator.hidden = true;
      shown = false;
      last = '';
    };

    const update = (animate = true) => {
      if (!root.isConnected || !usesTabs(root)) return hide();
      const active = activeOf(root, selector);
      if (!active) return hide();
      const rr = root.getBoundingClientRect();
      const ar = active.getBoundingClientRect();
      if (!ar.width || !ar.height || !rr.width || !rr.height) return hide();

      const x = Math.round(ar.left - rr.left + root.scrollLeft) - inflate;
      const y = Math.round(ar.top - rr.top + root.scrollTop) - inflate;
      const key = `${x}:${y}:${Math.round(ar.width + inflate * 2)}:${Math.round(ar.height + inflate * 2)}:${vertical}`;
      if (key === last && !indicator.hidden) return;
      const first = !shown;
      last = key;

      // Ширина/высота — сразу, без анимации: иначе плашка «переливается» шириной.
      if (first || !animate) indicator.classList.add('no-anim');
      indicator.style.width = `${Math.round(ar.width + inflate * 2)}px`;
      indicator.style.height = `${Math.round(ar.height + inflate * 2)}px`;
      indicator.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      indicator.hidden = false;
      shown = true;
      if (first || !animate) {
        requestAnimationFrame(() => indicator.classList.remove('no-anim'));
      }
    };

    const place = (animate = true) => {
      if (frame) {
        pending = true;
        pendingAnimate ||= animate;
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = 0;
        update(animate);
        if (pending) {
          const nextAnimate = pendingAnimate;
          pending = false;
          pendingAnimate = true;
          place(nextAnimate);
        }
      });
    };
    const refresh = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      pending = false;
      pendingAnimate = true;
      place();
    };

    const onScroll = () => place(false);
    root.addEventListener('scroll', onScroll, { passive: true });
    // A click on the already selected tab may not change its class, so the
    // MutationObserver below has nothing to report. Still resync the pill.
    root.addEventListener('click', () => place(), { capture: true });
    const scrollParent = scrollRoot ? document.getElementById(scrollRoot) : null;
    scrollParent?.addEventListener('scroll', onScroll, { passive: true });
    new ResizeObserver(() => place(false)).observe(root);
    new MutationObserver((records) => {
      if (records.some((r) => r.type === 'attributes' || r.type === 'childList')) place();
    }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-selected'] });
    // The tab host can keep its own dimensions while an ancestor screen is
    // hidden, so a ResizeObserver on the host alone can miss it becoming visible.
    new MutationObserver((records) => {
      if (records.some((r) => r.type === 'attributes' && r.target.contains(root))) place(false);
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    new MutationObserver(() => place(false)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-theme-id'] });

    place(false);
    return {
      place,
      refresh,
      hide,
      root,
    };
  }

  function init() {
    for (const { id, vertical, selector, inflate, scrollRoot } of GROUPS) {
      const root = document.getElementById(id);
      if (root) {
        const instance = create(root, vertical, selector, inflate, scrollRoot);
        if (instance) instances.set(id, instance);
      }
    }
  }

  // Explicit refresh hooks keep animated tabs in sync with application
  // renderers even when a selected class is re-applied without changing value.
  window.sozvonGlassTabs = {
    refresh(id) {
      if (id) {
        const instance = instances.get(id);
        if (instance) {
          instance.refresh();
        }
      } else for (const instance of instances.values()) instance.refresh();
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
