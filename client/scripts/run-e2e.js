// Портативный прогон сквозных сценариев для CI.
// Запускается из client: node scripts/run-e2e.js e2e-groups e2e-hubs ...
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { diagnosticText } = require('../diagnostic-text');
const { guardConsoleStream, guardConsoleMethods } = require('../main-log');
guardConsoleStream(process.stdout);
guardConsoleStream(process.stderr);
guardConsoleMethods(console);
const { e2eScenarioPreflight } = require('../e2e-safety-policy');
const { classifyE2ERun, readE2EResult } = require('./e2e-result-file');

const client = path.resolve(__dirname, '..');
// Electron resolves its native executable, including the .app bundle on macOS.
const electron = require('electron');
const names = process.argv.slice(2);
const scenarioTimeoutMs = Number(process.env.E2E_TOTAL_TIMEOUT_MS) || 600_000;
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
if (!fs.existsSync(electron)) {
  console.error(`Нет Electron: ${electron}`);
  process.exit(2);
}
if (!names.length) {
  console.error('Укажи сценарии: node scripts/run-e2e.js e2e-groups ...');
  process.exit(2);
}

const helperScripts = new Set(['e2e-device-child', 'e2e-entry']);
for (const name of names) {
  const script = path.join(client, 'scripts', `${name}.js`);
  if (!/^e2e-[a-z0-9-]+$/.test(name) || !fs.existsSync(script)) {
    console.error(`Недопустимый E2E-сценарий: ${name}`);
    process.exit(2);
  }
  const preflight = e2eScenarioPreflight(name, fs.readFileSync(script, 'utf8'), { env, helperScripts });
  if (!preflight.ok) {
    console.error(`${name}: ${preflight.reason}`);
    process.exit(2);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-e2e-'));
const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-e2e-profile-'));
env.TEMP = tmp;
env.TMP = tmp;
env.MAIL_TEST_FILE = env.MAIL_TEST_FILE || path.join(tmp, 'mail.log');
env.LINK_PREVIEW_ALLOW_PRIVATE = '1';

const requestedLogs = process.env.E2E_LOG_DIR;
if (requestedLogs && !path.isAbsolute(requestedLogs)) {
  console.error('E2E_LOG_DIR must be an absolute path');
  process.exit(2);
}
const logs = requestedLogs ? path.resolve(requestedLogs) : path.join(client, 'e2e-logs');
fs.mkdirSync(logs, { recursive: true });
const summary = [];
let failed = 0;

for (const name of names) {
  const started = Date.now();
  const script = path.join(client, 'scripts', `${name}.js`);
  const requiresResult = fs.readFileSync(script, 'utf8').includes('runTest(');
  const userData = fs.mkdtempSync(path.join(profileRoot, `profile-${name}-`));
  const sessionData = fs.mkdtempSync(path.join(profileRoot, `session-${name}-`));
  // Keep the result and console log unique even when the profile survives a restart.
  const resultFile = path.join(userData, 'result.json');
  let profile = userData,
    partition = sessionData;
  if (name === 'e2e-upgrade-history') {
    const parent = path.dirname(env.E2E_HISTORY_FILE || '');
    if (
      !path.isAbsolute(parent) ||
      !/^sozvon-room-backfill-[a-zA-Z0-9]+$/.test(path.basename(parent)) ||
      !['seed', 'required', 'verify', 'draft-seed', 'draft-verify'].includes(env.E2E_HISTORY_STAGE)
    )
      throw Error('Expected disposable upgrade fixture');
    profile = path.join(parent, 'upgrade-profile');
    partition = path.join(parent, 'upgrade-session');
    for (const dir of [profile, partition]) {
      if (['seed', 'draft-seed'].includes(env.E2E_HISTORY_STAGE)) fs.mkdirSync(dir);
      else if (!fs.lstatSync(dir).isDirectory()) throw Error('Missing previous profile');
    }
  }
  const gpu = process.env.E2E_NO_GPU === '1' ? ['--disable-gpu'] : [];
  // Electron inherits a regular file. It stays writable even if the terminal closes mid-test.
  const logFile = path.join(userData, 'electron.log');
  const fd = fs.openSync(logFile, 'wx', 0o600);
  let res;
  let output;
  try {
    res = spawnSync(
      electron,
      [
        ...(name.startsWith('e2e-catalogue') || name === 'e2e-vk-native' ? [] : ['--no-sandbox']),
        ...gpu,
        'scripts/e2e-entry.js'
      ],
      {
        cwd: client,
        windowsHide: true,
        env: {
          ...env,
          SOZVON_E2E_SCENARIO: name,
          SOZVON_E2E_USER_DATA: profile,
          SOZVON_E2E_SESSION_DATA: partition,
          E2E_RESULT_FILE: resultFile
        },
        stdio: ['ignore', fd, fd],
        timeout: scenarioTimeoutMs
      }
    );
  } finally {
    fs.closeSync(fd);
  }
  const input = fs.openSync(logFile, 'r');
  try {
    const size = fs.fstatSync(input).size;
    const tail = Buffer.alloc(Math.min(size, 300_000));
    const read = fs.readSync(input, tail, 0, tail.length, size - tail.length);
    output = tail.toString('utf8', 0, read);
  } finally {
    fs.closeSync(input);
  }
  const report = readE2EResult(resultFile);
  const capturedOutput = diagnosticText([output, report?.error].filter(Boolean).join('\n')).trim();
  if (capturedOutput) {
    const maxConsoleBytes = 64 * 1024;
    console.log(
      capturedOutput.length > maxConsoleBytes
        ? `[E2E output truncated to last ${maxConsoleBytes} characters]\n${capturedOutput.slice(-maxConsoleBytes)}`
        : capturedOutput
    );
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  if (res.error) console.error(`${name}: ${res.error.message}`);
  const result = classifyE2ERun(res.status, requiresResult, report);
  const line = `${name.padEnd(24)} ${result.passed ? 'OK' : `FAIL(${result.reason})`} ${String(seconds).padStart(4)}s`;
  summary.push(line);
  console.log(line);
  if (!result.passed) {
    failed++;
    const alert = `${new Date().toISOString()} ${name} ${result.reason}`;
    fs.appendFileSync(path.join(logs, '_alerts.log'), `${alert}\n`);
    console.error(`[E2E] ${alert} — ${path.join(logs, `${name}.log`)}`);
    fs.writeFileSync(
      path.join(logs, `${name}.log`),
      `exit=${res.status} signal=${res.signal || ''}\n${capturedOutput.slice(-300_000)}`
    );
  }
}
fs.writeFileSync(path.join(logs, '_summary.txt'), summary.join('\n'));
try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch (error) {
  console.warn(`Не удалось очистить временные данные E2E: ${error.message}`);
}
try {
  fs.rmSync(profileRoot, { recursive: true, force: true });
} catch (error) {
  console.warn(`Не удалось очистить профили E2E: ${error.message}`);
}
process.exit(failed ? 1 : 0);
