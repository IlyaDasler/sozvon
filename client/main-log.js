const fs = require('node:fs');
const { diagnosticText } = require('./diagnostic-text');
const guardedWrite = Symbol.for('sozvon.mainLog.guardedWrite');
const guardedStreamState = Symbol.for('sozvon.mainLog.guardedStreamState');
const guardedConsoleMethods = Symbol.for('sozvon.mainLog.guardedConsoleMethods');
const guardedUncaughtState = Symbol.for('sozvon.mainLog.guardedUncaughtState');

function writeMainError(logPath, context, error) {
  try {
    const detail = diagnosticText(error instanceof Error ? error.stack || error.message : error);
    return appendLog(logPath, `[${diagnosticText(context)}] ${detail}`);
  } catch {
    return false;
  }
}

function writeUpdateStatus(logPath, { state, version, percent, message }) {
  const entry = { state };
  if (typeof version === 'string') entry.version = diagnosticText(version).slice(0, 64);
  if (state === 'downloading' && Number.isFinite(percent)) entry.percent = percent;
  if (state === 'error' && message) entry.message = diagnosticText(message).slice(0, 1024);
  return appendLog(logPath, JSON.stringify(entry), 1024 * 1024);
}

function writeStartupReady(logPath, version, args = process.argv) {
  const launch = args.find(arg => /^--sozvon-update-launch=[a-f0-9]{32}$/.test(arg));
  const launchId = launch?.split('=')[1];
  const recovered = args.includes('--sozvon-update-recovered') || undefined;
  return appendLog(logPath, JSON.stringify({ state: 'window-ready', version, pid: process.pid, launchId, recovered }), 1024 * 1024);
}

function appendLog(logPath, line, limit = Infinity) {
  let descriptor;
  try {
    let before = null;
    try {
      before = fs.lstatSync(logPath);
      if (!before.isFile() || before.isSymbolicLink()) return false;
    } catch (statError) {
      if (statError?.code !== 'ENOENT') return false;
    }

    // On Windows an append-only descriptor cannot be truncated. Open for
    // regular writes only when the old log already reached its size limit.
    const reset = before && before.size >= limit;
    const flags = fs.constants.O_WRONLY | (reset ? 0 : fs.constants.O_APPEND) | fs.constants.O_CREAT |
      (fs.constants.O_NOFOLLOW || 0);
    descriptor = fs.openSync(logPath, flags, 0o600);
    const opened = fs.fstatSync(descriptor);
    const current = fs.lstatSync(logPath);
    if (!opened.isFile() || opened.nlink !== 1 || !current.isFile() || current.isSymbolicLink() ||
        opened.dev !== current.dev || opened.ino !== current.ino ||
        (before && (before.dev !== opened.dev || before.ino !== opened.ino))) return false;
    if (process.platform !== 'win32') fs.fchmodSync(descriptor, 0o600);
    if (reset) fs.ftruncateSync(descriptor, 0);
    fs.writeSync(descriptor, `${new Date().toISOString()} ${line}\n`, null, 'utf8');
    return true;
  } catch {
    return false;
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch {}
    }
  }
}

// Electron's internal Console can throw after a launcher pipe closes, bypassing
// the JS wrappers around process.stdout/stderr and console methods. Restrict the
// process-level fallback to that exact logging stack so real EPIPE I/O failures
// and unrelated uncaught exceptions keep their normal fatal behavior.
function isConsoleWriteEpipe(error) {
  if (error?.code !== 'EPIPE') return false;
  const stack = typeof error.stack === 'string' ? error.stack : '';
  return /\[kWriteToConsole\]|node:internal\/console\/constructor/.test(stack);
}

function guardUncaughtConsoleEpipe(processObject, report) {
  if (!processObject || typeof processObject.on !== 'function') return false;
  let state = processObject[guardedUncaughtState];
  if (!state) {
    state = { reported: false, report: null };
    processObject[guardedUncaughtState] = state;
    processObject.on('uncaughtException', (error) => {
      if (!isConsoleWriteEpipe(error)) throw error;
      if (state.reported) return;
      state.reported = true;
      try { state.report?.(error); } catch {}
    });
  }
  if (typeof report === 'function') state.report = report;
  return true;
}

function guardConsoleStream(stream, report) {
  if (!stream || typeof stream.on !== 'function') return false;
  let state = stream[guardedStreamState];
  if (!state) {
    state = { report: null };
    stream[guardedStreamState] = state;
    stream.on('error', (error) => {
      if (error?.code === 'EPIPE') return;
      try {
        state.report?.(error);
      } catch {}
    });
  }
  if (typeof report === 'function') state.report = report;
  if (typeof stream.write === 'function' && !stream[guardedWrite]) {
    const write = stream.write;
    stream.write = function guardedConsoleWrite(...args) {
      try {
        return write.apply(this, args);
      } catch (error) {
        if (error?.code === 'EPIPE') return false;
        throw error;
      }
    };
    stream[guardedWrite] = true;
  }
  return true;
}

function guardConsoleMethods(consoleObject, methods = ['log', 'info', 'warn', 'error', 'debug'], report = () => {}) {
  if (!consoleObject || typeof consoleObject !== 'object') return false;
  const guarded = consoleObject[guardedConsoleMethods] || new Map();
  for (const method of methods) {
    const existing = guarded.get(method);
    if (existing) {
      if (typeof report === 'function') existing.report = report;
      continue;
    }
    const original = consoleObject[method];
    if (typeof original !== 'function') continue;
    const state = { epipeReported: false, report };
    consoleObject[method] = function guardedConsoleMethod(...args) {
      try {
        return original.apply(this, args);
      } catch (error) {
        if (error?.code !== 'EPIPE') throw error;
        if (!state.epipeReported) {
          state.epipeReported = true;
          try { state.report(error, method); } catch {}
        }
        return undefined;
      }
    };
    guarded.set(method, state);
  }
  consoleObject[guardedConsoleMethods] = guarded;
  return true;
}

module.exports = { guardConsoleMethods, guardConsoleStream, guardUncaughtConsoleEpipe, isConsoleWriteEpipe, writeMainError, writeUpdateStatus, writeStartupReady };
