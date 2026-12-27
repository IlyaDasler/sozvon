// URL policy for sender-controlled preview metadata. Decrypted attachment blob
// URLs are created by the app and intentionally use a separate code path.
(() => {
  function unsafeIPv4(host) {
    const parts = host.split('.');
    if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
    const octets = parts.map(Number);
    if (octets.some((part) => part > 255)) return false;
    const [a, b, c] = octets;
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) ||
      (a === 203 && b === 0 && c === 113);
  }

  function ipv6Bytes(host) {
    const value = host.slice(1, -1).toLowerCase();
    const halves = value.split('::');
    if (halves.length > 2) return null;
    const parseSide = (side) => {
      if (!side) return [];
      const groups = side.split(':');
      const result = [];
      for (let i = 0; i < groups.length; i += 1) {
        const group = groups[i];
        if (group.includes('.')) {
          if (i !== groups.length - 1) return null;
          const parts = group.split('.');
          if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null;
          const octets = parts.map(Number);
          result.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
        } else {
          if (!/^[\da-f]{1,4}$/.test(group)) return null;
          result.push(parseInt(group, 16));
        }
      }
      return result;
    };
    const left = parseSide(halves[0]);
    const right = parseSide(halves[1] || '');
    if (!left || !right) return null;
    const zeros = 8 - left.length - right.length;
    if ((halves.length === 1 && zeros !== 0) || (halves.length === 2 && zeros < 1)) return null;
    return [...left, ...Array(zeros).fill(0), ...right].flatMap((group) => [group >> 8, group & 255]);
  }

  function hasIPv6Prefix(bytes, prefix, bits) {
    const target = ipv6Bytes(`[${prefix}]`);
    if (!target) return false;
    const fullBytes = Math.floor(bits / 8);
    for (let i = 0; i < fullBytes; i += 1) if (bytes[i] !== target[i]) return false;
    const rest = bits % 8;
    return rest === 0 || (bytes[fullBytes] >> (8 - rest)) === (target[fullBytes] >> (8 - rest));
  }

  function unsafeHost(hostname) {
    const host = hostname.toLowerCase().replace(/\.$/, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host === 'local' || host.endsWith('.local') ||
        host === 'internal' || host.endsWith('.internal') || host === 'lan' || host.endsWith('.lan') ||
        host === 'home.arpa' || host.endsWith('.home.arpa')) return true;
    if (host.startsWith('[')) {
      const bytes = ipv6Bytes(host);
      if (!bytes) return true;
      return [
    ['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
    ['100:0:0:1::', 64], ['2001::', 32], ['2001:2::', 48], ['2001:10::', 28], ['2001:20::', 28],
    ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['5f00::', 16],
        ['fec0::', 10], ['fe80::', 10], ['fc00::', 7], ['ff00::', 8],
      ].some(([prefix, bits]) => hasIPv6Prefix(bytes, prefix, bits));
    }
    return unsafeIPv4(host);
  }

  function safeHttpUrl(value) {
    if (typeof value !== 'string' || !value || /[\u0000-\u0020\u007f]/.test(value)) return null;
    try {
      const url = new URL(value);
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password || unsafeHost(url.hostname)) return null;
      return url.href;
    } catch {
      return null;
    }
  }

  function normalizeLinkPreview(preview) {
    if (!preview || typeof preview !== 'object' || Array.isArray(preview)) return null;
    const url = safeHttpUrl(preview.url);
    if (!url) return null;
    return { ...preview, url, image: safeHttpUrl(preview.image), video: safeHttpUrl(preview.video) };
  }

  function previewMediaUrl(value, kind) {
    const target = safeHttpUrl(value);
    if (!target || !['image', 'video'].includes(kind)) return null;
    const internal = new URL('sozvon-preview://media/');
    internal.searchParams.set('url', target);
    internal.searchParams.set('kind', kind);
    return internal.href;
  }

  window.sozvonUrlPolicy = Object.freeze({ safeHttpUrl, normalizeLinkPreview, previewMediaUrl });
})();
