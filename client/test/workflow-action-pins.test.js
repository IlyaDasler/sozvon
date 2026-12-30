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

test('both pipelines run the Go race detector across handlers and storage', () => {
  for (const name of ['build', 'release']) {
    const job = workflow('workflows/' + name + '.yml').jobs['go-tests'];
    assert.ok(job.steps.some(s => s.run === 'go test -race ./...' && !s.if && !s['continue-on-error']), name);
  }
});

test('both pipelines verify the renderer served by the disposable Go server', () => {
  for (const name of ['build', 'release']) {
    const job = workflow('workflows/' + name + '.yml').jobs.e2e;
    const step = job.steps.find(s => s.name === 'E2E');
    assert.equal(step['continue-on-error'], undefined);
    assert.match(step.run, /\$env:WEB_DIR = \(Resolve-Path .\/renderer\)\.Path[\s\S]*Start-Process[\s\S]*node scripts\/check-web-release\.js http:\/\/127\.0\.0\.1:3000\s+if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \}/);
  }
});

test('both pipelines check in-place and restored history before release', () => {
  for (const name of ['build', 'release']) {
    const { jobs } = workflow(`workflows/${name}.yml`);
    const step = jobs.e2e.steps.find(s => s.uses === './.github/actions/upgrade-history');
    assert.ok(step);
    assert.equal(step['continue-on-error'], undefined);
    const packaged = jobs['windows-installer'].steps.find(s => s.uses === './.github/actions/upgrade-history');
    const steps = jobs['windows-installer'].steps;
    const installer = steps.find(s => s.id === 'upgrade');
    assert.equal(installer.run, 'node scripts/e2e-windows-update.js');
    assert.ok(steps.indexOf(packaged) > steps.indexOf(installer));
    assert.match(packaged.env.E2E_PACKAGED_ROOT, /steps\.upgrade\.outputs\.installed/);
    assert.equal(packaged.env.E2E_LEGACY_ASAR, '${{ steps.upgrade.outputs.legacy }}');
    if (name === 'release') {
      assert.equal(packaged.env.E2E_PACKAGED_ROOT, '${{ steps.upgrade.outputs.installed }}');
      assert.ok(steps.indexOf(packaged) < steps.findIndex(s => s.uses?.startsWith('softprops/')));
    }
    assert.equal(packaged['continue-on-error'], undefined);
  }
  const [checkout, check] = workflow('actions/upgrade-history/action.yml').runs.steps;
  assert.equal(checkout.with.ref, '6fb6cfe71a330c0e0f28ef19608b7d67f25e5081');
  assert.equal(checkout.with['persist-credentials'], false);
  assert.match(check.run, /windows-installer[\s\S]+Test-Path -LiteralPath "\$env:E2E_PACKAGED_ROOT"[\s\S]+throw/);
  assert.match(check.run, /E2E_OLD[\s\S]+node scripts\/e2e-room-backfill-runner\.js e2e-compat\s+if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \}/);
  assert.match(check.run, /foreach .*'upgrade', 'restore', 'rotate'[\s\S]+E2E_RESTORE_BACKUP[\s\S]+E2E_ROTATE_SESSION_SECRET[\s\S]+e2e-upgrade-history[\s\S]+exit \$LASTEXITCODE/);
});

test('desktop verification on stage and master has no release or signing access', () => {
  const build = workflow('workflows/build.yml');
  assert.deepEqual(build.on.push, { branches: ['stage', 'master'] });
  assert.deepEqual(build.on.pull_request, build.on.push);
  assert.deepEqual(build.permissions, { contents: 'read' });
  assert.doesNotMatch(JSON.stringify(build), /secrets\.|signpath\/|softprops\/|publish-update-feeds\.sh|"contents":"write"/i);
  const source = workflow('workflows/release.yml').jobs['release-source'];
  assert.equal(source.steps[0].with.ref, 'master');
  assert.equal(workflow('workflows/key-transparency-witness.yml').jobs.witness.if, "github.ref == 'refs/heads/master'");
});

test('Windows upgrade runs explicitly on stage and master for both pushes and manual builds', () => {
  const job = workflow('workflows/build.yml').jobs['windows-installer'];
  const check = job.steps.find(step => step.run === 'node scripts/e2e-windows-update.js');
  assert.ok(check);
  assert.equal(check.if, "(github.ref == 'refs/heads/stage' || github.ref == 'refs/heads/master') && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')");
  assert.equal(check.env.VERIFIED_BUILD_SHA, '${{ github.sha }}');
  assert.equal(check['continue-on-error'], undefined);
  assert.ok(job.steps.indexOf(check) > job.steps.findIndex(step => step.run === 'npm run dist'));
  assert.doesNotMatch(require('../package.json').scripts.dist, /e2e-windows-update/);
});

