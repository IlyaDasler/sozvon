'use strict';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
// Keep the production endpoint out of destructive/identity-creating E2E flows,
// even when remote staging access is explicitly enabled.
const PRODUCTION_HOSTS = new Set(['135-106-226-12.sslip.io']);
const PRODUCTION_IPS = new Set(['135.106.226.12']);

function assertE2EServerAllowed(value, allowRemote = false) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('E2E server must be a valid HTTP(S) URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('E2E server must use HTTP or HTTPS');
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (PRODUCTION_HOSTS.has(hostname) || PRODUCTION_IPS.has(hostname)) {
    throw new Error('Refusing to run E2E against the production server');
  }

  if (!LOOPBACK_HOSTS.has(hostname) && !allowRemote) {
    throw new Error('Refusing to run E2E against a remote server; set SOZVON_ALLOW_REMOTE_E2E=1 only for a dedicated test server');
  }

  return url.origin;
}

module.exports = { assertE2EServerAllowed };
