// Shared by the Electron utility process and the browser's dedicated worker.
// Only worker code can call dispatch directly, including persistence operations.
const desktop = typeof module !== 'undefined';
const webcrypto = globalThis.crypto;
const { argon2id } = desktop ? require('hash-wasm') : globalThis.hashwasm;
const x3dh = desktop ? require('./x3dh') : globalThis.SozvonX3dh;
const ratchet = desktop ? require('./ratchet-dh') : globalThis.SozvonRatchet;
const ratchets = new Map();
const backupCandidates = new Map();

const subtle = webcrypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const AAD = (userId) => enc.encode(`sozvon-key-backup-v1|${userId}`);
const ITERATIONS = 600_000;
const ARGON2 = { memorySize: 65536, iterations: 3, parallelism: 1 };
const MAX_BACKUP_CT = 16 * 1024;

function b64(buf) {
  const bytes = new Uint8Array(buf);
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}
const fromB64 = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
const random = (n) => webcrypto.getRandomValues(new Uint8Array(n));
const vaults = new Map();
const MAX_IDENTITIES = 10_000;

const contextKey = (context) => `${context?.server || ''}|${Number(context?.userId) || 0}`;
const contextOf = (context) => ({ server: String(context?.server || ''), userId: Number(context?.userId) || 0 });

async function importIdentity(identity) {
  if (!identity?.publicKey || !identity?.privateJwk) throw new Error('Некорректный ключ');
  const jwk = identity.privateJwk;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') throw new Error('Некорректный ключ');
  const decodeCoordinate = (value) => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('Некорректный ключ');
    const encoded = value.replace(/-/g, '+').replace(/_/g, '/') + '=';
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    if (bytes.length !== 32) throw new Error('Некорректный ключ');
    return bytes;
  };
  const expectedPublic = new Uint8Array(65);
  expectedPublic[0] = 4;
  expectedPublic.set(decodeCoordinate(jwk.x), 1);
  expectedPublic.set(decodeCoordinate(jwk.y), 33);
  const publicKey = b64(expectedPublic);
  if (String(identity.publicKey) !== publicKey) throw new Error('Открытый и закрытый ключи не совпадают');
  return { identity: { ...identity, publicKey }, privateKey: await subtle.importKey('jwk', jwk, ECDH, false, ['deriveBits']) };
}

function validateContext(context) {
  const userId = Number(context?.userId);
  if (typeof context?.server !== 'string' || !context.server || context.server.length > 2048 || !Number.isSafeInteger(userId) || userId < 1) {
    throw new Error('Некорректный контекст ключа устройства');
  }
}

async function store(context, identity) {
  validateContext(context);
  if (vaults.size >= MAX_IDENTITIES && !vaults.has(contextKey(context))) throw new Error('Слишком много профилей на устройстве');
  const opened = await importIdentity(identity);
  if (!opened.identity.cacheKey) opened.identity.cacheKey = b64(random(32));
  vaults.set(contextKey(context), { ...opened, context: contextOf(context) });
  return { publicKey: opened.identity.publicKey };
}

async function cacheKey(context) {
  const value = ensure(context);
  if (!value.identity.cacheKey) value.identity.cacheKey = b64(random(32));
  return subtle.importKey('raw', fromB64(value.identity.cacheKey), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function cacheSeal(context, text) {
  const key = await cacheKey(context);
  const iv = random(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(String(text)));
  return `${b64(iv)}.${b64(ct)}`;
}

async function cacheOpen(context, blob) {
  const key = await cacheKey(context);
  const [iv, ct] = String(blob).split('.');
  let plain;
  try {
    plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct));
  } catch {
    // A local plaintext cache is disposable and can outlive a logout or key
    // recovery. Authentication failure means cache miss, not an IPC failure.
    return null;
  }
  return dec.decode(plain);
}

async function sharedKey(privateKey, publicB64, info) {
  const publicKey = await subtle.importKey('raw', fromB64(publicB64), ECDH, false, []);
  const bits = await subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
  const hkdf = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info) },
    hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

