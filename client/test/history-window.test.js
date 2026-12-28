const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');

function fixture() {
  const calls = [], errors = [];
  const page = (first, last) => Array.from({length: Math.max(0, last-first+1)}, (_, i) => ({id: first+i}));
  const map = new Map([[1, page(99951,100000)]]);
  const h = { map, key: 1, url: '/messages/1', conv: 'dm:1-2', open: () => true, render() {} };
  const ctx = vm.createContext({
    ...require('../renderer/history-merge'),
    state: { historyEnd: new Set(), me:{id:1} }, toast: text => errors.push(text),
    jumpBar: () => ({classList:{add(){}}}),
    e2eeReady: () => false, decryptMessages: async () => {},
    Api: { get: async path => {
      calls.push(path);
      const q = new URL(path,'http://localhost').searchParams;
      const before = Number(q.get('before')), after = Number(q.get('after'));
      if (!q.has('before') && !q.has('after')) return page(99951,100000);
      return before ? page(Math.max(1,before-50),before-1) : page(after+1,Math.min(100000,after+50));
    } },
  });
  vm.runInContext(fs.readFileSync(require.resolve('../renderer/history.js'),'utf8'),ctx);
  const rows = () => ctx.visibleHistory(map.get(1));
  return {ctx,h,calls,errors,rows};
}

test('failed initial history is retryable without caching an empty conversation', async () => {
  const {ctx,h} = fixture();
  h.map.clear();
  const renders = [];
  h.render = () => renders.push(ctx.historyFailed(h));
  ctx.Api.get = async () => { throw Error('HTTP 500'); };
  await ctx.loadHistory(h);
  assert.ok(ctx.historyFailed(h));
  assert.equal(h.map.has(1), false);
  ctx.Api.get = async () => [{id: 42}];
  await ctx.loadHistory(h);
  assert.deepEqual(renders, [true, false, false]);
  assert.equal(h.map.get(1)[0].id, 42);
});

test('jump across 100,000 messages in two requests, page either way and keep live messages separate', async () => {
  const {ctx,h,calls,rows} = fixture();
  const live = h.map.get(1);
  assert.equal(await ctx.seekHistory(h,50000,()=>true),true);
  assert.equal(calls.length,2);
  assert.equal(rows()[0].id,49950);
  assert.equal(rows().at(-1).id,50049);
  ctx.addLiveMessage(h, {id:100001,fromId:2}, {stick:false});
  assert.equal(rows().at(-1).id,50049);
  for(let i=0;i<10;i++) await ctx.loadOlder(h);
  assert.equal(rows()[0].id,49450);
  for(let i=0;i<12;i++) await ctx.loadNewer(h);
  assert.ok(rows().length <= 200);
  assert.ok(rows().every((m,i,a) => !i || m.id === a[i-1].id+1));
  ctx.returnToLatest(live);
  assert.equal(rows().at(-1).id,100001);
  assert.equal(rows()[0].id,99951);
});

test('from the first row to the live page without duplicates or losing the top boundary', async () => {
  const {ctx,h,rows} = fixture();
  await ctx.seekHistory(h,1,()=>true);
  assert.equal(rows()[0].id,1);
  assert.equal(await ctx.loadOlder(h),false);
  await ctx.seekHistory(h,99905,()=>true);
  assert.equal(rows().at(-1).id,100000);
  assert.equal(rows().length,146);
  assert.equal(new Set(rows().map(m=>m.id)).size,146);
  assert.ok(await ctx.loadOlder(h));
});

test('a late jump, missing row or failed request leaves the current history intact', async () => {
  const {ctx,h,errors} = fixture();
  const live = h.map.get(1);
  let current = true;
  const jump = ctx.seekHistory(h,3,()=>current);
  current = false;
  assert.equal(await jump,null);
  ctx.Api.get = async () => [];
  assert.equal(await ctx.seekHistory(h,4,()=>true),false);
  ctx.Api.get = async () => { throw Error('Нет связи'); };
  assert.equal(await ctx.seekHistory(h,5,()=>true),null);
  assert.deepEqual(errors,['Нет связи']);
  assert.equal(live.length,50);
  assert.equal(live[0].id,99951);
});

test('scrolling up from latest bounds rendering, preserves the live tail and can resume downward', async () => {
  const {ctx,h,rows} = fixture();
  for(let i=0;i<8;i++) await ctx.loadOlder(h);
  assert.equal(rows()[0].id,99551);
  assert.ok(rows().length <= 200);
  for(let i=0;i<6;i++) await ctx.loadNewer(h);
  assert.equal(rows().at(-1).id,100000);
  assert.ok(rows().length <= 200);
  assert.ok(rows().every((m,i,a) => !i || m.id === a[i-1].id+1));
});

