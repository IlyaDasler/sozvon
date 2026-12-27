// DH-ratchet для копий сообщений между устройствами; приватное состояние живёт в identity worker.
const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = globalThis.crypto.subtle;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
// Bound skipped message keys like the Signal double-ratchet MAX_SKIP limit.
// History is fetched in order, so a larger gap is not needed for normal sync.
const MAX_SKIPPED_KEYS = 2000;
const MAX_RATCHET_STATES = 10_000;
const MAX_TOTAL_SKIPPED_KEYS = 100_000;

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const raw = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const concat = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
const hkdf = async (ikm, info, length = 32) => {
  const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info) },
    key, length * 8
  ));
};
const aesKey = (bytes, usage) => subtle.importKey('raw', bytes, 'AES-GCM', false, [usage]);

async function newPair() {
  const pair = await subtle.generateKey(ECDH, true, ['deriveBits']);
  return {
    privateKey: pair.privateKey,
    publicKey: b64(await subtle.exportKey('raw', pair.publicKey)),
    privateJwk: await subtle.exportKey('jwk', pair.privateKey),
  };
}

async function importPrivate(jwk) { return subtle.importKey('jwk', jwk, ECDH, false, ['deriveBits']); }
async function importPublic(s) { return subtle.importKey('raw', raw(s), ECDH, false, []); }

async function deriveRoot(rootB64, privateKey, remoteB64, role) {
  const bits = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: await importPublic(remoteB64) }, privateKey, 256));
  const material = concat(raw(rootB64), bits);
  const sendLabel = role === 'a' ? 'sozvon-dh-a-to-b' : 'sozvon-dh-b-to-a';
  const recvLabel = role === 'a' ? 'sozvon-dh-b-to-a' : 'sozvon-dh-a-to-b';
  return {
    root: b64(await hkdf(material, 'sozvon-dh-root-v1')),
    send: b64(await hkdf(material, sendLabel)),
    recv: b64(await hkdf(material, recvLabel)),
  };
}

async function createState(rootB64, role) {
  const local = await newPair();
  return { root: rootB64, role, local, remote: null, sendChain: null, recvChain: null, sendN: 0, recvN: 0, skipped: new Map() };
}

async function createStaticState(rootB64, role, privateJwk, publicB64, remoteB64) {
  const privateKey = await importPrivate(privateJwk);
  const state = {
    root: rootB64, role,
    local: { privateKey, privateJwk, publicKey: publicB64 },
    remote: null, sendChain: null, recvChain: null, sendN: 0, recvN: 0, skipped: new Map(),
  };
  await handshake(state, remoteB64);
  return state;
}

async function handshake(state, remoteB64) {
  const derived = await deriveRoot(state.root, state.local.privateKey, remoteB64, state.role);
  state.root = derived.root;
  state.remote = remoteB64;
  state.sendChain = derived.send;
  state.recvChain = derived.recv;
  state.sendN = 0;
  state.recvN = 0;
  state.skipped.clear();
  return state;
}

async function rotate(state) {
  state.local = await newPair();
  state.sendChain = null;
  state.sendN = 0;
  return state.local.publicKey;
}

async function chainStep(chainB64) {
  const chain = raw(chainB64);
  return {
    messageKey: await hkdf(chain, 'sozvon-dh-message-v1'),
    nextChain: b64(await hkdf(chain, 'sozvon-dh-chain-v1')),
  };
}

async function encryptWithKey(state, payload, aad) {
  if (!state.remote) throw new Error('dh handshake is not complete');
  if (!state.sendChain) {
    const derived = await deriveRoot(state.root, state.local.privateKey, state.remote, state.role);
    state.root = derived.root;
    state.sendChain = derived.send;
  }
  const { messageKey, nextChain } = await chainStep(state.sendChain);
  const n = state.sendN++;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(`${aad}|${n}`) },
    await aesKey(messageKey, 'encrypt'),
    enc.encode(JSON.stringify(payload))
  );
  state.sendChain = nextChain;
  return { envelope: { v: 3, dh: state.local.publicKey, n, iv: b64(iv), ct: b64(ct) }, messageKey: b64(messageKey) };
}

