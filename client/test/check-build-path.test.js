const assert = require('node:assert/strict');
const test = require('node:test');
const { braceSegments, checkBuildPaths } = require('../scripts/check-build-path');

test('packaging rejects project or temp path segments containing braces', () => {
  assert.deepEqual(braceSegments('C:/work/{release}/sozvon'), ['{release}']);
  assert.throws(
    () => checkBuildPaths({ cwd: 'C:/work/{release}/sozvon', temp: 'C:/Temp' }),
    /glob@7 can mishandle absolute ignore patterns/
  );
  assert.throws(() => checkBuildPaths({ cwd: 'C:/work/sozvon', temp: 'C:/Temp/{build}' }), /temporary directory/);
});

test('packaging accepts project and temp paths without braces', () => {
  assert.equal(checkBuildPaths({ cwd: 'C:/work/sozvon', temp: 'C:/Temp' }), true);
});
