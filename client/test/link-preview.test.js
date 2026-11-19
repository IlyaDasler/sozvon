// Превью ссылки делает приложение отправителя (переписка зашифрована — сервер ссылок не видит).
// Разбор страницы тот же, что был на сервере: Open Graph или <title>, описание, картинка, сайт
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parsePreview, previewableUrl, fetchPreviewAsset, parseMediaRange } = require('../link-preview');

test('Open Graph: заголовок, описание, картинка по относительному адресу, название сайта', () => {
  const html = `<html><head>
    <meta property="og:title" content="Игра &laquo;Ночь&raquo;">
    <meta property="og:description" content="  Описание
      в две строки ">
    <meta property="og:image" content="/img/cover.png">
    <meta property="og:site_name" content="Steam">
    <title>Запасной</title></head></html>`;
  assert.deepEqual(parsePreview(html, 'https://store.example.com/app/1'), {
    url: 'https://store.example.com/app/1',
    title: 'Игра «Ночь»',
    description: 'Описание в две строки',
    image: 'https://store.example.com/img/cover.png',
    siteName: 'Steam',
    video: null,
  });
});

test('og:video: ссылка на само видео попадает в превью, чтобы в чате игралось напрямую', () => {
  const html = `<html><head>
    <meta property="og:title" content="Ролик">
    <meta property="og:video" content="https://cdn.example.com/game/trailer.mp4">
    </head></html>`;
  assert.equal(parsePreview(html, 'https://example.com/post').video, 'https://cdn.example.com/game/trailer.mp4');

  // Не видео — не подставляем: иначе в чате появится битый плеер
  const page = parsePreview('<html><head><meta property="og:title" content="Страница"><meta property="og:video" content="https://example.com/player"></head></html>', 'https://example.com/p');
  assert.equal(page.video, null);
});

test('без Open Graph — <title> и адрес сайта; без заголовка — превью нет; картинка только http(s)', () => {
  const p = parsePreview('<title>Просто страница</title><meta property="og:image" content="javascript:alert(1)">', 'https://www.ya.ru/x');
  assert.equal(p.title, 'Просто страница');
  assert.equal(p.siteName, 'ya.ru');
  assert.equal(p.image, null);
  assert.equal(parsePreview('<p>без заголовка</p>', 'https://a.b/'), null);
});

test('превью — только для http и https', () => {
  assert.ok(previewableUrl('https://ya.ru'));
  assert.equal(previewableUrl('file:///C:/secret.txt'), null);
  assert.equal(previewableUrl('javascript:alert(1)'), null);
});

test('приватные адреса не годятся для превью: внутрь домашней сети приложение не ходит', () => {
  const bad = [
    'http://127.0.0.1:3000/api/health', 'http://192.168.1.1/', 'http://10.0.0.5/', 'http://172.16.0.1/',
    'http://localhost/', 'http://router.local/', 'http://admin.internal/', 'http://nas.lan/', 'http://printer.home.arpa/',
  ];
  for (const url of bad) assert.equal(previewableUrl(url), null, url);
  assert.ok(previewableUrl('https://example.com/page'));
});

test('IPv4-mapped, 6to4, NAT64 и Teredo не обходят SSRF-фильтр', () => {
  const bad = [
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[::127.0.0.1]/',
    'http://[2002:7f00:1::]/',
    'http://[64:ff9b::7f00:1]/',
    'http://[2001:0:7f00:1::]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
    'http://[fec0::1]/',
  ];
  for (const url of bad) assert.equal(previewableUrl(url), null, url);
  assert.ok(previewableUrl('https://[2606:4700:4700::1111]/'));
});

test('Range для видео ограничен одним корректным диапазоном', () => {
  assert.equal(parseMediaRange('bytes=0-1023'), 'bytes=0-1023');
  assert.equal(parseMediaRange('bytes=100-'), 'bytes=100-16777315');
  assert.equal(parseMediaRange('bytes=-500'), false);
  assert.equal(parseMediaRange('bytes=0-99999999'), false);
  assert.equal(parseMediaRange('bytes=0-1,4-5'), false);
});

test('медиа прокси повторно проверяет редиректы и разрешает только растровые картинки', async () => {
  const previous = process.env.LINK_PREVIEW_ALLOW_PRIVATE;
  process.env.LINK_PREVIEW_ALLOW_PRIVATE = '1';
  try {
    const redirect = await fetchPreviewAsset('https://public.example/image', 'image', null, async () => new Response(null, {
      status: 302, headers: { Location: 'http://127.0.0.1/private.png' },
    }), async (url) => url.hostname !== '127.0.0.1');
    assert.equal(redirect.status, 403);
    const svg = await fetchPreviewAsset('https://public.example/image.svg', 'image', null, async () => new Response('<svg/>', {
      headers: { 'Content-Type': 'image/svg+xml' },
    }), async () => true);
    assert.equal(svg.status, 415);
    const image = await fetchPreviewAsset('https://public.example/image.png', 'image', null, async () => new Response('png', {
      headers: { 'Content-Type': 'image/png' },
    }), async () => true);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await image.text(), 'png');
  } finally {
    if (previous === undefined) delete process.env.LINK_PREVIEW_ALLOW_PRIVATE;
    else process.env.LINK_PREVIEW_ALLOW_PRIVATE = previous;
  }
});

test('медиа прокси отправляет ограниченный Range и отклоняет неподдерживаемый тип видео', async () => {
  const previous = process.env.LINK_PREVIEW_ALLOW_PRIVATE;
  process.env.LINK_PREVIEW_ALLOW_PRIVATE = '1';
  try {
    let seenRange;
    const response = await fetchPreviewAsset('https://cdn.example/clip.mp4', 'video', 'bytes=0-1023', async (_url, options) => {
      seenRange = options.headers.Range;
      return new Response('video', { status: 206, headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-4/5' } });
    }, async () => true);
    assert.equal(seenRange, 'bytes=0-1023');
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    const playlist = await fetchPreviewAsset('https://cdn.example/clip', 'video', null, async () => new Response('#EXTM3U', {
      headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
    }), async () => true);
    assert.equal(playlist.status, 415);
  } finally {
    if (previous === undefined) delete process.env.LINK_PREVIEW_ALLOW_PRIVATE;
    else process.env.LINK_PREVIEW_ALLOW_PRIVATE = previous;
  }
});
