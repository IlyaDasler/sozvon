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

test('Apple signing secrets are scoped to release-tag steps, not PR builds', () => {
  const workflowPath = path.resolve(__dirname, '../../.github/workflows/build.yml');
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  const macBuilder = workflow
    .split(/\n {2}mac-release:/, 1)[0]
    .split(/\n {2}mac-builder:/)
    .pop();

  assert.ok(macBuilder, 'expected mac-builder job');
  assert.doesNotMatch(
    macBuilder,
    /^\s{4}env:\s*\r?\n\s{6}MAC_CERT:/m,
    'job-level signing secret would be inherited by PR build/test steps'
  );
  assert.match(
    macBuilder,
    /name: Проверить наличие сертификата Apple[\s\S]*?if: startsWith\(github\.ref, 'refs\/tags\/v'\)[\s\S]*?MAC_CERT: \$\{\{ secrets\.MAC_CERT_P12 \}\}[\s\S]*?MAC_CERT_PASSWORD: \$\{\{ secrets\.MAC_CERT_PASSWORD \}\}[\s\S]*?APPLE_ID: \$\{\{ secrets\.APPLE_ID \}\}[\s\S]*?APPLE_APP_SPECIFIC_PASSWORD: \$\{\{ secrets\.APPLE_APP_SPECIFIC_PASSWORD \}\}[\s\S]*?APPLE_TEAM_ID: \$\{\{ secrets\.APPLE_TEAM_ID \}\}[\s\S]*?missing required signing\/notarization secrets[\s\S]*?exit 1/,
    'release tags must fail when signing or notarization credentials are missing'
  );
  assert.match(
    macBuilder,
    /name: Сборка без подписи \(только CI\)[\s\S]*?if: \$\{\{ !startsWith\(github\.ref, 'refs\/tags\/v'\) \}\}/,
    'unsigned macOS builds should be limited to non-release CI'
  );
  assert.match(
    macBuilder,
    /name: Сборка без подписи \(только CI\)[\s\S]*?CSC_IDENTITY_AUTO_DISCOVERY: 'false'[\s\S]*?CSC_NAME: '-'/,
    'CI should apply an ad-hoc signature after Electron fuses so updater E2E can verify the packaged app'
  );
  assert.match(
    macBuilder,
    /name: Сборка с подписью Apple[\s\S]*?if: startsWith\(github\.ref, 'refs\/tags\/v'\)[\s\S]*?npm run dist:mac:release/,
    'release tags must use the hardened notarized build configuration'
  );
});

test('macOS release build requires hardened runtime, signing, and notarization', () => {
  const config = require(path.resolve(__dirname, '../electron-builder.mac-release.cjs'));

  assert.equal(config.mac.hardenedRuntime, true);
  assert.equal(config.mac.forceCodeSigning, true);
  assert.equal(config.mac.notarize, true);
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
