'use strict';
const fs = require('node:fs');
const path = require('node:path');
const links = require('./renderer/music-links');
const { atomicReplaceFile } = require('./atomic-file');

// Private VK suffixes must never go to localStorage, chat history or the room.
function validate(lists) {
  function label(value, optional = false) {
    return typeof value === 'string' && value.length <= 100 && (optional || value.trim()) &&
      !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(value);
  }
  if (!Array.isArray(lists)) throw Error('Invalid library');
  const ids = new Set();
  return lists.map(list => {
    if (typeof list?.id !== 'string' || !/^[a-f0-9-]{36}$/.test(list.id) || ids.has(list.id) ||
        !label(list.name) || !Array.isArray(list.entries)) throw Error('Invalid playlist');
    ids.add(list.id);
    const entries = list.entries.map(entry => {
      const item = links.parse(entry?.url);
      if (!item?.service || item.url !== entry.url || !label(entry.label, true)) throw Error('Invalid entry');
      return {url: item.url, label: entry.label};
    });
    return {id: list.id, name: list.name.trim(), entries};
  });
}

function createLibrary(profile, dir, storage) {
  let writing = false;
  return async function library(change) {
    const owner = profile();
    if (!owner || !/^[a-f0-9]{64}$/.test(owner)) throw Error('Sign in first');
    if (writing) throw Error('Write in progress');
    const file = path.join(dir(), 'music-lists-' + owner + '.bin');
    if (change) writing = true;
    try {
      let revision = 0, lists = [];
      let bytes;
      try { bytes = fs.readFileSync(file); }
      catch (err) { if (err.code !== 'ENOENT') throw err; }
      if (bytes) {
        const saved = JSON.parse((await storage.decryptString(bytes)).result);
        if (saved.owner !== owner || !Number.isSafeInteger(saved.revision)) throw Error('Incorrect profile');
        lists = validate(saved.lists);
        revision = saved.revision;
      }
      if (change) {
        if (change.revision !== revision || owner !== profile()) throw Error('Library changed');
        lists = validate(change.lists);
        revision++;
        const json = JSON.stringify({owner, revision, lists});
        if (Buffer.byteLength(json) > 8 * 1024 * 1024) throw Error('Library too large');
        if (!await storage.isSecureEncryptionAvailable()) throw Error('Secure storage unavailable');
        const encrypted = await storage.encryptString(json);
        if (profile() !== owner) throw Error('Profile changed');
        atomicReplaceFile(file, encrypted);
      }
      if (profile() !== owner) throw Error('Profile changed');
      return {revision, lists};
    } finally {
      if (change) writing = false;
    }
  };
}
module.exports = { createLibrary };
