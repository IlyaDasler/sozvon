// Читаемость подписей комнаты и сообщений при смене прозрачности.
const { api, register, js, sleep, openClient, runTest } = require('./e2e-lib');

runTest(async () => {
  const a = await register('ctr' + Date.now().toString(36).slice(-4), 'Аня');
  const hub = await api('POST', '/hubs', { name: 'Контраст' }, a.token);
  const room = await api('POST', '/rooms', { hubId: hub.id, name: 'Перепись населения', kind: 'text' }, a.token);
  const w = await openClient('ctr', a);
  await sleep(1200);
  await js(w, `openHub(${hub.id}); refreshRooms().then(()=>openRoom(${room.id})); true`);
  await sleep(900);
  await js(w, `(() => { const a=document.getElementById('room-message-input'); a.value='Проверка читаемости'; a.dispatchEvent(new Event('input',{bubbles:true})); document.getElementById('room-message-form').requestSubmit(); return true; })()`);
  await sleep(1200);
  await js(w, `(async () => { const m=[...state.roomHistory.get(${room.id})].at(-1); await toggleReaction(m,{kind:'room',roomId:${room.id}},'👍'); return true; })()`);
  await sleep(700);
  for (const alpha of [0, 21, 40]) {
    const labels = await js(w, `(() => {
      $('alpha').value='${alpha}';
      $('alpha').dispatchEvent(new Event('input'));
      return ['.room-row .name','#room-messages .msg-text','#room-messages .reaction-chip'].map(sel => {
        const node = document.querySelector(sel);
        if (!node?.offsetWidth) throw new Error('Не виден ' + sel);
        const context = document.createElement('canvas').getContext('2d');
        context.fillStyle = getComputedStyle(node).color;
        context.fillRect(0,0,1,1);
        return [...context.getImageData(0,0,1,1).data];
      });
    })()`);
    for (const [r,g,b,a] of labels) {
      if (a < 180 || 0.213*r + 0.715*g + 0.072*b < 155) throw Error('Тёмная подпись при прозрачности ' + alpha);
    }
  }
});
