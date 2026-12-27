// The server sequences opaque exchanges. Only this profile's identity vault can
// unwrap the history key. Neither channel messages nor provider calls use it.
window.SovonHistory = function (scope, current, changed) {
  const path = '/sovon/history', context = identityContext();
  const outbox = scope + ':pending:';
  const uid = context.userId;
  const items = new Map();
  let first = 0, last = 0, generation = 0, sealed = '', key = '', queue = Promise.resolve();
  function guard() {
    if (!current() || !e2eeReady() || !state.me?.publicKey || state.me.publicKey !== e2ee.identity?.publicKey) {
      throw new Error('Для истории нужен ключ аккаунта.');
    }
  }
  function serial(work) {
    const next = queue.then(() => { guard(); return work(); });
    queue = next.catch(() => {});
    return next;
  }
  const aad = (id) => ({conv:'sovon:' + uid + ':' + id, epoch:generation, from:uid});
  function publish() {
    guard();
    changed([...items.values()].sort((a,b) => a.seq - b.seq), first > 1, generation);
  }
  async function load(before = 0) {
    let page;
    do {
      guard();
      const requestedLast = last;
      page = await Api.get(path + (before ? '?before=' + before : last ? '?after=' + last : ''));
      guard();
      if (page.generation !== generation) {
        if (generation && page.generation < generation) throw new Error('Stale page');
        first = last = 0;
        items.clear();
        key = sealed = '';
        generation = page.generation;
        publish();
        if (before || requestedLast) return load();
      }
      if (page.sealed && page.sealed !== sealed) {
        if (last) throw new Error('History envelope changed');
        const unlocked = await openEnvelope(context, page.sealed);
        guard();
        key = unlocked;
        sealed = page.sealed;
      }
      const decoded = await Promise.all(page.entries.map(async entry => {
        const lines = await E2EE.decryptMessage(key, entry, aad(entry.id));
        if (!Array.isArray(lines) || !lines.length || !lines.every(l => typeof l?.text === 'string')) throw new Error('Invalid exchange');
        return {id:entry.id,seq:entry.seq,lines};
      }));
      guard();
      for (const entry of decoded) {
        items.set(entry.id,entry);
        first = Math.min(first || entry.seq,entry.seq);
        last = Math.max(last,entry.seq);
      }
      if (decoded.length) publish();
      if (!decoded.length && !before && last < page.last) throw new Error('Incomplete history');
    } while (!before && last < page.last);
  }
  // Store the exchange before attempting delivery. A lost HTTP response can
  // be retried with the same id even if the client has already restarted.
  async function flush() {
    for (const name of Object.keys(localStorage).filter(k=>k.startsWith(outbox)).sort()) {
      guard();
      const pending = await store.getSecret(name, null);
      guard();
      if (!pending) continue;
      if (pending.generation > generation) throw new Error('Stale generation');
      if (pending.generation < generation) { localStorage.removeItem(name); continue; }
      const {id, lines} = pending;
      let seq;
      for (let attempt = 0; attempt < 2; attempt++) {
        const secret = key || E2EE.newConvKey();
        const envelope = sealed || await E2EE.seal(secret, state.me.publicKey);
        const {iv,ct} = await E2EE.encryptMessage(secret, lines, aad(id));
        guard();
        try {
          ({seq} = await Api.post(path,{generation,sealed:envelope,entry:{id,iv,ct}}));
          guard();
          if (!sealed) { sealed = envelope; key = secret; }
          break;
        } catch (error) {
          if (error.status !== 409 || attempt) throw error;
          await load();
          if (generation !== pending.generation) break;
        }
      }
      await load();
      guard();
      if (generation === pending.generation && !items.has(id)) {
        // A previous attempt may already be on an older page. Confirm the
        // persisted copy independently before retiring its local source.
        guard();
        const page = await Api.get(path+'?before='+(seq+1));
        const entry = page.entries.find(e=>e.id===id);
        if (!entry || page.generation!==generation) throw new Error('Unconfirmed history');
        await E2EE.decryptMessage(key,entry,aad(id));
      }
      guard();
      localStorage.removeItem(name);
    }
  }
  const randomID = () => crypto.randomUUID().replaceAll('-','');
  async function stage(lines,id=randomID()) {
    guard();
    await store.setSecret(outbox + Date.now() + ':' + id,{generation,id,lines});
    guard();
  }
  async function sync() {
    await load();
    const legacy = await store.getSecret(scope,null);
    guard();
    if (legacy?.length && generation === 1) {
      // The old release kept up to 80 lines. Keep their order, and use the
      // same random id on retries, even when the previous POST timed out.
      const marker = scope + ':import';
      let id = localStorage.getItem(marker);
      if (!id) { id = randomID(); localStorage.setItem(marker,id); }
      const queued = new Set(Object.keys(localStorage).filter(k=>k.startsWith(outbox)).map(k=>k.split(':').pop()));
      for (let i=0; i<legacy.length; i+=2) {
        const part = id + i.toString(16).padStart(4,'0');
        if (!items.has(part) && !queued.has(part)) await stage(legacy.slice(i,i+2),part);
      }
      await flush();
      guard();
      localStorage.removeItem(scope);
      localStorage.removeItem(marker);
    }
    if (legacy && generation > 1) localStorage.removeItem(scope);
    await flush();
    publish();
  }
  return {
    sync: () => serial(sync),
    earlier: () => serial(() => first > 1 && load(first)),
    append: (lines, expected) => serial(async () => {
      if (expected !== generation) throw new Error('History cleared');
      await stage(lines);
      try { await flush(); }
      catch (error) { error.queued = true; throw error; }
      if (generation !== expected) throw new Error('History cleared');
    }),
    clear: (expected,seq) => serial(async () => {
      if (generation!==expected || last!==seq || !last) throw new Error('History changed');
      await Api.del(path,{generation,last});
      guard();
      await load();
    })
  };
};
