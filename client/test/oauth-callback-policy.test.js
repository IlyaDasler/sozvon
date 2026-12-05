const assert = require('node:assert/strict');
const { test } = require('node:test');
const { isExpectedOAuthCallback } = require('../oauth-callback-policy');

const redirect = new URL('http://127.0.0.1:3302/callback');

test('OAuth loopback accepts only a complete callback with the expected state', () => {
  assert.equal(
    isExpectedOAuthCallback({ method: 'GET', url: '/callback?code=abc&state=expected' }, redirect, 'expected'),
    true
  );
  assert.equal(
    isExpectedOAuthCallback({ method: 'GET', url: '/callback?error=denied&state=expected' }, redirect, 'expected'),
    true
  );
  assert.equal(
    isExpectedOAuthCallback({ method: 'GET', url: '/callback?code=abc&state=attacker' }, redirect, 'expected'),
    false
  );
  assert.equal(
    isExpectedOAuthCallback({ method: 'GET', url: '/callback?state=expected' }, redirect, 'expected'),
    false
  );
  assert.equal(
    isExpectedOAuthCallback(
      { method: 'GET', url: '/callback?code=abc&state=expected&state=attacker' },
      redirect,
      'expected'
    ),
    false
  );
  assert.equal(
    isExpectedOAuthCallback(
      { method: 'GET', url: '/callback?code=first&code=last&state=expected' },
      redirect,
      'expected'
    ),
    false
  );
  assert.equal(
    isExpectedOAuthCallback({ method: 'POST', url: '/callback?code=abc&state=expected' }, redirect, 'expected'),
    false
  );
  assert.equal(
    isExpectedOAuthCallback(
      { method: 'GET', url: 'http://attacker.test/callback?code=abc&state=expected' },
      redirect,
      'expected'
    ),
    false
  );
  assert.equal(
    isExpectedOAuthCallback({ method: 'GET', url: '/other?code=abc&state=expected' }, redirect, 'expected'),
    false
  );
});
