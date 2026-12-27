const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createHash } = require('node:crypto');
const { removeInstalledDownload } = require('../windows-update-cache');

function fixture(t) {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'Созвон cache-'));
  t.after(() => fs.rmSync(local, { recursive: true, force: true }));
  const cache = path.join(local, 'sozvon-updater');
  const pending = path.join(cache, 'pending');
  fs.mkdirSync(pending, { recursive: true });
  const version = '4.0.0';
  const fileName = 'Sozvon-Setup-4.0.0.exe';
  const file = path.join(pending, fileName);
  const base = path.join(cache, 'installer.exe');
  const info = path.join(pending, 'update-info.json');
  const sha512 = createHash('sha512').update('verified').digest('base64');
  for (const f of [file, base]) fs.writeFileSync(f, 'verified');
  fs.writeFileSync(info, JSON.stringify({ fileName, sha512, isAdminRightsRequired: false }));
  return { local, cache, pending, file, base, info, version, sha512 };
}

test('removes only the installed duplicate and its matching pending blockmap', async t => {
  const { local, cache, pending, file, base, info, version } = fixture(t);
  const keep = [path.join(pending, 'personal.txt'), path.join(pending, 'Sozvon-Setup-4.0.1.exe'),
    path.join(pending, 'temp-Sozvon-Setup-4.0.1.exe'), path.join(cache, 'current.blockmap')];
  for (const f of keep) fs.writeFileSync(f, 'keep');
  const map = path.join(pending, 'current.blockmap');
  fs.writeFileSync(map, 'keep');
  assert.equal(await removeInstalledDownload(local, version), true);
  for (const f of [info, file, map]) assert.ok(!fs.existsSync(f));
  for (const f of keep) assert.equal(fs.readFileSync(f, 'utf8'), 'keep');
  assert.equal(fs.readFileSync(base, 'utf8'), 'verified');
  assert.equal(await removeInstalledDownload(local, version), false);
});

test('preserves a different pending blockmap and the differential base', async t => {
  const { local, cache, pending, version } = fixture(t);
  const map = path.join(pending, 'current.blockmap');
  fs.writeFileSync(map, 'new');
  fs.writeFileSync(path.join(cache, 'current.blockmap'), 'old');
  assert.equal(await removeInstalledDownload(local, version), true);
  assert.equal(fs.readFileSync(map, 'utf8'), 'new');
});

test('a different version, missing base, tampered files and invalid metadata cannot authorize removal', async t => {
  const { local, file, base, info, version, sha512 } = fixture(t);
  const original = fs.readFileSync(info);
  for (const v of ['3.9.5', '4.0.1', '', '../4.0.0']) assert.equal(await removeInstalledDownload(local,v), false);
  for (const value of ['not json', 'null', JSON.stringify({ fileName: '../installer.exe', sha512 }), '{}']) {
    fs.writeFileSync(info, value);
    assert.equal(await removeInstalledDownload(local,version), false);
  }
  fs.writeFileSync(info, original);
  for (const name of [file,base]) {
    fs.writeFileSync(name,'modified');
    assert.equal(await removeInstalledDownload(local,version), false);
    assert.equal(fs.readFileSync(name,'utf8'), 'modified');
    fs.writeFileSync(name,'verified');
  }
  fs.unlinkSync(base);
  assert.equal(await removeInstalledDownload(local,version), false);
  assert.equal(fs.readFileSync(file,'utf8'), 'verified');
  assert.deepEqual(fs.readFileSync(info),original);
});

test('a concurrent update replacing the metadata cancels cleanup', async t => {
  const { local, file, info, version, sha512 } = fixture(t);
  const cleanup = removeInstalledDownload(local, version);
  const newer = JSON.stringify({ fileName: 'Sozvon-Setup-4.0.1.exe', sha512 });
  fs.writeFileSync(info, newer);
  assert.equal(await cleanup, false);
  assert.equal(fs.readFileSync(info, 'utf8'), newer);
  assert.equal(fs.readFileSync(file, 'utf8'), 'verified');
});

test('never follows a cache or pending directory link', async t => {
  for (const key of ['cache', 'pending']) {
    const f = fixture(t);
    const target = path.join(f.local, 'other');
    fs.renameSync(f[key],target);
    fs.symlinkSync(target, f[key], 'junction');
    assert.equal(await removeInstalledDownload(f.local, f.version), false);
    assert.equal(fs.readFileSync(f.file,'utf8'),'verified');
  }
});
