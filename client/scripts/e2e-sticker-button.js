const { BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path');
const assert = require('node:assert/strict');
const { runTest } = require('./e2e-lib');
runTest(async () => {
  const win = new BrowserWindow({
    width: 1100,
    height: 500,
    useContentSize: true,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  const html =
    '<a class="stickerpack-install__btn" id="vue-install-button" rel="nofollow" target="_blank" href="tg://addstickers?set=shlya_2">Добавить в Telegram</a>';
  const link = html.match(/<a class="stickerpack-install__btn"[^>]+>[^<]+<\/a>/)[0];
  const script = fs.readFileSync(path.resolve(__dirname, '../extensions/stickers/button.js'), 'utf8');
  const base =
    '<html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><style>body{font-family:Arial}.stickerpack-install{align-items:center;display:flex;margin-bottom:32px}.stickerpack-install__btn{background:#27ae60;border-radius:4px;box-sizing:border-box;color:#fff;font-size:14px;font-weight:500;letter-spacing:.5px;line-height:14px;padding:16px 22px;text-transform:uppercase;white-space:nowrap}.stickerpack-install__stats{color:#595959;font-size:16px;padding-left:16px}</style><body><div class="stickerpack-install">' +
    link +
    '<div class="stickerpack-install__stats">Установок: 296 784</div></div></body></html>';
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(base));
  const js = (s) => win.webContents.executeJavaScript(s);
  await js('((location)=>{' + script + '})({pathname:"/stickers/shlya_2"})');
  for (const width of [980, 600, 360]) {
    await js('document.body.style.width="' + width + 'px"');
    const result = await js(
      '(()=>{const links=[...document.querySelectorAll("a")];return {links:links.map(e=>e.getAttribute("href")), rect:links.map(e=>e.getBoundingClientRect().toJSON())}})()'
    );
    assert.deepEqual(result.links, ['tg://addstickers?set=shlya_2', 'sozvon-stickers://addstickers?set=shlya_2']);
    const [a, b] = result.rect;
    assert(a.right <= b.left || a.bottom <= b.top);
    assert(b.right <= width + 8);
    assert(b.width > 0 && a.width > 0);
  }

});
