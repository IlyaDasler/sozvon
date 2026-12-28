// Переключатели Chromium для всего приложения — их же включают сквозные тесты, чтобы мерить то, что получит человек.
// disable-accelerated-video-encode: на части ПК (замер на ПК разработки, Electron 45) опрос аппаратного кодировщика
// в начале звонка трижды роняет процесс видеокарты, и Chromium отключает её всему приложению — интерфейс без
// ускорения, свой захват экрана не принимается. Трансляцию и камеру мы и так кодируем программно (VP9/VP8).
function applyChromiumFlags(app) {
  app.commandLine.appendSwitch('disable-accelerated-video-encode');
  // Классические скроллбары вместо системных оверлейных: их можно оформлять и укорачивать
  // On Windows a covered WebContentsView can remain on the VK poster
  // without painting frames or receiving input even with backgroundThrottling off.
  const disabled = ['OverlayScrollbar'];
  if (process.platform === 'win32') disabled.push('CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-features', disabled.join(','));
}

module.exports = { applyChromiumFlags };
