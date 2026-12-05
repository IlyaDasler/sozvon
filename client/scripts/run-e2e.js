// Портативный прогон сквозных сценариев для CI.
// Запускается из client: node scripts/run-e2e.js e2e-groups e2e-hubs ...
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { e2eScenarioPreflight } = require('../e2e-safety-policy');
const { classifyE2ERun, readE2EResult } = require('./e2e-result-file');

const client = path.resolve(__dirname, '..');
const electron =
  process.platform === 'win32'
    ? path.join(client, 'node_modules', 'electron', 'dist', 'electron.exe')
    : path.join(client, 'node_modules', 'electron', 'dist', 'electron');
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

const helperScripts = new Set(['e2e-device-child']);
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

const tmp = path.join(os.tmpdir(), `sozvon-e2e-${process.pid}`);
fs.mkdirSync(tmp, { recursive: true });
const profileRoot = path.join(client, `.e2e-profile-${process.pid}`);
fs.mkdirSync(profileRoot, { recursive: true });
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
  const userData = path.join(profileRoot, `profile-${name}`);
  const sessionData = path.join(profileRoot, `session-${name}`);
  const resultFile = path.join(profileRoot, `result-${name}.json`);
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(sessionData, { recursive: true });
  try {
    fs.rmSync(resultFile, { force: true });
  } catch {}
  const gpu = process.env.E2E_NO_GPU ? ['--disable-gpu'] : [];
  const saveFailureOutput = process.env.E2E_SAVE_FAILURE_LOG === '1' || process.env.E2E_TRACE === '1';
  const res = spawnSync(electron, ['--no-sandbox', ...gpu, `scripts/${name}.js`], {
    cwd: client,
    env: { ...env, SOZVON_E2E_USER_DATA: userData, SOZVON_E2E_SESSION_DATA: sessionData, E2E_RESULT_FILE: resultFile },
    stdio: saveFailureOutput ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: saveFailureOutput ? 'utf8' : undefined,
    maxBuffer: saveFailureOutput ? 8 * 1024 * 1024 : undefined,
    timeout: scenarioTimeoutMs
  });
  const capturedOutput = saveFailureOutput ? `${res.stdout || ''}${res.stderr || ''}` : '';
  if (saveFailureOutput && capturedOutput) {
    const maxConsoleBytes = 64 * 1024;
    process.stdout.write(
      capturedOutput.length > maxConsoleBytes
        ? `[E2E output truncated to last ${maxConsoleBytes} characters; full bounded log saved below]\n${capturedOutput.slice(-maxConsoleBytes)}`
        : capturedOutput
    );
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  if (res.error) console.error(`${name}: ${res.error.message}`);
  const result = classifyE2ERun(res.status, requiresResult, readE2EResult(resultFile));
  const line = `${name.padEnd(24)} ${result.passed ? 'OK' : `FAIL(${result.reason})`} ${String(seconds).padStart(4)}s`;
  summary.push(line);
  console.log(line);
  if (!result.passed) {
    failed++;
    const redactedOutput = capturedOutput
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
      .replace(/("(?:token|accessToken|refreshToken|password)"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2');
    fs.writeFileSync(
      path.join(logs, `${name}.log`),
      `exit=${res.status} signal=${res.signal || ''}\n${redactedOutput.slice(-300_000)}`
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
