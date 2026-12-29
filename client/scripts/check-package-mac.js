// Проверяет, что в собранное для macOS приложение попали все файлы, которые подключает main.js
// и страница. Без этого .app может собраться, но падать при запуске.
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const path = require('node:path');
const asar = require('@electron/asar');
const { assetName, bundleVersion } = require('../mac-update');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');

const version = require('../package.json').version;

async function checkApp(app, arch, dir) {
  if (!fs.lstatSync(app).isDirectory() || bundleVersion(app) !== version) {
    throw new Error(`${dir}: неверное приложение или версия в архиве`);
  }
  // 3.9.2 cannot repair missing signatures on Apple Silicon. Verify the
  // contents of the actual ZIP before any updater can modify the bundle.
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  const resources = path.join(app, 'Contents', 'Resources');
  require('./check-identity-worker')(path.join(resources, 'app.asar.unpacked'));
  const archive = path.join(resources, 'app.asar');
  await require('./check-electron-fuses')(app);
  const plist = path.join(app, 'Contents', 'Info.plist');
  const integrity = key => execFileSync('/usr/libexec/PlistBuddy', [
    '-c', 'Print :ElectronAsarIntegrity:Resources/app.asar:' + key, plist,
  ], { encoding: 'utf8' }).trim();
  const digest = createHash('sha256').update(asar.getRawHeader(archive).headerString).digest('hex');
  if (integrity('algorithm') !== 'SHA256' || integrity('hash') !== digest) {
    throw new Error(`${dir}: Info.plist не соответствует app.asar`);
  }
  const packed = new Set(asar.listPackage(archive).map((f) => f.replace(/\\/g, '/').replace(/^\//, '')));

  const required = new Set(['main.js', 'package.json', 'preload-login.js', 'assets/tray-mac@2x.png']);
  for (const file of ['main.js', 'preload.js', ...fs.readdirSync(root).filter((f) => f.endsWith('.js'))]) {
    required.add(file);
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const [, dep] of source.matchAll(/require\(['"](\.\/[^'"]+)['"]\)/g)) {
      const isDir = fs.existsSync(path.join(root, dep)) && fs.statSync(path.join(root, dep)).isDirectory();
      required.add(path.posix.normalize(isDir ? `${dep}/index.js` : /\.(?:js|json)$/.test(dep) ? dep : `${dep}.js`));
    }
    // path.join(__dirname, 'renderer', 'index.html') — берём путь целиком, а не последний кусок
    for (const [, args] of source.matchAll(/path\.join\(__dirname, ((?:'[^']+'(?:, )?)+)\)/g))
      required.add(args.split(', ').map((a) => a.slice(1, -1)).join('/'));
  }

  const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
  for (const [, ref] of html.matchAll(/(?:src|href)="([^":#]+)"/g)) required.add(`renderer/${ref}`);

  const missing = [...required].filter((f) => !packed.has(f));
  if (missing.length) {
    throw new Error(`${dir}: в app.asar нет файлов: ${missing.join(', ')}`);
  }

  const count = require('./verify-app-sources')(archive, root);
  console.log(`✔ ${dir}: файлы app.asar совпадают с исходниками (${count})`);

  // Без него приложение не знает, откуда брать обновления (проверка версий, даже ручная)
  if (!fs.existsSync(path.join(resources, 'app-update.yml'))) {
    throw new Error(`${dir}: нет app-update.yml`);
  }

  const updateConfig = fs.readFileSync(path.join(resources, 'app-update.yml'), 'utf8');
  const updateConfigLines = updateConfig.split('\n').map((line) => line.trim());
  if (!updateConfigLines.includes('provider: generic') || !updateConfigLines.includes('url: https://135-106-226-12.sslip.io/updates/mac')) {
    throw new Error(`${dir}: неверно настроен Generic feed автообновления`);
  }

  // Рация: нативный модуль должен быть распакован рядом с app.asar, иначе голос по клавише не работает
  const unpacked = path.join(resources, 'app.asar.unpacked', 'node_modules', 'uiohook-napi', 'prebuilds');
  const cpu = arch === 'x64' ? 'x86_64' : 'arm64';
  for (const binary of [
    path.join(app, 'Contents', 'MacOS', 'Sozvon'),
    path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework'),
    path.join(unpacked, 'darwin-' + arch, 'uiohook-napi.node'),
  ]) {
    execFileSync('/usr/bin/lipo', [binary, '-verify_arch', cpu]);
  }

  console.log(`✔ ${dir}: файлы на месте (${required.size}), рация для ${arch} распакована`);
}

// Inspect the exact ZIPs clients will download. Correct hashes alone cannot
// detect swapped architecture labels or an older bundle in a fresh archive.
async function checkArchives() {
  await require('./check-mac-feed')(dist, version);
  for (const arch of ['x64', 'arm64']) {
    const zip = assetName(version, arch);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-package-'));
    try {
      execFileSync('/usr/bin/ditto', ['-x', '-k', path.join(dist, zip), dir]);
      const apps = fs.readdirSync(dir).filter(name => name.endsWith('.app'));
      if (apps.length !== 1 || apps[0] !== 'Sozvon.app') throw new Error(`${zip}: ожидалось одно приложение Sozvon.app`);
      await checkApp(path.join(dir, apps[0]), arch, zip);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log('✔ latest-mac.yml соответствует архивам и образам для Intel и Apple Silicon');
}

checkArchives().catch(error => { console.error(error.message); process.exitCode = 1; });
