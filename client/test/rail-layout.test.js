// Раскладка столбца каналов: личный порядок и группы, починка сохранённых данных и перетаскивание
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeLayout, groupHubs, moveItem, updateFolder, ungroup, hubOrder, quickRail, railWindow, reorderRail } = require('../renderer/rail-layout');

const folder = (id, hubs, extra = {}) => ({ folder: id, name: '', color: null, collapsed: false, hubs, ...extra });

test('новые каналы — в конец, ушедшие пропадают, порядок сохраняется', () => {
  assert.deepEqual(normalizeLayout({ items: [3, 1] }, [1, 2, 3]), { items: [3, 1, 2] });
  assert.deepEqual(normalizeLayout({ items: [3, folder('a', [1, 4]), 2] }, [1, 2, 3, 5]), { items: [3, 1, 2, 5] });
  assert.deepEqual(normalizeLayout(undefined, [2, 1]), { items: [2, 1] });
});

test('папка с закреплением занимает одно место, перетаскивание не меняет состав папок', () => {
  const group = folder('a', [3, 5]);
  const layout = { items: [4, group, 1, 2] };
  const pins = [2, 3];
  const { items, fixed } = quickRail(layout, pins);
  assert.deepEqual(items, [group, 2, 4, 1]);
  assert.equal(fixed, 2);
  assert.deepEqual(reorderRail(layout, pins, items, 'a', 2).items, [4, 2, 1, group]);
  assert.deepEqual(reorderRail(layout, pins, items, 1, 4).items, [1, group, 4, 2]);
  assert.equal(reorderRail(layout, pins, items, 'a', 4), layout);
  assert.equal(reorderRail(layout, pins, items, 2, 2), layout);
  assert.deepEqual(hubOrder(layout), [4, 3, 5, 1, 2]);
});

test('тысяча каналов листается в обе стороны, перестановка на стыке не затрагивает скрытые каналы', () => {
  const items = Array.from({ length: 1000 }, (_, i) => i + 1);
  const visible = railWindow(items, -2, 10);
  assert.deepEqual(visible, [999, 1000, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(railWindow(items, 1998, 10), visible);
  assert.deepEqual(railWindow([1, 2], 1, 10), [1, 2]);
  const next = reorderRail({ items }, [], visible, 999, 2);
  assert.deepEqual(railWindow(next.items, -2, 10), [1000, 1, 2, 999, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(next.items.slice(2, 998), items.slice(2, 998));
  assert.equal(reorderRail(next, [], visible, 4, 111), next);
});

test('битые данные не ломают столбец', () => {
  for (const raw of [null, 'мусор', 42, { items: 'нет' }, { items: [null, 'x', {}, { folder: 5 }, [1]] }])
    assert.deepEqual(normalizeLayout(raw, [1, 2]), { items: [1, 2] });
  // Повторы, канал в двух местах, папка внутри папки
  assert.deepEqual(
    normalizeLayout({ items: [1, 1, folder('a', [1, 2, 2, folder('b', [3])]), 3] }, [1, 2, 3]),
    { items: [1, 2, 3] }
  );
  // Поля папки чистятся: длинное имя обрезается, чужой цвет и не-булево свёрнутое сбрасываются
  const fixed = normalizeLayout({ items: [folder('a', [1, 2], { name: 'я'.repeat(50), color: 'red', collapsed: 'да' })] }, [1, 2]);
  assert.deepEqual(fixed.items[0], folder('a', [1, 2], { name: 'я'.repeat(32) }));
  // Две папки с одним id — вторая получает новый
  const twins = normalizeLayout({ items: [folder('a', [1, 2]), folder('a', [3, 4])] }, [1, 2, 3, 4]);
  assert.notEqual(twins.items[0].folder, twins.items[1].folder);
});

test('перетащить канал на канал — группа на месте цели', () => {
  const layout = { items: [1, 2, 3] };
  assert.deepEqual(groupHubs(layout, 3, 1, 'g'), { items: [folder('g', [1, 3]), 2] });
  // На канал внутри группы — в ту же группу, сразу после него
  const inFolder = { items: [folder('g', [1, 3]), 2] };
  assert.deepEqual(groupHubs(inFolder, 2, 1, 'h'), { items: [folder('g', [1, 2, 3])] });
  // На саму себя — ничего не меняется
  assert.deepEqual(groupHubs(layout, 2, 2, 'g'), layout);
});

test('порядок перетаскиванием и вытаскивание из группы', () => {
  const layout = { items: [1, folder('g', [2, 3]), 4] };
  // Канал — перед другим каналом
  assert.deepEqual(moveItem(layout, 4, 1), { items: [4, 1, folder('g', [2, 3])] });
  // В конец
  assert.deepEqual(moveItem(layout, 1, null), { items: [folder('g', [2, 3]), 4, 1] });
  // Из группы наружу; в группе осталась одна — группа распадается
  assert.deepEqual(moveItem(layout, 3, 4), { items: [1, 2, 3, 4] });
  // Внутри группы — перед другим каналом этой группы
  const three = { items: [folder('g', [2, 3, 5])] };
  assert.deepEqual(moveItem(three, 5, 2), { items: [folder('g', [5, 2, 3])] });
  // Группу целиком; «перед каналом в группе» для группы — перед этой группой
  assert.deepEqual(moveItem(layout, 'g', 1), { items: [folder('g', [2, 3]), 1, 4] });
  assert.deepEqual(moveItem({ items: [folder('a', [1, 2]), folder('b', [3, 4])] }, 'b', 2), {
    items: [folder('b', [3, 4]), folder('a', [1, 2])],
  });
});

test('название, цвет и свёрнутость группы; разгруппировать', () => {
  const layout = { items: [folder('g', [1, 2]), 3] };
  assert.deepEqual(updateFolder(layout, 'g', { name: 'Игры', color: '#30a46c', collapsed: true }), {
    items: [folder('g', [1, 2], { name: 'Игры', color: '#30a46c', collapsed: true }), 3],
  });
  assert.deepEqual(ungroup(layout, 'g'), { items: [1, 2, 3] });
  assert.deepEqual(hubOrder({ items: [3, folder('g', [1, 2])] }), [3, 1, 2]);
});
