// The swap waits for this process to exit before replacing the bundle.
async function applyUpdate(mac, [version, base, app]) {
  const newApp = await mac.prepare({ version, base, onProgress() {} });
  // Only the loopback download needs test mode. Older releases also
  // selected different bundle verification rules if this flag stayed set.
  if (require.main === module) delete process.env.SOZVON_UPDATE_TEST;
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
  const updater = process.argv[5] || '../mac-update';
  applyUpdate(require(updater), process.argv.slice(2)).then(
    (log) => console.log('SWAP_LOG=' + log + '\nAPPLY_ACCEPTED'),
    (error) => { console.error(error); process.exitCode = 1; }
  );
}

module.exports = applyUpdate;
