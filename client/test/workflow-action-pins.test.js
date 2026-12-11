const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('all third-party GitHub Actions are pinned to full commit SHAs', () => {
  const workflowDir = path.resolve(__dirname, '../../.github/workflows');
  const workflows = fs.readdirSync(workflowDir).filter((name) => /\.ya?ml$/i.test(name));
  assert.ok(workflows.length > 0, 'expected workflow files');

  for (const file of workflows) {
    const text = fs.readFileSync(path.join(workflowDir, file), 'utf8');
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const match = /^\s*uses:\s*(\S+)(?:\s+#.*)?\s*$/.exec(line);
      if (!match) continue;
      assert.match(
        match[1],
        /^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*@[a-f0-9]{40}$/i,
        `${file}:${index + 1} uses a mutable or unsupported action ref`
      );
    }
  }
});

test('Apple signing secrets are not required by the unsigned macOS release build', () => {
  const workflowPath = path.resolve(__dirname, '../../.github/workflows/build.yml');
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  const macBuilder = workflow
    .split(/\n {2}publish-release:/, 1)[0]
    .split(/\n {2}mac-builder:/)
    .pop();

  assert.ok(macBuilder, 'expected mac-builder job');
  assert.doesNotMatch(
    macBuilder,
    /^\s{4}env:\s*\r?\n\s{6}MAC_CERT:/m,
    'job-level signing secret would be inherited by PR build/test steps'
  );
  assert.doesNotMatch(macBuilder, /MAC_CERT_P12|APPLE_APP_SPECIFIC_PASSWORD|missing required signing\/notarization secrets/);
  assert.match(
    macBuilder,
    /name: Сборка macOS без сертификата разработчика[\s\S]*?run: npm run dist:mac[\s\S]*?CSC_IDENTITY_AUTO_DISCOVERY: 'false'[\s\S]*?CSC_NAME: '-'/,
    'macOS release and CI packages should use the existing ad-hoc build without Apple credentials'
  );
});

test('optional hardened Apple signing configuration remains available', () => {
  const config = require(path.resolve(__dirname, '../electron-builder.mac-release.cjs'));

  assert.equal(config.mac.hardenedRuntime, true);
  assert.equal(config.mac.forceCodeSigning, true);
  assert.equal(config.mac.notarize, true);
});

test('production release publishes only after verified platform builds and update-feed deployment', () => {
  const releasePath = path.resolve(__dirname, '../../.github/workflows/release.yml');
  const buildPath = path.resolve(__dirname, '../../.github/workflows/build.yml');
  const release = fs.readFileSync(releasePath, 'utf8');
  const build = fs.readFileSync(buildPath, 'utf8');
  const publisher = release.split(/\n {2}publish-release:/).pop();

  const version = require('../package.json').version;
  assert.match(publisher, /needs: \[go-tests, e2e, mac-builder, windows-installer, publish-update-feeds\]/);
  assert.match(publisher, /name=Sozvon \$version/);
  assert.match(publisher, /body_path: \$\{\{ steps\.release\.outputs\.body_path \}\}/);
  assert.ok(fs.existsSync(path.resolve(__dirname, `../../docs/release-${version}.md`)));
  assert.match(publisher, /draft: true/);
  assert.match(release, /draft: true/);
  assert.match(release, /publish-update-feeds:[\s\S]*?publish-update-feeds/);
  const feedPublisher = release.split(/\n {2}publish-update-feeds:/).pop().split(/\n {2}publish-release:/, 1)[0];
  assert.match(feedPublisher, /permissions:\s*\r?\n\s{6}actions: read\s*\r?\n\s{6}contents: read/);
  assert.match(feedPublisher, /actions\/download-artifact@[a-f0-9]{40}/);
  assert.doesNotMatch(feedPublisher, /gh release download/, 'feed publisher must not need write access to download draft assets');
  assert.match(release, /name: Sozvon-win-update-feed/);
  assert.match(release, /name: Sozvon-mac-update-feed/);
  assert.doesNotMatch(build, /^  publish-release:/m, 'the legacy workflow must not bypass feed deployment');
});

test('Windows release falls back to the unsigned installer when SignPath is unavailable', () => {
  const workflowPath = path.resolve(__dirname, '../../.github/workflows/build.yml');
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  const windowsInstaller = workflow
    .split(/\n {2}publish-release:/, 1)[0]
    .split(/\n {2}windows-installer:/)
    .pop();

  assert.match(windowsInstaller, /id: signpath[\s\S]*?available=\$\(\$available\.ToString\(\)\.ToLowerInvariant\(\)\)/);
  assert.match(windowsInstaller, /steps\.signpath\.outputs\.available == 'true'/);
  assert.match(windowsInstaller, /name: Sozvon-Setup[\s\S]*?client\/dist\/\*\.exe/);
});

test('key witness write token is only exposed to the final push step', () => {
  const workflowPath = path.resolve(__dirname, '../../.github/workflows/key-transparency-witness.yml');
  const workflow = fs.readFileSync(workflowPath, 'utf8');

  assert.match(
    workflow,
    /^permissions:\s*\r?\n\s{2}contents: read/m,
    'workflow default permissions should be read-only'
  );
  assert.match(
    workflow,
    /witness:\s*\r?\n\s{4}runs-on:[^\r\n]*\r?\n\s{4}permissions:\s*\r?\n\s{6}contents: write/,
    'write permission should be limited to the witness job'
  );
  assert.match(
    workflow,
    /actions\/checkout@[a-f0-9]{40}[\s\S]*?persist-credentials: false/,
    'checkout must not persist a write token while fetching external data'
  );
  assert.match(
    workflow,
    /name: Push witness snapshot[\s\S]*?GITHUB_TOKEN: \$\{\{ github\.token \}\}[\s\S]*?git -c http\.extraheader=/,
    'the short-lived write token should only be used by the push step'
  );
  assert.doesNotMatch(workflow, /git push\s*$/m, 'push must use step-scoped authentication, not persisted credentials');
  assert.match(workflow, /--max-filesize 26214400/, 'external witness response must have a bounded download size');
  assert.match(workflow, /--proto '=https' --proto-redir '=https'/, 'witness download and redirects must remain encrypted');
  assert.match(
    workflow,
    /--retry 3 --retry-delay 15/,
    'witness retries must remain within the API limit of four exports per minute'
  );
  assert.match(
    workflow,
    /node client\/scripts\/validate-key-witness\.js transparency\/key-history\.json/,
    'external witness response must be cryptographically validated before it can be committed'
  );
  const validator = fs.readFileSync(path.resolve(__dirname, '../scripts/validate-key-witness.js'), 'utf8');
  assert.match(
    validator,
    /verifyKeyHistorySignature/,
    'witness validation must verify each Ed25519 signature with the pinned public key'
  );
  assert.match(validator, /entry\.prevHash !== previousHash/, 'witness validation must reject broken per-user chains');
});