async function encrypt(state, payload, aad) {
  return (await encryptWithKey(state, payload, aad)).envelope;
}

async function deriveUntil(state, target) {
  const gap = target - state.recvN;
  if (!Number.isSafeInteger(gap) || gap < 0 || state.skipped.size + gap > MAX_SKIPPED_KEYS) {
    throw new Error('dh message gap is too large');
  }
  while (state.recvN < target) {
    const step = await chainStep(state.recvChain);
    state.skipped.set(state.recvN, b64(step.messageKey));
    state.recvChain = step.nextChain;
    state.recvN++;
  }
}

async function decryptWithKey(state, envelope, aad) {
  if (!state.remote) throw new Error('dh handshake is not complete');
  if (!envelope || envelope.v !== 3) throw new Error('unsupported dh version');
  const n = Number(envelope.n);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('invalid dh message number');
  const nextState = { ...state, local: { ...state.local }, skipped: new Map(state.skipped) };
  const initialRecvN = envelope.dh !== nextState.remote ? 0 : nextState.recvN;
  if (n >= initialRecvN && (nextState.skipped.size + n - initialRecvN > MAX_SKIPPED_KEYS)) {
    throw new Error('dh message gap is too large');
  }
  if (envelope.dh !== nextState.remote) {
    // Входящий DH-шаг: обновляем root и цепочку приёма.
    const inbound = await deriveRoot(nextState.root, nextState.local.privateKey, envelope.dh, nextState.role);
    nextState.root = inbound.root;
    nextState.remote = envelope.dh;
    nextState.recvChain = inbound.recv;
    nextState.recvN = 0;
    nextState.skipped.clear();
    // Свой DH-шаг для ответа: новую пару нельзя оставлять старой.
    nextState.local = await newPair();
    const outbound = await deriveRoot(nextState.root, nextState.local.privateKey, envelope.dh, nextState.role);
    nextState.root = outbound.root;
    nextState.sendChain = outbound.send;
    nextState.sendN = 0;
  }
  let messageKey;
  if (n < nextState.recvN) {
    messageKey = nextState.skipped.get(n);
    if (!messageKey) throw new Error('dh message key is not available');
    nextState.skipped.delete(n);
  } else {
    await deriveUntil(nextState, n);
    const step = await chainStep(nextState.recvChain);
    messageKey = b64(step.messageKey);
    nextState.recvChain = step.nextChain;
    nextState.recvN = n + 1;
  }
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv: raw(envelope.iv), additionalData: enc.encode(`${aad}|${n}`) },
    await aesKey(raw(messageKey), 'decrypt'),
    raw(envelope.ct)
  );
  const payload = JSON.parse(dec.decode(plain));
  Object.assign(state, nextState);
  return { payload, messageKey };
}

async function decrypt(state, envelope, aad) {
  return (await decryptWithKey(state, envelope, aad)).payload;
}

async function decryptWithMessageKey(envelope, aad, messageKeyB64) {
  if (!envelope || envelope.v !== 3 || !Number.isSafeInteger(envelope.n) || envelope.n < 0) throw new Error('invalid dh message envelope');
  const keyBytes = raw(messageKeyB64);
  if (keyBytes.length !== 32 || b64(keyBytes) !== messageKeyB64) throw new Error('invalid dh message key');
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv: raw(envelope.iv), additionalData: enc.encode(`${aad}|${envelope.n}`) },
    await aesKey(keyBytes, 'decrypt'), raw(envelope.ct)
  );
  return JSON.parse(dec.decode(plain));
}

function exportState(state) {
  return {
    root: state.root,
    role: state.role,
    localPrivateJwk: state.local.privateJwk,
    localPublic: state.local.publicKey,
    remote: state.remote,
    sendChain: state.sendChain,
    recvChain: state.recvChain,
    sendN: state.sendN,
    recvN: state.recvN,
    skipped: [...state.skipped.entries()],
  };
}

