const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { load } = require('js-yaml');
const github = path.resolve(__dirname, '../../.github');
const workflow = file => load(fs.readFileSync(path.join(github, file), 'utf8'));

test('all third-party GitHub Actions are pinned to full commit SHAs', () => {
  const workflowDir = path.join(github, 'workflows');
  const workflows = fs.readdirSync(workflowDir).filter((name) => /\.ya?ml$/i.test(name));
  assert.ok(workflows.length > 0, 'expected workflow files');
  workflows.push('../actions/upgrade-history/action.yml');

  for (const file of workflows) {
    const text = fs.readFileSync(path.join(workflowDir, file), 'utf8');
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const match = /^\s*(?:-\s+)?uses:\s*(\S+)(?:\s+#.*)?\s*$/.exec(line);
      if (!match) continue;
      if (match[1] === './.github/actions/upgrade-history') continue;
      assert.match(
        match[1],
        /^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*@[a-f0-9]{40}$/i,
        `${file}:${index + 1} uses a mutable or unsupported action ref`
      );
    }
  }
});

test('both pipelines check in-place and restored history before release', () => {
  for (const name of ['build', 'release']) {
    const { jobs } = workflow(`workflows/${name}.yml`);
    const step = jobs.e2e.steps.find(s => s.uses === './.github/actions/upgrade-history');
    assert.ok(step);
    assert.equal(step['continue-on-error'], undefined);
  }
  const [checkout, check] = workflow('actions/upgrade-history/action.yml').runs.steps;
  assert.equal(checkout.with.ref, '6fb6cfe71a330c0e0f28ef19608b7d67f25e5081');
  assert.equal(checkout.with['persist-credentials'], false);
  assert.match(check.run, /foreach .*'0', '1'[\s\S]+E2E_RESTORE_BACKUP[\s\S]+e2e-upgrade-history[\s\S]+exit \$LASTEXITCODE/);
});

test('feed repair requires main, an explicit tag and every macOS package', () => {
  const repair = workflow('workflows/publish-existing-update-feeds.yml');
  const job = repair.jobs['publish-update-feeds'];
  const release = workflow('workflows/release.yml').jobs['publish-update-feeds'];
  const input = repair.on.workflow_dispatch.inputs.release_tag;
  assert.equal(input.required, true);
  assert.equal(input.default, undefined);
  assert.equal(job.if, "github.ref == 'refs/heads/main'");
  assert.equal(job.concurrency.group, 'desktop-production-feeds');
  assert.deepEqual(job.concurrency, release.concurrency);
  assert.equal(job.concurrency['cancel-in-progress'], false);
  const checkout = job.steps[0].with;
  assert.equal(checkout.ref, '${{ github.sha }}');
  assert.equal(checkout['persist-credentials'], false);
  assert.equal(checkout['fetch-depth'], 0);
  const guard = job.steps.findIndex(step => step.run?.includes('git merge-base --is-ancestor'));
  const download = job.steps.findIndex(step => step.run?.includes('gh release download'));
  assert.ok(guard > 0 && download > guard);
  for (const name of ['*.dmg', '*.zip', 'latest-mac.yml', 'latest.yml', 'Sozvon-Setup-*.exe']) {
    assert.ok(job.steps[download].run.includes(`--pattern '${name}'`), name);
  }
});

test('every release job checks out the same verified commit and tests the final Windows installer', () => {
  const { jobs } = workflow('workflows/release.yml');
  assert.equal(jobs['release-source'].outputs.sha, '${{ steps.source.outputs.sha }}');
  for (const [name, job] of Object.entries(jobs)) {
    if (name === 'release-source') continue;
    assert.ok([].concat(job.needs).includes('release-source'), name);
    assert.equal(job.steps[0].with.ref, '${{ needs.release-source.outputs.sha }}', name);
  }
  const { steps } = jobs['windows-installer'];
  const sign = steps.findIndex(s => s.run?.includes('use-signed-installer.js'));
  const check = steps.findIndex(s => s.run === 'node scripts/e2e-windows-update.js');
  const upload = steps.findIndex(s => s.uses?.startsWith('softprops/'));
  assert.ok(sign >= 0 && check > sign && upload > check);
  assert.equal(steps[check].env.VERIFIED_RELEASE_SHA, '${{ needs.release-source.outputs.sha }}');
});

