'use strict';

function verifyReleaseVersion(packageVersion, gitRef) {
  const ref = String(gitRef || '');
  if (!ref.startsWith('refs/tags/v')) return { isReleaseTag: false };

  const tagVersion = ref.slice('refs/tags/v'.length);
  const version = String(packageVersion || '');
  if (!tagVersion || tagVersion !== version) {
    throw new Error(`Release tag v${tagVersion || '(empty)'} does not match client package version ${version || '(missing)'}`);
  }
  return { isReleaseTag: true, version };
}

if (require.main === module) {
  const { version } = require('../package.json');
  const result = verifyReleaseVersion(version, process.env.GITHUB_REF);
  if (result.isReleaseTag) console.log(`✔ Release tag matches client version ${result.version}`);
}

module.exports = { verifyReleaseVersion };
