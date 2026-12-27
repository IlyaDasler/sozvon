'use strict';
const { packName } = require('./renderer/pack-link');

class CatalogError extends Error {}

function describe(html, slug) {
  const marker = /<div\s+id="vue-sticker-pack"[^>]*>/.exec(html)?.[0] || '';
  const attr = name => new RegExp('data-' + name + '="([^"]*)"').exec(marker)?.[1];
  const id = attr('object-id') || '';
  const count = Number(attr('total'));
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id) || attr('link')?.toLowerCase() !== slug.toLowerCase()) {
    throw new CatalogError('Набор не найден в каталоге tlgrm.ru. Проверьте ссылку.');
  }
  if (!Number.isInteger(count) || count < 1 || count > 120) throw new CatalogError('Поддерживаются наборы от 1 до 120 стикеров.');
  const prefix = '/_/stickers/' + id.slice(0, 3) + '/' + id.slice(3, 6) + '/' + id + '/';
  if (attr('is-animated') !== 'false' || !html.includes('href="' + prefix + '1.webp"')) {
    throw new CatalogError('Этот формат пока не поддерживается. Выберите статический набор WebP.');
  }
  const title = /<span class="stickerpack-header__title__name"[^>]*>([^<]{1,150})</.exec(html)?.[1];
  return { name: title?.trim().replaceAll('&amp;', '&').replaceAll('&quot;', '"').slice(0, 80) || slug, prefix, count };
}

async function read(path, signal, budget) {
  const response = await fetch('https://tlgrm.ru' + path, {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(18000)])
  });
  if (!response.ok) throw new CatalogError('Каталог tlgrm.ru не вернул набор целиком. Проверьте ссылку или повторите позже.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    budget.left -= chunk.length;
    size += chunk.length;
    if (size > 1024 * 1024 || budget.left < 0) throw new CatalogError('Превышен размер файла или набора.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function loadPack(slug) {
  if (!slug || packName(slug) !== slug) throw new CatalogError('Некорректное имя набора.');
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]);
  const budget = { left: 32 * 1024 * 1024 };
  try {
    const html = await read('/stickers/' + slug, signal, budget);
    const { name, prefix, count } = describe(html.toString(), slug);
    const items = new Array(count);
    let next = 0;
    async function worker() {
      while (next < count) {
        const i = next++;
        const bytes = await read(prefix + (i + 1) + '.webp', signal, budget);
        if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP' ||
            bytes.readUInt32LE(4) + 8 !== bytes.length) throw new CatalogError('Некорректный файл в наборе.');
        items[i] = new Uint8Array(bytes);
      }
    }
    await Promise.all(Array.from({ length: Math.min(count, 4) }, worker));
    return { name, items };
  } finally { controller.abort(); }
}

function registerPacks(app, ipc, notify) {
  let pending = null;
  let busy = false;
  function accept(argv) {
    const slug = argv.map(value => packName(value, true)).find(Boolean);
    if (!slug) return;
    pending = slug;
    notify();
  }
  accept(process.argv);
  app.on('open-url', (event, url) => {
    if (!packName(url, true)) return;
    event.preventDefault();
    accept([url]);
  });
  app.on('second-instance', (_, argv) => accept(argv));
  ipc.on('stickers:ready', () => {
    if (!pending) return;
    const slug = pending;
    pending = null;
    notify(slug);
  });
  ipc.handle('stickers:import', async (_, slug) => {
    if (busy) return { error: 'Дождитесь загрузки предыдущего набора.' };
    busy = true;
    try { return await loadPack(slug); }
    catch (err) {
      return { error: err instanceof CatalogError ? err.message : 'Не удалось загрузить набор с tlgrm.ru. Проверьте подключение и повторите.' };
    } finally { busy = false; }
  });
}

module.exports = { describe, loadPack, registerPacks };
