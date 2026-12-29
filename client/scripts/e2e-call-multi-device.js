// Входящий звонок приходит на все устройства одного человека.
// После ответа или отказа на одном устройстве остальные перестают звонить.
const { befriend, register, js, waitFor, sleep, openClient, runTest } = require('./e2e-lib');
const { openSecondDevice } = require('./second-device');

// Вторая сессия входит с собственным ключом устройства и получает отдельный токен.
// После каждого отказа немедленно звоним снова, чтобы поймать зависший статус «занят».
async function checkDecline(winA, winB1, a, b) {
  const second = await openSecondDevice(b.user.username);
  try {
    const first = code => js(winB1, code);
    const devices = [first, second.command];
    if (!(await first("Api.get('/sessions').then(rows => rows.length === 2)")))
      throw new Error('Для проверки отказа нужны две разные сессии Б');
    const incoming = `state.me.id === ${b.user.id} && state.incoming?.from.id === ${a.user.id} &&
      !document.getElementById('incoming').classList.contains('hidden') && !!tone.ctx`;
    const silent = `state.call === null && state.incoming === null &&
      document.getElementById('incoming').classList.contains('hidden') && !tone.ctx && !tone.timer`;
    const waitBoth = async (condition, label) => {
      const until = Date.now() + 8000;
      while (Date.now() < until) {
        const ok = await Promise.all(devices.map(read => read(condition)));
        if (ok.every(Boolean)) return;
        await sleep(100);
      }
      const state = await Promise.all(devices.map(read => read(`({
        incoming: !!state.incoming, hidden: document.getElementById('incoming').classList.contains('hidden'),
        call: !!state.call, tone: !!tone.ctx, timer: !!tone.timer
      })`)));
      throw new Error(label + ' ' + JSON.stringify(state));
    };
    await waitFor(winA, `isAvailable(state.contacts.get(${b.user.id}))`, 'Б в сети');
    for (const [index, device] of devices.entries()) {
      await js(winA, `selectContact(${b.user.id}).then(() => startCall())`);
      await waitFor(winA, '!!state.call?.callId && !!tone.ctx', 'исходящий вызов', 8000);
      const id = await js(winA, 'state.call.callId');
      await waitBoth(`${incoming} && state.incoming.callId === ${JSON.stringify(id)}`, 'Один вызов ожидается на обеих сессиях Б');
      await device("document.getElementById('decline-btn').click(); true");
      await waitFor(winA, `!state.call && !tone.ctx && !tone.timer &&
        document.getElementById('toast').textContent === END_REASONS.declined`, 'А увидела отказ', 5000);
      await waitBoth(silent, 'После отказа на устройстве ' + (index + 1) + ' входящий вызов остался активным');
      for (const read of devices) {
        if (await read(`loadNotifs().some(n => n.kind === 'missed') ||
          document.getElementById('toast').textContent.includes('Пропущенный звонок')`))
          throw new Error('Отклонённый вызов отмечен как пропущенный');
      }
    }
    console.log('✔ Отказ на каждом из двух устройств завершает звонок на обоих без ложных пропущенных');
  } finally {
    await second.close();
  }
}

runTest(async () => {
  const a = await register('mda', 'Аня');
  const b = await register('mdb', 'Боря');
  await befriend(a, b);

  const winA = await openClient('mda', a);
  const winB1 = await openClient('mdb1', b);
  await checkDecline(winA, winB1, a, b);
  const winB2 = await openClient('mdb2', b);
  await sleep(800);

  await js(winA, `selectContact(${b.user.id}).then(() => startCall())`);
  await waitFor(winB1, `!document.getElementById('incoming').classList.contains('hidden')`, 'входящий на первом устройстве Б', 10000);
  await waitFor(winB2, `!document.getElementById('incoming').classList.contains('hidden')`, 'входящий на втором устройстве Б', 10000);
  console.log('✔ звонок пришёл на оба устройства Б');

  await js(winB1, 'acceptIncoming()');
  await waitFor(winA, `state.call?.phase === 'connected'`, 'Аня соединилась', 20000);
  await waitFor(winB1, `state.call?.phase === 'connected'`, 'первое устройство Б соединилось', 20000);
  await waitFor(winB2, `document.getElementById('incoming').classList.contains('hidden') &&
    state.incoming === null && !tone.ctx && !tone.timer`, 'второе устройство Б перестало звонить', 10000);
  if (await js(winB2, "loadNotifs().some(n => n.kind === 'missed')"))
    throw new Error('Вызов, принятый на другом устройстве, отмечен как пропущенный');
  console.log('✔ после ответа на первом устройстве второе устройство перестало звонить');

  // Only the socket that answered owns the call, even when both devices stay signed in.
  const callId = await js(winB1,'state.call.callId');
  for (const [win, name] of [[winB2, 'второе'], [winB1, 'первое']]) {
    await js(win, 'window.__oldSocket = socket.ws; socket.ws.close(); true');
    await waitFor(win,'socket.ws !== window.__oldSocket && socket.ws?.readyState === 1', name+' устройство вернулось в сеть',10000);
    await waitFor(winB1, `state.call?.callId === ${JSON.stringify(callId)} && state.call.phase === 'connected' && !state.call.resumeTimer`,'сохранение звонка после обрыва',5000);
    if (await js(winB2, '!!state.call || !!state.incoming')) throw Error('Второе устройство перехватило звонок');
  }
  // Check decoded media, not just the call badge or a still-live track.
  for (const [win, peer] of [[winA,b.user.id],[winB1,a.user.id]]) {
    const received = `(async () => {
      const stats = await activeSession().peers.get(${peer}).link.pc.getStats();
      const audio = [...stats.values()].find(s => s.type === 'inbound-rtp' && s.kind === 'audio');
      return audio?.totalSamplesReceived || 0;
    })()`;
    const before = await js(win,received);
    await waitFor(win,`${received}.then(samples => samples > ${before} + 4800)`,'новый звук после переподключения',5000);
  }
  console.log('✔ После обрывов на резервном и активном устройстве тот же звонок передаёт звук в обе стороны');

  await js(winA, 'hangup(); true');
  await waitFor(winB1, 'state.call === null', 'звонок завершён у первого устройства', 10000);
  console.log('✔ звонок завершается штатно');
});
