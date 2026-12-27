const assert = require('node:assert/strict');
const { api, register, js, openClient, runTest, waitFor, screenshot, sleep } = require('./e2e-lib');

runTest(async () => {
  const account = await register('layers', 'Илья');
  const hub = await api('POST', '/hubs', { name: 'Высота' }, account.token);
  const win = await openClient('layers', account);
  const run = script => js(win, script);
  const key = (key = 'Escape', shiftKey = false) => run(`document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', {key:'${key}', bubbles:true, cancelable:true, shiftKey:${shiftKey}}))`);
  const visible = () => run(`[...document.querySelectorAll('body > .modal:not(#settings), #directory[open]')]
    .filter(el => el.checkVisibility({visibilityProperty:true})).map(el => el.id || el.firstElementChild.className)`);
  await waitFor(win, `!!hubById(${hub.id}) && e2eeReady()`, 'профиль');
  await run(`openHub(${hub.id}); openHubSettings(${hub.id},'emojis'); true`);
  await waitFor(win, "!!document.querySelector('.hub-media-actions button')", 'редактор');
  await sleep(350);
  await screenshot(win, 'popup-settings');
  await run("document.querySelector('.hub-publish-row .gs-select').click(); true");
  assert(await run("!!document.querySelector('.gs-menu')"));
  await key();
  assert(await run("!document.querySelector('.gs-menu') && document.activeElement.matches('.gs-select')"));
  assert.deepEqual(await visible(), ['hub-settings']);
  const offset = await run(`(() => {
    const form = $('hs-body');
    form.style.maxHeight = '290px';
    form.scrollTop = 42;
    return form.scrollTop;
  })()`);
  assert(offset > 0);
  await run(`document.querySelector('.hub-media-actions button').click(); true`);
  await run(`(() => {
    const input = document.querySelector('.packs-card input[type=text]');
    input.focus();
    input.value = 'Совы';
    window.confirmResult = ask('Удалить набор «Совы»?', {title:'Удаление набора', danger:true, ok:'Удалить'});
    return true;
  })()`);
  assert.deepEqual(await visible(), ['dialog']);
  assert(await run("$('hub-settings').inert && $('sticker-packs').inert && document.activeElement === $('dialog-cancel')"));
  await key('Tab', true);
  assert.equal(await run('document.activeElement.id'), 'dialog-ok');
  await key('Tab');
  assert.equal(await run('document.activeElement.id'), 'dialog-cancel');
  await sleep(300);
  await screenshot(win, 'popup-confirm');
  await key();
  assert.equal(await run('window.confirmResult'), false);
  assert.deepEqual(await visible(), ['sticker-packs']);
  assert.equal(await run('document.querySelector(".packs-card input[type=text]").value'), 'Совы');
  await key();
  assert.deepEqual(await visible(), ['hub-settings']);
  assert.equal(await run("$('hs-body').scrollTop"), offset);
  await key();
  assert.deepEqual(await visible(), []);
  console.log('✔ Три уровня, переходы Tab и Shift+Tab, отмена и черновик');

  await run(`openSettings('profile'); true`);
  await waitFor(win, 'settingsOpen()', 'настройки');
  await run(`window.colorResult = askColor('#aabbcc'); true`);
  await sleep(100);
  await run(`window.nameResult = askText('Название канала', 'Высота'); true`);
  assert.match((await visible()).join(), /ask-text-card/);
  await key();
  assert.equal(await run('window.nameResult'), null);
  assert.deepEqual(await visible(), ['color-modal']);
  await key();
  assert.equal(await run('window.colorResult'), null);
  assert(await run('settingsOpen()'));
  await key();
  assert.equal(await run('settingsOpen()'), false);
  await run('window.forwardResult = pickForwardTarget(); true');
  await key();
  assert.equal(await run('window.forwardResult'), null);
  assert.deepEqual(await visible(), []);
  console.log('✔ Нативный ввод, цвет, настройки и отмена пересылки');

  await run(`$('all-hubs').click(); true`);
  await waitFor(win, "$('directory').open", 'список каналов');
  await run(`void ask('Продолжить?'); true`);
  assert.deepEqual(await visible(), ['dialog']);
  await key();
  assert.deepEqual(await visible(), ['directory']);
  await key();
  assert.deepEqual(await visible(), []);
  await run(`$('hub-invite').classList.remove('hidden'); true`);
  await run(`$('room-create').classList.remove('hidden'); true`);
  assert.deepEqual(await visible(), ['room-create']);
  await key();
  assert.deepEqual(await visible(), ['hub-invite']);
  await key();
  console.log('✔ Каталог каналов и открытие в обратном порядке разметки');

  const skins = await run(`(async () => {
    const result = {};
    for (const modal of document.querySelectorAll('body > .modal:not(#settings)')) {
      modal.classList.remove('hidden');
      await Promise.resolve();
      const outer = getComputedStyle(modal);
      const inner = getComputedStyle(modal.querySelector('.modal-card'));
      result[modal.id] = [outer.backgroundColor, outer.backdropFilter, inner.borderRadius, inner.backgroundImage];
      modal.classList.add('hidden');
      await Promise.resolve();
    }
    return result;
  })()`);
  assert(Object.keys(skins).length >= 24);
  for (const [id, skin] of Object.entries(skins)) {
    assert.deepEqual(skin.slice(0,3), ['rgba(16, 15, 28, 0.6)', 'none', '25px'], id);
    assert.deepEqual(skin, skins['sticker-packs'], id);
  }
  console.log('✔ Единое оформление окон', Object.keys(skins).length);
});
