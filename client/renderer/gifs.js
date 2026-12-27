// «Мои гифки»: своя коллекция GIF на этом компьютере (IndexedDB, у каждого аккаунта своя).
// Добавил один раз — дальше гифка отправляется одним щелчком из панели у поля ввода; полученную в чате
// гифку можно сохранить себе кнопкой на ней.

const GIF_MAX_BYTES = 10 * 1024 * 1024;
const GIF_TYPES = /^image\/(gif|webp)$/;

function gifsDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('sozvon-gifs', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('gifs', { keyPath: 'id', autoIncrement: true }).createIndex('owner', 'owner');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function gifsTx(mode, fn) {
  const db = await gifsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('gifs', mode);
    const req = fn(tx.objectStore('gifs'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onabort = () => reject(tx.error);
    db.close();
  });
}

/** Мои гифки, новые первыми: [{ id, name, type, data }] */
async function listGifs() {
  const all = await gifsTx('readonly', (s) => s.index('owner').getAll(state.me.id));
  return all.sort((a, b) => b.addedAt - a.addedAt);
}

async function addGif(file) {
  if (!GIF_TYPES.test(file.type)) throw new Error('Это не гифка — подойдут GIF и анимированные WebP');
  if (file.size > GIF_MAX_BYTES) throw new Error('Гифка больше 10 МБ');
  const current = currentIdentitySession();
  const data = await file.arrayBuffer();
  if (!current()) return;
  await gifsTx('readwrite', (s) => s.add({ owner: state.me.id, name: file.name || 'гифка.gif', type: file.type, data, addedAt: Date.now() }));
}

async function keepGifPack(pack) {
  const current = currentIdentitySession();
  const owner = state.me.id;
  const items = await Promise.all(pack.items.map(async (f,i) => ({
    data:await f.arrayBuffer(), type:f.type, name:hubMedia.gifName(pack,i),
    owner, addedAt:Date.now(), source:pack.id + ':' + i,
  })));
  if (!current()) return;
  await gifsTx('readwrite', s => {
    const req = s.index('owner').getAll(owner);
    req.onsuccess = () => {
      const known = new Set(req.result.map(g=>g.source));
      for (const item of items) if (!known.has(item.source)) s.add(item);
    };
  });
}

const removeGif = (id) => gifsTx('readwrite', (s) => s.delete(id));

/** Кнопка «В мои гифки» на гифке в сообщении: берём уже расшифрованный файл со страницы */
async function saveGifFromMessage(img, a) {
  try {
    const blob = await (await fetch(img.src)).blob();
    await addGif(new File([blob], a.name || 'гифка.gif', { type: a.mime || blob.type || 'image/gif' }));
    toast('Гифка сохранена — она в «Моих гифках» у поля ввода');
  } catch (err) {
    toast(err.message);
  }
}
