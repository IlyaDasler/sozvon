(() => {
  const match = /^\/(?:stickers|addstickers)\/([a-z0-9_]{1,64})\/?$/i.exec(location.pathname);
  if (!match) return;
  const original = document.querySelector('.stickerpack-install a[href^="tg://addstickers"], .tgme_page_action a');
  if (!original || document.getElementById('sozvon-pack')) return;
  const link = document.createElement('a');
  link.id = 'sozvon-pack';
  link.href = 'sozvon-stickers://addstickers?set=' + match[1];
  link.textContent = 'Добавить в Созвон';
  link.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;padding:12px 20px;margin:8px 6px;border-radius:24px;color:#271c30;background:linear-gradient(115deg,#ffe0b6,#ffae9e);font:bold 15px/20px system-ui;text-decoration:none;white-space:nowrap';
  if (original.parentElement?.classList.contains('stickerpack-install')) original.parentElement.style.flexWrap = 'wrap';
  original.after(link);
})();
