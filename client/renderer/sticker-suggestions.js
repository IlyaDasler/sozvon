'use strict';

// Suggestions belong to one draft. Never send text to a search service.
window.stickerSuggestions = (() => {
  const panel = el('div', { id:'sticker-suggestions', className:'hidden', role:'group', ariaLabel:'Подсказки к сообщению' });
  document.body.append(panel);
  const packs = window.stickerPacks;
  const sending = new WeakMap();
  const revisions = new WeakMap();
  let view = null;
  let library = null;

  // A custom smiley stays a draft until submit. Only its text fallback goes into draft storage.
  const custom = new Map();
  const saved = new Map();
  const editors = new WeakMap();
  function clearFace(area) {
    const face = custom.get(area);
    if (!face) return;
    URL.revokeObjectURL(face.url);
    custom.delete(area);
    area.style.removeProperty('--draft-face');
    area.classList.remove('has-draft-face');
    area.removeAttribute('aria-description');
  }
  function reset(area) {
    if (view?.target.area === area) close();
    const face = custom.get(area);
    if (face && face.current() && area.value === face.text) {
      // Retain the selected blob only, never a full pack per inactive chat.
      saved.set(face.key,face);
    }
    clearFace(area);
  }
  function restore(area,key) {
    const face = saved.get(key);
    saved.delete(key);
    if (!face?.current() || face.text !== area.value) return;
    applyFace(area,face);
  }
  function applyFace(area,face) {
    face.url = URL.createObjectURL(face.pack.items[0]);
    custom.set(area,face);
    area.style.setProperty('--draft-face','url("'+face.url+'")');
    area.classList.add('has-draft-face');
    area.setAttribute('aria-description','Смайлик из набора «'+face.pack.name+'»');
  }
  function pick(target,key,pack,i) {
    const {area} = target;
    if (key !== target.draftKey || !key || area.disabled || editors.get(target)?.()) return;
    if (area.value.trim() && !stickerKeys.lookup(area.value) && !custom.has(area)) {
      toast('Сначала отправьте или уберите текст сообщения');
      return;
    }
    close(target);
    clearFace(area);
    const label = stickerKeys.tags(pack.labels?.[i]);
    const text = label ? label.split(' ')[0] : ':' + pack.name + ':';
    const selected = {id:pack.id,type:pack.type,name:pack.name,items:[pack.items[i]]};
    applyFace(area,{key,pack:selected,text,query:stickerKeys.byEmoji(label),current:currentIdentitySession()});
    area.value = text;
    area.focus();
    area.setSelectionRange(text.length,text.length);
    area.dispatchEvent(new Event('input'));
  }

  function channelEmoji(hub,text) {
    const token = /^:([\p{L}\d_]+):$/u.exec(text.trim());
    return token && hub?.emojis?.find(e => e.name === token[1]);
  }

  function snapshot(target,editing,hub) {
    return {target,editing,hub,key:target.draftKey,text:target.area.value,revision:revisions.get(target),
      current:currentIdentitySession(),owner:JSON.stringify(identityContext()),index:-1,urls:[]};
  }

  function close(target) {
    if (!view || target && target !== view.target) return;
    clearTimeout(view.timer);
    clearTimeout(view.fallback);
    view.target.area.removeAttribute('aria-activedescendant');
    for (const url of view.urls) URL.revokeObjectURL(url);
    view = null;
    panel.classList.add('hidden');
    panel.replaceChildren();
  }

  function valid(v) {
    const { target, key, text } = v;
    return view === v && v.current() && target.draftKey === key && !target.area.disabled &&
      target.area.value === text && target.area.checkVisibility({visibilityProperty:true}) && !v.editing();
  }

  function position() {
    if (!view) return;
    const { area } = view.target;
    const rect = area.getBoundingClientRect();
    const bar = area.closest('.composer-bar, .thread-form')?.getBoundingClientRect() || rect;
    if (!valid(view) || bar.top < 92) return close();
    panel.style.maxWidth = Math.min(innerWidth - 20, Math.max(230, bar.width), 520) + 'px';
    panel.style.maxHeight = Math.min(274, bar.top - 20) + 'px';
    panel.style.bottom = Math.round(innerHeight - bar.top + 8) + 'px';
    panel.style.left = Math.max(10, Math.min(rect.left - 10, innerWidth - panel.offsetWidth - 10)) + 'px';
  }

  function button(label, content, action) {
    const b = el('button', { type:'button', title:label, ariaLabel:label, tabIndex:-1,
      id:'suggestion-' + panel.querySelectorAll('button').length, onclick:action }, content);
    return b;
  }

  function reveal(v) {
    if (!valid(v)) return;
    panel.classList.remove('hidden');
    position();
  }

  function emojiRow(v, choices) {
    const row = el('div',{className:'suggest-emoji'});
    panel.append(row);
    for (const emoji of choices) row.append(button(emoji, emoji, () => {
      if (!valid(v)) return close();
      close();
      v.target.area.select();
      insertEmoji(v.target, emoji);
    }));
    for (const face of v.hub?.emojis || []) {
      const name = face.name.replaceAll('_',' ').toLowerCase();
      const query = stickerKeys.lookup(name);
      if (name !== v.text.trim().toLowerCase() && !query?.keys.some(key => v.keys.includes(key))) continue;
      const image = el('img',{src:Api.base+face.url,alt:face.name});
      row.append(button(':'+face.name+':',image,() => {
        if (!valid(v)) return close();
        close();
        v.target.area.select();
        insertHubEmoji(v.target,face.name);
      }));
    }
    reveal(v);
  }

  async function send(v, pack, index) {
    const { target, key, text } = v;
    if (sending.has(target)) return;
    sending.set(target,v);
    close(target);
    try {
      if (!await packs.send(target, key, pack, index)) return;
      if (!v.current() || revisions.get(target) !== v.revision) return;
      if (target.draftKey !== key) {
        const draft = target.drafts?.get(key);
        if (draft?.text === text) draft.text = '';
        if (draftSession?.texts[key] === text) setDraftText(key,'');
        saved.delete(key);
      } else if (target.area.value === text && !v.editing()) {
        target.area.value = '';
        target.area.dispatchEvent(new Event('input'));
      }
    } catch (error) {
      if (v.current()) toast(error.message);
    } finally { sending.delete(target); }
  }

  async function matches(v, keys, includeFaces) {
    const allowed = type => type === 'sticker' || includeFaces && type === 'emoji';
    let list;
    if (v.hub) {
      // Read only matching packs, never the entire image library for every keystroke.
      list = [];
      for (const meta of v.hub.packs || []) {
        if (!valid(v)) return [];
        if (!allowed(meta.kind) || !meta.labels?.some((_,i) => stickerKeys.match(meta.labels, keys, i))) continue;
        try { list.push(await hubMedia.load(v.hub, meta)); } catch { /* Removed or offline. */ }
      }
    } else {
      if (!library || library.owner !== v.owner || !library.current()) {
        library = {owner:v.owner, current:v.current, packs:packs.list(v.owner)};
      }
      list = await library.packs;
    }
    const stats = packs.usage(v.owner);
    const results = [];
    for (const pack of list) {
      if (!allowed(pack.type) || !pack.labels) continue;
      const ids = packs.idsFor(pack);
      pack.items.forEach((blob,i) => {
        if (!stickerKeys.match(pack.labels, keys, i)) return;
        const {star = 0, count = 0, last = 0} = stats[ids[i]] || {};
        results.push({pack,i,blob,star,count,last});
      });
    }
    return results.sort((a,b) => b.star-a.star || b.count-a.count || b.last-a.last);
  }

  function pictureButton(v, {pack,i,blob}) {
    const src = URL.createObjectURL(blob);
    v.urls.push(src);
    const img = el('img',{src, alt:'', loading:'lazy', draggable:false});
    const label = pack.name + ' · ' + pack.labels[i];
    const tile = button(label,img,() => {
      if (!valid(v)) return close();
      if (pack.type === 'emoji') pick(v.target,v.key,pack,i);
      else send(v,pack,i);
    });
    tile.dataset.pack = pack.id;
    tile.dataset.kind = pack.type;
    return tile;
  }

  async function images(v, query) {
    function showChoices() {
      clearTimeout(v.fallback);
      if (query.choices.length && !panel.childElementCount) emojiRow(v,query.choices);
    }
    try {
      const results = await matches(v,query.keys,!!query.choices.length);
      if (!valid(v)) return;
      showChoices();
      const row = panel.querySelector('.suggest-emoji');
      const stickers = results.filter(r => r.pack.type === 'sticker');
      if (row) {
        const faces = results.filter(r => r.pack.type === 'emoji');
        let offset = 0;
        function moreFaces() {
          for (const face of faces.slice(offset,offset+16)) row.append(pictureButton(v,face));
          offset += 16;
        }
        moreFaces();
        row.onwheel = e => {
          if (e.deltaY && row.scrollWidth > row.clientWidth) {
            e.preventDefault();
            row.scrollLeft += e.deltaY;
          }
        };
        row.onscroll = () => {
          if (valid(v) && offset < faces.length && row.scrollWidth - row.scrollLeft - row.clientWidth < 90) moreFaces();
        };
      }
      if (!stickers.length && !row) return close();
      if (stickers.length) {
        const grid = el('div', {className:'suggest-grid'});
        grid.style.setProperty('--cols', Math.min(7,stickers.length));
        panel.append(grid);
        let offset = 0;
        const more = () => {
          for (const sticker of stickers.slice(offset,offset+42)) grid.append(pictureButton(v,sticker));
          offset += 42;
        };
        more();
        grid.onscroll = () => {
          if (valid(v) && offset < stickers.length && grid.scrollHeight - grid.scrollTop - grid.clientHeight < 120) more();
        };
      }
      reveal(v);
    } catch {
      if (valid(v)) {
        library = null;
        showChoices();
        if (!panel.childElementCount) close();
      }
    }
  }

  function bind(target, editing) {
    const area = target.area;
    editors.set(target,editing);
    const refresh = e => {
      const face = custom.get(area);
      if (face && (face.key !== target.draftKey || !face.current() || area.value !== face.text || editing() || e.isTrusted)) clearFace(area);
      revisions.set(target, (revisions.get(target) || 0) + 1);
      close(target);
      if (e.isComposing || !state.me || !target.draftKey || area.disabled || editing() ||
          document.activeElement !== area || area.selectionStart !== area.value.length) return;
      close();
      let hub;
      try { hub = hubMedia.forKey(target.draftKey); } catch { return; }
      const local = channelEmoji(hub,area.value);
      let query;
      if (custom.has(area)) query = face.query;
      else if (local) {
        const alias = stickerKeys.lookup(local.name.replaceAll('_',' '));
        if (alias) query = {choices:[],keys:alias.keys};
      } else {
        query = stickerKeys.lookup(area.value);
        if (!query && hub?.emojis?.some(e => e.name.toLowerCase() === area.value.trim().toLowerCase().replaceAll(' ','_'))) {
          query = {choices:[],keys:[],named:true};
        }
      }
      if (!query) return;
      const v = view = snapshot(target,editing,hub);
      v.keys = query.keys;
      window.mediaPicker.close();
      if (query.named) return emojiRow(v,[]);
      v.timer = setTimeout(() => {
        if (!valid(v)) return;
        // Render both rows in one pass on cache hits. Slow channel downloads must not delay text choices.
        if (query.choices.length) v.fallback = setTimeout(() => {
          if (valid(v)) emojiRow(v,query.choices);
        }, 140);
        images(v,query);
      }, 70);
    };
    area.addEventListener('compositionstart',() => close(target));
    area.addEventListener('input',refresh);
    area.addEventListener('compositionend',refresh);
    area.addEventListener('blur',() => close(target));
    area.form.addEventListener('submit', e => {
      close(target);
      const face = custom.get(area);
      if (face && face.current() && target.draftKey === face.key && area.value === face.text && !editing()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!area.disabled) send(snapshot(target,editing),face.pack,0);
        return;
      }
      const pending = sending.get(target);
      if (pending && pending.key === target.draftKey && pending.revision === revisions.get(target)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },true);
    area.addEventListener('keydown', e => {
      if (view?.target !== target || e.isComposing || panel.classList.contains('hidden')) return;
      const buttons = [...panel.querySelectorAll('button')];
      const index = view.index;
      if (e.key === 'Escape') close();
      else if (e.key === 'Enter' && index >= 0 && !e.shiftKey) buttons[index].click();
      else if (['ArrowUp','ArrowDown'].includes(e.key) || index >= 0 && ['ArrowLeft','ArrowRight'].includes(e.key)) {
        const step = ['ArrowUp','ArrowLeft'].includes(e.key) ? -1 : 1;
        buttons[index]?.classList.remove('selected');
        view.index = index < 0 ? 0 : (index + step + buttons.length) % buttons.length;
        const b = buttons[view.index];
        b.classList.add('selected');
        b.scrollIntoView({block:'nearest'});
        area.setAttribute('aria-activedescendant',b.id);
      } else {
        if (['Enter','Tab','ArrowLeft','ArrowRight','Home','End'].includes(e.key)) close();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }
  panel.onmousedown = e => e.preventDefault();
  panel.onclick = e => e.stopPropagation();
  document.addEventListener('pointerdown', e => {
    if (!panel.contains(e.target)) close();
  }, true);
  document.addEventListener('popupchange',() => close());
  window.addEventListener('resize',position);
  for (const target of [dmComposer,roomComposer]) bind(target, () => editDraft && composerOf(editDraft.chat) === target);
  return { bind, close, reset, restore, pick, invalidate() { library = null; close(); },
    logout() {
      library = null;
      close();
      saved.clear();
      for (const area of custom.keys()) clearFace(area);
    },
    refreshHub(id) { if (view?.hub?.id === id) close(); } };
})();
