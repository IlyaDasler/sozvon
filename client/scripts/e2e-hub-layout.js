// node scripts/e2e-room-backfill-runner.js e2e-hub-layout
// Two Electron processes, separate profiles and device keys, one disposable account.
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { SERVER, api, register, js, sleep, openClient, runTest } = require('./e2e-lib');
const { openSecondDevice } = require('./second-device');

async function expectEventually(read, expected, label) {
  const until = Date.now() + 10000;
  let actual;
  do {
    actual = await read();
    if (isDeepStrictEqual(actual, expected)) return;
    await sleep(100);
  } while (Date.now() < until);
  assert.deepEqual(actual, expected, label);
}

const tab = (run, name) => run(`(() => {
  if (!$('directory').open) $('all-hubs').click();
  const button = [...$('hub-filters').querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(name)});
  if (!button) throw Error('Missing channel filter');
  button.click();
  return true;
})()`);
const names = run => run("[...document.querySelectorAll('#catalog > div b')].map(b => b.textContent)");
const togglePins = (run, ...names) => run(`(() => {
  for (const name of ${JSON.stringify(names)}) {
    const row = [...$('catalog').children].find(r => r.querySelector('b')?.textContent === name);
    row.lastElementChild.click();
  }
  return true;
})()`);
const drag = (run, from, to, before) => run(`(() => {
  const tile = id => document.querySelector('#rail-list [data-hub="' + id + '"]');
  const src = tile(${from}), dst = tile(${to}), rect = dst.getBoundingClientRect();
  if (!rect.height) throw Error('Channel list is hidden');
  const options = { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(),
    clientX: rect.left + rect.width / 2, clientY: rect.top + (${before} ? 2 : rect.height / 2) };
  src.dispatchEvent(new DragEvent('dragstart', options));
  dst.dispatchEvent(new DragEvent('dragover', options));
  dst.dispatchEvent(new DragEvent('drop', options));
  src.dispatchEvent(new DragEvent('dragend', options));
  return true;
})()`);

runTest(async () => {
  assert.match(SERVER, /^http:\/\/127\.0\.0\.1:\d+$/);
  const account = await register('rail', 'Проверка каналов');
  const titles = new Map();
  for (const name of ['Лес', 'Озеро', 'Горы']) {
    const hub = await api('POST', '/hubs', { name }, account.token);
    titles.set(hub.id, name);
  }
  const win = await openClient('layout-first', account);
  const a = code => js(win, code);
  assert.ok(await a("backupKeyWithPassword('test-pass-1')"));
  const saved = () => api('GET', '/me/hub-layout', null, account.token);
  const ready = run => expectEventually(() => run('[state.me?.id, state.hubsLoaded, state.hubs.size]'),
    [account.user.id, true, 3], 'same account and channels');
  await ready(a);
  const [one, two, three] = await a('railSnapshot().items');
  assert.deepEqual(new Set([one, two, three]), new Set(titles.keys()));
  let second;
  const b = code => second.command(code);
  const check = async (revision, layout) => {
    await expectEventually(saved, { revision, layout }, 'server revision ' + revision);
    for (const run of [a, b]) await expectEventually(() => run('railSnapshot()'), layout, 'layout ' + revision);
    console.log('Both profiles match Go revision', revision);
  };
  try {
    second = await openSecondDevice(account.user.username);
    await ready(b);
    assert.deepEqual(await saved(), { revision: 0, layout: null });
    await tab(a, 'Порядок и папки');
    await tab(b, 'Все');
    await drag(a, three, one, true);
    await check(1, { items: [three, one, two], pins: [] });
    await expectEventually(() => names(b), [three, one, two].map(id => titles.get(id)), 'live order on B');
    await drag(a, two, one, false);
    const id = await a('railSnapshot().items[1].folder');
    assert.ok(id);
    const folder = { folder: id, name: '', collapsed: false, color: null, hubs: [one, two] };
    const layout = { items: [three, folder], pins: [] };
    await check(2, layout);
    await tab(b, 'Порядок и папки');
    await b("document.querySelector('#rail-list .folder-head .rail-tile').click(); true");
    folder.collapsed = true;
    await check(3, layout);
    assert.equal(await a("document.querySelectorAll('#rail-list .folder-head .mini').length"), 2);
    await tab(a, 'Закреплённые');
    await tab(b, 'Все');
    await togglePins(b, titles.get(two));
    layout.pins = [two];
    await check(4, layout);
    await expectEventually(() => names(a), [titles.get(two)], 'live pin on A');
    await tab(b, 'Закреплённые');
    await tab(a, 'Все');
    await togglePins(a, titles.get(three));
    layout.pins = [three, two];
    await check(5, layout);
    await expectEventually(() => names(b), layout.pins.map(i => titles.get(i)), 'live pins on B');

    await second.close();
    second = null;
    await togglePins(a, titles.get(two));
    layout.pins = [three];
    await expectEventually(saved, { revision: 6, layout }, 'unpin while B offline');
    second = await openSecondDevice(account.user.username);
    await ready(b);
    await check(6, layout);
    await tab(b, 'Закреплённые');
    assert.deepEqual(await names(b), [titles.get(three)]);
    await tab(b, 'Порядок и папки');
    assert.equal(await b("document.querySelectorAll('#rail-list .folder-head .mini').length"), 2);
    await b("document.querySelector('#rail-list .folder-head .rail-tile').click(); true");
    folder.collapsed = false;
    await check(7, layout);
    assert.deepEqual(await b("[...document.querySelectorAll('#rail-list [data-hub]')].map(n => Number(n.dataset.hub))"), [three, one, two]);
    console.log('Late login restored order, folder and pins without a writeback');

    // All clicks run in one renderer task. The first PUT is in flight,
    // so the last two edits must converge in a single subsequent write.
    await tab(a, 'Закреплённые');
    await tab(b, 'Все');
    await togglePins(b, titles.get(one), titles.get(two), titles.get(three));
    layout.pins = [two, one];
    await check(9, layout);
    await expectEventually(() => names(a), layout.pins.map(i => titles.get(i)), 'rapid pin changes on B');
    console.log('Three rapid pin changes on B converged in two writes and updated the open tab on A');
  } finally {
    await second?.close();
  }
});
