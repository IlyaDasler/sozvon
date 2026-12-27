const assert = require('node:assert/strict');
const { test } = require('node:test');
const { releaseNotes, verifyReleaseNotes } = require('../scripts/prepare-release-notes');

test('4.0 explains the upgrade before the feature list and keeps details on GitHub', () => {
  const notes = releaseNotes('4.0.0');
  const [intro, changes] = notes.split('Первые шаги в 4.0');
  assert.match(intro, /Поддержка настольных версий ниже 4\.0 прекращается/);
  assert.match(intro, /3\.9\.0 или 3\.9\.1/);
  assert.match(changes, /Каналы переехали наверх/);
  assert.match(changes, /копию ключа/);
  assert.doesNotMatch(notes, /<details>|<summary>/);
  verifyReleaseNotes({ releaseNotes: notes.replace(/\n/g, '\r\n') + '\r\n' }, '4.0.0');
  for (const bad of [undefined, ['старый текст'], changes, notes + ' лишний текст']) {
    assert.throws(() => verifyReleaseNotes({ releaseNotes: bad }, '4.0.0'), /Описание обновления/);
  }
});