function ensure(context) {
  const value = vaults.get(contextKey(context));
  if (!value) throw new Error('Ключ не загружен');
  return value;
}

async function open(context, sealed) {
  const value = ensure(context);
  const { epk, iv, ct } = JSON.parse(sealed);
  const key = await sharedKey(value.privateKey, epk, 'sozvon-seal-v1');
  return b64(await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct)));
}

async function passwordKey(password, salt, iterations) {
  const base = await subtle.importKey('raw', enc.encode(String(password).normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

function decodeBackupBase64(value, name, { minBytes, maxBytes = minBytes } = {}) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(`Некорректная резервная копия: ${name}`);
  }
  const decoded = fromB64(value);
  if (decoded.length < minBytes || decoded.length > maxBytes || b64(decoded) !== value) {
    throw new Error(`Некорректная резервная копия: ${name}`);
  }
  return new Uint8Array(decoded);
}

function backupKdfParameters(marker) {
  const memorySize = Number(marker[1]);
  const iterations = Number(marker[2]);
  const parallelism = Number(marker[3]);
  // The backup writer emits one fixed Argon2id profile. Do not let an
  // untrusted server blob request arbitrary memory or CPU from the worker.
  if (memorySize !== ARGON2.memorySize || iterations !== ARGON2.iterations || parallelism !== ARGON2.parallelism) {
    throw new Error('Неподдерживаемые параметры резервной копии ключа');
  }
  return { memorySize, iterations, parallelism };
}

async function wrapBackup(context, password, userId) {
  const value = ensure(context);
  const salt = random(16);
  const iv = random(12);
  const derived = await argon2id({ password: String(password).normalize('NFKC'), salt, ...ARGON2, hashLength: 32, outputType: 'binary' });
  const key = await subtle.importKey('raw', derived, 'AES-GCM', false, ['encrypt']);
  const backupIdentity = { ...value.identity };
  delete backupIdentity.signedPrekey;
  delete backupIdentity.cacheKey;
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD(userId) }, key, enc.encode(JSON.stringify(backupIdentity)));
  const legacySalt = random(16);
  const legacyIV = random(12);
  const legacyKey = await passwordKey(password, legacySalt, ITERATIONS);
  const legacyCT = await subtle.encrypt({ name: 'AES-GCM', iv: legacyIV, additionalData: AAD(userId) }, legacyKey, enc.encode(JSON.stringify(backupIdentity)));
  return {
    publicKey: backupIdentity.publicKey,
    salt: `argon2id$m=${ARGON2.memorySize},t=${ARGON2.iterations},p=${ARGON2.parallelism}$${b64(salt)}`,
    iv: b64(iv), ct: b64(ct), iterations: 100_000,
    legacySalt: b64(legacySalt), legacyIv: b64(legacyIV), legacyCt: b64(legacyCT), legacyIterations: ITERATIONS,
  };
}

async function unwrapBackup(context, backup, password, userId) {
  if (!backup || typeof backup !== 'object') throw new Error('Некорректная резервная копия ключа');
  const iv = decodeBackupBase64(backup.iv, 'iv', { minBytes: 12 });
  const ct = decodeBackupBase64(backup.ct, 'ct', { minBytes: 16, maxBytes: MAX_BACKUP_CT });
  let key;
  const marker = /^argon2id\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+={0,2})$/.exec(String(backup.salt || ''));
  if (marker) {
    const params = backupKdfParameters(marker);
    const salt = decodeBackupBase64(marker[4], 'salt', { minBytes: 16, maxBytes: 16 });
    const derived = await argon2id({
      password: String(password).normalize('NFKC'), salt, ...params,
      hashLength: 32, outputType: 'binary',
    });
    key = await subtle.importKey('raw', derived, 'AES-GCM', false, ['decrypt']);
  } else {
    const iterations = Number(backup.iterations) || ITERATIONS;
    if (!Number.isSafeInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) {
      throw new Error('Неподдерживаемое число итераций резервной копии ключа');
    }
    const salt = decodeBackupBase64(backup.salt, 'salt', { minBytes: 16, maxBytes: 16 });
    key = await passwordKey(password, salt, iterations);
  }
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: AAD(userId) },
    key, ct
  );
  const identity = JSON.parse(dec.decode(plain));
  // Decrypting a server backup is only a preview until the renderer verifies
  // it against the account's published identity. Keep the private key inside
  // this worker and leave the active vault untouched until explicit accept.
  const opened = await importIdentity(identity);
  const token = b64(random(24));
  backupCandidates.set(token, { contextKey: contextKey(context), identity: opened.identity });
  while (backupCandidates.size > 8) backupCandidates.delete(backupCandidates.keys().next().value);
  return { publicKey: opened.identity.publicKey, candidateToken: token };
}

