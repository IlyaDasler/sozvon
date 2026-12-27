const path = require('node:path');

const PROFILE_PREFIX = '--profile=';
const PROFILE_NAME = /^[a-zA-Z0-9_-]{1,40}$/;

function profileUserDataPath(appDataPath, argument) {
  if (typeof argument !== 'string' || !argument.startsWith(PROFILE_PREFIX)) return null;
  const name = argument.slice(PROFILE_PREFIX.length);
  if (!PROFILE_NAME.test(name)) return null;
  return path.join(appDataPath, `Sozvon-${name}`);
}

module.exports = { profileUserDataPath };
