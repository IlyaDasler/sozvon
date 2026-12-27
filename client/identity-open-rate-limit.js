const { performance } = require('node:perf_hooks');

function createIdentityOpenRateLimit({ limit = 240, windowMs = 60_000 } = {}) {
  let events = [];
  return function allowOpen(now = performance.now()) {
    events = events.filter((at) => now - at < windowMs);
    if (events.length >= limit) return false;
    events.push(now);
    return true;
  };
}

module.exports = { createIdentityOpenRateLimit };
