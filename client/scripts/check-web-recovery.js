// Run with two Chromium browser executables. Both use fresh, disposable profiles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');

async function exercise(source, password) {
  const { identity, vault, deviceKey } = window.SozvonBrowser;
  const context = { server: location.origin, userId: 7 };
  const saved = JSON.parse(sessionStorage.getItem('check'));
  if (saved) {
    if (await deviceKey() !== saved.device) throw Error('device changed after reload');
    if ((await identity.load(context))?.publicKey !== saved.backup.publicKey) throw Error('reload lost key');
    if (await identity.cacheOpen(context, saved.cached) !== 'history') throw Error('cache did not reopen');
    if ((await vault.open(saved.sealed, 'auth')).value !== 'session') throw Error('session did not reopen');
    if (await identity.load({ ...context, userId: 8 })) throw Error('wrong account');
    return source ? { publicKey: saved.backup.publicKey } : saved.backup;
  }
  if (await identity.load(context)) throw Error('profile was not empty');
  let backup = source;
  if (!source) {
    await identity.generate(context);
    backup = await identity.wrapBackup(context, password, context.userId);
  } else {
    const candidate = await identity.unwrapBackup(context, source, password, context.userId);
    if (candidate.publicKey !== source.publicKey) throw Error('account mismatch');
    await identity.acceptBackup(context, candidate.candidateToken);
  }
  const cached = await identity.cacheSeal(context, 'history');
  const sealed = await vault.seal('session', 'auth');
  sessionStorage.setItem('check', JSON.stringify({ device: await deviceKey(), backup, sealed, cached }));
  location.reload();
}

async function run(exe, backup, password) {
  const files = new Set(['web-identity.js', 'web-identity-worker.mjs', 'vendor/argon2.umd.min.js', 'x3dh.js', 'ratchet-dh.js', 'identity-core.js']);
  const prefix = '/' + randomUUID() + '/';
  const result = Promise.withResolvers();
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith(prefix)) return res.writeHead(404).end();
    const file = req.url.slice(prefix.length);
    if (files.has(file)) {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return fs.createReadStream(path.join(__dirname, '../renderer', file)).pipe(res);
    }
    if (!file) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      return res.end(`<script src="web-identity.js"></script><script>
        const reply = data => fetch('result', {method:'POST', body:JSON.stringify(data)});
        (${exercise})(${JSON.stringify(backup)}, ${JSON.stringify(password)})
          .then(value => value && reply(value), e => reply({error: e.message}));
      </script>`);
    }
    if (file !== 'result' || req.method !== 'POST') return res.writeHead(404).end();
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => { res.end(); result.resolve(data); });
  });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sozvon-browser-check-'));
  let child;
  let exited;
  const timer = setTimeout(() => result.reject(Error('browser check timed out')), 45000);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    child = spawn(exe, [
      '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--remote-debugging-pipe', '--user-data-dir=' + profile,
      'http://127.0.0.1:' + server.address().port + prefix
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    exited = once(child, 'close');
    exited.catch(result.reject);
    child.once('exit', () => result.reject(Error('browser exited before reporting')));
    const value = JSON.parse(await result.promise);
    if (value.error) throw Error(value.error);
    return value;
  } finally {
    clearTimeout(timer);
    server.close();
    if (child?.pid && child.exitCode === null) {
      const shutdown = setTimeout(() => child.kill(), 5000);
      child.stdio[3].on('error', () => {});
      child.stdio[3].end('{"id":1,"method":"Browser.close"}\0');
      await exited;
      clearTimeout(shutdown);
    }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function main([first, second]) {
  for (const exe of [first, second]) assert.ok(exe && fs.statSync(exe).isFile(), 'pass two browser paths');
  const password = randomUUID();
  const backup = await run(first, null, password);
  assert.ok(backup.publicKey && backup.ct && !backup.privateKey);
  const restored = await run(second, backup, password);
  assert.equal(restored.publicKey, backup.publicKey);
  console.log('OK: backup, fresh-profile restore, full reload, device, session vault, cache and profile separation');
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
