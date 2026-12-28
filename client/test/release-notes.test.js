const assert = require('node:assert/strict');
const { test } = require('node:test');
const { releaseNotes, verifyReleaseNotes } = require('../scripts/prepare-release-notes');

test('4.0 highlights design and Sovon, separates privacy and retains Mac upgrade instructions', () => {
  const notes = releaseNotes('4.0.0');
  const [changes, security] = notes.split('Что стало безопаснее');
  assert.match(changes, /^Новый дизайн и Совон/);
  assert.match(changes, /ИИ-помощник Совон/);
  assert.match(security, /Поддержка настольных версий ниже 4\.0 прекращается/);
  assert.match(security, /3\.9\.0 или 3\.9\.1/);
  assert.match(changes, /Каналы теперь сверху/);
  assert.match(security, /копия ключа/);
  assert.match(security, /камере и микрофону/);
  assert.doesNotMatch(notes, /<details>|<summary>/);
  verifyReleaseNotes({ releaseNotes: notes.replace(/\n/g, '\r\n') + '\r\n' }, '4.0.0');
  for (const bad of [undefined, ['старый текст'], changes, notes + ' лишний текст']) {
    assert.throws(() => verifyReleaseNotes({ releaseNotes: bad }, '4.0.0'), /Описание обновления/);
  }
});

test('the replacement 4.0 build retains the original public notes', () => {
  verifyReleaseNotes({ releaseNotes: releaseNotes('4.0.0') }, '4.0.1');
});
