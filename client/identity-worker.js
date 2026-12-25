// Единственный владелец privateJwk. Main и renderer получают только результаты операций.
const parentPort = process.parentPort || require('node:worker_threads').parentPort;
const { webcrypto } = require('node:crypto');
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const dispatch = require('./renderer/identity-core');

async function handleMessage(event) {
  const message = event?.data || event;
  const { id } = message;
  try {
    const result = await dispatch(message);
    parentPort.postMessage({ id, ok: true, result });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
}

// Worker operations mutate shared vault and ratchet maps. Keep their completion
// order aligned with IPC request order, including recovery after a timed-out call.
let messageQueue = Promise.resolve();
parentPort.on('message', (event) => {
  messageQueue = messageQueue.then(() => handleMessage(event)).catch(() => {});
});
