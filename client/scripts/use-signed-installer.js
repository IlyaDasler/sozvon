// После подписи: подписанный установщик заменяет обычный, latest.yml описывает уже его. Иначе автообновление сверит хеш,
// не совпадёт — и отбросит файл как испорченный. Карта для частичной загрузки (.blockmap) считалась по файлу без подписи:
// убираем, обновление скачается целиком. Запуск в сборке: node scripts/use-signed-installer.js dist dist-signed
const crypto = require('crypto');
const { execFileSync } = require('node:child_process');
const fs = require('fs');
const path = require('path');

function verifyAuthenticodeSignature(filePath) {
  const script = '$sig = Get-AuthenticodeSignature -LiteralPath $env:SOZVON_SIGNED_INSTALLER_PATH; if ($sig.Status -ne "Valid" -or -not $sig.SignerCertificate) { Write-Error "Installer Authenticode status: $($sig.Status)"; exit 1 }; [Console]::Out.Write($sig.SignerCertificate.Thumbprint)';
  const thumbprint = execFileSync('pwsh.exe', [
    '-NoProfile', '-NonInteractive', '-Command', script,
  ], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30000,
    env: { ...process.env, SOZVON_SIGNED_INSTALLER_PATH: filePath },
  }).trim();
  if (!/^[a-f0-9]{40,64}$/i.test(thumbprint)) throw new Error('Authenticode did not return a valid signer certificate');
  return thumbprint;
}

/** Текст latest.yml с новым хешем и размером установщика */
function withInstaller(latest, { sha512, size }) {
  if (!/^sha512: /m.test(latest) || !/^ +sha512: /m.test(latest) || !/^ +size: /m.test(latest)) throw new Error('latest.yml не похож на файл автообновления');
  return latest
    .replace(/^( *)sha512: .*$/gm, (_, indent) => `${indent}sha512: ${sha512}`)
    .replace(/^( +)size: .*$/m, (_, indent) => `${indent}size: ${size}`)
    .replace(/^ +blockMapSize: .*\n/m, '');
}

function useSignedInstaller(distDir, signedDir, { verifySignature = verifyAuthenticodeSignature } = {}) {
  const latest = path.join(distDir, 'latest.yml');
  const manifest = fs.readFileSync(latest, 'utf8');
  const manifestPath = /^path:\s*(.+?)\s*$/m.exec(manifest)?.[1]?.replace(/^['"]|['"]$/g, '');
  const fileUrl = /^\s+-\s+url:\s*(.+?)\s*$/m.exec(manifest)?.[1]?.replace(/^['"]|['"]$/g, '');
  const expectedName = manifestPath && path.basename(manifestPath);
  if (!expectedName || manifestPath !== expectedName || fileUrl !== expectedName || !/^Sozvon-Setup-.+\.exe$/i.test(expectedName)) {
    throw new Error('latest.yml не содержит корректное имя установщика');
  }
  const signedFile = path.join(signedDir, expectedName);
  if (!fs.existsSync(signedFile) || !fs.statSync(signedFile).isFile()) {
    throw new Error(`Нет подписанного установщика ${expectedName} в ${signedDir}`);
  }
  try {
    verifySignature(signedFile);
  } catch (error) {
    throw new Error(`Подпись Authenticode установщика недействительна: ${error?.message || error}`);
  }
  const target = path.join(distDir, expectedName);
  fs.copyFileSync(signedFile, target);
  fs.rmSync(`${target}.blockmap`, { force: true });
  const file = fs.readFileSync(target);
  const sha512 = crypto.createHash('sha512').update(file).digest('base64');
  fs.writeFileSync(latest, withInstaller(manifest, { sha512, size: file.length }));
}

if (require.main === module) useSignedInstaller(process.argv[2], process.argv[3]);

module.exports = { useSignedInstaller, verifyAuthenticodeSignature, withInstaller };
