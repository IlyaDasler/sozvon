const os = require('node:os');
const path = require('node:path');

function braceSegments(value) {
  return path
    .resolve(value)
    .split(/[\\/]+/)
    .filter((segment) => /[{}]/.test(segment));
}

function checkBuildPaths({ cwd = process.cwd(), temp = os.tmpdir() } = {}) {
  const unsafe = [
    ['project', cwd],
    ['temporary directory', temp]
  ].flatMap(([label, value]) => {
    const segments = braceSegments(value);
    return segments.length ? [`${label}: ${path.resolve(value)}`] : [];
  });
  if (unsafe.length) {
    throw new Error(
      `Desktop packaging is blocked because glob@7 can mishandle absolute ignore patterns when a path contains braces ({ or }). Move the checkout and temporary directory to paths without braces. Affected paths: ${unsafe.join('; ')}`
    );
  }
  return true;
}

if (require.main === module) {
  try {
    checkBuildPaths();
    console.log('✔ Packaging paths are safe for the current glob ignore behavior');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { braceSegments, checkBuildPaths };
