// Рисует иконку приложения (build/icon.png, 512×512) из renderer/logo.svg — она уходит в установщик.
// Значок в трее (assets/tray.png, 32×32) берётся из renderer/logo-owl.png: у совы нет плашки, так она
// читается и на тёмной, и на светлой панели задач. Рисует сам Chromium, поэтому запуск — через Electron:
//   npm run icon   (то же, что npx electron scripts/make-icon.js)
// Готовые PNG лежат в репозитории; перерисовать нужно, только если поменяли logo.svg или logo-owl.png.
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const svg = fs.readFileSync(path.join(root, 'renderer', 'logo.svg'), 'utf8');

async function render(size) {
  const win = new BrowserWindow({
    show: false,
    width: size,
    height: size,
    useContentSize: true,
    frame: false,
    backgroundColor: '#00000000', // углы иконки прозрачные
    webPreferences: { offscreen: true },
  });
  await win.loadURL('about:blank');
  await win.webContents.executeJavaScript(`new Promise((done) => {
    document.body.style.cssText = 'margin:0;background:transparent';
    const img = new Image(${size}, ${size});
    img.style.display = 'block';
    img.onload = () => requestAnimationFrame(() => requestAnimationFrame(done));
    img.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}';
    document.body.append(img);
  })`);
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
  win.destroy();
  // Экран с масштабом 125% и т. п. даёт снимок крупнее — приводим к нужной стороне
  return image.getSize().width === size ? image : image.resize({ width: size, height: size, quality: 'best' });
}

app.whenReady().then(async () => {
  // Иконка приложения — из SVG: там плашка, она нужна установщику и ярлыку
  const big = await render(512);
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), big.toPNG());
  console.log('build/icon.png — 512×512');

  // Трей — сова без плашки: 32×32 хватает и для 100 %, и для 200 % масштаба
  const owl = nativeImage.createFromPath(path.join(root, 'renderer', 'logo-owl.png'));
  fs.writeFileSync(path.join(root, 'assets', 'tray.png'), owl.resize({ width: 32, height: 32, quality: 'best' }).toPNG());
  console.log('assets/tray.png — 32×32');
  app.exit(0);
});
