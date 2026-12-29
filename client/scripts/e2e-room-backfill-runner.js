// Starts a disposable loopback Go API and runs browser or Electron scenarios
// against it (defaults to multi-device history). All signing keys, database
// files, and Electron profiles live in a unique OS temp directory.
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { e2eMissingPrerequisites, e2eSafetyHazards } = require('../e2e-safety-policy');

const clientDir = path.resolve(__dirname, '..');
const repoDir = path.resolve(clientDir, '..');
const serverDir = path.join(repoDir, 'server-go');
const helperScripts = new Set(['e2e-device-child']);

function reservePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function totpCode(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[19] & 15;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function postApi(base, route, body, token) {
  const response = await fetch(`${base}/api${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Device-Key': 'e2e-device-key',
      ...(token && { Authorization: `Bearer ${token}` })
    },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`Disposable API ${route}: ${result.error || response.status}`);
  return result;
}

async function provisionModerationAdmin(base, inviteCode) {
  const username = `e2e_moderator_${Date.now().toString(36)}`;
  const password = 'test-pass-1';
  const registered = await postApi(base, '/register', {
    username,
    password,
    displayName: 'E2E Moderator',
    inviteCode
  });
  const setup = await postApi(base, '/me/2fa/setup', { password }, registered.token);
  await postApi(base, '/me/2fa/enable', { code: totpCode(setup.secret) }, registered.token);
  return { username, password, totpSecret: setup.secret, userId: registered.user.id };
}

async function main(scenarios, draftSwap) {
  const webHistory = scenarios.length === 1 && scenarios[0] === '--web-history';
  if (webHistory) scenarios.pop();
  else if (!scenarios.length) scenarios.push('e2e-multidevice');
  const upgrade = !draftSwap && scenarios.includes('e2e-upgrade-history');
  if (upgrade && (!process.env.E2E_OLD || scenarios.length !== 1)) {
    throw new Error('Запустите e2e-upgrade-history отдельно, указав E2E_OLD на client из тега v3.9.5 рядом с server-go');
  }
  if (!webHistory) {
    const electron = require('electron');
    if (!fs.existsSync(electron)) throw new Error(`Нет Electron: ${electron}`);
  }
  for (const scenario of scenarios) {
    const script = path.join(clientDir, 'scripts', `${scenario}.js`);
    if (!/^e2e-[a-z0-9-]+$/.test(scenario) || !fs.existsSync(script)) {
      throw new Error(`Недопустимый E2E-сценарий: ${scenario}`);
    }
    if (helperScripts.has(scenario)) {
      throw new Error(`${scenario} — вспомогательный процесс, запускается только из соответствующего E2E-сценария`);
    }
    const missing = e2eMissingPrerequisites(scenario);
    if (missing.length) {
      throw new Error(`${scenario} требует локальный SFU; не заданы обязательные переменные ${missing.join(', ')}`);
    }
    const source = fs.readFileSync(script, 'utf8');
    if (
      !/\brunTest\s*\(/.test(source) &&
      !/\bapp\.whenReady\s*\(/.test(source) &&
      !/require\(['"]\.\.\/main\.js['"]\)/.test(source)
    ) {
      throw new Error(`${scenario} — это не запускаемый E2E-сценарий`);
    }
    const hazards = e2eSafetyHazards(source, { scenario, env: process.env });
    if (hazards.length && process.env.E2E_ALLOW_UNSAFE_DESKTOP_TESTS !== '1') {
      throw new Error(
        `${scenario} требует ${hazards.join(', ')}; для намеренного запуска задайте E2E_ALLOW_UNSAFE_DESKTOP_TESTS=1`
      );
    }
  }
  // macOS exposes TMPDIR via /var -> /private/var. The backup tool rejects
  // symlinks in both roots, so create the fixture under the physical path.
  const tempRoot = fs.realpathSync.native(draftSwap?.profile || os.tmpdir());
  const tempDir = fs.mkdtempSync(path.join(tempRoot, 'sozvon-room-backfill-'));
  let server;
  try {
    const dataDir = path.join(tempDir, 'data');
    fs.mkdirSync(dataDir);
    const keys = crypto.generateKeyPairSync('ed25519');
    const signingPath = path.join(tempDir, 'update-signing-key.pem');
    fs.writeFileSync(signingPath, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    const port = await reservePort();
    const base = `http://127.0.0.1:${port}`;
    const env = {
      ...process.env,
      PORT: String(port),
      LISTEN_ADDR: `127.0.0.1:${port}`,
      DATA_DIR: dataDir,
      WEB_DIR: path.join(clientDir, 'renderer'),
      MAIL_TEST_FILE: path.join(tempDir, 'mail.jsonl'),
      INVITE_CODE: 'friends',
      E2E_INVITE: 'friends',
      AUTH_RATE_LIMIT: '100',
      // Multi-device history fixtures include more than one page of root and
      // thread messages; keep the disposable API from rate-limiting its own
      // deterministic setup while production defaults remain unchanged.
      MESSAGE_RATE_LIMIT: '500',
      UPDATE_SIGNING_KEY: signingPath,
      SOZVON_UPDATE_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      SOZVON_E2E_SERVER: base,
      // Reuse compiled dependencies across repeated builds on the disposable CI runner.
      ...(process.env.RUNNER_ENVIRONMENT === 'github-hosted' ? {} : { GOCACHE: path.join(tempDir, 'go-cache') }),
      TEMP: tempDir,
      TMP: tempDir
    };
    fs.writeFileSync(env.MAIL_TEST_FILE, '', { mode: 0o600 });
    const serverExe = path.join(tempDir, process.platform === 'win32' ? 'sozvon-e2e-server.exe' : 'sozvon-e2e-server');
    // The test servers generate their own disposable session secret.
    delete env.JWT_SECRET;
    const buildServer = (cwd, output, target = '.') => {
      const tags = output === serverExe ? ['-tags=e2e'] : [];
      const build = spawnSync('go', ['build', ...tags, '-o', output, target], { cwd, env, encoding: 'utf8', timeout: 180_000 });
      if (build.status !== 0)
        throw new Error(`Не удалось собрать временный E2E API: ${build.stderr || build.stdout || build.error?.message}`);
    };
    buildServer(serverDir, serverExe);
    const apiTracePath = path.join(clientDir, 'e2e-logs', `${scenarios.join('-')}-api.log`);
    if (env.E2E_TRACE === '1') {
      fs.mkdirSync(path.dirname(apiTracePath), { recursive: true });
      fs.writeFileSync(apiTracePath, '');
    }
    // Keep the API on loopback and redirect logs to a file. The runner blocks
    // in spawnSync while Electron scenarios execute; piping Go slog output here
    // can fill the OS pipe and deadlock HTTP handlers once the pipe is full.
    const serverLogPath = env.E2E_TRACE === '1' ? apiTracePath : path.join(tempDir, 'server.log');
    const startServer = (serverEnv, executable = serverExe) => {
      const logFd = fs.openSync(serverLogPath, 'a');
      try {
        return spawn(executable, [], {
          cwd: serverDir,
          env: serverEnv,
          stdio: ['ignore', logFd, logFd],
          windowsHide: true
        });
      } finally {
        fs.closeSync(logFd);
      }
    };
    const waitForServer = async () => {
      let ready = false;
      for (let attempt = 0; attempt < 120 && !ready; attempt++) {
        if (server.exitCode !== null)
          throw new Error(`E2E API exited early: ${fs.readFileSync(serverLogPath, 'utf8').slice(-4000)}`);
        ready = await fetch(`${base}/api/health`).then(
          (response) => response.ok,
          () => false
        );
        if (!ready) await wait(250);
      }
      if (!ready)
        throw new Error(`E2E API did not become ready: ${fs.readFileSync(serverLogPath, 'utf8').slice(-4000)}`);
    };
    const stopServer = async () => {
      if (!server || server.exitCode !== null) return;
      const child = server;
      child.kill();
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), wait(5000)]);
      if (child.exitCode === null && child.signalCode === null)
        throw new Error('Disposable E2E API did not stop before test fixture restart');
      server = null;
    };

    const runScenarios = (testEnv) => {
      const test = spawnSync(process.execPath, ['scripts/run-e2e.js', ...scenarios], {
        cwd: clientDir,
        env: testEnv,
        timeout: 600_000,
        stdio: 'inherit'
      });
      if (test.error) throw test.error;
      if (test.status !== 0) throw new Error(`${scenarios.join(', ')} exited with ${test.status ?? test.signal}`);
    };
    if (upgrade) {
      const oldClient = path.resolve(env.E2E_OLD);
      const oldExe = path.join(tempDir, 'old-' + path.basename(serverExe));
      buildServer(path.resolve(oldClient, '../server-go'), oldExe);
      env.E2E_HISTORY_FILE = path.join(tempDir, 'history.json');
      server = startServer({ ...env, WEB_DIR: path.join(oldClient, 'renderer') }, oldExe);
      await waitForServer();
      if (!env.E2E_LEGACY_ASAR) {
        // Electron's utility process resolves dependencies beside its entry point.
        // Keep the tagged checkout read-only and use the exact same pinned package.
        const storage = path.join(tempDir, 'storage-395');
        const dependency = path.join(clientDir, 'node_modules/hash-wasm');
        if (require(path.join(oldClient, 'package.json')).dependencies['hash-wasm'] !== require(path.join(dependency, 'package.json')).version)
          throw Error('Unexpected hash-wasm version for 3.9.5');
        for (const name of ['identity-worker.js', 'identity-vault.js', 'identity-open-rate-limit.js', 'ratchet-mutation.js',
          'device-key.js', 'vault.js', 'safe-storage.js', 'atomic-file.js', 'renderer/x3dh.js', 'renderer/ratchet-dh.js']) {
          fs.cpSync(path.join(oldClient, name), path.join(storage, name));
        }
        fs.cpSync(dependency, path.join(storage, 'node_modules/hash-wasm'), { recursive: true });
      }
      runScenarios({ ...env, E2E_HISTORY_STAGE: 'seed' });
      if (env.E2E_RESTORE_BACKUP === '1') {
        const backupExe = path.join(tempDir, 'backup-' + path.basename(serverExe));
        const backup = path.join(tempDir, 'backup');
        buildServer(serverDir, backupExe, './cmd/backup');
        const snapshot = spawnSync(backupExe, [], {
          cwd: serverDir, env: { ...env, BACKUP_DIR: backup }, windowsHide: true, timeout: 60000, encoding: 'utf8'
        });
        if (snapshot.status !== 0) throw new Error(snapshot.stderr || snapshot.error?.message || 'Ошибка резервного копирования');
        const databases = fs.readdirSync(backup).filter(name => /^sozvon-.*\.db$/.test(name));
        if (databases.length !== 1) throw new Error('Ожидалась ровно одна проверенная копия базы');
        env.DATA_DIR = path.join(tempDir, 'restored');
        fs.mkdirSync(env.DATA_DIR);
        // The backup service never has access to the API's secret. Reprovision
        // it separately unless we are explicitly testing session invalidation.
        if (env.E2E_ROTATE_SESSION_SECRET !== '1') {
          fs.copyFileSync(path.join(dataDir, 'secret.key'), path.join(env.DATA_DIR, 'secret.key'), fs.constants.COPYFILE_EXCL);
        }
        fs.copyFileSync(path.join(backup, databases[0]), path.join(env.DATA_DIR, 'sozvon.db'));
        for (const folder of ['files', 'avatars', 'banners', 'wallpapers']) {
          const source = path.join(backup, folder);
          if (fs.existsSync(source)) fs.cpSync(source, path.join(env.DATA_DIR, folder), { recursive: true });
        }
        console.log('✔ Снимок работающей 3.9.5 восстановлен в отдельную пустую папку');
      }
      await stopServer();
      // Exercise the real version policy between the last old-client session and its upgrade.
      env.MIN_CLIENT_VERSION = '4.0.0';
      env.LATEST_CLIENT_VERSION = require('../package.json').version;
      env.E2E_HISTORY_STAGE = 'verify';
    }
    server = startServer(env);
    await waitForServer();

    if (draftSwap) {
      // One loopback origin, two independent Electron processes. Neither one
      // keeps the .app archive open while the actual updater replaces it.
      const fixture = {
        ...env,
        E2E_SWITCHES: 'mute-audio', E2E_SHOW: '0', E2E_REAL_DEVICES: '0',
        E2E_HISTORY_FILE: path.join(tempDir, 'history.json'),
        E2E_PACKAGED_ROOT: draftSwap.archive,
        E2E_LEGACY_ASAR: '',
        E2E_RESTORE_BACKUP: '0', E2E_ROTATE_SESSION_SECRET: '0'
      };
      const checkWorker = require('./check-identity-worker');
      checkWorker(draftSwap.archive + '.unpacked');
      runScenarios({ ...fixture, E2E_HISTORY_STAGE: 'draft-seed', E2E_PREVIOUS_VERSION: draftSwap.previousVersion });
      const installed = await draftSwap.install();
      checkWorker(draftSwap.archive + '.unpacked');
      runScenarios({ ...fixture, E2E_HISTORY_STAGE: 'draft-verify' });
      return installed;
    }

    if (upgrade) runScenarios({ ...env, E2E_HISTORY_STAGE: 'required' });
    if (webHistory) await require('./check-web-release').checkWebRelease(base);

    let e2eEnv = { ...env, SOZVON_E2E_SERVER: base, E2E_ARTIFACT_DIR: path.join(clientDir, 'e2e-logs', 'railplate') };
    if (scenarios.includes('e2e-moderation-notifications')) {
      // Bootstrap a disposable account, enable TOTP through the public user
      // API, then restart only the loopback fixture so its normal super-admin
      // bootstrap promotes that existing user. No production credentials or
      // database are involved.
      const admin = await provisionModerationAdmin(base, env.E2E_INVITE);
      await stopServer();
      env.SUPER_ADMIN_USER_IDS = String(admin.userId);
      env.E2E_ADMIN_USERNAME = admin.username;
      env.E2E_ADMIN_PASSWORD = admin.password;
      env.E2E_ADMIN_TOTP_SECRET = admin.totpSecret;
      server = startServer(env);
      await waitForServer();
      e2eEnv = { ...env, SOZVON_E2E_SERVER: base, E2E_ARTIFACT_DIR: path.join(clientDir, 'e2e-logs', 'railplate') };
    }

    if (scenarios.includes('e2e-large-account')) {
      const account = await postApi(base, '/register', {
        username: 'directory_reader', displayName: 'Directory', password: 'test-pass-1', inviteCode: env.E2E_INVITE
      });
      // Only write to this runner's disposable database while the API is stopped.
      await stopServer();
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(path.join(dataDir, 'sozvon.db'));
      try {
        const { seedDirectory } = require('./directory-fixture');
        e2eEnv.E2E_DIRECTORY = JSON.stringify(seedDirectory(db, account.user.id));
      } finally {
        db.close();
      }
      server = startServer(env);
      await waitForServer();
    }

    let historyFixture;
    if (webHistory || scenarios.includes('e2e-history-window')) {
      const account = (username) => postApi(base, '/register', {
        username, displayName: username, password: 'test-pass-1', inviteCode: env.E2E_INVITE
      });
      const a = await account('history_reader');
      const b = await account('history_writer');
      await postApi(base, '/contacts', { username: b.user.username }, a.token);
      await postApi(base, '/friend-requests/' + a.user.id + '/accept', {}, b.token);
      const hub = await postApi(base, '/hubs', { name: 'История' }, a.token);
      const room = await postApi(base, '/rooms', { name: 'Архив', kind: 'text', hubId: hub.id }, a.token);
      // Only seed the database created above by this runner, with the API stopped.
      await stopServer();
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(path.join(dataDir, 'sozvon.db'));
      try {
        const seq = 'WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<100000) ';
        const start = Date.now() - 100001000;
        db.prepare(seq + "INSERT INTO messages(from_id,to_id,text,created_at) SELECT ?,?,'dm-' || i,? + i*1000 FROM seq")
          .run(b.user.id, a.user.id, start);
        db.prepare(seq + "INSERT INTO room_messages(room_id,from_id,text,created_at) SELECT ?,?,'room-' || i,? + i*1000 FROM seq")
          .run(room.id, a.user.id, start);
        historyFixture = {
          dm: db.prepare('SELECT MIN(id) AS first FROM messages WHERE from_id=? AND to_id=?').get(b.user.id,a.user.id).first,
          room: db.prepare('SELECT MIN(id) AS first FROM room_messages WHERE room_id=?').get(room.id).first,
          peer: b.user.id, roomId: room.id
        };
        e2eEnv.E2E_HISTORY_ROWS = JSON.stringify(historyFixture);
      } finally {
        db.close();
      }
      server = startServer(env);
      await waitForServer();
    }
    if (webHistory) {
      const { checkWebHistory } = require('./check-web-history');
      await checkWebHistory(base, env.SOZVON_UPDATE_PUBLIC_KEY, env.E2E_INVITE, postApi, env.MAIL_TEST_FILE, historyFixture);
      return;
    }

    runScenarios(e2eEnv);
  } finally {
    if (server && server.exitCode === null) {
      server.kill();
      await Promise.race([new Promise((resolve) => server.once('exit', resolve)), wait(2000)]);
    }
    if (path.dirname(tempDir) === tempRoot && /^sozvon-room-backfill-[a-zA-Z0-9]+$/.test(path.basename(tempDir))) {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

module.exports.runDraftUpgrade = (options) => main(['e2e-upgrade-history'], options);

if (require.main === module) main(process.argv.slice(2)).catch((error) => {
  console.error(error.stack || error.message || error);
  process.exitCode = 1;
});
