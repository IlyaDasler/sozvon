const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '../renderer', name), 'utf8');
const app = source('app.js');
const audio = source('call.js');
const from = { id: 21, displayName: 'Анна' };

// Настоящие обработчики WebSocket, диалога и Tone. Вместо аудиоустройств и сети — заглушки.
function device() {
  const elements = new Map();
  const sent = [], notifications = [], toasts = [];
  const timers = new Set();
  const state = { incoming: null, call: null, room: null, contacts: new Map([[from.id, from]]) };
  const ctx = {
    state, sent, notifications, toasts, timers, performance,
    $(id) {
      if (!elements.has(id)) {
        const classList = new Set(['hidden']);
        classList.remove = classList.delete;
        elements.set(id, { classList, focus() {}, replaceChildren() {} });
      }
      return elements.get(id);
    },
    window: {}, net: {}, renderConnDot() {}, onVoiceSocketStatus() {},
    fillAvatar() {}, renderChatHeader() {}, renderVoice() {}, renderContacts() {}, renderRail() {},
    selectContact() {}, applyAudioState() {}, audioFlags: () => ({}), doNotDisturb: () => false, isAvailable: () => true,
    leaveRoomVoice() { state.room = null; },
    newSession: () => ({ async start() {}, addPeer() {}, close() { this.closed = true; } }),
    notify: (_, name, options) => notifications.push([name, options.kind]),
    toast: message => toasts.push(message),
    socket: { send: msg => sent.push(msg) },
    soundPack: 'default', soundPath: (_, kind) => kind, soundLevel: () => 1,
    signalOutput: () => ({ playFile: async () => 1, close() { this.state = 'closed'; } }),
    setTimeout(callback) { timers.add(callback); return callback; },
    clearTimeout: callback => timers.delete(callback),
  };
  vm.runInNewContext([
    audio.slice(audio.indexOf('class Tone {'), audio.indexOf('class LevelMeter')),
    'this.tone = new Tone();',
    app.slice(app.indexOf('const END_REASONS ='), app.indexOf('function applyAudioState()')),
    'this.disconnected = ({' + app.slice(app.indexOf('onStatus(ok) {'), app.indexOf('onDeleted: deletedAt')) + '}).onStatus;',
    source('dialog.js'),
  ].join('\n'), ctx);
  ctx.invite = (callId = 'a', group = false) => ctx.handleEvent({ type: 'call:incoming', callId, from, group });
  ctx.end = (reason, callId = 'a') => ctx.handleEvent({ type: 'call:ended', callId, reason });
  return ctx;
}

function assertSilent(d) {
  assert.equal(d.state.incoming, null);
  assert.ok(d.$('incoming').classList.has('hidden'));
  assert.equal(d.tone.ctx, null);
  assert.equal(d.tone.timer, null);
  assert.equal(d.timers.size, 0);
  assert.deepEqual(d.notifications, []);
  assert.deepEqual(d.toasts, []);
}

test('Отказ на первом устройстве останавливает повтор звонка на обоих без пропущенного', async () => {
  const first = device(), second = device();
  first.invite();
  second.invite();
  await new Promise(resolve => setImmediate(resolve));
  const output = second.tone.ctx;
  assert.equal(second.timers.size, 1);
  first.declineIncoming();
  assert.equal(first.sent[0].type, 'call:decline');
  for (const d of [first, second]) {
    d.end('declined');
    d.end('declined');
    assertSilent(d);
  }
  assert.equal(output.state, 'closed');
  assert.deepEqual(second.sent, []);
});

test('Ответ на другом устройстве при загрузке сигнала не оставляет таймер или уведомление', async () => {
  const d = device();
  d.invite('a', true);
  d.end('answered-elsewhere');
  await new Promise(resolve => setImmediate(resolve));
  assertSilent(d);
});

test('Повтор приглашения и события предыдущего звонка не мешают новому. Неотвеченный отмечен один раз', () => {
  const d = device();
  d.invite('b');
  const output = d.tone.ctx;
  d.invite('b');
  d.end('declined');
  d.end('answered-elsewhere');
  assert.equal(d.state.incoming.callId, 'b');
  assert.equal(d.tone.ctx, output);
  assert.deepEqual(d.sent, []);
  d.end('timeout', 'b');
  d.end('timeout', 'b');
  assert.deepEqual(d.notifications, [[from.displayName, 'missed']]);
});

test('Отклонение закрывает только вопрос о выходе из голосовой и не покидает комнату', async () => {
  const d = device();
  const room = d.state.room = {};
  d.invite();
  const answer = d.acceptIncoming();
  d.end('declined');
  assert.ok(d.$('dialog').classList.has('hidden'));
  d.closeDialog(true);
  await answer;
  assert.equal(d.state.room, room);
  assert.deepEqual(d.sent, []);
  assertSilent(d);
  d.invite();
  const retry = d.acceptIncoming();
  const unrelated = d.ask('Другой вопрос');
  d.end('declined');
  assert.ok(!d.$('dialog').classList.has('hidden'));
  d.closeDialog(true);
  assert.equal(await unrelated, true);
  await retry;
});

