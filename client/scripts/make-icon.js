// npm run icon — один исходник для упаковщика, окон, вкладки и трея.
const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.whenReady().then(() => {
  const root = path.join(__dirname, '..');
  const owl = nativeImage.createFromPath(path.join(root, 'build', 'sovon.png'));
  const { width, height } = owl.getSize();
  if (owl.isEmpty() || Math.max(width, height) < 1024) throw Error('Нужен исходник Совона от 1024 px');
  for (const [file, size] of [
    ['build/icon.png', 1024],
    ['renderer/app-icon.png', 256],
    ['renderer/favicon.png', 48],
    ['assets/tray.png', 32],
    ['assets/tray-mac.png', 18],
    ['assets/tray-mac@2x.png', 36],
  ]) {
    const ratio = size / Math.max(width, height);
    const w = Math.round(width * ratio);
    const h = Math.round(height * ratio);
    const pixels = owl.resize({ width: w, height: h, quality: 'best' }).toBitmap();
    const square = Buffer.alloc(size * size * 4);
    const inset = Math.floor((size - h) / 2) * size + Math.floor((size - w) / 2);
    for (let y = 0; y < h; y++) pixels.copy(square, (inset + y * size) * 4, y * w * 4, (y + 1) * w * 4);
    const icon = nativeImage.createFromBitmap(square, { width: size, height: size });
    fs.writeFileSync(path.join(root, file), icon.toPNG());
    console.log(file, size);
  }
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
