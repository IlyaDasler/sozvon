const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Console } = require('node:console');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  guardConsoleMethods,
  guardConsoleStream,
  guardUncaughtConsoleEpipe,
  isConsoleWriteEpipe,
  writeMainError,
  writeUpdateStatus
} = require('../main-log');

test('process fallback recognizes only Electron console EPIPE stacks', () => {
  assert.equal(
    isConsoleWriteEpipe(
      Object.assign(new Error('closed'), {
        code: 'EPIPE',
        stack: 'Error: closed\n    at [kWriteToConsole] (node:internal/console/constructor:311:16)'
      })
    ),
    true
  );
  assert.equal(
    isConsoleWriteEpipe(
      Object.assign(new Error('closed pipe'), {
        code: 'EPIPE',
        stack: 'Error: closed pipe\n    at Socket._write (node:net:75:18)'
      })
    ),
    false
  );
  assert.equal(
    isConsoleWriteEpipe(
      Object.assign(new Error('console broke'), {
        code: 'EFORMAT',
        stack: 'Error: console broke\n    at node:internal/console/constructor'
      })
    ),
    false
  );
});

test('uncaught Electron console EPIPE is logged once; unrelated uncaught errors still throw', () => {
  const processStub = new EventEmitter();
  const reported = [];
  assert.equal(
    guardUncaughtConsoleEpipe(processStub, (error) => reported.push(error.message)),
    true
  );
  const epipe = Object.assign(new Error('closed console'), {
    code: 'EPIPE',
    stack: 'Error: closed console\n    at [kWriteToConsole] (node:internal/console/constructor:311:16)'
  });
  assert.doesNotThrow(() => processStub.emit('uncaughtException', epipe));
  assert.doesNotThrow(() => processStub.emit('uncaughtException', epipe));
  assert.deepEqual(reported, ['closed console']);
  const other = Object.assign(new Error('unexpected app failure'), {
    code: 'EPIPE',
    stack: 'Error: unexpected app failure'
  });
  assert.throws(() => processStub.emit('uncaughtException', other), {
    code: 'EPIPE',
    message: 'unexpected app failure'
  });
});

test('uncaught EPIPE guard can be installed before its app-log reporter exists', () => {
  const processStub = new EventEmitter();
  const earlyReported = [];
  const lateReported = [];
  guardUncaughtConsoleEpipe(processStub);
  const listenerCount = processStub.listenerCount('uncaughtException');
  guardUncaughtConsoleEpipe(processStub, (error) => lateReported.push(error.message));
  const epipe = Object.assign(new Error('early console write'), {
    code: 'EPIPE',
    stack: 'Error: early console write\n    at [kWriteToConsole] (node:internal/console/constructor:311:16)'
  });
  assert.doesNotThrow(() => processStub.emit('uncaughtException', epipe));
  assert.equal(processStub.listenerCount('uncaughtException'), listenerCount);
  assert.deepEqual(earlyReported, []);
  assert.deepEqual(lateReported, ['early console write']);
});

test('a closed GUI console pipe does not become an uncaught EPIPE', () => {
  const stream = new EventEmitter();
  stream.write = () => {
    throw Object.assign(new Error('closed'), { code: 'EPIPE' });
  };
  const logger = new Console({ stdout: stream, stderr: stream, ignoreErrors: false });
  const reported = [];
  assert.equal(
    guardConsoleStream(stream, (error) => reported.push(error)),
    true
  );
  assert.doesNotThrow(() => logger.warn('safeStorage warning'));
  assert.doesNotThrow(() => stream.emit('error', Object.assign(new Error('closed'), { code: 'EPIPE' })));
  assert.equal(reported.length, 0);
});

test('Electron console EPIPE is contained while other console failures still surface', () => {
  const logger = {
    warn() {
      throw Object.assign(new Error('closed launcher pipe'), { code: 'EPIPE' });
    },
    error() {
      throw Object.assign(new Error('formatter failure'), { code: 'EFORMAT' });
    }
  };
  const reported = [];
  assert.equal(
    guardConsoleMethods(logger, ['warn', 'error'], (error, method) => reported.push([error.code, method])),
    true
  );
  assert.doesNotThrow(() => logger.warn('safeStorage warning'));
  assert.throws(() => logger.error('real failure'), { code: 'EFORMAT' });
  assert.deepEqual(reported, [['EPIPE', 'warn']]);
});

test('console guards installed before app startup can adopt the later file reporter', () => {
  const logger = {
    warn() {
      throw Object.assign(new Error('closed launcher pipe'), { code: 'EPIPE' });
    }
  };
  const earlyReported = [];
  const lateReported = [];
  guardConsoleMethods(logger, ['warn']);
  guardConsoleMethods(logger, ['warn'], (error, method) => lateReported.push([error.code, method]));
  assert.doesNotThrow(() => logger.warn('early Electron warning'));
  assert.deepEqual(earlyReported, []);
  assert.deepEqual(lateReported, [['EPIPE', 'warn']]);
});