async function acceptBackup(context, candidateToken) {
  const candidate = backupCandidates.get(String(candidateToken));
  if (!candidate || candidate.contextKey !== contextKey(context)) throw new Error('Резервная копия ключа больше недоступна');
  backupCandidates.delete(String(candidateToken));
  // Backups deliberately omit device-local keys. Replacing an identical
  // account identity here would invalidate both local history and old prekeys.
  const local = vaults.get(contextKey(context));
  if (local?.identity.publicKey === candidate.identity.publicKey) {
    return { publicKey: local.identity.publicKey };
  }
  return store(context, candidate.identity);
}

function discardBackup(candidateToken) {
  return backupCandidates.delete(String(candidateToken));
}

function ratchetKey(context, conv) {
  return `${contextKey(context)}|${String(conv || '')}`;
}

async function ratchetEnsureStatic(context, conv, root, role, remotePublic) {
  const key = ratchetKey(context, conv);
  if (!ratchets.has(key)) {
    const value = ensure(context);
    ratchets.set(key, await ratchet.createStaticState(root, role === 'b' ? 'b' : 'a', value.identity.privateJwk, value.identity.publicKey, String(remotePublic)));
  }
  return true;
}

async function ratchetInit(context, conv, root, role) {
  const state = await ratchet.createState(root, role === 'b' ? 'b' : 'a');
  ratchets.set(ratchetKey(context, conv), state);
  return { publicKey: state.local.publicKey };
}

async function ratchetRotate(context, conv) {
  const state = ratchets.get(ratchetKey(context, conv));
  if (!state) throw new Error('Ratchet не создан');
  return { publicKey: await ratchet.rotate(state) };
}

async function ratchetHandshake(context, conv, remotePublic) {
  const state = ratchets.get(ratchetKey(context, conv));
  if (!state) throw new Error('Ratchet не создан');
  await ratchet.handshake(state, String(remotePublic));
  return true;
}

async function ratchetExportAll() {
  if (ratchets.size > ratchet.MAX_RATCHET_STATES) throw new Error('Слишком много состояний ratchet');
  let skipped = 0;
  return [...ratchets.entries()].map(([key, state]) => {
    skipped += state.skipped.size;
    if (key.length > 4096 || skipped > ratchet.MAX_TOTAL_SKIPPED_KEYS) throw new Error('Превышен размер хранилища ratchet');
    return { key, state: ratchet.exportState(state) };
  });
}

async function ratchetExportOne(context, conv) {
  const key = ratchetKey(context, conv);
  const state = ratchets.get(key);
  return state ? { key, state: ratchet.exportState(state) } : null;
}

async function ratchetRestoreOne(context, conv, entry) {
  const key = ratchetKey(context, conv);
  if (!entry) {
    ratchets.delete(key);
    return true;
  }
  if (String(entry.key) !== key || !entry.state) throw new Error('Некорректный снимок ratchet');
  ratchets.set(key, await ratchet.importState(entry.state));
  return true;
}

