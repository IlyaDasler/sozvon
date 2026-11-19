// Проверка подписи манифеста обновления встроенным Ed25519-ключом.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const MAX_SIGNED_MANIFEST_BYTES = 256 * 1024;
const MAX_SIGNATURE_BYTES = 4096;

const PUBLIC_KEY = 'MCowBQYDK2VwAyEAg/ouJteuE7GgV+amIeKHxzzCit3ZKkX/K4Mxnk8kuU8=';
const publicKey = crypto.createPublicKey({
  key: Buffer.from(PUBLIC_KEY, 'base64'),
  format: 'der',
  type: 'spki',
});

async function fetchSignedManifest(baseUrl, name) {
  const manifestUrl = new URL(name, baseUrl.replace(/\/$/, '') + '/');
  const signatureUrl = new URL(name + '.sig', baseUrl.replace(/\/$/, '') + '/');
  const localHttpTest = process.env.SOZVON_UPDATE_TEST === '1' && ['localhost', '127.0.0.1'].includes(manifestUrl.hostname);
  if (manifestUrl.origin !== signatureUrl.origin || (manifestUrl.protocol !== 'https:' && !localHttpTest)) {
    throw new Error('Некорректный адрес списка обновлений');
  }
  const [manifestResponse, signatureResponse] = await Promise.all([
    fetch(manifestUrl, { signal: AbortSignal.timeout(10000), redirect: 'error' }),
    fetch(signatureUrl, { signal: AbortSignal.timeout(10000), redirect: 'error' }),
  ]);
  if (!manifestResponse.ok || !signatureResponse.ok) throw new Error('Не удалось проверить подпись обновления');
  const readLimited = async (response, maxBytes, error) => {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) throw new Error(error);
    if (!response.body?.getReader) throw new Error('Не удалось прочитать список обновлений');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new Error(error);
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, size);
  };
  const bytes = await readLimited(manifestResponse, MAX_SIGNED_MANIFEST_BYTES, 'Список обновлений слишком большой');
  const signature = await readLimited(signatureResponse, MAX_SIGNATURE_BYTES, 'Подпись списка обновлений слишком большая');
  if (!crypto.verify(null, bytes, publicKey, Buffer.from(signature.toString('utf8').trim(), 'base64'))) throw new Error('Подпись обновления неверна');
  return bytes.toString('utf8');
}

function manifestHashForFile(manifestText, fileName) {
  // latest.yml — контролируемый electron-builder формат. Разбираем только
  // секцию files, чтобы не подключать YAML-парсер с сетевым вводом.
  const lines = String(manifestText).split(/\r?\n/);
  let current = '';
  let inFiles = false;
  for (const line of lines) {
    if (/^files:\s*$/.test(line)) { inFiles = true; continue; }
    if (inFiles && /^\S/.test(line)) break;
    if (!inFiles) continue;
    const url = /^\s*-\s*url:\s*(.+?)\s*$/.exec(line);
    if (url) { current = path.basename(url[1].replace(/^['"]|['"]$/g, '')); continue; }
    const sha = /^\s*sha512:\s*(.+?)\s*$/.exec(line);
    if (sha && current === fileName) return sha[1].replace(/^['"]|['"]$/g, '');
  }
  return '';
}

function fileSha512Base64(filePath) {
  return crypto.createHash('sha512').update(fs.readFileSync(filePath)).digest('base64');
}

function verifyKeyHistorySignature(entryHash, signature) {
  try {
    return crypto.verify(null, Buffer.from(String(entryHash)), publicKey, Buffer.from(String(signature), 'base64'));
  } catch {
    return false;
  }
}

module.exports = { fetchSignedManifest, manifestHashForFile, fileSha512Base64, verifyKeyHistorySignature, PUBLIC_KEY };
