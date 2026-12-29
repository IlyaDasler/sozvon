'use strict';

// Two disposable accounts on the local E2E server. Exercise the composer,
// logout, password login and bell without injecting messages or unread counts.
const assert = require('node:assert/strict');
const { session } = require('electron');
const { SERVER, befriend, register, js, waitFor, openClient, runTest } = require('./e2e-lib');
const { assertE2EServerAllowed } = require('./e2e-target-policy');

async function openLocal(name, account, peer) {
  const host = new URL(SERVER).host;
  session.fromPartition('e2e-' + name).webRequest.onBeforeRequest(({ url }, reply) => {
    const target = new URL(url);
    reply({ cancel: ['http:', 'https:', 'ws:', 'wss:'].includes(target.protocol) && target.host !== host });
  });
  const win = await openClient(name, null, undefined, { serverUrl:SERVER, waitReady:false });
  win.webContents.setAudioMuted(true);
  await js(win, "store.set('notify', { desktop:false, sound:false }); true");
  await signIn(win, account, peer);
  return win;
}

async function signIn(win, account, peer) {
  await waitFor(win, "!$('auth').classList.contains('hidden') && !$('auth-submit').disabled", 'форма входа');
  await js(win, `
    $('server-url').value = ${JSON.stringify(SERVER)};
    $('auth-username').value = ${JSON.stringify(account.user.username)};
    $('auth-password').value = 'test-pass-1';
    $('auth-form').requestSubmit(); true`);
  await waitFor(win, `state.me?.id === ${account.user.id} && $('conn-dot').classList.contains('ok') &&
    e2eeReady() && state.contacts.has(${peer})`, 'вход, ключ и контакт');
}

async function send(win, text) {
  await js(win, `$('message-input').value = ${JSON.stringify(text)}; $('message-form').requestSubmit(); true`);
  await waitFor(win, `[...document.querySelectorAll('#messages .msg-text')].at(-1)?.textContent === ${JSON.stringify(text)}`,
    'исходящее появилось у отправителя');
}

const direct = "loadNotifs().filter(n => n.kind === 'message')";
async function openBell(win, peer, count) {
  await waitFor(win, `state.unread.get(${peer}) === ${count} &&
    !$('notif-badge').classList.contains('hidden') && $('notif-badge').textContent === '1' &&
    ${direct}.length === 1 && ${direct}[0].open.contact === ${peer} &&
    ${direct}[0].open.message === unreadLatest.get('dm:${peer}')`, 'одна ссылка на последнее непрочитанное ЛС');
  await js(win, "$('notif-btn').click(); true");
  await waitFor(win, "$('notif-list').children.length === 1", 'один пункт в колокольчике');
  await js(win, "$('notif-list').firstElementChild.click(); true");
  await waitFor(win, `state.selectedId === ${peer} && !state.unread.has(${peer}) &&
    $('notif-badge').classList.contains('hidden')`, 'колокольчик открыл переписку и сбросил счётчики');
}

runTest(async () => {
  assertE2EServerAllowed(SERVER);
  const a = await register('relA', 'Анна');
  const b = await register('relB', 'Борис');
  await befriend(a, b);
  const alice = await openLocal('relA', a, b.user.id);
  const bob = await openLocal('relB', b, a.user.id);
  const texts = ['Моё до выхода', 'Ответ до выхода', 'Ответ во время выхода', 'Моё после входа'];
  await js(alice, `selectContact(${b.user.id}).then(() => true)`);
  await send(alice, texts[0]);
  await openBell(bob, a.user.id, 1);
  assert.equal(await js(alice, `${direct}.length`), 0, 'собственное ЛС попало в колокольчик');
  await js(alice, 'selectContact(null).then(() => true)');
  await send(bob, texts[1]);
  await waitFor(alice, `state.unread.get(${b.user.id}) === 1 && ${direct}.length === 1`, 'ответ до выхода');
  await js(alice, "$('logout-btn').onclick().then(() => true)");
  await waitFor(alice, `!Api.token && !state.me && !state.history.size && !$('auth').classList.contains('hidden')`,
    'выход очистил сеанс и историю в памяти');
  await send(bob, texts[2]);
  await waitFor(bob, `state.history.get(${a.user.id})?.length === 3`, 'третье сообщение сохранено');
  await signIn(alice, a, b.user.id);
  await openBell(alice, b.user.id, 2);
  const visible = "Array.from(document.querySelectorAll('#messages .msg-text'), el => el.textContent)";
  await waitFor(alice, `JSON.stringify(${visible}) === ${JSON.stringify(JSON.stringify(texts.slice(0, 3)))}`,
    'видны своё исходящее и оба ответа в исходном порядке');
  const incomingId = await js(alice, `state.history.get(${b.user.id})[2].id`);
  await send(alice, texts[3]);
  await waitFor(bob, `${visible}.at(-1) === ${JSON.stringify(texts[3])}`, 'доставка после повторного входа');
  for (const win of [alice, bob]) assert.deepEqual(await js(win, visible), texts);
  assert.deepEqual(await js(alice, `state.history.get(${b.user.id}).map(m => [m.fromId, !!m.enc])`),
    [a, b, b, a].map(account => [account.user.id, true]));
  assert.equal(await js(alice, `${direct}.length === 1 && ${direct}[0].open.message === ${incomingId} &&
    ${direct}[0].read && !state.unread.size && $('notif-badge').classList.contains('hidden')`), true,
    'исходящее после входа не должно заменять уведомление или поднимать счётчик');
  console.log('✔ История ЛС, исходящие и колокольчик после повторного входа');
});
