// Одна праздничная кампания. Границы считаем в часовом поясе устройства.
(() => {
  const root = document.documentElement;
  let timer;
  function refresh() {
    clearTimeout(timer);
    const now = Date.now();
    const start = new Date(2026, 11, 26).getTime();
    const end = new Date(2027, 0, 11).getTime();
    const active = now >= start && now < end;
    if (root.classList.contains('new-year') !== active) {
      root.classList.toggle('new-year', active);
      window.dispatchEvent(new Event('seasonchange'));
    }
    // При смене часового пояса во время работы пересчитываем местную полночь.
    if (now < end) timer = setTimeout(refresh, Math.min(3600000, (now < start ? start : end) - now));
  }
  refresh();
  window.addEventListener('focus', refresh);
  window.addEventListener('pageshow', refresh);
  document.addEventListener('visibilitychange', refresh);
})();
