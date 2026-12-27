const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);

// Use a temporary copy of the CLI with its own local feed and test key.
// The production command has no flags for disabling verification.
test('published desktop feeds deliver the exact Windows, Intel and Apple Silicon packages', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-feed-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const files = new Map();
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const data = files.get(req.url);
    if (!data) return res.writeHead(404).end();
    res.write(data.subarray(0, 3));
    res.end(data.subarray(3));
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const verifier = fs.readFileSync(require.resolve('../update-signature'), 'utf8');
  fs.writeFileSync(path.join(root, 'update-signature.js'), verifier.replace(require('../update-signature').PUBLIC_KEY, key));
  fs.mkdirSync(path.join(root, 'scripts'));
  const cli = path.join(root, 'scripts', 'check-published-updates.js');
  fs.copyFileSync(require.resolve('../scripts/check-published-updates'), cli);
  const build = {};
  const packages = [];
  for (const [platform, manifest, names] of [
    ['win', 'latest.yml', ['Sozvon-Setup-4.0.0.exe']],
    ['mac', 'latest-mac.yml', ['Sozvon-4.0.0-x64.zip', 'Sozvon-4.0.0-arm64.zip', 'Sozvon-4.0.0-x64.dmg', 'Sozvon-4.0.0-arm64.dmg']]
  ]) {
    build[platform] = { publish: [{ url: base + '/' + platform }] };
    fs.mkdirSync(path.join(root, platform));
    let text = 'version: 4.0.0\nfiles:\n';
    for (const name of names) {
      const url = '/' + platform + '/' + name;
      const data = Buffer.from('package ' + name);
      files.set(url, data);
      packages.push(url);
      const digest = crypto.createHash('sha512').update(data).digest('base64');
      text += `  - url: ${name}\n    sha512: ${digest}\n    size: ${data.length}\n`;
    }
    const first = files.get('/' + platform + '/' + names[0]);
    text += `path: ${names[0]}\nsha512: ${crypto.createHash('sha512').update(first).digest('base64')}\n`;
    const url = '/' + platform + '/' + manifest;
    fs.writeFileSync(path.join(root, platform, manifest), text);
    files.set(url, Buffer.from(text));
    files.set(url + '.sig', Buffer.from(crypto.sign(null, Buffer.from(text), privateKey).toString('base64')));
  }
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ build }));
  const summary = path.join(root, 'summary.md');
  const run = () => execFile(process.execPath, [cli, root], {
    windowsHide: true, timeout: 15000,
    env: { ...process.env, GITHUB_STEP_SUMMARY: summary, RELEASE_TAG: 'v4.0.0', SOZVON_UPDATE_TEST: '1' }
  });
  await run();
  assert.match(fs.readFileSync(summary, 'utf8'), /Обновление в приложении · 4\.0\.0[\s\S]*GitHub Latest/);
  fs.writeFileSync(summary, '');
  assert.deepEqual(requests.filter(url => packages.includes(url)), packages);
  const mac = '/mac/Sozvon-4.0.0-arm64.zip';
  const original = files.get(mac);
  files.set(mac, Buffer.alloc(original.length));
  await assert.rejects(run(), /differs.*arm64.zip/);
  files.set(mac, Buffer.concat([original, Buffer.from('extra')]));
  await assert.rejects(run(), /Oversized update/);
  files.delete(mac);
  await assert.rejects(run(), /HTTP 404/);
  files.set(mac, original);
  fs.appendFileSync(path.join(root, 'mac/latest-mac.yml'), 'releaseNotes: newer build\n');
  await assert.rejects(run(), /manifest does not match/);
  requests.length = 0;
  files.set('/win/latest.yml.sig', Buffer.from('bad signature'));
  await assert.rejects(run(), /Подпись обновления неверна/);
  assert.equal(requests.some(url => packages.includes(url)), false);
  const failures = fs.readFileSync(summary, 'utf8');
  assert.equal(failures.match(/Доставка обновления не подтверждена/g)?.length, 5);
  assert.doesNotMatch(failures, /Проверены подписи/);
});