test('both pipelines check the packaged Windows renderer before uploading the installer', () => {
  for (const file of ['build', 'release']) {
    const { steps } = workflow(`workflows/${file}.yml`).jobs['windows-installer'];
    const build = steps.findIndex(step => step.run === 'npm run dist');
    const check = steps.findIndex(step => step.run?.includes('e2e-packaged-renderer'));
    const upload = steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@'));
    const cleanup = steps.findIndex(step => step.run === 'node scripts/check-windows-cleanup.js');
    assert.ok(build >= 0 && cleanup > build && cleanup < check, file);
    if (file === 'release') assert.ok(check < upload);
    else assert.equal(upload, -1);
    assert.ok(steps.slice(0, check).some(step => step.uses?.startsWith('actions/setup-go@')));
    assert.ok(steps.slice(build + 1, check).some(step => step.run === 'node node_modules/electron/install.js'));
    assert.equal(steps[check].if, undefined);
    assert.equal(steps[check]['continue-on-error'], undefined);
    assert.match(steps[check].run, /E2E_PACKAGED_ROOT = \(Resolve-Path \.\/dist\/win-unpacked\/resources\/app\.asar\)\.Path/);
    const command = steps[check].run.trim().split('\n').at(-1).split(/\s+/);
    assert.deepEqual(command.slice(0, 2), ['node', 'scripts/e2e-room-backfill-runner.js']);
    for (const scenario of ['e2e-oauth', 'e2e-update', 'e2e-journey', 'e2e-history-window', 'e2e-moderation-notifications', 'e2e-sticker-chain', 'e2e-pack-transition', 'e2e-popup-layers', 'e2e-settings-media', 'e2e-call', 'e2e-call-multi-device', 'e2e-ptt', 'e2e-screen-stream', 'e2e-noise', 'e2e-sessions', 'e2e-key-backup', 'e2e-web-identity', 'e2e-feed', 'e2e-threads', 'e2e-unread', 'e2e-reconnect-access', 'e2e-large-account']) {
      assert.ok(command.includes(scenario), scenario);
    }
  }
});

