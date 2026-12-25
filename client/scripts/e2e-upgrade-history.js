// E2E_OLD points at client/ next to server-go/ from v3.9.5.
const fs = require('node:fs');
const path = require('node:path');
const { register, befriend, openClient, js, waitFor, runTest, sleep } = require('./e2e-lib');
const { openSecondDevice } = require('./second-device');

const file = process.env.E2E_HISTORY_FILE;
const messages = ['до обновления', 'ответ до обновления'];
const payload = 'данные зашифрованного файла 3.9.5';

async function seed() {
  const root = path.resolve(process.env.E2E_OLD);
  if (require(path.join(root, 'package.json')).version !== '3.9.5') throw new Error('Expected client 3.9.5');
  const alice = await register('upga', 'Alice');
  const bob = await register('upgb', 'Bob');
  await befriend(alice, bob);
  const a = await openClient('upga', alice, root);
  const b = await openClient('upgb', bob, root);
  for (const [win, peer] of [[a, bob], [b, alice]]) {
    await waitFor(win, `state.contacts.has(${peer.user.id})`, 'список друзей 3.9.5');
    await js(win, `selectContact(${peer.user.id}).then(() => true)`);
  }
  await js(a, `dmComposer.addFiles([new File([${JSON.stringify(payload)}], 'архив.txt', { type: 'text/plain' })]); true`);
  await waitFor(a, 'dmComposer.files.length === 1 && Boolean(dmComposer.files[0].attachment)', 'вложение 3.9.5');
  for (const [from, to, sender, text] of [[a, b, alice, messages[0]], [b, a, bob, messages[1]]]) {
    await js(from, `dmComposer.area.value = ${JSON.stringify(text)}; dmComposer.submit().then(() => true)`);
    await waitFor(to, `state.history.get(${sender.user.id})?.some(m => m.enc?.v === 3 && m.plain?.text === ${JSON.stringify(text)})`, 'зашифрованное сообщение 3.9.5');
  }
  const publicKey = await js(a, 'e2ee.identity.publicKey');
  fs.writeFileSync(file, JSON.stringify({ publicKey, username: alice.user.username, peerId: bob.user.id }), { flag: 'wx' });
  console.log('✔ 3.9.5 передала два зашифрованных сообщения в обе стороны');
}

async function verify() {
  const { publicKey, username, peerId } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const clean = await openSecondDevice(username, 'test-pass-1');
  try {
    if (await clean.command('e2ee.identity.publicKey') !== publicKey) throw new Error('Исходный ключ изменился');
    await clean.command(`selectContact(${peerId}).then(() => true)`);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const visible = await clean.command("Array.from(document.querySelectorAll('#messages .msg-text'), el => el.textContent)");
      const fileReady = await clean.command("document.querySelector('#messages .file-card a')?.href.startsWith('blob:') === true");
      if (JSON.stringify(visible) === JSON.stringify(messages) && fileReady) {
        const content = await clean.command("fetch(document.querySelector('#messages .file-card a').href).then(r => r.text())");
        if (content !== payload) throw new Error('Вложение не совпадает с исходным файлом 3.9.5');
        console.log('✔ Восстановлены и расшифрованы исходные байты вложения');
        if (!await clean.command("document.getElementById('e2ee-setup').classList.contains('hidden')")) throw new Error('Запрошен ручной перенос');
        console.log('✔ 4.0 на чистом устройстве восстановила исходный ключ и показала оба сообщения по порядку');
        return;
      }
      await sleep(200);
    }
    throw new Error('После миграции восстановлена не вся переписка');
  } finally {
    await clean.close();
  }
}

runTest(async () => {
  if (!file) throw new Error('Запускайте через e2e-room-backfill-runner.js');
  if (process.env.E2E_HISTORY_STAGE === 'seed') return seed();
  return verify();
});
