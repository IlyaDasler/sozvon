const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '../renderer', name), 'utf8');
const hubs = source('hubs.js');
const wait = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));
const main = 'https://server.example';
const original = { items: [1, 2, 3], pins: [] };
const edited = { items: [3, { folder: 'f1', name: 'Свои', collapsed: true, color: null, hubs: [2, 1] }], pins: [2] };

// Real renderer handlers in two isolated profiles, with controllable REST and socket timing.
function device() {
  const cache = new Map(), writes = [], retries = new Set(), alerts = [];
  const state = { me: { id: 1 }, hubs: new Map([1, 2, 3].map(id => [id, { id }])), hubsLoaded: true };
  const ctx = {
    DEFAULT_SERVER: main, isWeb: false, state, window: { studio: { syncRail() {} } }, renderRail() {},
    store: { get: (k, fallback) => cache.get(k) ?? fallback, set: (k, value) => cache.set(k, plain(value)) },
    Api: {
      base: main, token: 'test',
      put(url, layout) {
        return new Promise((resolve, reject) => writes.push({ url, layout: plain(layout), resolve, reject }));
      },
    },
    setTimeout(fn) { retries.add(fn); return fn; }, clearTimeout(fn) { retries.delete(fn); },
    toast: msg => alerts.push(msg),
  };
  vm.runInNewContext([
    source('rail-layout.js'),
    hubs.slice(hubs.indexOf('const railPref ='), hubs.indexOf('let dragKey =')),
    hubs.slice(hubs.indexOf('function handleHubEvent('), hubs.indexOf('// Выпадающие списки', hubs.indexOf('function handleHubEvent('))),
  ].join('\n'), ctx);
  return {
    ...ctx, cache, writes, retries, alerts,
    view: () => plain(ctx.railSnapshot()),
    restore: (layout, revision) => ctx.railSession().restore({ layout, revision }),
    receive: data => ctx.handleHubEvent({ type: 'hub:layout', data }),
    logout: () => vm.runInContext('activeRailSession = null', ctx),
  };
}

test('hub order, pins and folders sync to a second device and a late login without writeback', async () => {
  const a = device(), b = device();
  a.restore(null, 0);
  assert.equal(a.writes.length, 0);
  a.saveLayout({ items: edited.items }, edited.pins);
  assert.deepEqual(a.view(), edited);
  assert.equal(a.writes[0].url, '/me/hub-layout');
  const message = { layout: a.writes[0].layout, revision: 1 };
  b.receive(message);
  a.receive(message);
  a.writes[0].resolve(message);
  await wait();
  b.restore(null, 0);
  assert.deepEqual(b.view(), edited);
  assert.deepEqual(a.view(), edited);
  assert.equal(b.writes.length, 0);
  const c = device();
  c.restore(edited, 1);
  c.state.hubs.delete(2);
  c.state.hubs.set(4, { id: 4 });
  assert.deepEqual(c.view(), { items: [3, 1, 4], pins: [] });
  assert.equal(c.writes.length, 0);
});

test('rapid drags are serialized, newer socket wins over delayed HTTP and stale GET', async () => {
  const a = device();
  a.saveLayout({ items: [3, 1, 2] });
  a.saveLayout({ items: [2, 3, 1] });
  a.saveLayout({ items: [2, 1, 3] });
  assert.equal(a.writes.length, 1);
  a.receive({ layout: original, revision: 1 });
  a.writes[0].resolve({ layout: a.writes[0].layout, revision: 2 });
  await wait();
  assert.equal(a.writes.length, 2);
  assert.deepEqual(a.writes[1].layout.items, [2, 1, 3]);
  assert.deepEqual(a.view(), a.writes[1].layout);
  a.receive({ layout: edited, revision: 4 });
  a.writes[1].resolve({ layout: a.writes[1].layout, revision: 3 });
  await wait();
  a.restore(original, 1);
  assert.deepEqual(a.view(), edited);
});

test('only customized legacy order is imported once, isolated by server and account', async () => {
  const a = device();
  a.cache.set('rail:1', { items: [3, 2, 1] });
  a.Api.base = 'https://other.example';
  a.restore(null, 0);
  assert.deepEqual(a.view(), original);
  assert.equal(a.writes.length, 0);
  a.Api.base = main;
  a.restore(null, 0);
  assert.equal(a.writes[0].url, '/me/hub-layout?initial=1');
  a.writes[0].resolve({ revision: 1, layout: edited });
  await wait();
  assert.deepEqual(a.view(), edited);
  a.saveLayout({ items: original.items }, []);
  a.state.me = { id: 2 };
  a.writes[1].resolve({ revision: 2, layout: edited });
  await wait();
  assert.deepEqual(a.view(), original);
});