function decodeStateBase64(value, byteLength, field) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(`Некорректное состояние ratchet: ${field}`);
  }
  const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  if (bytes.length !== byteLength || btoa(String.fromCharCode(...bytes)) !== value) {
    throw new Error(`Некорректное состояние ratchet: ${field}`);
  }
  return bytes;
}

function validateState(saved) {
  if (!saved || typeof saved !== 'object' || !['a', 'b'].includes(saved.role)) {
    throw new Error('Некорректная роль ratchet');
  }
  if (!Number.isSafeInteger(saved.sendN) || saved.sendN < 0 || !Number.isSafeInteger(saved.recvN) || saved.recvN < 0) {
    throw new Error('Некорректные счётчики ratchet');
  }
  decodeStateBase64(saved.root, 32, 'root');
  const jwk = saved.localPrivateJwk;
  if (jwk?.kty !== 'EC' || jwk?.crv !== 'P-256' || typeof jwk.d !== 'string' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new Error('Некорректный закрытый ключ ratchet');
  }
  const decodeCoordinate = (value) => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('Некорректный закрытый ключ ratchet');
    const encoded = value.replace(/-/g, '+').replace(/_/g, '/') + '=';
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    if (bytes.length !== 32) throw new Error('Некорректный закрытый ключ ratchet');
    return bytes;
  };
  const x = decodeCoordinate(jwk.x);
  const y = decodeCoordinate(jwk.y);
  decodeCoordinate(jwk.d);
  const expectedPublic = new Uint8Array(65);
  expectedPublic[0] = 4;
  expectedPublic.set(x, 1);
  expectedPublic.set(y, 33);
  const localPublic = decodeStateBase64(saved.localPublic, 65, 'local public key');
  if (localPublic.some((byte, index) => byte !== expectedPublic[index])) {
    throw new Error('Открытый и закрытый ключи ratchet не совпадают');
  }
  if (saved.remote != null) decodeStateBase64(saved.remote, 65, 'remote public key');
  if (saved.sendChain != null) decodeStateBase64(saved.sendChain, 32, 'send chain');
  if (saved.recvChain != null) decodeStateBase64(saved.recvChain, 32, 'receive chain');
  if (saved.remote == null && (saved.sendChain != null || saved.recvChain != null || saved.sendN !== 0 || saved.recvN !== 0)) {
    throw new Error('Неполное состояние handshake ratchet');
  }
  if (saved.remote != null && saved.recvChain == null) throw new Error('Отсутствует receive chain ratchet');
  if (!Array.isArray(saved.skipped) || saved.skipped.length > MAX_SKIPPED_KEYS) {
    throw new Error('Слишком много пропущенных ключей ratchet');
  }
  const seen = new Set();
  for (const entry of saved.skipped) {
    if (!Array.isArray(entry) || entry.length !== 2 || !Number.isSafeInteger(entry[0]) || entry[0] < 0 || entry[0] >= saved.recvN || seen.has(entry[0])) {
      throw new Error('Некорректный список пропущенных ключей ratchet');
    }
    seen.add(entry[0]);
    decodeStateBase64(entry[1], 32, 'skipped message key');
  }
  return true;
}

async function importState(saved) {
  validateState(saved);
  const privateKey = await importPrivate(saved.localPrivateJwk);
  return {
    root: saved.root,
    role: saved.role,
    local: { privateKey, privateJwk: saved.localPrivateJwk, publicKey: saved.localPublic },
    remote: saved.remote,
    sendChain: saved.sendChain,
    recvChain: saved.recvChain,
    sendN: saved.sendN,
    recvN: saved.recvN,
    skipped: new Map(saved.skipped || []),
  };
}

const ratchet = {
  MAX_RATCHET_STATES, MAX_SKIPPED_KEYS, MAX_TOTAL_SKIPPED_KEYS,
  createState, createStaticState, handshake, rotate, encrypt, encryptWithKey, decrypt, decryptWithKey, decryptWithMessageKey, exportState, importState,
};

if (typeof module !== 'undefined') module.exports = ratchet;
else globalThis.SozvonRatchet = ratchet;
