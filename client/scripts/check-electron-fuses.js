// Verify the shipped binary independently of the builder configuration.
module.exports = async function checkElectronFuses(executable) {
  const { getCurrentFuseWire, FuseV1Options } = await import('@electron/fuses');
  const fuses = await getCurrentFuseWire(executable);
  const policy = {
    RunAsNode: false,
    EnableNodeOptionsEnvironmentVariable: false,
    EnableNodeCliInspectArguments: false,
    EnableEmbeddedAsarIntegrityValidation: true,
    OnlyLoadAppFromAsar: true,
  };
  const incorrect = Object.entries(policy)
    .filter(([name, enabled]) => fuses[FuseV1Options[name]] !== (enabled ? 0x31 : 0x30))
    .map(([name]) => name);
  if (incorrect.length) throw new Error('Неверные настройки Electron в ' + executable + ' — ' + incorrect.join(', '));
  console.log('✔ Electron fuses: запуск Node/отладка отключены, ASAR integrity включена');
};
