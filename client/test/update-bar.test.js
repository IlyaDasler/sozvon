const test = require('node:test');
const assert = require('node:assert/strict');

test('плашка занимает строку перед голосовой и переезжает в форму входа без копий', async () => {
  const { placeUpdateBar } = await import('../renderer/update-bar.mjs');
  const bar = {};
  let loggedIn = true;
  let moves = 0;
  const anchor = () => ({
    before(node) {
      assert.equal(node, bar);
      bar.nextElementSibling = this;
      moves++;
    }
  });
  const nodes = {
    'update-bar': bar,
    'voice-details': anchor(),
    'auth-version-row': anchor(),
    auth: { classList: { contains: () => loggedIn } }
  };
  const doc = { getElementById: (id) => nodes[id] };
  placeUpdateBar(doc);
  placeUpdateBar(doc);
  assert.equal(bar.nextElementSibling, nodes['voice-details']);
  assert.equal(moves, 1);
  loggedIn = false;
  placeUpdateBar(doc);
  assert.equal(bar.nextElementSibling, nodes['auth-version-row']);
  loggedIn = true;
  placeUpdateBar(doc);
  assert.equal(bar.nextElementSibling, nodes['voice-details']);
});
