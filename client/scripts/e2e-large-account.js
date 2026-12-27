const { api, js, openClient, runTest, waitFor } = require('./e2e-lib');

runTest(async () => {
  const { hub, room, peer } = JSON.parse(process.env.E2E_DIRECTORY);
  const login = await api('POST', '/login', { username: 'directory_reader', password: 'test-pass-1' });
  const win = await openClient('directory', login);
  await waitFor(
    win,
    'state.hubs.size === 1000 && state.rooms.size === 1119 && state.contacts.size === 5000',
    'все списки с сервера'
  );
  await js(
    win,
    `
    showFriendsTab('all');
    for (const id of ['local-find','friend-search']) {
      const input = document.getElementById(id);
      input.value = '@contact5000';
      input.dispatchEvent(new Event('input'));
    }
    true`
  );
  await waitFor(
    win,
    `!!document.querySelector('#friends-list [data-user="${peer}"]') &&
    !!document.querySelector('#contact-list [data-contact="${peer}"]')`,
    'последний друг и диалог'
  );
  console.log('✔ 5000 контактов через API, поиск по логину в друзьях и диалогах');
  await js(win, `document.getElementById('all-hubs').click();true`);
  await waitFor(win, "document.querySelectorAll('#catalog > div').length === 60", 'первая страница каналов');
  await js(
    win,
    `(async () => {
    const grid = document.getElementById('catalog');
    const deadline = performance.now() + 30000;
    let previous = 0;
    while (grid.children.length < 1000 && performance.now() < deadline) {
      if (previous !== grid.children.length) {
        previous = grid.children.length;
        grid.scrollTop = grid.scrollHeight;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const last = grid.lastElementChild;
    if (grid.children.length !== 1000 || last.querySelector('b').textContent !== 'Канал 1000')
      throw Error('Каталог остановился на ' + grid.children.length + ' / ' + last.textContent + ' scroll: ' + [grid.scrollTop, grid.scrollHeight, grid.clientHeight]);
    last.querySelector('button').click();
    return true;
  })()`
  );
  await waitFor(
    win,
    `state.view === ${hub} && !document.getElementById('directory').open`,
    'открытие последнего канала'
  );
  await js(
    win,
    `
    document.getElementById('local-find').value = 'Проект 120';
    document.getElementById('local-find').dispatchEvent(new Event('input'));
    true`
  );
  const result = `document.querySelector('#room-list [data-room="${room}"]')`;
  await waitFor(
    win,
    `!!${result} && document.querySelectorAll('#room-list .room-item').length === 1`,
    'поиск 120-й комнаты',
    5000
  );
  await js(win, `${result}.click();true`);
  await waitFor(win, `state.selectedRoomId === ${room}`, 'переход в последнюю комнату');
  console.log('✔ прокрутка до 1000-го канала, поиск и открытие 120-й комнаты');
});