test('Другое устройство успело ответить во время запроса микрофона', async () => {
  const d = device();
  let release;
  const session = { start: () => new Promise(resolve => { release = resolve; }), close() { this.closed = true; } };
  d.newSession = () => session;
  d.invite();
  const answer = d.acceptIncoming();
  d.end('answered-elsewhere');
  release();
  await answer;
  assert.equal(session.closed, true);
  assert.equal(d.state.call, null);
  assert.deepEqual(d.sent, []);
  assertSilent(d);
});

test('Отмена ответа во время запроса микрофона отклоняет приглашение на обоих устройствах', async () => {
  for (const group of [false, true]) {
    const first = device(), second = device();
    let release;
    const session = { start: () => new Promise(resolve => { release = resolve; }), close() { this.closed = true; } };
    first.newSession = () => session;
    first.invite('a', group);
    second.invite('a', group);
    const answer = first.acceptIncoming();
    first.hangup();
    release();
    await answer;
    assert.equal(session.closed, true);
    assert.deepEqual(first.sent.map(m => [m.type, m.callId]), [['call:decline', 'a']]);
    for (const d of [first, second]) {
      d.handleEvent({ type: 'call:ended', callId: 'a', reason: 'answered-elsewhere', decision: 'declined' });
      assert.equal(d.state.call, null);
    }
    // У отменившего остаётся одиночный сигнал завершения, у другого — тишина.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(first.tone.lastPlayed, 'default:end');
    first.tone.stopEffects();
    assertSilent(first);
    assertSilent(second);
  }
});

test('После отправленного ответа трубка завершает звонок даже до первого звука', async () => {
  const d = device();
  d.invite();
  await d.acceptIncoming();
  d.hangup();
  assert.deepEqual(d.sent.map(m => [m.type, m.callId]), [['call:accept', 'a'], ['call:hangup', 'a']]);
  assert.equal(d.state.call, null);
});

test('Запоздалый отказ не обрывает разговор. Настоящее завершение и отказ в восстановлении действуют', async () => {
  for (const resume of [false, true]) {
    const d = device();
    d.invite();
    await d.acceptIncoming();
    const call = d.state.call;
    call.phase = 'connected';
    call.connectedAt = Date.now();
    d.end('declined');
    d.end('answered-elsewhere');
    d.end('hangup', 'other');
    assert.equal(d.state.call, call);
    if (resume) d.resumeCall();
    d.end(resume ? 'answered-elsewhere' : 'hangup');
    assert.equal(d.state.call, null);
    assert.equal(call.session.closed, true);
  }
});

test('Звонящий по-прежнему видит отказ', () => {
  const d = device();
  d.newCall(from, 'a', 'calling');
  d.end('declined');
  assert.equal(d.state.call, null);
  assert.deepEqual(d.toasts, ['Собеседник отклонил звонок']);
});

test('Быстрый повтор после отмены до номера звонка не наследует старый номер или отказ', async () => {
  for (const result of ['call:ringing', 'call:unavailable']) {
    const d = device();
    d.state.selectedId = from.id;
    await d.startCall();
    d.hangup();
    await d.startCall();
    const next = d.state.call;
    d.handleEvent({ type: result, callId: 'old', reason: 'busy', to: from.id });
    assert.equal(d.state.call, next);
    assert.equal(next.callId, null);
    assert.deepEqual(d.sent.map(m => m.type), result === 'call:ringing'
      ? ['call:invite', 'call:hangup', 'call:invite'] : ['call:invite', 'call:invite']);
    if (result === 'call:ringing') assert.equal(d.sent[1].callId, 'old');
    d.handleEvent({ type: 'call:ringing', callId: 'new', to: from.id });
    d.end('hangup', 'old');
    assert.equal(d.state.call.callId, 'new');
    d.hangup();
    assert.equal(d.sent.at(-1).callId, 'new');
  }
});

test('При обрыве связи входящий гаснет локально без отказа на других устройствах', () => {
  const d = device();
  d.invite();
  d.disconnected(false);
  assertSilent(d);
  assert.deepEqual(d.sent, []);
});

test('Отмена от звонящего гасит входящий на обоих устройствах и учитывается как один пропущенный', async () => {
  for (const d of [device(), device()]) {
    d.invite();
    await new Promise(resolve => setImmediate(resolve));
    d.end('hangup');
    d.end('hangup');
    assert.equal(d.state.incoming, null);
    assert.equal(d.tone.ctx, null);
    assert.equal(d.tone.timer, null);
    assert.deepEqual(d.notifications, [[from.displayName, 'missed']]);
    assert.deepEqual(d.sent, []);
  }
});

test('Отменённый исходящий без номера не блокирует новый вызов после переподключения', async () => {
  const d = device();
  d.state.selectedId = from.id;
  await d.startCall();
  d.hangup();
  d.disconnected(false);
  await d.startCall();
  assert.deepEqual(d.sent.map(m => m.type), ['call:invite', 'call:invite']);
  d.handleEvent({ type: 'call:ringing', callId: 'new', to: from.id });
  assert.equal(d.state.call.callId, 'new');
});
