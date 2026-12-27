// Входящий звонок приходит на все устройства одного человека. После ответа
// на одном устройстве остальные обязаны перестать звонить, а не продолжать
// мигать «входящий».
const { befriend, register, js, waitFor, sleep, openClient, runTest } = require('./e2e-lib');

runTest(async () => {
  const a = await register('mda', 'Аня');
  const b = await register('mdb', 'Боря');
  await befriend(a, b);

  const winA = await openClient('mda', a);
  const winB1 = await openClient('mdb1', b);
  const winB2 = await openClient('mdb2', b);
  await sleep(800);

  await js(winA, `selectContact(${b.user.id}).then(() => startCall())`);
  await waitFor(winB1, `!document.getElementById('incoming').classList.contains('hidden')`, 'входящий на первом устройстве Б', 10000);
  await waitFor(winB2, `!document.getElementById('incoming').classList.contains('hidden')`, 'входящий на втором устройстве Б', 10000);
  console.log('✔ звонок пришёл на оба устройства Б');

  await js(winB1, 'acceptIncoming()');
  await waitFor(winA, `state.call?.phase === 'connected'`, 'Аня соединилась', 20000);
  await waitFor(winB1, `state.call?.phase === 'connected'`, 'первое устройство Б соединилось', 20000);
  await waitFor(winB2, `document.getElementById('incoming').classList.contains('hidden') && state.incoming === null`, 'второе устройство Б перестало звонить', 10000);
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
