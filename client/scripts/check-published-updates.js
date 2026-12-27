'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../package.json');
const { fetchSignedManifest, signedManifestUpdateInfo, updateInfoMatchesSignedManifest } = require('../update-signature');

// A correct manifest alone doesn't tell us whether the public file server
// serves that installer. Stream each response without running or keeping it.
async function checkDownload(base, file) {
  const response = await fetch(new URL(file.url, base + '/'), {
    redirect: 'error',
    signal: AbortSignal.timeout(5 * 60_000),
    headers: { 'Accept-Encoding': 'identity' }
  });
  const length = response.headers.get('content-length');
  if (response.status !== 200 || !response.body || (length !== null && Number(length) !== file.size)) {
    await response.body?.cancel();
    throw new Error(`${file.url}: HTTP ${response.status}, expected ${file.size} bytes, got ${length}`);
  }
  const hash = crypto.createHash('sha512');
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > file.size) throw new Error('Oversized update: ' + file.url);
    hash.update(chunk);
  }
  if (bytes !== file.size || hash.digest('base64') !== file.sha512) {
    throw new Error('Published update differs from the package: ' + file.url);
  }
  console.log(`✔ ${file.url}: ${bytes} bytes, SHA-512 OK`);
}

async function checkPublishedUpdates(version, root) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a desktop release version');
  const feeds = [
    ['win', 'latest.yml', [`Sozvon-Setup-${version}.exe`]],
    ['mac', 'latest-mac.yml', ['arm64', 'x64'].flatMap(arch =>
      ['zip', 'dmg'].map(ext => `Sozvon-${version}-${arch}.${ext}`))]
  ];
  for (const [platform, manifest, expected] of feeds) {
    const base = build[platform].publish[0].url;
    const text = await fetchSignedManifest(base, manifest);
    const info = signedManifestUpdateInfo(text);
    if (info.version !== version || text !== fs.readFileSync(path.join(root, platform, manifest), 'utf8') ||
        !updateInfoMatchesSignedManifest(info, text) || info.files.length !== expected.length ||
        !expected.every(name => info.files.some(file => file.url === name))) {
      throw new Error('Published manifest does not match the release: ' + manifest);
    }
    for (const file of info.files) await checkDownload(base, file);
  }
}

if (require.main === module) {
  const version = process.env.RELEASE_TAG?.replace(/^v/, '');
  function report(message) {
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, message);
  }
  checkPublishedUpdates(version, process.argv[2]).then(() => {
    report(
      `### Обновление в приложении · ${version}\n\n` +
      'Проверены подписи обеих лент и содержимое пяти файлов для Windows, Mac Intel и Apple Silicon. ' +
      'Проверка загрузки не подтверждает установку. Статус GitHub Latest ведётся отдельно.\n');
  }, error => {
    console.error(error);
    process.exitCode = 1;
    report('### Доставка обновления не подтверждена\n\n' +
      'Перед повтором сверьте обе ленты с исходной сборкой. Часть файлов уже может быть доступна пользователям.\n');
  }).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { checkPublishedUpdates, checkDownload };