test('reconnect refreshes the selected range and keeps the last page available', async () => {
  const {ctx,h,rows} = fixture();
  await ctx.seekHistory(h,50000,()=>true);
  const old = rows();
  await ctx.loadHistory(h);
  assert.ok(rows().some(m => m.id === 50000));
  assert.notEqual(rows(),old);
  ctx.returnToLatest(h.map.get(1));
  assert.equal(rows().at(-1).id,100000);
});

test('a deleted first visible message keeps the neighbouring history on reconnect', async () => {
  const {ctx,h,rows} = fixture();
  await ctx.seekHistory(h,50000,()=>true);
  h.anchor = () => ({ dataset: { msgId: '50000' } });
  const get = ctx.Api.get;
  ctx.Api.get = async path => (await get(path)).filter(m => m.id !== 50000);
  await ctx.loadHistory(h);
  assert.ok(rows().some(m => m.id === 50001));
  assert.ok(!rows().some(m => m.id === 50000));
  assert.equal(await ctx.seekHistory(h,50000,()=>true),false);
  assert.ok(rows().some(m => m.id === 49999));
});

test('an edit and deletion while the older page is loading win over the snapshot', async () => {
  const {ctx,h,rows} = fixture();
  await ctx.seekHistory(h,50000,()=>true);
  const get = ctx.Api.get;
  ctx.Api.get = async path => {
    const page = await get(path);
    if (path.includes('?after=')) {
      ctx.replaceEditedMessage(h.map.get(1),{id:50001,editedAt:42});
      rows().splice(rows().findIndex(m => m.id === 50002),1);
    }
    return page;
  };
  await ctx.loadHistory(h);
  assert.equal(rows().find(m => m.id === 50001).editedAt,42);
  assert.ok(!rows().some(m => m.id === 50002));
});

test('older edits cannot overwrite a more recent decrypted message', async () => {
  const {ctx,h,rows} = fixture();
  await ctx.seekHistory(h,50000,()=>true);
  const live = h.map.get(1);
  const old = ctx.replaceEditedMessage(live,{id:50000,editedAt:22});
  const current = ctx.replaceEditedMessage(live,{id:50000,editedAt:33});
  old.plain = {text:'late'};
  assert.equal(ctx.replaceEditedMessage(live,{id:50000,editedAt:22}),null);
  assert.equal(ctx.historyMessage(live,50000),current);
  assert.ok(rows().includes(current));
  assert.equal(current.plain,null);
});

test('removing a room invalidates in-flight history even after a new invitation', async () => {
  const { ctx, h, errors } = fixture();
  ctx.roomConvOf = id => `room:${id}`;
  h.conv = ctx.roomConvOf(1);
  ctx.state.roomHistory = h.map;
  ctx.state.readMarks = new Map([[h.conv, 8]]);
  ctx.state.roomUnread = new Map([[1, 2]]);
  let resolveFirst;
  ctx.Api.get = () => new Promise(resolve => { resolveFirst = resolve; });
  let decrypted = 0;
  ctx.decryptMessages = async page => { decrypted += page.length; };
  const pending = ctx.loadHistory(h);
  ctx.discardRoomHistory(1);
  assert.equal(h.map.has(1), false);
  assert.equal(ctx.state.roomUnread.has(1), false);
  assert.equal(ctx.state.readMarks.has(h.conv), false);
  ctx.Api.get = async () => [{ id: 105 }];
  await ctx.loadHistory(h);
  resolveFirst([{ id: 99 }]);
  await pending;
  assert.equal(decrypted, 1);
  assert.equal(h.map.get(1).length, 1);
  assert.equal(h.map.get(1)[0].id, 105);
  assert.deepEqual(errors, []);
});

test('while reading old history a burst of new messages keeps the tail bounded and reachable', async () => {
  const {ctx,h,rows} = fixture();
  const live = h.map.get(1);
  await ctx.seekHistory(h,50000,()=>true);
  const box = {stick:false};
  for(let id=100001;id<=100600;id++) ctx.addLiveMessage(h,{id,fromId:2},box);
  assert.ok(live.length<=200);
  assert.ok(rows().some(m=>m.id===50000));
  ctx.addLiveMessage(h,{id:100601,fromId:1},box);
  assert.equal(box.stick,true);
  assert.equal(rows().at(-1).id,100601);
});
