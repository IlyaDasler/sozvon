// Превью ссылки — в главном процессе приложения отправителя: переписка зашифрована, и сервер не должен
// знать, какими ссылками делятся. Страница грузится отсюда (без ограничений браузера на чужие сайты),
// а превью уходит внутри зашифрованного сообщения. Разбор страницы — тот же, что на сервере
// (там он остался для сообщений старых версий): пакеты сервера и приложения раздельные, поэтому это копия.

const TIMEOUT_MS = 5000;
const MAX_BYTES = 512 * 1024;
const MAX_OEMBED_BYTES = 64 * 1024;
const MAX_REDIRECTS = 3;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
const MAX_VIDEO_RANGE_BYTES = 16 * 1024 * 1024;
const VIDEO_IDLE_MS = 15000;
const VIDEO_REQUEST_MS = 90000;

const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { Readable } = require('node:stream');

const blockedIPv6 = new net.BlockList();
for (const subnet of [
  ['::', 96], ['::ffff:0:0', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
  ['2001::', 32], ['2001:2::', 48], ['2001:10::', 28], ['2001:20::', 28], ['2001:db8::', 32],
  ['2002::', 16], ['3fff::', 20], ['fec0::', 10], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['100:0:0:1::', 64], ['5f00::', 16],
]) blockedIPv6.addSubnet(subnet[0], subnet[1], 'ipv6');

// Тесты поднимают сайт на 127.0.0.1 — им разрешаем, боевому приложению нет
const allowPrivate = () => process.env.LINK_PREVIEW_ALLOW_PRIVATE === '1';

function ipv4Private(ip) {
  const [a, b, c] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0) ||
    a >= 224
  );
}

/** IPv6, который нельзя запрашивать: mapped/compatible, ULA, link-local, multicast,
 *  Teredo/6to4/NAT64 и документационные диапазоны. */
function ipv6Blocked(host) {
  return blockedIPv6.check(host, 'ipv6');
}

/** Публичный ли адрес: не localhost, не домашняя сеть, не служебные диапазоны */
function isPublicAddress(ip) {
  if (net.isIPv4(ip)) return !ipv4Private(ip);
  if (!net.isIPv6(ip)) return false;
  return !ipv6Blocked(ip);
}

/** Адрес, для которого можно делать превью: только http/https и только наружу */
function previewableUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    if (!allowPrivate()) {
      const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      // Буквальный адрес проверяем сразу: имя вида localhost или 192.168.… внутрь не пускаем
      if (host === 'localhost' || host.endsWith('.localhost') || host === 'local' || host.endsWith('.local') ||
          host === 'internal' || host.endsWith('.internal') || host === 'lan' || host.endsWith('.lan') ||
          host === 'home.arpa' || host.endsWith('.home.arpa')) return null;
      if (net.isIP(host) && !isPublicAddress(host)) return null;
    }
    return url;
  } catch {
    return null;
  }
}

/** Имя может указывать на домашний адрес: смотрим, куда оно на самом деле ведёт */
async function hostIsPublic(url) {
  if (allowPrivate()) return true;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return isPublicAddress(host);
  const addresses = await dns.promises.lookup(host, { all: true }).catch(() => []);
  return addresses.length > 0 && addresses.every((a) => isPublicAddress(a.address));
}

/** Резолвит DNS ровно один раз и подключается к проверенному IP (защита от DNS rebinding). */
function safeLookup(hostname, options, callback) {
  if (allowPrivate()) return dns.lookup(hostname, options, callback);
  dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
      return callback(new Error('Адрес закрыт для предпросмотра'));
    }
    if (options?.all) return callback(null, addresses);
    const address = addresses[0];
    callback(null, address.address, address.family);
  });
}

/** fetch-подобный GET; lookup валидирует и закрепляет IP для самого сокета. */
function safeFetch(value, options = {}) {
  const url = new URL(value);
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method: 'GET',
      headers: options.headers,
      signal: options.signal,
      lookup: safeLookup,
    }, (response) => {
      // The Web adapter otherwise counts whole chunks against a byte watermark.
      resolve(new Response(Readable.toWeb(response, {
        strategy: { highWaterMark: 64 * 1024, size: chunk => chunk.byteLength },
      }), {
        status: response.statusCode || 502,
        headers: response.headers,
      }));
    });
    request.setTimeout(options.idleTimeout ?? TIMEOUT_MS, () => request.destroy(new Error('Время ожидания превью истекло')));
    request.once('error', reject);
    request.end();
  });
}

