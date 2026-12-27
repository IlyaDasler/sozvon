const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');

const source = path.join(__dirname, '../../docs', `release-${version}.md`);
const notes = fs.readFileSync(source, 'utf8').trim();
if (!notes) throw new Error(`Release notes for ${version} are empty`);
fs.writeFileSync(path.join(__dirname, '../build/release-notes.md'), `${notes}\n`);