test('temporary failure retries after reconnect, old timer cannot write in a different session', async () => {
  const a = device();
  a.saveLayout({ items: edited.items }, edited.pins);
  a.writes[0].reject({ network: true });
  await wait();
  assert.equal(a.retries.size, 1);
  a.restore(null, 0);
  assert.equal(a.writes.length, 2);
  assert.deepEqual(a.writes[1].layout, edited);
  a.writes[1].reject({ status: 503 });
  await wait();
  a.logout();
  for (const fn of a.retries) fn();
  assert.equal(a.writes.length, 2);
  assert.deepEqual(a.alerts, []);
});

test('a later server revision cancels an uncertain retry instead of overwriting another device', async () => {
  const a = device();
  a.restore(original, 1);
  a.saveLayout({ items: [2, 1, 3] });
  a.writes[0].reject({ network: true });
  await wait();
  a.restore(edited, 2);
  assert.deepEqual(a.view(), edited);
  assert.equal(a.writes.length, 1);
  assert.equal(a.retries.size, 0);
});

test('room drag preserves other group slots, uses current order and sends all rooms of the same kind', () => {
  const sourceRooms = source('rooms.js');
  const ctx = {};
  vm.runInNewContext(sourceRooms.slice(sourceRooms.indexOf('const compareRoomPositions'), sourceRooms.indexOf('let roomDragId')), ctx);
  const make = (id, position, groupId, kind = 'voice', hubId = 1) => ({ id, position, groupId, kind, hubId });
  const rooms = [make(1, 4, 2), make(2, 3, 2), make(3, 2, 3), make(4, 1, 2), make(5, 5), make(6, 6, 2, 'text'), make(7, 7, 2, 'voice', 2)];
  assert.deepEqual(plain(ctx.roomDropOrder(rooms, rooms[0], rooms[3], false)), [1, 3, 4, 2, 5]);
  assert.deepEqual(plain(ctx.roomDropOrder(rooms, rooms[3], rooms[0], true)), [2, 3, 1, 4, 5]);
  assert.equal(ctx.roomDropOrder(rooms, rooms[0], rooms[2], false), null);
});

function roomDrags() {
  const handlers = {}, writes = [], errors = [];
  const rooms = new Map([1, 2, 3].map(id => [id, { id, position: id, hubId: 7, kind: 'voice' }]));
  const ctx = {
    state: { me: { id: 1 }, rooms }, roomsOfHub: () => [...rooms.values()],
    Api: {
      base: main, token: 'first',
      put(url, { ids }) {
        return new Promise((resolve, reject) => writes.push({ url, ids: plain(ids), resolve, reject }));
      },
    },
    $: () => ({ addEventListener(type, cb) { handlers[type] = cb; } }),
    document: { querySelectorAll: () => [] }, renderRooms() {},
    toast: error => errors.push(error), refreshRooms: () => errors.push('refresh'),
  };
  const text = source('rooms.js');
  vm.runInNewContext(text.slice(text.indexOf('const compareRoomPositions'), text.indexOf('function renderRooms()')), ctx);
  ctx.ensureRoomDrag();
  function drag(from, before) {
    const item = id => ({ dataset: { roomId: id }, classList: { add() {} },
      getBoundingClientRect: () => ({ top: 0, height: 40 }) });
    handlers.dragstart({ target: { closest: () => item(from) }, dataTransfer: { setData() {} } });
    handlers.drop({ target: { closest: selector => selector.includes('room-section') ? null : item(before) },
      preventDefault() {}, clientY: 1 });
  }
  return { drag, writes, errors, api: ctx.Api, rooms };
}

test('rapid room drops never let a slow earlier request overwrite the latest order', async () => {
  const { drag, writes, rooms } = roomDrags();
  drag(3, 1);
  drag(2, 3);
  assert.deepEqual([...rooms.values()].sort((a,b) => a.position-b.position).map(r => r.id), [2, 3, 1]);
  // Simulate a faster second request committing before the first if both were sent.
  let saved;
  const commit = request => { saved = request.ids; request.resolve(); };
  const overlapping = writes.length > 1;
  if (overlapping) commit(writes[1]);
  commit(writes[0]);
  await wait();
  if (!overlapping) commit(writes[1]);
  assert.deepEqual(saved, [2, 3, 1]);
});

test('a failed room write yields to the latest drag, and only the final failure refreshes rooms', async () => {
  const { drag, writes, errors } = roomDrags();
  drag(3, 1);
  drag(2, 3);
  drag(1, 3);
  assert.equal(writes.length, 1);
  writes[0].reject(new Error('superseded'));
  await wait();
  assert.deepEqual(errors, []);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].url, '/hubs/7/rooms/order');
  assert.deepEqual(writes[1].ids, [2, 1, 3]);
  writes[1].reject(new Error('denied'));
  await wait();
  assert.deepEqual(errors, ['denied', 'refresh']);
});

test('a queued room drag cannot be sent by the next login', async () => {
  const { drag, writes, api, errors } = roomDrags();
  drag(3, 1);
  drag(2, 3);
  api.token = 'second';
  drag(1, 3);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].ids, [2, 1, 3]);
  writes[0].reject(new Error('logged out'));
  await wait();
  assert.deepEqual(errors, []);
  assert.equal(writes.length, 2);
  writes[1].resolve();
});
