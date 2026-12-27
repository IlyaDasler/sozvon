// Геометрия настольного клиента. Не требует реальных устройств или рабочего аккаунта.
const assert = require('node:assert/strict');
const { js, register, runTest, openClient, sleep, screenshot } = require('./e2e-lib');

runTest(async () => {
  const account = await register('grid', 'Илья');
  const win = await openClient('grid', account);
  await win.webContents.insertCSS('*{animation:none!important;transition:none!important}');
  await js(win, `
    document.documentElement.classList.add('calm');
    $('sidebar-update-check').classList.remove('hidden');
    for(let id=1; id<=40; id++) state.hubs.set(id, {
      id, name:'Канал '+id, members:[], iconColor:['#675283','#86435a','#237477','#b56b4a','#456590'][id%5]
    });
    renderRail();
    true`);
  for (const [width, height, size] of [[1440,900,14],[1280,800,14],[1100,720,19],[960,620,19],[820,540,19]]) {
    win.setContentSize(width, height);
    await js(win, `document.documentElement.style.setProperty('--fs-body','${size}px'); window.studio.refresh();true`);
    await sleep(220);
    await js(win,`$('sidebar-update-check').classList.remove('hidden');true`);
    const bar = await js(win, `(() => {
      const bounds = node => node.getBoundingClientRect();
      const ctr = r => (r.top+r.bottom)/2;
      const boxes = [...document.querySelectorAll('.titlebar-brand,#nav-back,#nav-forward,#rail,#rail-home,#quick-hubs button,#all-hubs,#rail-add,#studio-tools button,#conn-dot')].map(bounds).filter(r=>r.width);
      const centers = boxes.map(ctr);
      const rail = bounds($('rail'));
      return {delta: Math.max(...centers)-Math.min(...centers), gaps:[rail.left-bounds($('nav-forward')).right,bounds($('studio-tools')).left-rail.right],
        y:bounds($('studio-tools')).top, count:$('quick-hubs').children.length, cropped:$('quick-hubs').scrollWidth-$('quick-hubs').clientWidth};
    })()`);
    console.log(width, JSON.stringify(bar));

    assert(bar.delta <= 1 && bar.gaps.every(g => g>=0) && bar.cropped <= 1, 'Нарушена сетка шапки');
    if (process.platform === 'win32') assert(bar.y >= 32, 'Шапка перекрыта кнопками окна');
    if (width >= 1280) assert.equal(bar.count, 10);
    if (width === 1440) {
      await screenshot(win,'studio-grid');
    }
    await js(win, `openSettings('account'); $('type-size').value='${size}';$('type-size').dispatchEvent(new Event('input'));true`);
    for (const page of ['account','profile','look','sound','notify','privacy','privacy/profile','privacy/contact','privacy/crypto','about','admin']) {
      const [tab, section] = page.split('/');
      await js(win, `showSettingsTab('${tab}', {loadAdmin:false,section:'${section || 'data'}'}); true`);
      await sleep(110);
      const result = await js(win, `(() => {
        const pane = document.querySelector('#settings .set-pane:not(.hidden)');
        const fails = [];
        if (pane.dataset.pane === 'privacy') {
          if (document.querySelector('#settings .set-foot').offsetHeight) fails.push('Лишняя кнопка сохранения');
          for (const icon of pane.querySelectorAll('.privacy-state-icon svg')) {
            if (icon.clientWidth > 24 || icon.clientHeight > 24) fails.push('Размер иконки шифрования');
          }
        }
        for (const group of pane.querySelectorAll('.collapse-inner,.set-block:not([data-collapse-ready]),.tf-step')) {
          const children = [...group.children].filter(c=>c.offsetHeight);
          for (let i=1;i<children.length;i++) {
            const gap = children[i].getBoundingClientRect().top-children[i-1].getBoundingClientRect().bottom;
            if(gap<9) fails.push([group.closest('.set-block').id,children[i].className,gap]);
          }
        }
        for(const node of pane.querySelectorAll('.set-block,.sound-row,.privacy-card,.row,.field,.btn')) {
          if(node.offsetWidth && node.scrollWidth>node.clientWidth+2) fails.push([node.id || node.className,node.scrollWidth-node.clientWidth]);
        }
        const body = document.querySelector('#settings .set-body');
        if(body.scrollWidth>body.clientWidth+1) fails.push(['body',body.scrollWidth-body.clientWidth]);
        return fails;
      })()`);
      assert.deepEqual(result, [], 'Отступы и ширина ' + width + ' ' + page + ' ' + JSON.stringify(result));
      if (page === 'account') {
        const gaps = await js(win, `['two-factor-section','e2ee-section','server-section','delete-account-section'].map(id=>{
          const block = $(id);
          const hint = block.querySelector('.hint-text');
          const actions = block.querySelector('.row');
          return actions.getBoundingClientRect().top - hint.getBoundingClientRect().bottom;
        })`);
        assert(gaps.every(gap => gap >= 11.9), 'Пояснение вплотную к кнопке ' + gaps);
        const enabledGap = await js(win, `(() => {
          state.me.twoFactor = true;
          renderTwoFactor();
          return $('tf-stop').getBoundingClientRect().top - $('tf-state').getBoundingClientRect().bottom;
        })()`);
        assert(enabledGap >= 11.9, 'Двухфакторный вход включён, отступ ' + enabledGap);
      }
      if (width === 1280 && (page === 'account' || page === 'sound')) {
        await js(win, `$('${page === 'account'?'two-factor-section':'custom-sounds'}').scrollIntoView({block:'start'});true`);
        await js(win, "document.querySelector('#settings .set-body').scrollTop-=14;true");
        await sleep(250);
        await screenshot(win,'studio-'+page);
      }
    }
    await js(win,'state.me.twoFactor = false; closeSettings(); true');
    await sleep(125);
  }
});
