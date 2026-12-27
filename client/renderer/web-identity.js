(() => {
  if (window.desktop || !location.protocol.startsWith('http')) return;
  const serverKey = 'MCowBQYDK2VwAyEAg/ouJteuE7GgV+amIeKHxzzCit3ZKkX/K4Mxnk8kuU8=';
  const bytes = (value) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
  const pending = new Map();
  let worker;
  let sequence = 0;
  let device;

  function stop() {
    worker?.terminate();
    worker = null;
    for (const { reject } of pending.values()) reject(new Error('Хранилище ключей закрыто'));
    pending.clear();
  }

  function call(op, params) {
    return new Promise((resolve, reject) => {
      if (!worker) {
        worker = new Worker('web-identity-worker.mjs', { type: 'module' });
        const source = worker;
        worker.onerror = worker.onmessageerror = () => { if (worker === source) stop(); };
        worker.onmessage = ({ data }) => {
          const task = pending.get(data.id);
          if (!task) return;
          pending.delete(data.id);
          if (data.error) task.reject(new Error(data.error));
          else task.resolve(data.result);
        };
      }
      const id = ++sequence;
      worker.postMessage({ op, id, ...params });
      pending.set(id, { resolve, reject });
    });
  }

  // Bind each encrypted record to its purpose. The wrapping key never goes
  // into localStorage, including when a legacy remembered session is migrated.
  let storageKey;
  function getStorageKey() {
    return storageKey ??= navigator.locks.request('sozvon-web-storage', async () => {
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      return new Promise((resolve, reject) => {
        const request = indexedDB.open('sozvon-storage', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('keys');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('keys', 'readwrite');
          const store = tx.objectStore('keys');
          const read = store.get('wrapping-key');
          read.onsuccess = () => { if (!read.result) store.add(key, 'wrapping-key'); };
          tx.oncomplete = () => { db.close(); resolve(read.result || key); };
          tx.onabort = () => { db.close(); reject(tx.error); };
        };
      });
    }).catch((error) => { storageKey = null; throw error; });
  }
  const encode = (value) => new TextEncoder().encode(value);
  const base64 = (bytes) => {
    let raw = '';
    for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(raw);
  };
  window.SozvonBrowser = {
    vault: {
      async seal(text, name) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encode(name) }, await getStorageKey(), encode(text));
        return base64(iv) + '.' + base64(new Uint8Array(cipher));
      },
      async open(value, name) {
        const [iv, cipher] = value.split('.');
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv), additionalData: encode(name) }, await getStorageKey(), bytes(cipher));
        return { ok: true, value: new TextDecoder().decode(plain) };
      }
    },
    stop,
    deviceKey() {
      if (!window.isSecureContext || !navigator.locks) throw new Error('Откройте Созвон по HTTPS в современном браузере');
      return device ??= navigator.locks.request('sozvon-device', () => {
        const key = localStorage.getItem('sozvon.device') || crypto.randomUUID();
        localStorage.setItem('sozvon.device', key);
        return key;
      }).catch((err) => { device = null; throw err; });
    },
    publicKey: () => serverKey,
    async verifyKeyHistory(hash, signature) {
      const key = await crypto.subtle.importKey('spki', bytes(serverKey), 'Ed25519', false, ['verify']);
      return crypto.subtle.verify('Ed25519', key, bytes(signature), new TextEncoder().encode(hash));
    },
    identity: {
      load: context => call('load', { context }),
      generate: context => call('generate', { context }),
      import: (context, identity) => call('import', { context, identity }),
      ensurePrekey: context => call('prekey', { context }),
      wrapBackup: (context, password, userId) => call('wrap', { context, password, userId }),
      unwrapBackup: (context, backup, password, userId) => call('unwrap', { context, backup, password, userId }),
      acceptBackup: (context, candidateToken) => call('accept-backup', { context, candidateToken }),
      discardBackup: candidateToken => call('discard-backup', { candidateToken }),
      open: (context, sealed) => call('open', { context, sealed }),
      cacheOpen: (context, blob) => call('cache-open', { context, blob }),
      cacheSeal: (context, text) => call('cache-seal', { context, text }),
      x3dhVerify: (bundle, serverPublicKey) => call('x3dh-verify', { bundle, serverPublicKey }),
      x3dhInitiator: (context, bundle) => call('x3dh-init', { context, bundle }),
      x3dhResponder: (context, initiatorIdentityPublic, initiatorEphemeralPublic) => call('x3dh-respond', { context, initiatorIdentityPublic, initiatorEphemeralPublic }),
      ratchetEnsureStatic: (context, conv, root, role, remotePublic) => call('ratchet-ensure-static', { context, conv, root, role, remotePublic }),
      ratchetRotate: (context, conv) => call('ratchet-rotate', { context, conv }),
      ratchetEncryptWithKey: (context, conv, payload, aad) => call('ratchet-encrypt-with-key', { context, conv, payload, aad }),
      ratchetDecryptWithKey: (context, conv, envelope, aad) => call('ratchet-decrypt-with-key', { context, conv, envelope, aad }),
      ratchetDecryptWithMessageKey: (envelope, aad, messageKey) => call('ratchet-decrypt-with-message-key', { envelope, aad, messageKey })
    }
  };
})();
