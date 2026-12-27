// Свои звуки: файл вместо стандартного звука (звонок, уведомление, вход в голос…) — играет, переживает
// перезапуск, сбрасывается; слишком длинный файл не принимается.
// Запуск (сервер должен работать): npx electron scripts/e2e-custom-sounds.js [адрес сервера]
const { register, js, waitFor, sleep, openClient, screenshot, runTest } = require('./e2e-lib');

// WAV с синусом заданной длины — как будто человек выбрал свой файл
const wavFile = (seconds, name) => `(() => {
  const rate = 22050, n = Math.round(rate * ${seconds}), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 8) * 12000, true);
  return new File([buf], '${name}', { type: 'audio/wav' });
})()`;

runTest(async () => {
  const a = await register('snd', 'Илья');
  const win = await openClient('snd', a);
  const fallback = await js(win, `(async () => {
    const saved = window.AudioContext;
    const player = new Tone();
    try {
      window.AudioContext = undefined;
      const duration = await player.blip('notify', '', .08, 'classic');
      const buffer = await decodeSound(await (await fetch(soundPath('winter', 'notify'))).arrayBuffer());
      const previous = customSounds.get('notify');
      customSounds.set('notify', { name: 'test.wav', buffer });
      try {
        const custom = await player.blip('notify');
        return duration > 0 && custom > 0 && player.lastPlayed === 'custom:notify';
      } finally {
        if (previous) customSounds.set('notify', previous);
        else customSounds.delete('notify');
      }
    } finally {
      player.stopEffects();
      window.AudioContext = saved;
    }
  })()`);
  if (!fallback) throw new Error('Без Web Audio не играет встроенный или пользовательский сигнал');
  console.log('✔ Встроенный и свой звук без Web Audio');
  win.setContentSize(1280, 1080);
  await win.webContents.insertCSS('*{animation:none!important;transition:none!important}');
  await js(win, `openSettings('sound'); true`);
  await waitFor(win, `Boolean(document.querySelector('#custom-sounds [data-sound="notify"]'))`, 'список своих звуков в настройках');

  const cards = await js(win, `Array.from(document.querySelectorAll('#sound-packs label'), label =>
    [label.querySelector('b').textContent, label.querySelector('small').textContent])`);
  if (JSON.stringify(cards) !== JSON.stringify([['Классический', 'Мягкие переливы'], ['Новогодний', 'Звон колокольчиков']]))
    throw new Error('Изменились названия или подписи наборов звуков');

  await js(win, `document.querySelector('[data-sound="ring"] .icon-btn').click();true`);
  await waitFor(win, 'soundPreview.effect?.until > 0', 'начало предпросмотра');
  if (!(await js(win, '!!soundPreview.effect && soundPreview.effect.until - performance.now() > 2400'))) {
    throw new Error('Входящий сигнал обрезается в предпросмотре');
  }
  await js(win, `showSettingsTab('account'); true`);
  if (await js(win, '!!soundPreview.effect')) throw new Error('Звук предпросмотра не остановился');
  await js(win, `showSettingsTab('sound'); true`);

  // Свой звук уведомления: строка показывает имя файла, уведомление играет его
  await js(win, `saveCustomSound('notify', ${wavFile(1, 'дзынь.wav')}).then(() => true)`);
  await waitFor(win, `document.querySelector('#custom-sounds [data-sound="notify"]').textContent.includes('дзынь.wav')`, 'имя своего файла');
  await js(win, `tone.blip('notify').then(() => true)`);
  if ((await js(win, 'tone.lastPlayed')) !== 'custom:notify') throw new Error('Играет стандартный звук, а не свой');
  const winter = "document.querySelector('#sound-packs input[value=winter]').click(); true";
  const classic = "document.querySelector('#sound-packs input[value=classic]').click(); true";
  const setDay = day => js(win, `(() => {
    const current = Date.now;
    try {
      Date.now = () => new Date(2027, 0, ${day}).getTime();
      window.dispatchEvent(new Event('focus'));
    } finally { Date.now = current; }
    return true;
  })()`);
  const verifySeason = async (outfit, pack) => {
    const correct = await js(win, `(() => {
      const rail = getComputedStyle($('rail-home')).backgroundImage.includes('winter.svg');
      const owl = getComputedStyle(document.querySelector('#auth-mascot .sovon'), '::after').backgroundImage.includes('winter.svg');
      return rail === ${outfit} && owl === ${outfit} && soundPack === '${pack}' &&
        document.querySelector('#sound-packs input:checked').value === soundPack &&
        customSounds.has('notify');
    })()`);
    if (!correct) throw new Error('Праздничное оформление ' + outfit + ', ожидался набор ' + pack);
  };
  await setDay(10);
  await verifySeason(true, 'winter');
  await js(win, `$('sound-packs').closest('.set-block').scrollIntoView({block:'start'});
    document.querySelector('#settings .set-body').scrollTop-=10; true`);
  await sleep(250);
  await screenshot(win, 'winter-default');
  await setDay(11);
  await verifySeason(false, 'classic');
  await screenshot(win, 'after-holidays');
  if (await js(win, "store.get(soundKey('pack')) != null")) throw new Error('Автоматический набор записался как ручной');
  await js(win, `tone.blip('join').then(() => true)`);
  if ((await js(win, 'tone.lastPlayed')) !== 'classic:join') throw new Error('Свой звук попал не туда');
  console.log('✔ свой звук уведомления играет вместо стандартного, остальные — свои');

  await js(win, classic);
  await setDay(10);
  await verifySeason(true, 'classic');
  await js(win, "localStorage.removeItem(soundKey('pack')); loadCustomSounds().then(() => true)");
  await verifySeason(true, 'winter');
  await js(win, winter);
  await setDay(11);
  await verifySeason(false, 'winter');
  await setDay(10);
  console.log('✔ Автоматическая смена, сохранение каждого ручного выбора и личного файла');
  await js(win, `$('sound-packs').closest('.set-block').scrollIntoView({block:'start'});
    document.querySelector('#settings .set-body').scrollTop-=10; true`);
  await sleep(500);
  await screenshot(win, 'winter-sounds');
  await js(win, "tone.blip('notify').then(() => true)");
  if (await js(win, "tone.lastPlayed !== 'custom:notify'")) throw new Error('Выбор набора перекрыл свой файл');
  const cancelled = await js(win, `(async () => {
    const probe = new Tone();
    probe.loop('ring');
    probe.stop();
    await builtInSound('winter', 'ring');
    await new Promise(resolve => setTimeout(resolve, 20));
    return probe.ctx === null && probe.timer === null && !probe.lastPlayed;
  })()`);
  if (!cancelled) throw new Error('После сброса звонка запустился отложенный сигнал');
  await js(win, "tone.loop('ring'); true");
  await waitFor(win, "tone.lastPlayed === 'winter:ring' && tone.timer !== null", 'зимний звонок');
  await js(win, "tone.stop(); $('sound-pack-demo').click(); $('sound-pack-demo').click(); true");
  if (await js(win, '!!soundPreview.effect')) throw new Error('Демо не остановилось');
  await js(win, `$('sound-pack-demo').click();
    $('sound-pack-demo').closest('.set-block').querySelector('.collapse-head').click(); true`);
  if (await js(win, '!!soundPreview.effect')) throw new Error('Демо играет после сворачивания');
  await js(win, "$('sound-pack-demo').closest('.set-block').querySelector('.collapse-head').click(); true");
  await js(win, "$('sound-pack-demo').click(); true");
  await waitFor(win, "soundPreview.lastPlayed === 'winter:notify'", 'демо проигрывает оригинал, а не личный файл');
  await js(win, classic);
  if (await js(win, "!!soundPreview.effect || soundPack !== 'classic'")) throw new Error('Смена набора не прервала демо');
  await js(win, winter);
  console.log('✔ оба набора, воспроизведение звонка, демо и приоритет личного файла');

  // Переживает перезапуск
  await js(win, 'location.reload(); true');
  await sleep(800);
  await waitFor(win, `document.getElementById('conn-dot').classList.contains('ok') && customSounds.has('notify')`, 'свои звуки после перезапуска');
  await js(win, `tone.blip('notify').then(() => true)`);
  if ((await js(win, 'tone.lastPlayed')) !== 'custom:notify') throw new Error('Свой звук пропал после перезапуска');
  console.log('✔ свой звук сохраняется после перезапуска');

  if (await js(win, "soundPack !== 'winter'")) throw new Error('Набор не сохранился');
  // Сброс возвращает сигнал из текущего набора.
  const err = await js(win, `saveCustomSound('ring', ${wavFile(40, 'песня.wav')}).then(() => '', (e) => e.message)`);
  if (!/30 секунд/.test(err)) throw new Error(`Длинный файл принят: «${err}»`);
  await js(win, `openSettings('sound'); true`);
  await waitFor(win, `Boolean(document.querySelector('#custom-sounds [data-sound="notify"] .sound-reset'))`, 'кнопка «Из набора»');
  await js(win, `document.querySelector('#custom-sounds [data-sound="notify"] .sound-reset').click(); true`);
  await waitFor(win, `!customSounds.has('notify')`, 'свой звук сброшен');
  await js(win, `tone.blip('notify').then(() => true)`);
  if ((await js(win, 'tone.lastPlayed')) !== 'winter:notify') throw new Error('После сброса не играет новогодний звук');
  await js(win, classic);
  await js(win, "tone.blip('notify').then(() => true)");
  if (await js(win, "tone.lastPlayed !== 'classic:notify'")) throw new Error('Классический звук не вернулся');
  console.log('✔ длинный файл не принимается, «Из набора» возвращает звук приложения');
  const reused = await js(win, `(() => {
    const ctx = tone.effect.ctx;
    for (let i = 0; i < 50; i++) tone.blip('notify', undefined, 0);
    return tone.effect.ctx === ctx;
  })()`);
  if (!reused) throw new Error('Серия уведомлений создаёт лишние аудиовыходы');
  await js(win, `saveCustomSound('notify', ${wavFile(1, 'личный.wav')})`);
  const scoped = await js(win, `(() => {
    const base = Api.base;
    const original = soundKey('notify');
    try {
      Api.base = 'https://other.invalid';
      return soundKey('notify') !== original;
    } finally { Api.base = base; }
  })()`);
  if (!scoped) throw new Error('Серверы с одинаковыми ID делят настройки звуков');
  await js(win, winter);
  await js(win, `(async () => {
    const file = ${wavFile(1, 'отложенный.wav')};
    const data = await file.arrayBuffer();
    const key = soundKey('join');
    let resume;
    const save = saveCustomSound('join', {
      name: file.name, size: file.size, arrayBuffer: () => new Promise(resolve => { resume = resolve; })
    });
    await logout();
    resume(data);
    await save;
    if (await soundsStore('readonly', store => store.get(key))) throw new Error('Файл записан после выхода');
  })()`);
  if (await js(win, "soundPack !== 'classic' || !!tone.effect || customSounds.size || $('custom-sounds').textContent.length")) {
    throw new Error('После выхода остался звук предыдущего профиля');
  }
  console.log('✔ один аудиовыход на серию уведомлений, звуки очищаются при выходе');
});
