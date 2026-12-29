// Проверяем замену .app обоими обновляторами, из предыдущего релиза и текущего дерева.
// Временная установка и локальная лента. Только macOS после dist:mac.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const mac = require('../mac-update');
const rollbackProbe = require('./mac-rollback-probe');
const { profileUserDataPath } = require('../profile-path');
const { waitForStartup } = require('./check-startup');
const updateResourceHashes = require('./update-resources');
const asar = require('@electron/asar');
const { fetchSignedManifest, signedManifestUpdateInfo } = require('../update-signature');

if (process.platform !== 'darwin') {
  if (process.env.EXPECTED_MAC_ARCH) throw new Error('Проверку обновления необходимо выполнить на macOS');
  console.log('SKIP: macOS-only e2e');
  process.exit(0);
}

const client = path.resolve(__dirname, '..');
const dist = path.join(client, 'dist');
const version = require('../package.json').version;
const arch = process.arch;
assert.ok(['arm64', 'x64'].includes(arch), `Неизвестная архитектура macOS: ${arch}`);
if (process.env.EXPECTED_MAC_ARCH) {
  assert.equal(arch, process.env.EXPECTED_MAC_ARCH);
  assert.equal(process.env.RUNNER_ARCH?.toLowerCase(), arch);
}
console.log(`macOS updater architecture: ${arch}`);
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
  const appData = path.join(os.homedir(), 'Library', 'Application Support');
  const profile = fs.mkdtempSync(path.join(appData, 'Sozvon-qa-'));
  const profileArg = `--profile=${path.basename(profile).slice('Sozvon-'.length)}`;
  assert.equal(profileUserDataPath(appData, profileArg), profile);
  const marker = path.join(profile, 'upgrade-test.txt');
  fs.writeFileSync(marker, 'keep', { flag: 'wx' });
  console.log(`предыдущая версия: ${previousVersion}`);
  // GitHub release-assets из России и на macOS-раннере отдаёт 504.
  // Тест качает тот же предыдущий архив с нашего сервера обновлений.
  const previousZipUrl = `${productionFeed}/${previousName}`;
  let completed = false;
  try {
    await mac.downloadVerified(previousZipUrl, previousZip, previousAsset);
    // Compare the installed resources with this exact candidate even when its
    // version matches the previous build. Re-signing can change executables.
    const expectedDir = path.join(root, 'candidate');
    const unpack = spawnSync('/usr/bin/ditto', ['-x', '-k', zipPath, expectedDir], { encoding: 'utf8' });
    assert.equal(unpack.status, 0, unpack.stderr);
    const expected = await resourceHashes(path.join(expectedDir, 'Sozvon.app'));
    const { legacyArchive } = await testUpgrade(root, previousZip, previousVersion, expected, 'installed');
    if (process.env.EXPECTED_MAC_ARCH) await testUpgrade(root, previousZip, previousVersion, expected, 'updater-3.9.2');
    const { app: current } = await testUpgrade(root, previousZip, previousVersion, expected, 'current', profileArg);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'keep');
    await testRollback(root, current, expected, profileArg, profile);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'keep');
    // Keep an open handle so the old inode cannot be reused, even when both
    // bundles have identical contents and report the same version.
    const restored = fs.openSync(current, 'r');
    try {
      // When the feed still points to 3.x, the re-install is the only swap with
      // a 4.x source. Otherwise test the actual published 4.x → candidate below.
      const reinstall = () => installCandidate(root, current, version, expected, 'current', profileArg);
      if (process.env.EXPECTED_MAC_ARCH && !previousVersion.startsWith('4.'))
        await checkDraftAcrossSwap(current, version, profileArg, reinstall);
      else await reinstall();
      assert.notEqual(
        fs.statSync(current, { bigint: true }).ino,
        fs.fstatSync(restored, { bigint: true }).ino,
        'Повторная установка оставила прежнюю копию приложения'
      );
      assert.equal(fs.readFileSync(marker, 'utf8'), 'keep');
      console.log('✔ macOS: повторная установка после отката в той же папке и профиле');
    } finally {
      fs.closeSync(restored);
    }
    const { app: installedApp } = await testUpgrade(root, previousZip, previousVersion, expected, 'staged', profileArg);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'keep');
    if (process.env.EXPECTED_MAC_ARCH) checkInstalledClient(installedApp, legacyArchive);
    completed = true;
  } finally {
    // A timeout can leave a test app or detached swap helper running.
    // Preserve its files on the disposable runner until it is known to be done.
    if (completed) {
      fs.rmSync(profile, { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
    } else console.error(`После ошибки сохранена тестовая папка ${root}`);
  }
})().catch((err) => {
  console.error(`✖ macOS updater e2e: ${err.message}`);
  process.exitCode = 1;
});