function limitedBody(body, maxBytes) {
  if (!body) return null;
  const reader = body.getReader();
  let total = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) return controller.close();
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return controller.error(new Error('Media preview exceeds size limit'));
        }
        controller.enqueue(value);
      } catch (error) { controller.error(error); }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}

function parseMediaRange(value) {
  if (!value) return null;
  const match = /^bytes=(\d+)-(\d*)$/i.exec(String(value).trim());
  if (!match) return false;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start + MAX_VIDEO_RANGE_BYTES - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || end - start + 1 > MAX_VIDEO_RANGE_BYTES) return false;
  return `bytes=${start}-${end}`;
}

function cancelResponseBody(response) {
  try {
    response?.body?.cancel()?.catch(() => {});
  } catch {}
}

// Chromium can fail to open MP4s with the index at EOF when bytes=N- is
// answered as a truncated file. Expose one seekable range, retaining the per-
// request cap. A seek cancels this reader before a later part is requested.
function videoParts(first, start, end, total, type, next) {
  const abort = new AbortController();
  let reader = first.getReader();
  let offset = start;
  return new ReadableStream({
    async pull(controller) {
      while (!abort.signal.aborted) {
        const { done, value } = await reader.read();
        if (abort.signal.aborted) return;
        if (!done) {
          offset += value.byteLength;
          if (offset > end + 1) {
            await reader.cancel().catch(() => {});
            throw new Error('Video range overflow');
          }
          controller.enqueue(value);
          return;
        }
        if (offset !== end + 1) throw new Error('Incomplete video range');
        if (offset === total) return controller.close();
        end = Math.min(offset + MAX_VIDEO_RANGE_BYTES, total) - 1;
        const part = await next(`bytes=${offset}-${end}`, abort.signal);
        if (abort.signal.aborted) return cancelResponseBody(part);
        if (part.status !== 206 || !part.body || part.headers.get('content-type') !== type ||
            part.headers.get('content-range')?.toLowerCase() !== `bytes ${offset}-${end}/${total}`) {
          cancelResponseBody(part);
          throw new Error('Invalid video continuation');
        }
        reader = part.body.getReader();
      }
    },
    cancel(reason) {
      abort.abort();
      return reader.cancel(reason);
    },
  }, { highWaterMark: 0 });
}