async function ratchetImportAll(entries) {
  if (!Array.isArray(entries) || entries.length > ratchet.MAX_RATCHET_STATES) throw new Error('Некорректный список ratchet');
  const restored = new Map();
  let skippedTotal = 0;
  for (const entry of entries) {
    if (!entry || typeof entry.key !== 'string' || !entry.key || !entry.state) throw new Error('Некорректное состояние ratchet');
    if (entry.key.length > 4096 || restored.has(entry.key)) throw new Error('Повторяющийся или слишком длинный ключ ratchet');
    skippedTotal += Array.isArray(entry.state.skipped) ? entry.state.skipped.length : ratchet.MAX_SKIPPED_KEYS + 1;
    if (skippedTotal > ratchet.MAX_TOTAL_SKIPPED_KEYS) throw new Error('Слишком много пропущенных ключей ratchet');
    restored.set(entry.key, await ratchet.importState(entry.state));
  }
  ratchets.clear();
  for (const [key, state] of restored) ratchets.set(key, state);
  return true;
}

async function ratchetEncrypt(context, conv, payload, aad) {
  const state = ratchets.get(ratchetKey(context, conv));
  if (!state) throw new Error('Ratchet не создан');
  return ratchet.encrypt(state, payload, String(aad));
}

async function ratchetDecrypt(context, conv, envelope, aad) {
  const state = ratchets.get(ratchetKey(context, conv));
  if (!state) throw new Error('Ratchet не создан');
  return ratchet.decrypt(state, envelope, String(aad));
}

async function ratchetEncryptWithKey(context, conv, payload, aad) {
  const state = ratchets.get(ratchetKey(context, conv));
  if (!state) throw new Error('Ratchet не создан');
  return ratchet.encryptWithKey(state, payload, String(aad));
}

async function ratchetDecryptWithKey(context, conv, envelope, aad) {
  const state = ratchets.get(ratchetKey(context, conv));
  if (!state) throw new Error('Ratchet не создан');
  return ratchet.decryptWithKey(state, envelope, String(aad));
}

async function x3dhInit(context, bundle) {
  const value = ensure(context);
  return x3dh.initiatorSecret({ identityPrivateJwk: value.identity.privateJwk, bundle });
}

async function x3dhRespond(context, initiatorIdentityPublic, initiatorEphemeralPublic) {
  const value = ensure(context);
  if (!value.identity.signedPrekey?.privateJwk) throw new Error('Signed prekey не создан');
  const root = await x3dh.responderSecret({
    identityPrivateJwk: value.identity.privateJwk,
    signedPrekeyPrivateJwk: value.identity.signedPrekey.privateJwk,
    initiatorIdentityPublic,
    initiatorEphemeralPublic,
  });
  return { root };
}

async function ensurePrekey(context) {
  const value = ensure(context);
  if (!value.identity.signedPrekey) {
    const pair = await subtle.generateKey(ECDH, true, ['deriveBits']);
    value.identity.signedPrekey = {
      publicKey: b64(await subtle.exportKey('raw', pair.publicKey)),
      privateJwk: await subtle.exportKey('jwk', pair.privateKey),
      createdAt: Math.floor(Date.now() / 1000),
    };
  }
  return { publicKey: value.identity.signedPrekey.publicKey, createdAt: value.identity.signedPrekey.createdAt };
}

async function generate(context) {
  validateContext(context);
  const existing = vaults.get(contextKey(context));
  if (existing) return { publicKey: existing.identity.publicKey };
  const pair = await subtle.generateKey(ECDH, true, ['deriveBits']);
  const identity = {
    publicKey: b64(await subtle.exportKey('raw', pair.publicKey)),
    privateJwk: await subtle.exportKey('jwk', pair.privateKey),
  };
  return store(context, identity);
}

async function exportAll() {
  return [...vaults.values()].map((value) => ({ context: value.context, identity: value.identity }));
}