function checkInstalledClient(app, legacyArchive) {
  const env = {
    ...process.env,
    E2E_PACKAGED_ROOT: path.join(app, 'Contents', 'Resources', 'app.asar'),
    E2E_SWITCHES: 'mute-audio',
    E2E_SHOW: '0',
    E2E_REAL_DEVICES: '0',
    E2E_NO_GPU: '1',
    E2E_SCREEN_FULL_HD: '1',
    E2E_LOCAL_WEBRTC_LOOPBACK: '1',
    TURN_EMBEDDED: 'false'
  };
  const check = (scenarios, extra = {}) => {
    const result = spawnSync(process.execPath, ['scripts/e2e-room-backfill-runner.js', ...scenarios], {
      cwd: client,
      env: { ...env, ...extra },
      stdio: 'inherit'
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `Не прошла проверка обновлённого приложения ${scenarios.join(', ')}`);
  };
  check([
    'e2e-packaged-renderer',
    'e2e-oauth',
    'e2e-update',
    'e2e-multidevice',
    'e2e-hub-layout',
    'e2e-call-multi-device',
    'e2e-reconnect-access',
    'e2e-settings-media',
    'e2e-screen-stream',
    'e2e-noise'
  ]);
  const legacy = { E2E_OLD: path.resolve(client, '../.upgrade-395/client'), E2E_LEGACY_ASAR: legacyArchive };
  check(['e2e-compat'], legacy);
  for (const mode of ['upgrade', 'restore', 'rotate']) {
    console.log('macOS 3.9.5 → 4.0, проверка истории', mode);
    check(['e2e-upgrade-history'], {
      ...legacy,
      E2E_RESTORE_BACKUP: mode === 'upgrade' ? '0' : '1',
      E2E_ROTATE_SESSION_SECRET: mode === 'rotate' ? '1' : '0'
    });
  }
}

function appPid(app) {
  const executable = fs.realpathSync(path.join(app, 'Contents', 'MacOS', 'Sozvon'));
  const ps = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,comm='], { encoding: 'utf8' });
  assert.equal(ps.status, 0, ps.stderr);
  for (const line of ps.stdout.split('\n')) {
    const row = line.match(/^\s*(\d+)\s+(.+)$/);
    if (row && (row[2] === executable || row[2] === path.join(app, 'Contents', 'MacOS', 'Sozvon')))
      return Number(row[1]);
  }
  return null;
}

function resourceHashes(app) {
  return updateResourceHashes(path.join(app, 'Contents', 'Resources'));
}

async function stopBundle(app, pid) {
  if (!pid || !fs.existsSync(app) || appPid(app) !== pid) return;
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 30 && appPid(app); i++) await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(appPid(app), null, 'тестовая копия не закрылась');
}