/** Download preview media only in the main process, pinning public DNS and rechecking every redirect. */
async function fetchPreviewAsset(value, kind, range, fetchImpl = safeFetch, hostCheck = hostIsPublic, cancel) {
  let url = previewableUrl(value);
  if (!url || !['image', 'video'].includes(kind)) return new Response(null, { status: 400 });
  const rangeHeader = kind === 'video' ? parseMediaRange(range) : range ? false : null;
  if (rangeHeader === false) return new Response(null, { status: 416 });
  const maxBytes = kind === 'image' ? MAX_IMAGE_BYTES : rangeHeader ? MAX_VIDEO_RANGE_BYTES : MAX_VIDEO_BYTES;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!(await hostCheck(url)) || cancel?.aborted) return new Response(null, { status: 403 });
      const headers = {
        'User-Agent': 'Mozilla/5.0 (compatible; SozvonPreview/1.0)',
        Accept: kind === 'image' ? 'image/avif,image/webp,image/png,image/jpeg,image/gif' : 'video/mp4,video/webm,video/ogg,video/quicktime,audio/mpeg,audio/mp4,audio/wav,audio/x-wav,audio/ogg,audio/flac',
      };
      if (rangeHeader) headers.Range = rangeHeader;
      // A playable range can take longer than a metadata lookup. safeFetch still enforces the socket idle timeout.
      const deadline = AbortSignal.timeout(kind === 'video' ? VIDEO_REQUEST_MS : TIMEOUT_MS);
      const upstream = await fetchImpl(url, { headers, redirect: 'manual',
        idleTimeout: kind === 'video' ? VIDEO_IDLE_MS : TIMEOUT_MS,
        signal: cancel ? AbortSignal.any([cancel, deadline]) : deadline });
      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get('location');
        cancelResponseBody(upstream);
        if (!location || hop === MAX_REDIRECTS) return new Response(null, { status: 502 });
        url = previewableUrl(new URL(location, url).toString());
        if (!url) return new Response(null, { status: 403 });
        continue;
      }
      const type = (upstream.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
      if (upstream.status !== 200 && !(upstream.status === 206 && rangeHeader)) {
        cancelResponseBody(upstream);
        if (upstream.status === 429) {
          const retry = upstream.headers.get('retry-after');
          return new Response(null, { status: 429, headers: {
            'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*',
            ...(/^\d{1,8}$/.test(retry) ? { 'Retry-After': retry } : {}),
          } });
        }
        return new Response(null, { status: 415 });
      }
      const imageTypes = new Set(['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']);
      const videoTypes = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime','audio/mpeg','audio/mp4','audio/wav','audio/x-wav','audio/ogg','audio/flac']);
      const allowedType = (kind === 'image' ? imageTypes : videoTypes).has(type);
      const length = upstream.headers.get('content-length');
      const size = length === null ? undefined : Number(length);
      const contentRange = upstream.headers.get('content-range') || '';
      const rangeMatch = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(contentRange);
      const [, start, end, total] = rangeMatch?.map(Number) || [];
      const validPartial = upstream.status === 206 && rangeHeader && rangeMatch &&
        Number.isSafeInteger(total) && start === Number(/^bytes=(\d+)/i.exec(rangeHeader)?.[1]) &&
        end >= start && end <= Number(/^bytes=\d+-(\d+)/i.exec(rangeHeader)?.[1]) &&
        end < total && (size === undefined || size === end - start + 1);
      if (!allowedType || !(upstream.status === 200 || validPartial) || (Number.isFinite(size) && size > maxBytes)) {
        upstream.body?.cancel().catch(() => {});
        return new Response(null, { status: 415 });
      }
      const responseHeaders = new Headers({
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=300',
        'Access-Control-Allow-Origin': '*',
      });
      if (kind === 'video') {
        responseHeaders.set('Accept-Ranges', 'bytes');
        if (validPartial && upstream.body && /^bytes=\d+-$/i.test(String(range).trim()) &&
            end - start + 1 === MAX_VIDEO_RANGE_BYTES && end + 1 < total && total - start <= MAX_VIDEO_BYTES) {
          responseHeaders.set('Content-Range', `bytes ${start}-${total - 1}/${total}`);
          responseHeaders.set('Content-Length', String(total - start));
          const body = videoParts(upstream.body, start, end, total, type,
            (part, signal) => fetchPreviewAsset(url.href, kind, part, fetchImpl, hostCheck, signal));
          return new Response(body, { status: 206, headers: responseHeaders });
        }
        for (const name of ['content-range', 'content-length']) {
          const header = upstream.headers.get(name);
          if (header && (name !== 'content-range' || validPartial) && (name !== 'content-length' || /^\d+$/.test(header))) responseHeaders.set(name, header);
        }
      } else if (Number.isFinite(size)) responseHeaders.set('Content-Length', String(size));
      return new Response(limitedBody(upstream.body, maxBytes), { status: upstream.status, headers: responseHeaders });
    }
  } catch {}
  return new Response(null, { status: 502 });
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…' };
const decodeEntities = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
const clean = (s, max) => {
  const text = decodeEntities(String(s || '')).replace(/\s+/g, ' ').trim();
  return text ? (text.length > max ? `${text.slice(0, max - 1)}…` : text) : null;
};

function metaTags(html) {
  const meta = {};
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attr = (name) => (new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag) || [])
      .slice(2)
      .find((v) => v !== undefined);
    const key = (attr('property') || attr('name') || '').toLowerCase();
    const content = attr('content');
    if (key && content !== undefined && !(key in meta)) meta[key] = content;
  }
  return meta;
}

