// Keep server-published identity keys authoritative: replacing one can make
// existing conversation keys unreadable across every device.
function chooseIdentityRecovery({
  serverKey = '',
  backup = null,
  local = null,
  backupPresent = false,
  backupReadFailed = false
} = {}) {
  if (backup?.publicKey && (!serverKey || serverKey === backup.publicKey)) return 'backup';
  if (backupReadFailed) {
    return serverKey && local?.publicKey === serverKey ? 'local' : 'blocked';
  }
  if (local?.publicKey && (!serverKey || serverKey === local.publicKey)) {
    // With no server key, an unreadable backup may be the only copy of the
    // account identity. Don't silently overwrite it with a local key.
    if (!serverKey && backupPresent && !backup?.publicKey) return 'blocked';
    return 'local';
  }
  if (!serverKey && !local?.publicKey && !backupPresent) return 'generate';
  return 'blocked';
}

function identityCreationNeedsPassword({ hasPassword = false, password = '', serverKey = '', localKey = '' } = {}) {
  return Boolean(hasPassword && !password && !serverKey && !localKey);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { chooseIdentityRecovery, identityCreationNeedsPassword };
else globalThis.Object.assign(globalThis, { chooseIdentityRecovery, identityCreationNeedsPassword });
