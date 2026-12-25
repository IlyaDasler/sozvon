// Реальный e2e автообновления macOS: скачиваем предыдущий релиз, ставим его
// во временную папку, затем текущим updater'ом (локальный фид) заменяем .app
// и проверяем CFBundleShortVersionString. Запускается только на macOS после dist:mac.
process.env.SOZVON_UPDATE_TEST = '1';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const mac = require('../mac-update');
const { fetchSignedManifest, signedManifestUpdateInfo } = require('../update-signature');

if (process.platform !== 'darwin') {
  console.log('SKIP: macOS-only e2e');
  process.exit(0);
}

const client = path.resolve(__dirname, '..');
const dist = path.join(client, 'dist');
const version = require('../package.json').version;
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const zipName = mac.assetName(version, arch);
const zipPath = path.join(dist, zipName);
const manifestPath = path.join(dist, 'latest-mac.yml');
assert.ok(fs.existsSync(zipPath), `нет ${zipPath}: сначала npm run dist:mac`);
assert.ok(fs.existsSync(manifestPath), `нет ${manifestPath}`);

function runDriver(driver, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [driver, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

(async () => {
  // Используем production feed, как реальный updater, и криптографически
  // проверяем предыдущий опубликованный манифест вместо GitHub Releases API.
  const productionFeed = mac.feedBase();
  const previousManifestText = await fetchSignedManifest(productionFeed, 'latest-mac.yml');
  const previousManifest = signedManifestUpdateInfo(previousManifestText);
  const previousVersion = previousManifest.version;
  if (previousVersion === version) {
    console.log(`Повторно проверяем подмену приложения для версии ${version}`);
  }
  const previousName = mac.assetName(previousVersion, arch);
  const previousAsset = previousManifest.files.find((file) => file.url === previousName);
  assert.ok(
    previousAsset && Number.isSafeInteger(previousAsset.size) && previousAsset.size > 0,
    `в подписанном feed нет ${previousName}`
  );
  assert.match(previousAsset.sha512, /^[A-Za-z0-9+/]{86}==$/, 'в подписанном feed некорректный SHA-512');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-mac-e2e-'));
  const previousZip = path.join(root, previousName);
  console.log(`предыдущая версия: ${previousVersion}`);
  // GitHub release-assets из России и на macOS-раннере отдаёт 504.
  // Тест качает тот же предыдущий архив с нашего сервера обновлений.
  const previousZipUrl = `${productionFeed}/${previousName}`;
  await mac.downloadVerified(previousZipUrl, previousZip, previousAsset);

  const previousDir = path.join(root, 'previous');
  const unpack = spawnSync('ditto', ['-x', '-k', previousZip, previousDir], { encoding: 'utf8' });
  assert.equal(unpack.status, 0, `не распаковали предыдущий релиз: ${unpack.stderr}`);
  const oldApp = fs
    .readdirSync(previousDir)
    .map((n) => path.join(previousDir, n))
    .find((p) => p.endsWith('.app'));
  assert.ok(oldApp, 'в предыдущем релизе нет .app');
  console.log('проверяем unsigned production archive');
  assert.equal(
    mac.bundleVersion(oldApp),
    previousVersion,
    `старая версия ${mac.bundleVersion(oldApp)}, ждали ${previousVersion}`
  );

  // На loopback сверяется SHA-512 собранного архива. Релизный .app намеренно остаётся неподписанным.
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent((req.url || '').replace(/^\/updates\/mac\/?/, ''));
    const file = rel === 'latest-mac.yml' ? manifestPath : path.join(dist, path.basename(rel));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    // prepare и apply обязаны жить в одном процессе: проверенный payload
    // привязан к private preparedUpdates map этого процесса. Потом дочерний
    // updater завершается, чтобы отдельный swap-процесс смог заменить его .app.
    const driver = path.join(__dirname, 'mac-update-driver.js');
    // Keep the HTTP feed alive while the child downloads from it. spawnSync
    // blocks this event loop and starves the local server until updater timeout.
    const applied = await runDriver(driver, [version, base, oldApp], {
      ...process.env,
      SOZVON_UPDATE_TEST: '1'
    });
    assert.equal(applied.status, 0, `prepare/apply упал: ${applied.stderr || applied.stdout}`);
    assert.match(applied.stdout, /APPLY_ACCEPTED/, 'дочерний процесс не подтвердил запуск подмены');
    const swapLogPath = /^SWAP_LOG=(.+)$/m.exec(applied.stdout)?.[1]?.trim();

    assert.ok(swapLogPath, 'нет пути к журналу установки');
    let installed = '';
    let launched = false;
    for (let i = 0; i < 60; i++) {
      try {
        installed = mac.bundleVersion(oldApp);
      } catch {}
      launched = fs.existsSync(swapLogPath) && fs.readFileSync(swapLogPath, 'utf8').includes('новая версия запущена');
      if (installed === version && launched) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (installed !== version) {
      let swapLog = '';
      try {
        if (swapLogPath) swapLog = fs.readFileSync(swapLogPath, 'utf8');
      } catch (error) {
        swapLog = `не удалось прочитать ${swapLogPath || 'swap.log'}: ${error.message}`;
      }
      assert.equal(
        installed,
        version,
        `после swap версия ${installed || 'нет'}, ждали ${version}. Журнал: ${swapLog || 'пуст'}`
      );
    }
    assert.ok(launched, 'новая версия не запущена');
    fs.rmSync(previousZip, { force: true });
    console.log(`✔ macOS updater e2e: ${previousVersion} → ${version}, swap и проверка версии`);
  } finally {
    server.close();
  }
})().catch((err) => {
  console.error(`✖ macOS updater e2e: ${err.message}`);
  process.exitCode = 1;
});
