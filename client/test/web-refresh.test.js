const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../renderer/web-refresh'), 'utf8');

function page(initial, desktop = false) {
  const composer = () => ({ area: {}, files: [], pending: new Set(), drafts: new Map() });
  const tab = {
    stored: initial, release: 'v4.0.0', reloads: 0, requests: 0, state: {},
    dmComposer: composer(), roomComposer: composer(), AbortSignal,
    window: { desktop, addEventListener() {}, threadSendPending: () => tab.sending },
    document: {
      addEventListener() {}, getElementById: () => ({ value: tab.reply }),
      querySelector: selector => selector.includes('.modal') && tab.dialog,
      activeElement: { matches: () => tab.typing },
    },
    location: { reload() { tab.reloads++; } },
    sessionStorage: { getItem: () => tab.stored, setItem(_, value) { tab.stored = value; } },
    async fetch() {
      tab.requests++;
      return new Response(tab.release);
    },
    setInterval(fn) { tab.check = fn; },
  };
  vm.runInNewContext(source, tab);
  return tab;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('ignore fallback HTML and clear legacy HTML on the first valid web marker', async () => {
  const tab = page('<!DOCTYPE html>...');
  await settle();
  assert.equal(tab.stored, 'v4.0.0');
  for (const invalid of ['<!doctype html>', 'deploy', 'v4.0', 'v4.0.1\nv4.0.2', '']) {
    tab.release = invalid;
    await tab.check();
  }
  assert.equal(tab.stored, 'v4.0.0');
  assert.equal(tab.reloads, 0);
  assert.equal(page('v3.9.5', true).requests, 0);
});

test('do not refresh a busy tab or consume its pending update', async () => {
  for (const busy of [
    { state: { call: {} } }, { state: { room: {} } }, { state: { incoming: {} } },
    { reply: 'text' }, { sending: true }, { dialog: true }, { typing: true },
  ]) {
    const tab = page('v3.9.5');
    Object.assign(tab, busy);
    await settle();
    assert.equal(tab.stored, 'v3.9.5');
    assert.equal(tab.reloads, 0);
    Object.assign(tab, { state: {}, reply: '', sending: false, dialog: false, typing: false });
    await tab.check();
    await tab.check();
    assert.equal(tab.reloads, 1);
    assert.equal(tab.stored, 'v4.0.0');
  }
});

test('pending messages and files in background chats survive a web release', async () => {
  const tab = page('v3.9.5');
  tab.dmComposer.pending.add('dm:4');
  tab.roomComposer.drafts.set('room:1', { files: [{}] });
  await settle();
  assert.equal(tab.reloads, 0);
  tab.dmComposer.pending.clear();
  await tab.check();
  assert.equal(tab.reloads, 0);
  tab.roomComposer.drafts.clear();
  await tab.check();
  assert.equal(tab.reloads, 1);
});