/** Превью из HTML страницы: { url, title, description, image, siteName } или null, если заголовка нет */
function parsePreview(html, url) {
  const meta = metaTags(html);
  const title = clean(meta['og:title'] || meta['twitter:title'] || (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1], 200);
  if (!title) return null;
  let image = null;
  const rawImage = meta['og:image'] || meta['og:image:url'] || meta['twitter:image'];
  if (rawImage) {
    try {
      // Некоторые сайты экранируют адрес дважды (&amp;amp;) — раскрываем до конца
      const resolved = new URL(decodeEntities(decodeEntities(rawImage)), url);
      if (/^https?:$/.test(resolved.protocol)) image = resolved.toString();
    } catch {}
  }
  // Ссылка на само видео: многие сайты отдают её в og:video — тогда в чате можно играть файл напрямую
  let video = null;
  const rawVideo = meta['og:video:secure_url'] || meta['og:video:url'] || meta['og:video'] || meta['twitter:player:stream'];
  if (rawVideo) {
    try {
      const resolved = new URL(decodeEntities(rawVideo), url);
      if (/^https?:$/.test(resolved.protocol) && /\.(mp4|webm|ogv|m4v|mov|m3u8|mp3|wav|m4a|ogg|flac)(\?|#|$)/i.test(resolved.pathname)) video = resolved.toString();
    } catch {}
  }
  return {
    url,
    title,
    description: clean(meta['og:description'] || meta['twitter:description'] || meta.description, 300),
    image,
    video,
    siteName: clean(meta['og:site_name'], 80) || new URL(url).hostname.replace(/^www\./, ''),
  };
}

/** Ограничиваем тело до разбора, даже если сервер продолжает бесконечно его передавать. */
async function readLimitedBody(res, maxBytes) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (size < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - size;
      const chunk = Buffer.from(value.subarray(0, remaining));
      if (chunk.length) chunks.push(chunk);
      size += chunk.length;
      if (value.byteLength > remaining) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, size);
}

/** Читаем не больше MAX_BYTES и угадываем кодировку по заголовку или <meta charset> */
async function readHtml(res) {
  const body = await readLimitedBody(res, MAX_BYTES);
  const type = res.headers.get('content-type') || '';
  const charset = (/charset=["']?([\w-]+)/i.exec(type) || /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.subarray(0, 2048).toString('latin1')) || [])[1];
  try {
    return new TextDecoder(charset || 'utf-8').decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

/** YouTube не отдаёт обычную страницу для разбора: название и обложку берём у oEmbed */
async function youtubePreview(start, fetchImpl) {
  const host = start.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  let id = null;
  if (host === 'youtu.be') id = start.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'music.youtube.com') {
    if (start.pathname === '/watch') id = start.searchParams.get('v');
    else id = (/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/.exec(start.pathname) || [])[1] || null;
  }
  if (!id) return null;
  const res = await fetchImpl(`https://www.youtube.com/oembed?url=${encodeURIComponent(start.toString())}&format=json`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SozvonPreview/1.0)', Accept: 'application/json' },
  }).catch(() => null);
  let data = null;
  if (res?.ok) {
    try {
      data = JSON.parse((await readLimitedBody(res, MAX_OEMBED_BYTES)).toString('utf8'));
    } catch {}
  } else cancelResponseBody(res);
  if (!data?.title) return null;
  return {
    url: start.toString(),
    title: data.title,
    description: data.author_name ? `Канал: ${data.author_name}` : null,
    image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    siteName: 'YouTube',
  };
}

/** Превью страницы или null (ошибка сети, не HTML, нет заголовка) — тогда сообщение уйдёт без превью */
async function fetchPreview(value, fetchImpl = fetch) {
  const start = previewableUrl(value);
  if (!start) return null;
  let url = start;
  const request = fetchImpl === fetch ? safeFetch : fetchImpl;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      // Куда на самом деле ведёт имя, проверяем на каждом шаге: редирект тоже может увести внутрь
      if (!(await hostIsPublic(url))) return null;
      const res = await request(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SozvonPreview/1.0)', Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'ru,en;q=0.8' },
      });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400) {
        cancelResponseBody(res);
        if (!location || hop === MAX_REDIRECTS) return null;
        url = previewableUrl(new URL(location, url).toString());
        if (!url) return null;
        continue;
      }
      if (res.status !== 200 || !/text\/html|application\/xhtml/i.test(res.headers.get('content-type') || '')) {
        cancelResponseBody(res);
        break;
      }
      const parsed = parsePreview(await readHtml(res), start.toString());
      if (parsed) return parsed;
      break; // страница без заголовка (YouTube отдаёт заглушку) — пробуем oEmbed
    }
  } catch {}
  // Обычный разбор не вышел (YouTube отдаёт заглушку вместо страницы) — пробуем oEmbed
  return youtubePreview(start, request).catch(() => null);
}

module.exports = { parsePreview, previewableUrl, hostIsPublic, fetchPreview, fetchPreviewAsset, parseMediaRange };