test('feed repair requires master, an explicit tag and every macOS package', () => {
  const repair = workflow('workflows/publish-existing-update-feeds.yml');
  const job = repair.jobs['publish-update-feeds'];
  const release = workflow('workflows/release.yml').jobs['publish-update-feeds'];
  const input = repair.on.workflow_dispatch.inputs.release_tag;
  assert.equal(input.required, true);
  assert.equal(input.default, undefined);
  assert.equal(job.if, "github.ref == 'refs/heads/master'");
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

test('new and repaired feeds are checked by downloading every published package', () => {
  for (const name of ['release', 'publish-existing-update-feeds']) {
    const { steps } = workflow(`workflows/${name}.yml`).jobs['publish-update-feeds'];
    const publish = steps.findIndex(step => step.run?.includes('bash deploy/vps/publish-update-feeds.sh'));
    const check = steps.findIndex(step => step.run === 'node scripts/check-published-updates.js "${{ runner.temp }}/updates"');
    assert.ok(publish >= 0 && check > publish, name);
    const repair = name === 'publish-existing-update-feeds';
    assert.equal(steps[publish].env.VERIFIED_RELEASE_SHA, repair
      ? '${{ steps.source.outputs.sha }}' : '${{ needs.release-source.outputs.sha }}');
    if (repair) assert.match(steps.find(step => step.id === 'source').run, /echo "sha=\$source_sha" >> "\$GITHUB_OUTPUT"/);
    assert.equal(steps[check]['working-directory'], 'client');
    assert.equal(steps[check].env.RELEASE_TAG, steps[publish].env.RELEASE_TAG);
    assert.equal(steps[check].if, undefined);
    assert.equal(steps[check]['continue-on-error'], undefined);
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

test('release source rejects stale tags, moved master, mismatched versions and dispatch outside master', t => {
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
    ...process.env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/master',
    GITHUB_SHA: sha, GITHUB_OUTPUT: output, RELEASE_TAG: tag, TAG_SHA: sha, MASTER_SHA: sha,
  };
  // Exercise the actual shell guard without creating refs or running any publish step.
  const fixture = `git() {
    case "$3" in
      refs/tags/*) echo "$TAG_SHA" ;;
      refs/remotes/origin/master) echo "$MASTER_SHA" ;;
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
    { TAG_SHA: 'b'.repeat(40) }, { MASTER_SHA: 'b'.repeat(40) }, { GITHUB_SHA: 'b'.repeat(40) },
    { RELEASE_TAG: 'v0.0.0' }, { RELEASE_TAG: 'oops' }, { GITHUB_REF: 'refs/heads/stage' },
    { GITHUB_REF: 'refs/heads/main' }, { GITHUB_REF: 'refs/heads/mobile-app' },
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

test('only a manual stage build exports tested Mac installers for QA', () => {
  const build = workflow('workflows/build.yml');
  for (const trigger of ['push', 'pull_request']) {
    assert.deepEqual(build.on[trigger].branches.slice().sort(), ['master', 'stage']);
  }
  assert.equal(build.permissions.contents, 'read');
  const steps = build.jobs['mac-builder'].steps;
  const qa = steps.at(-1);
  assert.match(qa.uses, /^actions\/upload-artifact@/);
  assert.equal(qa.with.name, 'macos-stage-${{ matrix.arch }}');
  assert.equal(qa.if, "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/stage'");
  assert.equal(qa.with['if-no-files-found'], 'error');
  assert.ok(steps.slice(0, -1).some(step => step.run === 'node scripts/e2e-mac-update.js' && !step['continue-on-error']));
});

test('README links use an exact release version and match the installer names', () => {
  const readme = fs.readFileSync(path.resolve(__dirname, '../../README.md'), 'utf8');
  const v = readme.match(/^# Созвон (\d+\.\d+\.\d+)\r?$/m)?.[1];
  assert.ok(v && fs.existsSync(path.resolve(__dirname, `../../docs/release-${v}.md`)));
  const repo = 'https://github.com/IlyaDasler/sozvon/releases';
  assert.ok(readme.includes(`[Что нового в ${v}](${repo}/tag/v${v})`));
  assert.ok(readme.includes(`| Установщик ${v} |`));
  for (const file of [`Sozvon-Setup-${v}.exe`, `Sozvon-${v}-arm64.dmg`, `Sozvon-${v}-x64.dmg`]) {
    assert.ok(readme.includes(`(${repo}/download/v${v}/${file})`));
  }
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
    const prerequisites = job.steps.slice(0, job.steps.indexOf(updater(job)));
    assert.ok(prerequisites.some(step =>
      step.run === 'node --test test/mac-update.test.js test/main-log.test.js test/launch-confirmation.test.js test/update-state.test.js test/startup.test.js' &&
      !step['continue-on-error'] && !step.if
    ), 'macOS must check update recovery and POSIX log protections');
    assert.ok(prerequisites.some(step => step.uses?.startsWith('actions/setup-go@')));
    assert.ok(prerequisites.some(step => step.run === 'node node_modules/electron/install.js'));
    const history = prerequisites.find(step => step.with?.path === '.upgrade-395');
    assert.equal(history.with.ref, '6fb6cfe71a330c0e0f28ef19608b7d67f25e5081');
    assert.equal(history.with['persist-credentials'], false);
    const legacy = job.steps.find(step => step.with?.path === '.mac-392');
    assert.ok(legacy && job.steps.indexOf(legacy) < job.steps.indexOf(updater(job)));
    assert.equal(legacy.with.ref, '0398421a8be585e657084eede7d13205920e67de');
    assert.equal(legacy.with['persist-credentials'], false);
    assert.deepEqual(legacy.with['sparse-checkout'].trim().split(/\s+/), ['client/mac-update.js', 'client/update-signature.js']);
  }
  assert.match(intel['runs-on'], /-intel$/);
  assert.ok(intel.needs.includes('mac-builder'));
  const download = intel.steps.find(s => s.uses?.startsWith('actions/download-artifact@'));
  const publisher = jobs['publish-update-feeds'];
  const downloads = publisher.steps.filter(s => s.uses?.startsWith('actions/download-artifact@'));
  assert.equal(downloads.length, 2);
  for (const [platform, source] of [['mac', 'mac-builder'], ['win', 'windows-installer']]) {
    const job = jobs[source];
    const upload = job.steps.find(s => s.with?.name === 'Sozvon-' + platform + '-update-feed');
    assert.ok(upload.uses.startsWith('actions/upload-artifact@'));
    assert.equal(upload.with['if-no-files-found'], 'error');
    assert.equal(job.outputs.feed_id, '${{ steps.' + upload.id + '.outputs.artifact-id }}');
    const feed = downloads.find(s => s.with.path === '${{ runner.temp }}/updates/' + platform);
    assert.ok(feed);
    for (const step of platform === 'mac' ? [feed, download] : [feed]) {
      assert.equal(step.uses, download.uses);
      assert.equal(step.with['artifact-ids'], "${{ needs." + source + ".outputs.feed_id || 'missing' }}");
      assert.equal(step.with.name, undefined);
      assert.equal(step.with['digest-mismatch'], 'error');
      assert.equal(step['continue-on-error'], undefined);
      assert.equal(step.if, undefined);
    }
  }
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
  assert.match(publisher, /name=Созвон \$version"/);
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
  const workflowPath = path.resolve(__dirname, '../../.github/workflows/release.yml');
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  const windowsInstaller = workflow
    .split(/\n {2}publish-release:/, 1)[0]
    .split(/\n {2}windows-installer:/)
    .pop();

  assert.match(windowsInstaller, /id: signpath[\s\S]*?available=\$\(\$available\.ToString\(\)\.ToLowerInvariant\(\)\)/);
  assert.match(windowsInstaller, /steps\.signpath\.outputs\.available == 'true'/);
  assert.match(windowsInstaller, /name: Sozvon-win-update-feed[\s\S]*?client\/dist\/\*\.exe/);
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
