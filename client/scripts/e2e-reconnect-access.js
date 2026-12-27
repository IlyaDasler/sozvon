const { api, befriend, js, openClient, register, runTest, waitFor } = require('./e2e-lib');

runTest(async () => {
  const owner = await register('synca', 'Администратор');
  const user = await register('syncb', 'Участник');
  await befriend(owner, user);
  const hub = await api('POST', '/hubs', { name: 'Проект' }, owner.token);
  const base = '/hubs/' + hub.id;
  const membership = base + '/members/' + user.user.id;
  await api('POST', base + '/invites', { userIds: [user.user.id] }, owner.token);
  await api('POST', '/hub-invites/' + hub.id + '/accept', null, user.token);
  const room = await api('POST', '/rooms', { name: 'Контроль', kind: 'text', hubId: hub.id }, owner.token);
  const role = hub.roles.find((r) => (r.perms & 768) === 768);
  const assign = (roleId) => api('PUT', membership + '/role', { roleId }, owner.token);
  await assign(role.id);
  const win = await openClient('syncb', user);
  const canEdit = `canManagePacks(hubById(${hub.id})) && roleOf(roomById(${room.id}),state.me.id)?.id===${role.id}`;
  const publisher = "document.querySelector('#hs-body .hub-publisher')";
  await waitFor(win, canEdit, 'получение роли перед обрывом');
  await js(win, `openHub(${hub.id});selectRoom(${room.id});openHubSettings(${hub.id},'emojis');true`);
  await waitFor(win, '!!' + publisher, 'форма публикации до обрыва');
  // No events reach the renderer while the admin changes the role.
  await js(win, 'socket.close();true');
  await assign(0);
  await js(win, 'socket.connect();true');
  await waitFor(
    win,
    `!canManagePacks(hubById(${hub.id})) && !roleOf(roomById(${room.id}),state.me.id)`,
    'синхронизация роли'
  );
  await waitFor(
    win,
    '!' + publisher + " && !document.getElementById('hub-settings').classList.contains('hidden')",
    'отзыв прав в открытых настройках после обрыва',
    3000
  );
  console.log('✔ После обрыва связи форма публикации закрылась при отзыве прав');
  await assign(role.id);
  await waitFor(win, `(${canEdit}) && !!${publisher}`, 'повторная выдача права');
  // Responses collected before removal must not overwrite live revocation.
  await js(
    win,
    `(() => {
    const get=Api.get;
    window.__pending=0;
    const pause=new Promise(resolve=>window.__release=resolve);
    Api.get=async function(path,...args) {
      const value=await get.call(this,path,...args);
      if (['/hubs','/rooms','/rooms/${room.id}/messages','/unread'].includes(path)) { window.__pending++; await pause; }
      return value;
    };
    window.__done=Promise.all([refreshHubs(),refreshRooms(),loadHistory(roomHistory(${room.id})),refreshUnread()]).finally(()=>{Api.get=get});
    return true;
  })()`
  );
  await waitFor(win, 'window.__pending===4', 'снимки списков до исключения');
  await api('DELETE', membership, null, owner.token);
  const removed = `!hubById(${hub.id}) && !roomById(${room.id}) && state.view==='home' && document.getElementById('hub-settings').classList.contains('hidden')`;
  await waitFor(win, removed, 'исключение по событию');
  if (!(await js(win, `(async()=>{window.__release();await window.__done;return ${removed}})()`)))
    throw Error('Запоздалый ответ вернул удалённый канал или комнату');
  if (await js(win, `state.roomHistory.has(${room.id}) || state.roomUnread.has(${room.id}) || state.readMarks.has(roomConvOf(${room.id}))`))
    throw Error('Запоздалый ответ вернул историю или счётчик исключённой комнаты');
  console.log('✔ Запоздалые ответы не возвращают исключённый канал, комнаты, историю и счётчики');
});
