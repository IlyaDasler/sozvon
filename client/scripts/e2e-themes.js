const { register, js, waitFor, sleep, openClient, showE2EWindow, runTest } = require('./e2e-lib');

runTest(async () => {
  const a = await register('th' + Date.now().toString(36).slice(-4), 'Аня');
  const w = await openClient('th', a);
  w.setSize(1424, 835);
  showE2EWindow(w);
  w.webContents.setBackgroundThrottling(false);
  await sleep(700);

  await js(w, `openSettings('look'); true`);
  await waitFor(w,"$('alpha').offsetWidth > 0",'ползунок прозрачности');
  await js(w,`(() => {
    const root = document.documentElement;
    const change = (id, value) => {
      const field = $(id);
      if (field.type === 'checkbox') field.checked = value;
      else field.value = value;
      field.dispatchEvent(new Event('input'));
    };
    change('alpha', 25);
    change('type-size', 16);
    change('blur', 12);
    change('adapt',false);
    change('calm',true);
    if (!root.classList.contains('calm') || root.classList.contains('adaptive') ||
        root.style.getPropertyValue('--blur') !== '12px' || root.style.getPropertyValue('--opacity') !== '75%' ||
        root.style.getPropertyValue('--fs-body') !== '16px' || !store.get('studioLook',{}).calm) throw Error('Настройки оформления');
    $('appearance-reset').click();
    if (root.classList.contains('calm') || !root.classList.contains('adaptive') ||
        store.get('studioLook',{}).alpha !== 21 || $('type-size').value !== '14') throw Error('Сброс оформления');
    return true;
  })()`);
});
