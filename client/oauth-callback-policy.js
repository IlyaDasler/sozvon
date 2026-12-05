'use strict';

function isExpectedOAuthCallback(request, redirect, expectedState) {
  if (!request || request.method !== 'GET' || !expectedState) return false;
  try {
    const callback = new URL(request.url, redirect.origin);
    const parameterNames = new Set(callback.searchParams.keys());
    if ([...parameterNames].some((name) => callback.searchParams.getAll(name).length !== 1)) return false;
    return (
      callback.origin === redirect.origin &&
      callback.pathname === redirect.pathname &&
      callback.searchParams.get('state') === expectedState &&
      Boolean(callback.searchParams.get('code') || callback.searchParams.get('error'))
    );
  } catch {
    return false;
  }
}

module.exports = { isExpectedOAuthCallback };