async function replaceAll(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_IDENTITIES) throw new Error('Некорректный список ключей устройства');
  const restored = new Map();
  for (const entry of entries) {
    const context = entry?.context;
    validateContext(context);
    const userId = Number(context.userId);
    const opened = await importIdentity(entry.identity);
    if (!opened.identity.cacheKey) opened.identity.cacheKey = b64(random(32));
    const key = contextKey(context);
    if (restored.has(key)) throw new Error('Повторяющийся контекст ключа устройства');
    restored.set(key, { ...opened, context: { server: context.server, userId } });
  }
  vaults.clear();
  for (const [key, value] of restored) vaults.set(key, value);
  return true;
}

async function dispatch(message) {
  const { op } = message;
  let result;
  if (op === 'init') {
    result = await replaceAll(message.entries || []);
  } else if (op === 'load') result = vaults.get(contextKey(message.context))?.identity.publicKey ? { publicKey: vaults.get(contextKey(message.context)).identity.publicKey } : null;
  else if (op === 'import') result = await store(message.context, message.identity);
  else if (op === 'generate') result = await generate(message.context);
  else if (op === 'prekey') result = await ensurePrekey(message.context);
  else if (op === 'x3dh-init') result = await x3dhInit(message.context, message.bundle);
  else if (op === 'x3dh-verify') result = await x3dh.verifyBundle(message.bundle, message.serverPublicKey);
  else if (op === 'x3dh-respond') result = await x3dhRespond(message.context, message.initiatorIdentityPublic, message.initiatorEphemeralPublic);
  else if (op === 'ratchet-init') result = await ratchetInit(message.context, message.conv, message.root, message.role);
  else if (op === 'ratchet-ensure-static') result = await ratchetEnsureStatic(message.context, message.conv, message.root, message.role, message.remotePublic);
  else if (op === 'ratchet-handshake') result = await ratchetHandshake(message.context, message.conv, message.remotePublic);
  else if (op === 'ratchet-rotate') result = await ratchetRotate(message.context, message.conv);
  else if (op === 'ratchet-encrypt') result = await ratchetEncrypt(message.context, message.conv, message.payload, message.aad);
  else if (op === 'ratchet-encrypt-with-key') result = await ratchetEncryptWithKey(message.context, message.conv, message.payload, message.aad);
  else if (op === 'ratchet-decrypt') result = await ratchetDecrypt(message.context, message.conv, message.envelope, message.aad);
  else if (op === 'ratchet-decrypt-with-key') result = await ratchetDecryptWithKey(message.context, message.conv, message.envelope, message.aad);
  else if (op === 'ratchet-decrypt-with-message-key') result = await ratchet.decryptWithMessageKey(message.envelope, String(message.aad), String(message.messageKey));
  else if (op === 'ratchet-export') result = await ratchetExportAll();
  else if (op === 'ratchet-export-one') result = await ratchetExportOne(message.context, message.conv);
  else if (op === 'ratchet-restore-one') result = await ratchetRestoreOne(message.context, message.conv, message.entry);
  else if (op === 'ratchet-import') result = await ratchetImportAll(message.entries);
  else if (op === 'open') result = await open(message.context, message.sealed);
  else if (op === 'wrap') result = await wrapBackup(message.context, message.password, message.userId);
  else if (op === 'unwrap') result = await unwrapBackup(message.context, message.backup, message.password, message.userId);
  else if (op === 'accept-backup') result = await acceptBackup(message.context, message.candidateToken);
  else if (op === 'discard-backup') result = discardBackup(message.candidateToken);
  else if (op === 'cache-seal') result = await cacheSeal(message.context, message.text);
  else if (op === 'cache-open') result = await cacheOpen(message.context, message.blob);
  else if (op === 'exportAll') result = await exportAll();
  else if (op === 'vault-replace-all') result = await replaceAll(message.entries);
  else if (op === 'clear') { vaults.clear(); ratchets.clear(); backupCandidates.clear(); result = true; }
  else throw new Error('unknown identity op');
  return result;
}

if (typeof module !== 'undefined') module.exports = dispatch;
else globalThis.dispatchIdentity = dispatch;
