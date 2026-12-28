const assert = require('node:assert/strict');
const { js, openClient, register, runTest, waitFor } = require('./e2e-lib');

runTest(async () => {
  const win = await openClient('events', await register('events', 'Анна'));
  await waitFor(win, 'e2eeReady()', 'готовность профиля');
  const result = await js(win, `(async () => {
    saveNotifs([]);
    $('notif-btn').click();
    for (let i = 1; i <= 10000; i++) {
      notify('Канал ' + i, 'Событие ' + i, {kind:'room', silent:true, open:{room:1, message:i}});
      if (i % 200 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    notify('Личное сообщение', 'Привет', {kind:'message', open:{contact:999999,message:10001}, silent:true});
    await new Promise(resolve => requestAnimationFrame(() => resolve()));
    const list = $('notif-list');
    const titles = Array.from(list.querySelectorAll('b'), b => b.textContent);
    list.scrollTop = list.scrollHeight;
    const fits = list.scrollWidth <= list.clientWidth + 1 && list.scrollTop > 0;
    closeNotifPanel();
    openNotifPanel();
    const read = loadNotifs().every(n => n.read);
    $('notif-clear').click();
    return {titles, fits, read, cleared: !list.childElementCount && !loadNotifs().length};
  })()`);
  assert.deepEqual(result.titles, ['Личные сообщения', ...Array.from({length: 50}, (_, i) => 'Канал ' + (10000 - i))]);
  assert.ok(result.fits && result.read && result.cleared, JSON.stringify(result));
});
