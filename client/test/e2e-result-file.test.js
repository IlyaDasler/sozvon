const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { classifyE2ERun, readE2EResult, writeE2EResult } = require('../scripts/e2e-result-file');

test('E2E child refuses a missing or relative result path without creating a checkout artifact', () => {
  assert.equal(writeE2EResult(undefined, { error: 'startup failed' }), false);
  const relativeFile = `sozvon-invalid-result-${process.pid}-${Math.random().toString(36).slice(2)}.json`;
  assert.equal(writeE2EResult(relativeFile, { error: 'startup failed' }), false);
  assert.equal(fs.existsSync(`${relativeFile}.${process.pid}.tmp`), false);
});

test('E2E retries a transient Windows sharing conflict when publishing a reply', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-busy-'));
  const file = path.join(dir, 'result.json');
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', rename);
  mock.mock.mockImplementationOnce(() => {
    throw Object.assign(new Error('busy'), { code: 'EBUSY' });
  });
  try {
    assert.equal(writeE2EResult(file, { id: 2 }), true);
    assert.deepEqual(readE2EResult(file), { id: 2 });
    assert.equal(mock.mock.callCount(), 2);
  } finally {
    mock.mock.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('E2E child atomically writes its result when the parent supplies an absolute path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-e2e-result-'));
  const file = path.join(dir, 'result.json');
  try {
    assert.equal(writeE2EResult(file, { ready: true }), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ready: true });
    assert.deepEqual(readE2EResult(file), { ready: true });
    assert.deepEqual(fs.readdirSync(dir), ['result.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('E2E runner does not accept a zero exit code when a runTest scenario reported failure', () => {
  assert.deepEqual(classifyE2ERun(0, true, { status: 'failed', error: 'expected failure' }), {
    passed: false,
    reason: 'scenario reported failure'
  });
  assert.deepEqual(classifyE2ERun(0, true, null), {
    passed: false,
    reason: 'scenario result missing or invalid'
  });
  assert.deepEqual(classifyE2ERun(0, true, { status: 'passed' }), { passed: true, reason: '' });
  assert.deepEqual(classifyE2ERun(1, false, null), { passed: false, reason: 'process exit 1' });
  assert.deepEqual(classifyE2ERun(0, false, null), { passed: true, reason: '' });
});

test('a broken Electron test exits once and records a redacted failure instead of waiting for a dialog', () => {
  const script = fs.readFileSync(require.resolve('../scripts/e2e-entry.js'), 'utf8');
  for (const event of ['require', 'uncaughtException', 'unhandledRejection', 'stdout', 'stderr']) {
    const proc = new (require('node:events').EventEmitter)();
    proc.stdout = new (require('node:events').EventEmitter)();
    proc.stderr = new (require('node:events').EventEmitter)();
    proc.env = { SOZVON_E2E_SCENARIO: 'e2e-demo', E2E_RESULT_FILE: 'result' };
    const error = Error('test failed: Bearer secret-value');
    const exits = [];
    let output;
    let result;
    const modules = {
      electron: { app: { exit: (code) => exits.push(code) } },
      'node:fs': {
        writeSync: (_, message) => {
          output = message;
          if (event === 'stderr' || event === 'stdout') throw Object.assign(Error('broken pipe'), { code: 'EPIPE' });
        }
      },
      '../diagnostic-text': require('../diagnostic-text'),
      './e2e-result-file': {
        writeE2EResult: (_, data) => {
          result = data;
        }
      }
    };
    require('node:vm').runInNewContext(script, {
      process: proc,
      require(name) {
        if (name !== './e2e-demo.js') return modules[name];
        if (event === 'require') throw error;
      }
    });
    if (event === 'stdout' || event === 'stderr') {
      proc[event].emit('error', Object.assign(error, { code: 'EPIPE' }));
      proc[event].emit('error', error);
    } else if (event !== 'require') proc.emit(event, error);
    proc.emit('uncaughtException', error);
    assert.deepEqual(exits, [1]);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /test failed/);
    assert.doesNotMatch(result.error + output, /secret-value/);
  }
});
