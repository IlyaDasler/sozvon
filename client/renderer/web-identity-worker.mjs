import './vendor/argon2.umd.min.js';
import './x3dh.js';
import './ratchet-dh.js';
import './identity-core.js';

const dispatch = globalThis.dispatchIdentity;
const changes = new Set([
  'generate', 'import', 'prekey', 'accept-backup', 'ratchet-ensure-static',
  'ratchet-rotate', 'ratchet-encrypt-with-key', 'ratchet-decrypt-with-key'
]);
const reads = new Set([
  'load', 'wrap', 'unwrap', 'discard-backup', 'x3dh-init', 'x3dh-respond',
  'x3dh-verify', 'open', 'cache-open', 'cache-seal', 'ratchet-decrypt-with-message-key'
]);

// Each account has an independent encrypted record. The non-exportable wrapping
// key is stored by structured clone, never serialized into application storage.
let database;
function openDatabase() {
  if (database) return database;
  const opening = new Promise((resolve, reject) => {
    const request = indexedDB.open('sozvon-identities', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('accounts');
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = forget;
      db.onversionchange = () => {
        db.close();
        forget();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
  database = opening;
  function forget() {
    if (database === opening) database = null;
  }
  opening.catch(forget);
  return opening;
}

async function record(id, value) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('accounts', value ? 'readwrite' : 'readonly');
    const store = tx.objectStore('accounts');
    const request = value ? store.put(value, id) : store.get(id);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || new Error('Хранилище браузера недоступно'));
  });
}

let active;
const encode = (text) => new TextEncoder().encode(text);
async function restore(id, saved) {
  if (active?.id === id && active.revision === saved?.revision) return;
  active = null;
  let snapshot = { identities: [], ratchets: [] };
  if (saved) {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: saved.iv, additionalData: encode(id) }, saved.key, saved.data
    );
    snapshot = JSON.parse(new TextDecoder().decode(plain));
    if (snapshot.identities.length !== 1) throw new Error('Некорректная запись профиля');
  }
  await dispatch({ op: 'init', entries: snapshot.identities });
  await dispatch({ op: 'ratchet-import', entries: snapshot.ratchets });
  active = { id, revision: saved?.revision };
}

async function commit(id, saved) {
  const key = saved?.key || await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const snapshot = {
    identities: await dispatch({ op: 'exportAll' }),
    ratchets: await dispatch({ op: 'ratchet-export' })
  };
  if (snapshot.identities.length !== 1) throw new Error('Нет ключа активного профиля');
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encode(id) }, key, encode(JSON.stringify(snapshot)));
  const revision = crypto.randomUUID();
  await record(id, { key, iv, data, revision });
  active = { id, revision };
}

async function run(message) {
  const { op, context } = message;
  if (!changes.has(op) && !reads.has(op)) throw new Error('Недоступная операция');
  if (op === 'discard-backup' || op === 'x3dh-verify' || op === 'ratchet-decrypt-with-message-key') return dispatch(message);
  if (!Number.isSafeInteger(context?.userId) || context.userId < 1 || !context.server) throw new Error('Нет активного профиля');
  const id = JSON.stringify([context.server, context.userId]);
  return navigator.locks.request('sozvon-key:' + id, async () => {
    const saved = await record(id);
    await restore(id, saved);
    try {
      if (op === 'generate') {
        const existing = await dispatch({ op: 'load', context });
        if (existing) return existing;
      }
      const result = await dispatch(message);
      if (changes.has(op)) await commit(id, saved);
      return result;
    } catch (error) {
      // A failed persistence operation must not advance in-memory message state.
      if (changes.has(op)) active = null;
      throw error;
    }
  });
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const result = await run(data);
      self.postMessage({ id: data.id, result });
    } catch (err) {
      self.postMessage({ id: data.id, error: err.message || 'Ошибка хранилища ключей' });
    }
  });
};
