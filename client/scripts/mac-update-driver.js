// The swap waits for this process to exit before replacing the bundle.
async function applyUpdate(mac, [version, base, app]) {
  const newApp = await mac.prepare({ version, base });
  const actual = mac.bundleVersion(newApp);
  if (actual !== version) throw new Error('prepared version mismatch: ' + actual);
  return new Promise((resolve, reject) => {
    const result = mac.apply({
      newApp,
      app,
      onQuit: () => resolve(result.log),
      onError: (message) => reject(new Error(message)),
    });
    if (!result.ok) reject(new Error(result.reason || 'apply rejected'));
  });
}

if (require.main === module) {
  applyUpdate(require('../mac-update'), process.argv.slice(2)).then(
    (log) => console.log('SWAP_LOG=' + log + '\nAPPLY_ACCEPTED'),
    (error) => { console.error(error); process.exitCode = 1; }
  );
}

module.exports = applyUpdate;
