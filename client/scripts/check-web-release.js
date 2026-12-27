'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');

const types = {
  '.html': ['text/html'],
  '.js': ['text/javascript', 'application/javascript'],
  '.mjs': ['text/javascript', 'application/javascript'],
  '.css': ['text/css'],
  '.wasm': ['application/wasm'],
  '.png': ['image/png'],
  '.jpg': ['image/jpeg'],
  '.svg': ['image/svg+xml'],
  '.webp': ['image/webp'],
  '.woff2': ['font/woff2'],
  '.wav': ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave']
};

async function read(url, mime, maxBytes) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { 'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache' }
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== 200 || !mime.includes(type) || !response.body ||
      Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error(`${url.pathname}: HTTP ${response.status}, ${type}, expected ${mime.join(' or ')} up to ${maxBytes} bytes`);
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > maxBytes) throw new Error('Oversized response: ' + url.pathname);
    chunks.push(chunk);
  }
  return { data: Buffer.concat(chunks), headers: response.headers };
}

async function checkWebRelease(base, renderer = path.resolve(__dirname, '../renderer')) {
  const origin = new URL(base);
  if (origin.href !== origin.origin + '/' ||
      (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1'))) {
    throw new Error('Expected an HTTPS origin or a loopback test server');
  }
  async function checkMarker() {
    const { data, headers } = await read(new URL('/.release', origin), ['text/plain'], 64);
    if (data.toString().replace(/\r?\n$/, '') !== 'v' + version) {
      throw new Error('Unexpected /.release, expected v' + version);
    }
    if (!headers.get('cache-control')?.split(',').some(v => v.trim().toLowerCase() === 'no-store')) {
      throw new Error('Missing Cache-Control: no-store on /.release');
    }
  }

  await checkMarker();
  // Check the actual landing URL. Go redirects /index.html to /.
  const files = fs.readdirSync(renderer, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && Object.hasOwn(types, path.extname(file.name)))
    .map(file => path.relative(renderer, path.join(file.parentPath, file.name)).split(path.sep).join('/'));
  if (!files.includes('index.html') || !files.includes('app.js') || !files.includes('web-refresh.js')) {
    throw new Error('Incomplete local web client');
  }
  async function checkFile(name) {
    const ext = path.extname(name);
    const expected = fs.readFileSync(path.join(renderer, name));
    const url = new URL(name === 'index.html' ? '/' : '/' + name.split('/').map(encodeURIComponent).join('/'), origin);
    // Git may check out text files with CRLF on Windows.
    const text = ['.html', '.js', '.mjs', '.css', '.svg'].includes(ext);
    const { data } = await read(url, types[ext], expected.length * (text ? 2 : 1));
    const lf = buf => buf.toString('latin1').replace(/\r\n/g, '\n');
    if (!data.equals(expected) && !(text && lf(data) === lf(expected))) {
      throw new Error('Published web file differs from checkout: ' + name);
    }
  }
  for (let i = 0; i < files.length; i += 4) {
    await Promise.all(files.slice(i, i + 4).map(checkFile));
  }
  await checkMarker();
  console.log(`✔ Веб-клиент v${version} · ${files.length} файлов · ${origin.origin}`);
}

if (require.main === module) {
  checkWebRelease(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { checkWebRelease };
