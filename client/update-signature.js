// Проверка подписи манифеста обновления встроенным Ed25519-ключом.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const MAX_SIGNED_MANIFEST_BYTES = 256 * 1024;
const MAX_SIGNATURE_BYTES = 4096;
const SAFE_RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/;

async function readLimited(response, maxBytes, error) {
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
}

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
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('Не дождались ответа сервера')), 10_000);
  const responses = [];
  const cancelBodies = async () => {
    await Promise.allSettled(responses.map((response) => response.body?.cancel()));
  };
  try {
    const settled = await Promise.allSettled([
      fetch(manifestUrl, { signal: controller.signal, redirect: 'error' }),
      fetch(signatureUrl, { signal: controller.signal, redirect: 'error' }),
    ]);
    for (const result of settled) if (result.status === 'fulfilled') responses.push(result.value);
    const failed = settled.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    const [manifestResponse, signatureResponse] = responses;
    if (!manifestResponse.ok || !signatureResponse.ok) throw new Error('Не удалось проверить подпись обновления');
    const bytes = await readLimited(manifestResponse, MAX_SIGNED_MANIFEST_BYTES, 'Список обновлений слишком большой');
    const signature = await readLimited(signatureResponse, MAX_SIGNATURE_BYTES, 'Подпись списка обновлений слишком большая');
    if (!crypto.verify(null, bytes, publicKey, Buffer.from(signature.toString('utf8').trim(), 'base64'))) throw new Error('Подпись обновления неверна');
    return bytes.toString('utf8');
  } catch (error) {
    controller.abort();
    await cancelBodies();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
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

function signedManifestUpdateInfo(manifestText) {
  const lines = String(manifestText || '').split(/\r?\n/);
  const versionLine = lines.find((line) => /^version:\s*/.test(line));
  if (!versionLine) throw new Error('В подписанном манифесте нет версии');
  const unquote = (value) => String(value || '').trim().replace(/^(?:"(.*)"|'(.*)')$/, (_match, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
  const version = unquote(versionLine.replace(/^version:\s*/, ''));
  const filesLine = lines.findIndex((line) => /^files:\s*$/.test(line));
  if (!version || filesLine < 0) throw new Error('Подписанный манифест обновления некорректен');
  const files = [];
  let current = null;
  for (let i = filesLine + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line)) break;
    const url = /^\s+-\s+url:\s*(.*?)\s*$/.exec(line);
    if (url) {
      current = { url: unquote(url[1]), sha512: '', size: 0 };
      files.push(current);
      continue;
    }
    if (!current) continue;
    const sha = /^\s+sha512:\s*(.*?)\s*$/.exec(line);
    if (sha) current.sha512 = unquote(sha[1]);
    const size = /^\s+size:\s*(\d+)\s*$/.exec(line);
    if (size) current.size = Number(size[1]);
  }
  const pathLine = lines.find((line) => /^path:\s*/.test(line));
  const hashLine = lines.find((line) => /^sha512:\s*/.test(line));
  return {
    version,
    files,
    path: pathLine ? unquote(pathLine.replace(/^path:\s*/, '')) : '',
    sha512: hashLine ? unquote(hashLine.replace(/^sha512:\s*/, '')) : '',
  };
}

// Electron parses latest.yml before our signature check and exposes its chosen
// download URL in updateInfo. Compare that exact candidate with the signed feed
// before downloadUpdate(), so an unsigned/stale manifest cannot trigger arbitrary
// downloads or a large unwanted payload that would only be rejected afterwards.
function updateInfoMatchesSignedManifest(info, manifestText) {
  try {
    const signed = signedManifestUpdateInfo(manifestText);
    if (!SAFE_RELEASE_VERSION.test(signed.version) || String(info?.version || '') !== signed.version || !Array.isArray(info?.files) || info.files.length !== signed.files.length || !signed.files.length) return false;
    for (let i = 0; i < signed.files.length; i++) {
      const expected = signed.files[i];
      const actual = info.files[i];
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/.test(expected.url) ||
          !/^[A-Za-z0-9+/]{86}==$/.test(expected.sha512) ||
          !Number.isSafeInteger(expected.size) || expected.size < 1 ||
          String(actual?.url || '') !== expected.url ||
          String(actual?.sha512 || '') !== expected.sha512 ||
          Number(actual?.size) !== expected.size) return false;
    }
    const first = signed.files[0];
    if (signed.path && (signed.path !== first.url || signed.sha512 !== first.sha512)) return false;
    if (info.path != null && String(info.path) !== first.url) return false;
    if (info.sha512 != null && String(info.sha512) !== first.sha512) return false;
    return true;
  } catch {
    return false;
  }
}

function isSafeReleaseVersion(version) {
  return SAFE_RELEASE_VERSION.test(String(version || ''));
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

module.exports = { fetchSignedManifest, manifestHashForFile, signedManifestUpdateInfo, updateInfoMatchesSignedManifest, isSafeReleaseVersion, fileSha512Base64, verifyKeyHistorySignature, PUBLIC_KEY };
