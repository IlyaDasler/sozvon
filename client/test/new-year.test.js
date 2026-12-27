const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const script = new vm.Script(fs.readFileSync(require.resolve('../renderer/new-year.js'), 'utf8'));

function calendar(now) {
  const window = new EventTarget();
  const document = new EventTarget();
  const classes = new Set();
  document.documentElement = {
    classList: {
      contains: key => classes.has(key),
      toggle: (key, active) => active ? classes.add(key) : classes.delete(key),
    },
  };
  const events = [];
  window.addEventListener('seasonchange', () => events.push(classes.has('new-year')));
  let timer;
  script.runInNewContext({
    window, document, Event,
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, delay) { timer = { fn, delay }; return timer; },
    clearTimeout(id) { if (id === timer) timer = null; },
  });
  return {
    events,
    get delay() { return timer?.delay; },
    tick() { now += timer.delay; timer.fn(); },
    resume(time) { now = time; document.dispatchEvent(new Event('visibilitychange')); },
  };
}

test('праздничное оформление переключается в местную полночь без перезапуска', () => {
  const clock = calendar(new Date(2027, 0, 10, 23, 59, 59, 900).getTime());
  assert.deepEqual(clock.events, [true]);
  assert.equal(clock.delay, 100);
  clock.tick();
  assert.deepEqual(clock.events, [true, false]);
  assert.equal(clock.delay, undefined);
});

test('после сна календарь обновляется один раз и кампания не повторяется через год', () => {
  const clock = calendar(new Date(2026, 11, 25, 23, 59, 59).getTime());
  assert.deepEqual(clock.events, []);
  assert.equal(clock.delay, 1000);
  clock.tick();
  assert.deepEqual(clock.events, [true]);
  clock.resume(new Date(2027, 0, 12).getTime());
  clock.resume(new Date(2027, 11, 30).getTime());
  assert.deepEqual(clock.events, [true, false]);
  assert.equal(clock.delay, undefined);
});