async function testRollback(root, app, expected, profileArg, profile) {
  // Use two authentic copies of this build. The directory identity proves
  // which copy survived even when both versions and file hashes coincide.
  const original = fs.statSync(app, { bigint: true });
  const dir = fs.mkdtempSync(path.join(root, 'rollback-'));
  const candidate = path.join(dir, 'Sozvon.app');
  const copied = spawnSync('/usr/bin/ditto', [app, candidate], { encoding: 'utf8' });
  assert.equal(copied.status, 0, copied.stderr);
  assert.ok(copied.pid > 0, 'Не удалось определить завершившийся процесс подготовки');
  assert.notEqual(fs.statSync(candidate, { bigint: true }).ino, original.ino);
  const log = path.join(root, 'rollback.log');
  const input = rollbackProbe({
    pid: copied.pid,
    appDir: app,
    newApp: candidate,
    workDir: dir,
    log,
    version,
    profileArg
  });
  const since = Date.now();
  const result = spawnSync('/bin/sh', ['-s'], { input, encoding: 'utf8', timeout: 90000 });
  if (result.error) throw result.error;
  const report = fs.readFileSync(log, 'utf8');
  assert.equal(result.status, 1, report);
  assert.equal(result.stdout.trim(), 'SOZVON_SWAP_READY');
  assert.match(report, /новая версия закрылась при запуске — возвращаем старую/);
  let pid;
  try {
    for (let i = 0; i < 60; i++) {
      pid = appPid(app);
      if (pid) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(pid, 'После отката приложение не запустилось');
    await waitForStartup({ pid, version, since, recovered: true }, path.join(profile, 'update.log'));
    assert.equal(fs.statSync(app, { bigint: true }).ino, original.ino);
    assert.deepEqual(await resourceHashes(app), expected);
    assert.ok(!fs.existsSync(dir));
    assert.ok(!fs.readdirSync(path.dirname(app)).some((file) => file.startsWith('.sozvon-restore.')));
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.equal(appPid(app), pid, 'После отката клиент сразу закрылся');
  } finally {
    await stopBundle(app, pid);
  }
  console.log('✔ macOS: отказ запуска, возврат исходного приложения и рабочего окна в том же профиле');
}

async function testUpgrade(root, previousZip, previousVersion, expected, source, profileArg) {
  const previousDir = path.join(root, source);
  const unpack = spawnSync('ditto', ['-x', '-k', previousZip, previousDir], { encoding: 'utf8' });
  assert.equal(unpack.status, 0, `не распаковали предыдущий релиз: ${unpack.stderr}`);
  const oldApp = fs
    .readdirSync(previousDir)
    .map((n) => path.join(previousDir, n))
    .find((p) => p.endsWith('.app'));
  assert.ok(oldApp, 'в предыдущем релизе нет .app');
  console.log(`Проверяем переход с ${previousVersion} на ${version} (${source})`);
  assert.equal(
    mac.bundleVersion(oldApp),
    previousVersion,
    `старая версия ${mac.bundleVersion(oldApp)}, ждали ${previousVersion}`
  );

  const install = () => installCandidate(root, oldApp, previousVersion, expected, source, profileArg);
  if (source === 'staged' && process.env.EXPECTED_MAC_ARCH && previousVersion.startsWith('4.'))
    return checkDraftAcrossSwap(oldApp, previousVersion, profileArg, install);
  return install();
}

async function checkDraftAcrossSwap(app, previousVersion, profileArg, install) {
  const profile = profileUserDataPath(path.join(os.homedir(), 'Library', 'Application Support'), profileArg);
  assert.match(path.basename(profile), /^Sozvon-qa-[a-zA-Z0-9]+$/);
  assert.equal(fs.readFileSync(path.join(profile, 'upgrade-test.txt'), 'utf8'), 'keep');
  // Keep the test Electron keychain and Chromium session isolated from the
  // launched bundle's own store inside the same disposable QA profile.
  const archive = path.join(app, 'Contents', 'Resources', 'app.asar');
  return require('./e2e-room-backfill-runner').runDraftUpgrade({ profile, archive, previousVersion, install });
}

async function installCandidate(root, oldApp, previousVersion, expected, source, profileArg) {
  const previousDir = path.dirname(oldApp);
  let legacyArchive = '';
  const args = [version, '', oldApp];
  if (source === 'installed') {
    // Use the exact updater shipped inside the verified production archive.
    const archive = path.join(oldApp, 'Contents', 'Resources', 'app.asar');
    if (previousVersion === '3.9.5' && process.env.EXPECTED_MAC_ARCH)
      legacyArchive = require('./preserve-legacy-client').preserveLegacyClient(archive, root);
    for (const file of ['mac-update.js', 'update-signature.js']) {
      fs.writeFileSync(path.join(root, file), asar.extractFile(archive, file), { flag: 'wx' });
    }
    args.push(path.join(root, 'mac-update.js'));
  } else if (source === 'updater-3.9.2') {
    // Same disposable app, but use the updater and manifest parser from the pinned 3.9.2 tag.
    args.push(path.resolve(client, '../.mac-392/client/mac-update.js'));
  } else if (source === 'current') {
    args.push('', profileArg);
  } else if (source === 'staged') {
    args.push('--test-staging', zipPath, manifestPath, path.join(previousDir, 'staged.log'), profileArg);
  }
  // Проверяем архив как при публикации. Никакой переподписи в тестовом сервере.
  const feed = new Map([
    ['/updates/mac/latest-mac.yml', manifestPath],
    [`/updates/mac/${zipName}`, zipPath]
  ]);
  const server = http.createServer((req, res) => {
    const file = feed.get(req.url);
    if (!file || req.method !== 'GET') {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-length': fs.statSync(file).size });
    const input = fs.createReadStream(file);
    input.once('error', () => res.destroy());
    res.once('close', () => input.destroy());
    input.pipe(res);
  });

  let pid;
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    // prepare и apply обязаны жить в одном процессе: проверенный payload
    // привязан к private preparedUpdates map этого процесса. Потом дочерний
    // updater завершается, чтобы отдельный swap-процесс смог заменить его .app.
    const driver = path.join(__dirname, 'mac-update-driver.js');
    // Keep the HTTP feed alive while the child downloads from it. spawnSync
    // blocks this event loop and starves the local server until updater timeout.
    args[1] = base;
    const since = Date.now();
    const applied = await runDriver(driver, args, {
      ...process.env,
      TMPDIR: previousDir,
      SOZVON_UPDATE_TEST: '1'
    });
    assert.equal(applied.status, 0, `prepare/apply упал: ${applied.stderr || applied.stdout}`);
    assert.match(applied.stdout, /APPLY_ACCEPTED/, 'дочерний процесс не подтвердил запуск подмены');
    const swapLogPath = /^SWAP_LOG=(.+)$/m.exec(applied.stdout)?.[1]?.trim();

    assert.ok(swapLogPath, 'нет пути к журналу установки');
    let installed = '';
    const launched = /^(?:новая версия запущена|приложение запущено)$/m;
    for (let i = 0; i < 120; i++) {
      try {
        installed = mac.bundleVersion(oldApp);
      } catch {}
      if (installed === version && fs.existsSync(swapLogPath)) {
        const log = fs.readFileSync(swapLogPath, 'utf8');
        if (/прежняя копия сохранена|возвращаем старую/.test(log)) break;
        if (launched.test(log)) {
          pid = appPid(oldApp);
          if (pid) break;
        }
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (installed !== version || !pid) {
      let swapLog = '';
      try {
        if (swapLogPath) swapLog = fs.readFileSync(swapLogPath, 'utf8');
      } catch (error) {
        swapLog = `не удалось прочитать ${swapLogPath || 'swap.log'}: ${error.message}`;
      }
      assert.fail(
        `После замены версия ${installed || 'неизвестна'}, ожидалась ${version}. Запуск не подтверждён. Журнал: ${swapLog || 'пуст'}`
      );
    }
    if (profileArg) {
      const appData = path.join(os.homedir(), 'Library', 'Application Support');
      await waitForStartup({ pid, version, since }, path.join(profileUserDataPath(appData, profileArg), 'update.log'));
    } else {
      await waitForStartup({ pid, version, since });
    }
    // This driver is a different process from the live client. Only the exact
    // running bundle should block an update, including on /var → /private/var.
    assert.match(await mac.checkOtherProfiles(oldApp), /другом профиле/);
    const actual = await resourceHashes(oldApp);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.equal(appPid(oldApp), pid, 'новая копия закрылась при запуске');
    if (source === 'current' || source === 'staged') {
      const leftovers = fs.readdirSync(previousDir).filter((file) => /^(sozvon-update-|\.sozvon-restore\.)/.test(file));
      assert.deepEqual(leftovers, [], 'после обновления остались временные файлы');
    }
    assert.deepEqual(actual, expected, 'установлены другие файлы приложения, обновлений или хранилища ключей');
  } finally {
    server.close();
    await stopBundle(oldApp, pid);
  }
  assert.equal(await mac.checkOtherProfiles(oldApp), '', 'закрытая копия блокирует повторную установку');
  console.log(`✔ macOS updater e2e (${source}): ${previousVersion} → ${version}, swap и запуск`);
  return { app: oldApp, legacyArchive };
}
