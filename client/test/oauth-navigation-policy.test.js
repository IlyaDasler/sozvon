const test = require('node:test');
const assert = require('node:assert/strict');
const { isAllowedOAuthNavigation, isInAppOAuthUrl } = require('../oauth-navigation-policy');

const authUrl = 'https://oauth.yandex.ru/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A43127%2Fcallback&state=abc';

test('in-app OAuth accepts only the canonical Yandex HTTPS entry points', () => {
  assert.equal(isInAppOAuthUrl('https://oauth.yandex.ru/authorize'), true);
  assert.equal(isInAppOAuthUrl('https://oauth.yandex.com/authorize'), true);
  assert.equal(isInAppOAuthUrl('https://attacker.example/authorize'), false);
  assert.equal(isInAppOAuthUrl('https://accounts.google.com/o/oauth2/auth'), false);
  assert.equal(isInAppOAuthUrl('http://oauth.yandex.ru/authorize'), false);
  assert.equal(isInAppOAuthUrl('https://oauth.yandex.ru:8443/authorize'), false);
  assert.equal(isInAppOAuthUrl('https://oauth.yandex.ru@attacker.example/authorize'), false);
  assert.equal(isInAppOAuthUrl('not a URL'), false);
});

test('OAuth window navigation stays on Yandex or the exact local callback', () => {
  assert.equal(isAllowedOAuthNavigation('https://oauth.yandex.ru/authorize', authUrl), true);
  assert.equal(isAllowedOAuthNavigation('https://passport.yandex.ru/auth', authUrl), true);
  assert.equal(isAllowedOAuthNavigation('http://localhost:43127/callback?code=x&state=abc', authUrl), true);
  assert.equal(isAllowedOAuthNavigation('http://127.0.0.1:43127/callback?code=x', authUrl), false);
  assert.equal(isAllowedOAuthNavigation('http://localhost:43127/other', authUrl), false);
  assert.equal(isAllowedOAuthNavigation('http://localhost:43128/callback', authUrl), false);
  assert.equal(isAllowedOAuthNavigation('https://yandex.ru.attacker.example/', authUrl), false);
  assert.equal(isAllowedOAuthNavigation('https://attacker.example/', authUrl), false);
  assert.equal(isAllowedOAuthNavigation('file:///Windows/win.ini', authUrl), false);
  assert.equal(isAllowedOAuthNavigation('https://user:pass@oauth.yandex.ru/', authUrl), false);
});
