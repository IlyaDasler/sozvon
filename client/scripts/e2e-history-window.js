// Run via e2e-room-backfill-runner. The disposable SQLite fixture uses
// legacy text for volume. e2e-feed separately exercises encrypted pages.
const { api, js, openClient, runTest, waitFor } = require('./e2e-lib');

const checkHistory = require('./check-history-window');

runTest(async () => {
  const fixture = JSON.parse(process.env.E2E_HISTORY_ROWS);
  const login = await api('POST','/login',{username:'history_reader',password:'test-pass-1'});
  const win = await openClient('scale',login);
  await waitFor(win, 'state.rooms.has(' + fixture.roomId + ') && state.contacts.has(' + fixture.peer + ')','тестовая переписка');
  for (const kind of ['dm','room']) {
    const id = kind === 'dm' ? fixture.peer : fixture.roomId;
    await js(win, 'Promise.resolve(' + (kind === 'dm' ? 'selectContact' : 'selectRoom') + '(' + id + ')).then(()=>true)');
    await js(win, '(' + checkHistory.toString() + ')(' + JSON.stringify({ kind, id, first: fixture[kind] }) + ')');
    console.log('✔ ' + kind + ': 100 000 сообщений, два запроса к середине, прокрутка, первое и последнее, отмена перехода');
  }
});
