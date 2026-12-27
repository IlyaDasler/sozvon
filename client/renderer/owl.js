// Сова «Созвона»: единый компонент для всех экранов. В разметке достаточно <span class="owl"> —
// здесь внутрь добавляются глаза и веки, чтобы не дублировать их по пяти местам. Размер задаётся
// переменной --owl на самом элементе, а координаты глаз в процентах, поэтому сова одинаково
// работает и на входе, и в плитке 28 px, и на заставке 96 px.
(() => {
  const LID = '<svg class="owl-lid" viewBox="0 0 100 56" aria-hidden="true"><path d="M4 40 Q50 -8 96 40"/></svg>';
  const EYES = `<span class="owl-eye owl-eye--l">${LID}</span><span class="owl-eye owl-eye--r">${LID}</span>`;

  const fill = () => {
    for (const owl of document.querySelectorAll('.owl:not(.studio-owl-icon):not([data-owl])')) {
      owl.dataset.owl = 'ready';
      owl.innerHTML = EYES;
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fill);
  else fill();
})();
