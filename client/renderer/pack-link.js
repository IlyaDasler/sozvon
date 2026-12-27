'use strict';

// Parse just the pack name. The catalog constructs all network requests itself.
function packName(input, external = false) {
  if (typeof input !== 'string' || input.length > 256) return null;
  const text = input.trim();
  const deep = /^sozvon-stickers:\/\/addstickers\/?\?set=([a-z0-9_]{1,64})$/i.exec(text);
  if (deep || external) return deep?.[1] || null;
  return /^(?:(?:https:\/\/)?(?:tlgrm\.ru\/stickers\/|(?:t\.me|telegram\.me)\/(?:addstickers|addemoji)\/)|tg:\/\/(?:addstickers|addemoji)\?set=)?([a-z0-9_]{1,64})\/?$/i.exec(text)?.[1] || null;
}

if (typeof module !== 'undefined') module.exports = { packName };