test('unexpected console stream errors are sent to the app log reporter', () => {
  const stream = new EventEmitter();
  const reported = [];
  guardConsoleStream(stream, (error) => reported.push(error));
  const failure = Object.assign(new Error('disk issue'), { code: 'EIO' });
  stream.emit('error', failure);
  assert.deepEqual(reported, [failure]);
});

test('repeated stream guards keep one error listener and update the later app-log reporter', () => {
  const stream = new EventEmitter();
  stream.write = () => true;
  const earlyReport = [];
  const lateReport = [];
  guardConsoleStream(stream, (error) => earlyReport.push(error));
  const listenerCount = stream.listenerCount('error');
  guardConsoleStream(stream, (error) => lateReport.push(error));
  const failure = Object.assign(new Error('stream failure'), { code: 'EIO' });
  stream.emit('error', failure);
  assert.equal(stream.listenerCount('error'), listenerCount);
  assert.deepEqual(earlyReport, []);
  assert.deepEqual(lateReport, [failure]);
});

test('update log omits release notes, credentials and stale errors, and bounds growth', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-update-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'update.log');
  const status = {
    state: 'error', version: '4.0.0', notes: 'private notes', token: 'secret',
    message: 'ENOENT\nhttps://example.test?token=secret Bearer hidden'
  };
  assert.equal(writeUpdateStatus(file, status), true);
  assert.equal(writeUpdateStatus(file, { ...status, state: 'ready' }), true);
  const log = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(log, /private notes|secret|hidden/);
  const lines = log.trim().split('\n').map(line => JSON.parse(line.slice(line.indexOf(' ') + 1)));
  assert.match(lines[0].message, /ENOENT/);
  assert.deepEqual(lines[1], { state: 'ready', version: '4.0.0' });
  fs.truncateSync(file, 1024 * 1024);
  assert.equal(writeUpdateStatus(file, { state: 'latest' }), true);
  assert.ok(fs.statSync(file).size < 256);
  assert.match(fs.readFileSync(file, 'utf8'), /latest/);
});

test('update log cleanup leaves a file with another hard link intact', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-linked-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = path.join(dir, 'original');
  const log = path.join(dir, 'update.log');
  fs.writeFileSync(original, 'preserve');
  fs.truncateSync(original, 1024 * 1024);
  fs.linkSync(original, log);
  assert.equal(writeUpdateStatus(log, { state: 'latest' }), false);
  assert.equal(fs.statSync(original).size, 1024 * 1024);
  assert.equal(fs.readFileSync(original, 'utf8').slice(0, 8), 'preserve');
});

test('main process errors can be written without using stderr', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-main-log-'));
  const logFile = path.join(dir, 'main.log');
  try {
    assert.equal(writeMainError(logFile, 'startup', new Error('device unavailable')), true);
    assert.match(fs.readFileSync(logFile, 'utf8'), /\[startup\].*device unavailable/s);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main process log is owner-only on POSIX', (t) => {
  if (process.platform === 'win32') return t.skip('POSIX permission bits are unavailable on Windows');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-main-log-mode-'));
  const logFile = path.join(dir, 'main.log');
  try {
    assert.equal(writeMainError(logFile, 'startup', new Error('private diagnostic')), true);
    assert.equal(fs.statSync(logFile).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main process logger tightens permissions on an existing log', (t) => {
  if (process.platform === 'win32') return t.skip('POSIX permission bits are unavailable on Windows');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-main-log-existing-'));
  const logFile = path.join(dir, 'main.log');
  try {
    fs.writeFileSync(logFile, 'previous diagnostic\n', { mode: 0o644 });
    assert.equal(writeMainError(logFile, 'runtime', new Error('new diagnostic')), true);
    assert.equal(fs.statSync(logFile).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main process logger refuses to follow a symlink on POSIX', (t) => {
  if (process.platform === 'win32') return t.skip('symlink creation may require Windows developer mode');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-main-log-link-'));
  const target = path.join(dir, 'target.log');
  const logFile = path.join(dir, 'main.log');
  try {
    fs.writeFileSync(target, 'untouched\n', { mode: 0o600 });
    fs.symlinkSync(target, logFile);
    assert.equal(writeMainError(logFile, 'startup', new Error('must not be written')), false);
    assert.equal(fs.readFileSync(target, 'utf8'), 'untouched\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('diagnostic logs filter credentials before writing to disk or printing test output', () => {
  const { diagnosticText } = require('../diagnostic-text');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-logs-'));
  const log = path.join(dir, 'main.log');
  try {
    const message = 'Authorization: Bearer synthetic.secret-1 ' +
      JSON.stringify({ newPassword: 'a"synthetic', token: 'synthetic', totpCode: 'synthetic', status: 401 }) +
      ' https://example.invalid/?ticket=synthetic&status=expired';
    assert.equal(writeMainError(log, 'callback?code=synthetic', new Error(message)), true);
    for (const text of [diagnosticText(message), fs.readFileSync(log, 'utf8')]) {
      assert.doesNotMatch(text, /synthetic/);
      assert.match(text, /401/);
      assert.match(text, /&status=expired/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
