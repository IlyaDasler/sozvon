// Проверяет, что в собранное приложение попали все файлы, которые подключает main.js и страница.
// Без этого установщик может собраться, но падать при запуске.
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

const root = path.join(__dirname, '..');
const dist = process.env.SOZVON_PACKAGE_DIR ? path.resolve(process.env.SOZVON_PACKAGE_DIR) : path.join(root, 'dist');
const unpackedApp = path.join(dist, 'win-unpacked');
const archive = path.join(unpackedApp, 'resources', 'app.asar');
const packed = new Set(asar.listPackage(archive).map((f) => f.replace(/\\/g, '/').replace(/^\//, '')));

const required = new Set(['main.js', 'package.json']);
// Все локальные require из файлов главного процесса
for (const file of ['main.js', 'preload.js', ...fs.readdirSync(root).filter((f) => f.endsWith('.js'))]) {
  required.add(file);
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  for (const [, dep] of source.matchAll(/require\(['"](\.\/[^'"]+)['"]\)/g)) {
    // require('./native/capture') — папка: берём её index.js
    const dir = fs.existsSync(path.join(root, dep)) && fs.statSync(path.join(root, dep)).isDirectory();
    required.add(path.posix.normalize(dir ? `${dep}/index.js` : dep.endsWith('.js') ? dep : `${dep}.js`));
  }
  // Файлы рядом с приложением: path.join(__dirname, 'assets', 'tray.png') и т. п. — значок трея, страница, preload
  for (const [, args] of source.matchAll(/path\.join\(__dirname, ((?:'[^']+'(?:, )?)+)\)/g))
    required.add(
      args
        .split(', ')
        .map((a) => a.slice(1, -1))
        .join('/')
    );
}
// Всё, что подключает страница
const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
for (const [, ref] of html.matchAll(/(?:src|href)="([^":#]+)"/g)) required.add(`renderer/${ref}`);

// Зависимости, нужные во время работы (например, electron-updater)
const { dependencies = {} } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
for (const dep of Object.keys(dependencies)) required.add(`node_modules/${dep}/package.json`);
// Без этого файла приложение не знает, откуда брать обновления
if (!fs.existsSync(path.join(unpackedApp, 'resources', 'app-update.yml'))) {
  console.error('✖ В сборке нет app-update.yml — автообновление работать не будет');
  process.exit(1);
}
const updateConfig = fs.readFileSync(path.join(unpackedApp, 'resources', 'app-update.yml'), 'utf8');
const updateConfigLines = updateConfig.split('\n').map((line) => line.trim());
if (
  !updateConfigLines.includes('provider: generic') ||
  !updateConfigLines.includes('url: https://135-106-226-12.sslip.io/updates/win')
) {
  console.error('✖ В сборке неверно настроен Generic feed автообновления');
  process.exit(1);
}
// Нативные модули (рация) работают только распакованными рядом с app.asar
const unpacked = path.join(unpackedApp, 'resources', 'app.asar.unpacked');
require('./check-identity-worker')(unpacked);
if (
  dependencies['uiohook-napi'] &&
  !fs.existsSync(path.join(unpacked, 'node_modules', 'uiohook-napi', 'prebuilds', 'win32-x64', 'uiohook-napi.node'))
) {
  console.error('✖ В сборке нет распакованного uiohook-napi.node — рация работать не будет');
  process.exit(1);
}

// Свой захват экрана — нативный модуль, тоже только распакованным; без него трансляция идёт через Chromium (~50 к/с)
if (!fs.existsSync(path.join(unpacked, 'native', 'capture', 'build', 'Release', 'sozvon_capture.node'))) {
  console.error('✖ В сборке нет распакованного sozvon_capture.node — трансляция не будет держать 60 к/с');
  process.exit(1);
}

const missing = [...required].filter((f) => !packed.has(f));
if (missing.length) {
  console.error(`✖ В установщик не попали файлы: ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`✔ В установщике все нужные файлы (${required.size})`);

// Verify every packaged renderer file so a freshly edited runtime module
// cannot be omitted from this guard and leave stale code in the installer.
// Vendor bundles and license/readme files are excluded: electron-builder's
// ASAR listing includes virtual vendor entries that extractFile cannot read.
function collectFiles(dir, prefix = '') {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = path.posix.join(prefix, entry.name);
    return entry.isDirectory() ? collectFiles(path.posix.join(dir, entry.name), relative) : [relative];
  });
}

const rendererFiles = collectFiles('renderer')
  .map((file) => `renderer/${file}`)
  .filter(
    (file) =>
      packed.has(file) &&
      !file.startsWith('renderer/vendor/') &&
      !/(?:^|\/)(?:LICENSE|README|COPYING)(?:[-.]|$)/i.test(file)
  );

// Catch stale app.asar contents even when every expected filename is present.
for (const file of [
  'main.js',
  'main-log.js',
  'webcontents-send.js',
  'preload.js',
  'startup.js',
  'link-preview.js',
  'vault.js',
  'update-signature.js',
  'safe-storage.js',
  ...rendererFiles
]) {
  const source = fs.readFileSync(path.join(root, file));
  const bundled = asar.extractFile(archive, file);
  if (!source.equals(bundled)) {
    console.error(`✖ В app.asar устарел файл ${file}`);
    process.exit(1);
  }
}
console.log('✔ Критические файлы app.asar совпадают с исходниками');

// The generated update manifest must describe this exact installer, not a
// previous build that happened to remain in dist/.
const packageVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const installerName = `Sozvon-Setup-${packageVersion}.exe`;
const installerPath = path.join(dist, installerName);
const manifestPath = path.join(dist, 'latest.yml');
if (!fs.existsSync(installerPath) || !fs.existsSync(manifestPath)) {
  console.error(`✖ Не найден установщик ${installerName} или latest.yml`);
  process.exit(1);
}
const installer = fs.readFileSync(installerPath);
const installerHash = require('node:crypto').createHash('sha512').update(installer).digest('base64');
const manifest = fs.readFileSync(manifestPath, 'utf8');
const manifestVersion = manifest.match(/^version:\s*(.+)$/m)?.[1]?.trim();
const manifestPathValue = manifest.match(/^path:\s*(.+)$/m)?.[1]?.trim();
const manifestHash = manifest.match(/^sha512:\s*(.+)$/m)?.[1]?.trim();
const manifestSize = Number(manifest.match(/^\s+size:\s*(\d+)\s*$/m)?.[1]);
if (
  manifestVersion !== packageVersion ||
  manifestPathValue !== installerName ||
  manifestHash !== installerHash ||
  manifestSize !== installer.length
) {
  console.error('✖ latest.yml не соответствует текущему установщику и версии приложения');
  process.exit(1);
}
console.log('✔ latest.yml совпадает с установщиком по версии, размеру и SHA-512');

// Keep critical Electron fuses as an enforced package invariant, not a one-time manual inspection.
const executable = path.join(unpackedApp, 'Sozvon.exe');
import('@electron/fuses')
  .then(async ({ getCurrentFuseWire, FuseV1Options }) => {
    const fuses = await getCurrentFuseWire(executable);
    const expected = [
      [FuseV1Options.RunAsNode, 48],
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable, 48],
      [FuseV1Options.EnableNodeCliInspectArguments, 48],
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, 49],
      [FuseV1Options.OnlyLoadAppFromAsar, 49]
    ];
    const incorrect = expected.filter(([index, value]) => fuses[index] !== value);
    if (incorrect.length) {
      console.error(`✖ Небезопасные Electron fuses: ${incorrect.map(([index]) => FuseV1Options[index]).join(', ')}`);
      process.exitCode = 1;
      return;
    }
    console.log('✔ Electron fuses: запуск Node/отладка отключены, ASAR integrity включена');
  })
  .catch((error) => {
    console.error(`✖ Не удалось проверить Electron fuses: ${error.message}`);
    process.exitCode = 1;
  });