test('release source rejects stale tags, moved main, mismatched versions and dispatch outside main', t => {
  const { spawnSync } = require('node:child_process');
  const shell = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
  if (!fs.existsSync(shell)) return t.skip('Bash unavailable');
  const job = workflow('workflows/release.yml').jobs['release-source'];
  const script = job.steps.find(step => step.id === 'source').run;
  const sha = 'a'.repeat(40);
  const tag = 'v' + require('../package.json').version;
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sozvon-ref-'));
  const output = path.join(tmp, 'output');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const env = {
    ...process.env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: sha, GITHUB_OUTPUT: output, RELEASE_TAG: tag, TAG_SHA: sha, MAIN_SHA: sha,
  };
  // Exercise the actual shell guard without creating refs or running any publish step.
  const fixture = `git() {
    case "$3" in
      refs/tags/*) echo "$TAG_SHA" ;;
      refs/remotes/origin/main) echo "$MAIN_SHA" ;;
      *) return 1 ;;
    esac
  }`;
  function run(overrides) {
    fs.writeFileSync(output, '');
    return spawnSync(shell, ['-s'], {
      input: fixture + '\n' + script, cwd: path.dirname(github),
      env: { ...env, ...overrides }, encoding: 'utf8', timeout: 15000,
    });
  }
  for (const event of [{}, { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/' + tag }]) {
    const accepted = run(event);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(fs.readFileSync(output, 'utf8').trim(), 'sha=' + sha);
  }
  for (const bad of [
    { TAG_SHA: 'b'.repeat(40) }, { MAIN_SHA: 'b'.repeat(40) }, { GITHUB_SHA: 'b'.repeat(40) },
    { RELEASE_TAG: 'v0.0.0' }, { RELEASE_TAG: 'oops' }, { GITHUB_REF: 'refs/heads/main-v2' },
    { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v0.0.0' },
  ]) {
    const rejected = run(bad);
    assert.equal(rejected.status, 1, JSON.stringify(bad));
    assert.equal(fs.readFileSync(output, 'utf8'), '');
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

test('Intel and Apple Silicon both exercise the updater before feed publication', () => {
  const build = workflow('workflows/build.yml').jobs['mac-builder'];
  assert.deepEqual(build.strategy.matrix.include.map(row => row.arch).sort(), ['arm64', 'x64']);
  const updater = job => job.steps.find(step => step.run === 'node scripts/e2e-mac-update.js');
  assert.equal(updater(build).env.EXPECTED_MAC_ARCH, '${{ matrix.arch }}');
  const jobs = workflow('workflows/release.yml').jobs;
  const builder = jobs['mac-builder'];
  const intel = jobs['mac-intel-update'];
  assert.equal(updater(builder).env.EXPECTED_MAC_ARCH, 'arm64');
  assert.equal(updater(intel).env.EXPECTED_MAC_ARCH, 'x64');
  for (const job of [build, builder, intel]) {
    const legacy = job.steps.find(step => step.with?.path === '.mac-392');
    assert.ok(legacy && job.steps.indexOf(legacy) < job.steps.indexOf(updater(job)));
    assert.equal(legacy.with.ref, '0398421a8be585e657084eede7d13205920e67de');
    assert.equal(legacy.with['persist-credentials'], false);
    assert.deepEqual(legacy.with['sparse-checkout'].trim().split(/\s+/), ['client/mac-update.js', 'client/update-signature.js']);
  }
  assert.match(intel['runs-on'], /-intel$/);
  assert.ok(intel.needs.includes('mac-builder'));
  const upload = builder.steps.find(s => s.uses?.startsWith('actions/upload-artifact@'));
  const download = intel.steps.find(s => s.uses?.startsWith('actions/download-artifact@'));
  assert.equal(download.with.name, upload.with.name);
  assert.equal(download.with.path, 'client/dist');
  assert.equal(download.with['digest-mismatch'], 'error');
  assert.ok(jobs['publish-update-feeds'].needs.includes('mac-intel-update'));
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
  assert.match(publisher, /needs: \[release-source, go-tests, e2e, mac-builder, windows-installer, publish-update-feeds\]/);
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
