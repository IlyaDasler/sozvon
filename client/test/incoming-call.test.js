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
    selectContact() {}, applyAudioState() {}, audioFlags: () => ({}), doNotDisturb: () => false,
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

test('При обрыве связи входящий гаснет локально без отказа на других устройствах', () => {
  const d = device();
  d.invite();
  d.disconnected(false);
  assertSilent(d);
  assert.deepEqual(d.sent, []);
});
