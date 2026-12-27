'use strict';

const packageJson = require('./package.json');

module.exports = {
  ...packageJson.build,
  mac: {
    ...packageJson.build.mac,
    hardenedRuntime: true,
    forceCodeSigning: true,
    notarize: true,
  },
};
