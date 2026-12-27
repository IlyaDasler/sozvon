// ---------- Плотность интерфейса ----------

function applyDensity() {
  const compact = Boolean(store.get('density', false));
  document.documentElement.dataset.density = compact ? 'compact' : 'normal';
  const box = $('ui-density');
  if (box) box.checked = compact;
}

$('ui-density').onchange = () => {
  store.set('density', $('ui-density').checked);
  applyDensity();
};

applyDensity();
// ---------- Шрифт интерфейса ----------

const FONT_STACKS = {
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif",
  inter: "'Inter', 'Segoe UI', system-ui, sans-serif",
  segoe: "'Segoe UI', system-ui, sans-serif",
  grotesk: "Arial, 'Helvetica Neue', sans-serif",
  mono: "'Cascadia Mono', Consolas, 'JetBrains Mono', monospace",
};

function applyFont() {
  const choice = FONT_STACKS[store.get('uiFont', 'inter')] ? store.get('uiFont', 'inter') : 'system';
  document.documentElement.style.setProperty('--font-ui', FONT_STACKS[choice]);
  const select = $('ui-font');
  if (select) select.value = choice;
}

$('ui-font').onchange = () => {
  store.set('uiFont', $('ui-font').value);
  applyFont();
};

applyFont();
// ---------- Ползунки: заполнение до бегунка ----------

function paintRange(input) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const value = Number(input.value || 0);
  const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--range-p', percent + '%');
}

function paintAllRanges() {
  for (const input of document.querySelectorAll('input[type=range]')) paintRange(input);
}

document.addEventListener('input', (e) => {
  if (e.target instanceof HTMLInputElement && e.target.type === 'range') paintRange(e.target);
}, true);

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paintAllRanges);
else paintAllRanges();
