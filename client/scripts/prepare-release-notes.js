const fs = require('node:fs');
const path = require('node:path');

function normalize(text) {
  return text.replace(/\r\n/g, '\n').trim();
}

function releaseNotes(version) {
  const source = path.join(__dirname, '../../docs', `release-${version}.md`);
  // The expanded changelog belongs on GitHub, outside the small update dialog.
  const notes = normalize(fs.readFileSync(source, 'utf8').split('<details>', 1)[0]);
  if (!notes) throw new Error(`Release notes for ${version} are empty`);
  return notes;
}

function verifyReleaseNotes(info, version) {
  if (typeof info.releaseNotes !== 'string' || normalize(info.releaseNotes) !== releaseNotes(version)) {
    throw new Error(`Описание обновления не совпадает с docs/release-${version}.md`);
  }
}

if (require.main === module) {
  const { version } = require('../package.json');
  const text = `${releaseNotes(version)}\n`;
  for (const dir of ['build', 'assets']) {
    fs.writeFileSync(path.join(__dirname, '..', dir, 'release-notes.md'), text);
  }
}

module.exports = { releaseNotes, verifyReleaseNotes };
