// Подпись меняет установщик: latest.yml должен описывать подписанный файл, иначе автообновление отбросит его как испорченный
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { useSignedInstaller, withInstaller } = require('../scripts/use-signed-installer');

const LATEST = `version: 2.6.1
files:
  - url: Sozvon-Setup-2.6.1.exe
    sha512: старый==
    size: 100
    blockMapSize: 5
path: Sozvon-Setup-2.6.1.exe
sha512: старый==
releaseDate: '2026-10-31T10:00:00.000Z'
`;

test('latest.yml описывает новый файл: хеш и размер, без карты старого', () => {
  const next = withInstaller(LATEST, { sha512: 'новый+/==', size: 250 });
  assert.equal(next, `version: 2.6.1
files:
  - url: Sozvon-Setup-2.6.1.exe
    sha512: новый+/==
    size: 250
path: Sozvon-Setup-2.6.1.exe
sha512: новый+/==
releaseDate: '2026-10-31T10:00:00.000Z'
`);
});

test('файл другого вида не правим молча', () => {
  assert.throws(() => withInstaller('version: 2.6.1\n', { sha512: 'x', size: 1 }), /latest\.yml/);
});

test('подписанный установщик заменяет обычный, хеш и карта обновлены', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-sign-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const signed = path.join(root, 'signed');
  fs.mkdirSync(dist);
  fs.mkdirSync(signed);
  fs.writeFileSync(path.join(dist, 'latest.yml'), LATEST);
  fs.writeFileSync(path.join(dist, 'Sozvon-Setup-2.6.1.exe'), 'без подписи');
  fs.writeFileSync(path.join(dist, 'Sozvon-Setup-2.6.1.exe.blockmap'), 'карта');
  fs.writeFileSync(path.join(signed, 'Sozvon-Setup-2.6.1.exe'), 'с подписью');

  await useSignedInstaller(dist, signed, { verifySignature: () => 'A'.repeat(40) });

  const file = fs.readFileSync(path.join(dist, 'Sozvon-Setup-2.6.1.exe'));
  assert.equal(file.toString(), 'с подписью');
  const { verifyBlockMap } = require('../scripts/e2e-windows-update');
  const target = path.join(dist, 'Sozvon-Setup-2.6.1.exe');
  const map = await verifyBlockMap(target);
  assert.equal(map.size, file.length);
  assert.equal(map.sha512, crypto.createHash('sha512').update(file).digest('base64'));
  const latest = fs.readFileSync(path.join(dist, 'latest.yml'), 'utf8');
  assert.match(latest, new RegExp(`size: ${file.length}\\n`));
  assert.ok(latest.includes(`sha512: ${crypto.createHash('sha512').update(file).digest('base64')}\n`));
  fs.writeFileSync(target, Buffer.alloc(file.length));
  await assert.rejects(verifyBlockMap(target), /Block map does not match/);
});

test('выбирает файл из latest.yml, а не первый exe в каталоге подписи', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-sign-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const signed = path.join(root, 'signed');
  fs.mkdirSync(dist);
  fs.mkdirSync(signed);
  fs.writeFileSync(path.join(dist, 'latest.yml'), LATEST);
  fs.writeFileSync(path.join(signed, 'A-older.exe'), 'чужой старый установщик');
  fs.writeFileSync(path.join(signed, 'Sozvon-Setup-2.6.1.exe'), 'нужная подпись');

  await useSignedInstaller(dist, signed, { verifySignature: () => 'B'.repeat(40) });

  assert.equal(fs.readFileSync(path.join(dist, 'Sozvon-Setup-2.6.1.exe'), 'utf8'), 'нужная подпись');
  assert.equal(fs.existsSync(path.join(dist, 'A-older.exe')), false);
});

test('отклоняет путь к установщику вне каталога артефакта', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-sign-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const signed = path.join(root, 'signed');
  fs.mkdirSync(dist);
  fs.mkdirSync(signed);
  fs.writeFileSync(path.join(dist, 'latest.yml'), LATEST.replace('path: Sozvon-Setup-2.6.1.exe', 'path: ../evil.exe'));
  fs.writeFileSync(path.join(signed, 'evil.exe'), 'payload');

  await assert.rejects(useSignedInstaller(dist, signed), /корректное имя установщика/);
});

test('отклоняет разные имена файла и path в latest.yml', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-sign-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const signed = path.join(root, 'signed');
  fs.mkdirSync(dist);
  fs.mkdirSync(signed);
  fs.writeFileSync(path.join(dist, 'latest.yml'), LATEST.replace('url: Sozvon-Setup-2.6.1.exe', 'url: Sozvon-Setup-2.6.0.exe'));
  fs.writeFileSync(path.join(signed, 'Sozvon-Setup-2.6.1.exe'), 'payload');

  await assert.rejects(useSignedInstaller(dist, signed), /корректное имя установщика/);
});

test('подписанного файла нет — сборка падает, а не выпускает неподписанное', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-sign-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'latest.yml'), LATEST);
  await assert.rejects(useSignedInstaller(root, path.join(root, 'нет')), /подписанн/i);
});

test('недействительная Authenticode-подпись отклоняется до замены файла и latest.yml', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-sign-invalid-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const signed = path.join(root, 'signed');
  fs.mkdirSync(dist);
  fs.mkdirSync(signed);
  const original = Buffer.from('unsigned installer');
  fs.writeFileSync(path.join(dist, 'latest.yml'), LATEST);
  fs.writeFileSync(path.join(dist, 'Sozvon-Setup-2.6.1.exe'), original);
  fs.writeFileSync(path.join(signed, 'Sozvon-Setup-2.6.1.exe'), 'invalid signature');

  await assert.rejects(useSignedInstaller(dist, signed, {
    verifySignature() { throw new Error('Status: NotSigned'); },
  }), /Authenticode.*NotSigned/);
  assert.deepEqual(fs.readFileSync(path.join(dist, 'Sozvon-Setup-2.6.1.exe')), original);
  assert.equal(fs.readFileSync(path.join(dist, 'latest.yml'), 'utf8'), LATEST);
});
