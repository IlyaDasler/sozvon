const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createDownloadVerifier,
  snapshotDownload,
  deleteDownloadedPayloadIfUnchanged,
  canInstallVerifiedPayload,
  isCurrentDownloadVersion,
} = require('../download-verifier');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function withTempFile(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-update-verify-'));
  const file = path.join(dir, 'update.exe');
  try { return await run(file, dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('concurrent callers share one failed manifest verification; only a later retry can succeed', async () => {
  await withTempFile(async (file) => {
    fs.writeFileSync(file, 'payload');
    const gate = deferred();
    let attempts = 0;
    const verify = createDownloadVerifier(async () => {
      attempts++;
      if (attempts === 1) await gate.promise;
    });
    const info = { version: '3.9.0', downloadedFile: file };
    const a = verify(info);
    const b = verify(info);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(attempts, 1);
    gate.reject(new Error('manifest unavailable'));
    const results = await Promise.allSettled([a, b]);
    assert.deepEqual(results.map((r) => r.status), ['rejected', 'rejected']);
    assert.equal(results[0].reason, results[1].reason);
    assert.equal(attempts, 1);
    const failedPayload = snapshotDownload(info);
    assert.equal(deleteDownloadedPayloadIfUnchanged(failedPayload), true);
    assert.equal(fs.existsSync(file), false);
    assert.equal(canInstallVerifiedPayload(failedPayload, '3.9.0'), false);

    fs.writeFileSync(file, 'payload');
    const verified = await verify(info);
    assert.equal(attempts, 2);
    assert.equal(canInstallVerifiedPayload(verified, '3.9.0'), true);
    assert.equal(isCurrentDownloadVersion('3.9.0', '3.9.0', '3.9.1'), false);
    assert.equal(isCurrentDownloadVersion('3.9.0', '3.9.0', '3.9.0'), true);
  });
});

test('version or replaced temp payload gets a distinct verification; failed cleanup cannot unlink replacement', async () => {
  await withTempFile(async (file) => {
    fs.writeFileSync(file, 'old payload');
    const gates = [deferred(), deferred(), deferred()];
    let attempts = 0;
    const verify = createDownloadVerifier(async () => {
      const index = attempts++;
      await gates[index].promise;
    });
    const oldInfo = { version: '3.9.0', downloadedFile: file };
    const oldAttempt = verify(oldInfo);
    await new Promise((resolve) => setImmediate(resolve));

    fs.writeFileSync(file, 'replacement payload');
    const replacementInfo = { ...oldInfo };
    const replacementAttempt = verify(replacementInfo);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(attempts, 2);
    gates[0].resolve();
    const oldVerified = await oldAttempt;
    assert.equal(deleteDownloadedPayloadIfUnchanged(oldVerified), false);
    assert.equal(fs.readFileSync(file, 'utf8'), 'replacement payload');

    const newVersionAttempt = verify({ ...replacementInfo, version: '3.9.1' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(attempts, 3);
    gates[1].resolve();
    gates[2].resolve();
    const [replacement, newVersion] = await Promise.all([replacementAttempt, newVersionAttempt]);
    assert.equal(canInstallVerifiedPayload(replacement, '3.9.0'), true);
    assert.equal(canInstallVerifiedPayload(replacement, '3.9.1'), false);
    assert.equal(canInstallVerifiedPayload(newVersion, '3.9.1'), true);
    assert.equal(deleteDownloadedPayloadIfUnchanged(newVersion), true);
    assert.equal(fs.existsSync(file), false);
  });
});
