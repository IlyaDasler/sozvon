'use strict';

const YANDEX_AUTH_HOSTS = new Set(['oauth.yandex.ru', 'oauth.yandex.com']);

function isYandexAuthHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'yandex.ru' || host.endsWith('.yandex.ru') ||
    host === 'yandex.com' || host.endsWith('.yandex.com');
}

function isAllowedOAuthNavigation(rawUrl, authUrl) {
  let target;
  let auth;
  let callback;
  try {
    target = new URL(String(rawUrl || ''));
    auth = new URL(String(authUrl || ''));
    callback = new URL(auth.searchParams.get('redirect_uri') || 'invalid:');
  } catch {
    return false;
  }

  if (target.username || target.password) return false;
  if (target.protocol === 'https:' && !target.port && isYandexAuthHost(target.hostname)) return true;
  return target.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) &&
    target.origin === callback.origin &&
    target.pathname === callback.pathname;
}

function isInAppOAuthUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || ''));
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      YANDEX_AUTH_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

module.exports = { isAllowedOAuthNavigation, isInAppOAuthUrl };
