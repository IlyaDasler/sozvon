const fs = require('node:fs');
const path = require('node:path');

function writeE2EResult(resultFile, payload) {
  if (typeof resultFile !== 'string' || !path.isAbsolute(resultFile)) return false;
  const temp = `${resultFile}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(payload)}\n`);
    // Windows can briefly lock the destination while the other process reads it.
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(temp, resultFile);
        break;
      } catch (err) {
        if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
      }
    }
    return true;
  } catch {
    try {
      fs.unlinkSync(temp);
    } catch {}
    return false;
  }
}

function readE2EResult(resultFile) {
  if (typeof resultFile !== 'string' || !path.isAbsolute(resultFile)) return null;
  try {
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    return result && typeof result === 'object' && !Array.isArray(result) ? result : null;
  } catch {
    return null;
  }
}

function classifyE2ERun(exitCode, requiresResult, result) {
  if (exitCode !== 0) return { passed: false, reason: `process exit ${exitCode ?? 'unknown'}` };
  if (!requiresResult) return { passed: true, reason: '' };
  if (result?.status === 'passed') return { passed: true, reason: '' };
  if (result?.status === 'failed') return { passed: false, reason: 'scenario reported failure' };
  return { passed: false, reason: 'scenario result missing or invalid' };
}

module.exports = { classifyE2ERun, readE2EResult, writeE2EResult };
