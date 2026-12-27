// Only loaded for an explicitly interactive run. The ordinary suite stays off the desktop.
const { js, waitFor, tilePlaying, sleep } = require('./e2e-lib');

module.exports = async function interactiveStories({story, winA, winB, r, a, inVoice, click, hidden, expect}) {
  await story('демонстрация экрана: окно выбора, режим, зритель видит, стоп', async () => {
    for (const w of [winA, winB]) await js(w, 'openHub(' + r.id + '); openRoom(' + r.voice + '); true');
    for (const w of [winA, winB]) await waitFor(w, inVoice + ' && state.room.session.peers.size === 1', 'оба в голосе', 20000);
    await js(winA, `store.set('screenTab', 'screen'); toggleScreen(); true`);
    await waitFor(winA, `document.querySelectorAll('#screen-sources .source.selected').length === 1 && !document.getElementById('screen-start').disabled`, 'окно выбора экрана', 8000);
    await js(winA, `document.querySelector('input[name="screen-mode"][value="720p90"]').click(); document.getElementById('screen-start').click(); true`);
    await waitFor(winA, 'Boolean(activeSession().local.tracks.screen)', 'показ начался', 8000);
    await waitFor(winB, `Boolean(document.querySelector('.tile[data-key="u${a.user.id}:screen"] .tile-watch'))`, 'приглашение смотреть', 10000);
    await js(winB, `document.querySelector('.tile[data-key="u${a.user.id}:screen"] .tile-watch').click(); true`);
    await waitFor(winB, tilePlaying(winB, `u${a.user.id}:screen`), 'зритель видит экран', 15000);
    await js(winA, `toggleScreen(); true`);
    await waitFor(winA, `!document.getElementById('screen-picker').classList.contains('hidden')`, 'окно управления показом', 3000);
    await js(winA, click('#screen-stop'));
    await waitFor(winB, `!document.querySelector('.tile[data-key="u${a.user.id}:screen"]')`, 'показ закончен', 8000);
    for (const w of [winA, winB]) await js(w, 'leaveRoomVoice(); true');
  });

  await story('цвет баннера: подсказка-карточка не остаётся на экране', async () => {
    winB.show(); // В скрытом окне браузер не доставляет движение мыши
    const mouse = (type, x, y) => winB.webContents.sendInputEvent(type === 'mouseMove' ? { type, x, y } : { type, x, y, button: 'left', clickCount: 1 });
    const hover = async () => {
      await js(winB, "openSettings('profile'); showSettingsTab('profile'); true");
      await sleep(200);
      const at = await js(winB, `(() => { const r = document.querySelectorAll('#banner-picker .color')[3].getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      mouse('mouseMove', at.x, at.y);
      await waitFor(winB, `!${hidden('banner-peek')}`, 'подсказка открылась', 2000);
      return at;
    };
    // Выбрали цвет и увели мышь
    const at = await hover();
    mouse('mouseDown', at.x, at.y);
    mouse('mouseUp', at.x, at.y);
    mouse('mouseMove', 20, 400);
    await sleep(200);
    expect(await js(winB, hidden('banner-peek')), 'после выбора цвета подсказка осталась');
    // Закрыли настройки, не уводя мышь
    await hover();
    await js(winB, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`);
    await sleep(100);
    expect(await js(winB, hidden('banner-peek')), 'подсказка пережила закрытие настроек');
    mouse('mouseMove', 20, 400);
  });

};
