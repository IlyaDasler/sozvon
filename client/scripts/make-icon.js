// npm run icon — один исходник для упаковщика, окон, вкладки и трея.
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

// Rasterize the same vector eyes used by the animated mascot, including at tray sizes.
async function withEyes(root,win,file,centres) {
  const base=nativeImage.createFromPath(path.join(root,file));
  const {width,height}=base.getSize();
  const mask=await win.webContents.executeJavaScript(`(async()=>{
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('width',${width});
    svg.setAttribute('height',${height});
    svg.append(document.querySelector('.sovon-defs defs').cloneNode(true));
    for (const [x,y,scale] of ${JSON.stringify(centres)}) {
      const iris=document.querySelector('.sovon-iris').cloneNode(true);
      iris.setAttribute('transform','translate('+x+' '+y+') rotate(7) scale('+scale+')');
      svg.append(iris);
    }
    const canvas=document.createElement('canvas');
    canvas.width=${width};canvas.height=${height};
    const image=new Image();
    image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await image.decode();
    canvas.getContext('2d').drawImage(image,0,0);
    return canvas.toDataURL();
  })()`);
  const pixels=base.toBitmap(),overlay=nativeImage.createFromDataURL(mask).toBitmap();
  if (overlay.length!==pixels.length) throw Error('Unexpected image size');
  for (let i=0;i<overlay.length;i+=4) {
    const alpha=overlay[i+3]/255;
    if (alpha) for(let j=0;j<4;j++) pixels[i+j]=Math.min(255,Math.round(pixels[i+j]*(1-alpha)+overlay[i+j]));
  }
  return nativeImage.createFromBitmap(pixels,{width,height});
}

app.whenReady().then(async () => {
  const root = path.join(__dirname, '..');
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await win.loadURL('data:text/html,<div id="auth-mascot"></div>');
  await win.webContents.executeJavaScript(fs.readFileSync(path.join(root,'renderer/mascot.js'),'utf8'));
  const owl=await withEyes(root,win,'build/sovon.png',[[416,708,1.14],[823,708,1.14]]);
  const studio=await withEyes(root,win,'renderer/studio/owl.png',[[449,545,1],[803,591,1]]);
  fs.writeFileSync(path.join(root,'renderer/studio/owl-icon.png'),studio.toPNG());
  win.destroy();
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
