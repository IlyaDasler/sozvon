'use strict';

window.stickerPacks = (() => {
  const modal = $('sticker-packs');
  const card = modal.firstElementChild;
  const urls = [];
  const MB = 1024 * 1024;
  const extensions = { 'image/png':'png', 'image/webp':'webp', 'image/gif':'gif' };
  let view = null;

  // Bundled images are shared. Usage and favourites still belong to the signed-in profile.
  // Use the mascot's iris layer in the built-in pack. Positions in the
  // 362px sticker viewBox. Preserve closed lids, glasses and symbolic eyes.
  const eyes={
    1:[[155,156,30],[242,177,28]],
    3:[[137,162,30],[231,165,29,'M199 128H264V202Q230 176 199 192Z']],
    4:[[140,158,29],[236,176,29]],
    7:[[127,158,31]],
    11:[[127,159,28],[220,150,26]],
    14:[[142,184,30,'M106 159Q135 182 175 191V222H106Z'],[231,184,30,'M199 191Q230 182 266 158V222H199Z']],
    15:[[153,168,12],[215,166,12]],
    16:[[128,147,28,'M99 130Q133 125 165 147V184H99Z'],[207,165,25,'M180 151Q207 151 242 166V194H180Z']],
    19:[[141,136,33,'M106 122Q141 115 175 90V155Q143 182 120 161L106 150Z'],[226,146,33,'M191 98Q221 128 264 139V164Q230 192 191 166Z']],
    23:[[145,145,26,'M117 149L173 144V175H117Z'],[226,145,26,'M198 144L255 149V176H198Z']],
    24:[[147,140,27,'M118 114Q149 119 177 136V172H118Z'],[230,143,27,'M201 137Q228 124 259 117V176H201Z']],
  };
  async function renderSticker(n,original) {
    if (!eyes[n]) return original;
    const source=await createImageBitmap(original);
    try {
      const defs=document.querySelector('.sovon-defs defs').outerHTML;
      const iris=document.querySelector('.sovon-iris').outerHTML;
      const layers=eyes[n].map(([x,y,r,d],index)=>{
        const id='lid-'+index;
        const clip=d?'<clipPath id="'+id+'"><path d="'+d+'"/></clipPath>':'';
        return clip+'<g'+(d?' clip-path="url(#'+id+')"':'')+'><g transform="translate('+x+' '+y+') scale('+r/115+')">'+iris+'</g></g>';
      });
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="362" height="362">'+defs+layers.join('')+'</svg>';
      const layer=new Image();
      layer.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
      await layer.decode();
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=362;
      const ctx=canvas.getContext('2d');
      ctx.drawImage(source,0,0);
      ctx.drawImage(layer,0,0);
      return await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',.97)) || original;
    } finally {source.close();}
  }
  let owlImages;
  async function sovon(owner) {
    if (!owlImages) {
      owlImages = Promise.all(stickerKeys.primary.map(async (_, i) => {
        const src = 'studio/sovon/' + (i + 1) + '.webp';
        const response = await fetch(src);
        if (!response.ok) throw Error('Не удалось загрузить стикеры Совона');
        return renderSticker(i+1,new Blob([await response.arrayBuffer()], {type:'image/webp'}));
      })).catch(err => { owlImages = null; throw err; });
    }
    return { id:'sovon', name:'Совон', type:'sticker', owner, builtin:true,
      items:await owlImages, labels:stickerKeys.primary };
  }

  async function list(owner, type) {
    const packs = await storage(owner, 'list');
    if (!type || type === 'sticker') packs.push(await sovon(owner));
    return packs;
  }

  async function storage(owner, action, pack) {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('sozvon-packs', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('packs', { keyPath:['owner','id'] }).createIndex('owner', 'owner');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('packs', action === 'list' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('packs');
        const request = action === 'list' ? store.index('owner').getAll(owner)
          : action === 'save' ? store.put({ ...pack, owner }) : store.delete([owner, pack.id]);
        tx.oncomplete = () => {
          if (action !== 'list') window.stickerSuggestions?.invalidate();
          resolve(request.result);
        };
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }

  // Old packs have only an array of blobs. Keep their original identities across edits.
  const idsFor = pack => pack.itemIds ?? pack.items.map((_, i) => pack.id + ':' + i);
  const preferenceKey = owner => 'sticker-usage:' + owner;
  function usage(owner) {
    return store.get(preferenceKey(owner), {});
  }
  function favorite(owner, id) {
    const stats = usage(owner);
    const item = stats[id] ?? {};
    if (item.star) delete item.star;
    else item.star = Date.now();
    if (item.star || item.count) stats[id] = item;
    else delete stats[id];
    store.set(preferenceKey(owner), stats);
    return Boolean(item.star);
  }
  function forget(owner, ids) {
    const stats = usage(owner);
    for (const id of ids) delete stats[id];
    store.set(preferenceKey(owner), stats);
  }
  async function send(target, key, pack, i) {
    const current = currentIdentitySession();
    if (!key || key !== target.draftKey || target.area.disabled) throw Error('Откройте нужный чат заново.');
    const hub = hubMedia.forKey(key);
    if (hub && !hub.packs?.some(p => pack.id === 'channel-' + hub.id + '-' + p.id && pack.type === p.kind)) throw Error('Выберите набор канала');
    const blob = pack.items[i];
    const file = new File([blob], 'sozvon-' + pack.type + '-' + crypto.randomUUID() + '.' + extensions[blob.type], { type:blob.type });
    const sent = await target.sendFileNow(file);
    if (!current() || !sent) return false;
    if (pack.type === 'sticker') {
      const stats = usage(pack.owner);
      const id = idsFor(pack)[i];
      const entry = stats[id] ??= {};
      entry.count = (entry.count || 0) + 1;
      entry.last = Date.now();
      store.set(preferenceKey(pack.owner), stats);
      store.set('last-sticker-pack:' + pack.owner, pack.id);
    }
    return true;
  }
  function clear() {
    card.replaceChildren();
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  }
  function close() {
    if (!view) return;
    const { target, opener } = view;
    view = null;
    clear();
    modal.classList.add('hidden');
    if (opener?.isConnected) opener.focus({preventScroll:true});
    else target?.area?.focus();
  }
  function picture(blob) {
    const src = URL.createObjectURL(blob);
    urls.push(src);
    return el('img', { src, alt:'', loading:'lazy' });
  }
  const row = (...children) => el('div', { className:'pack-actions' }, ...children);
  const hint = text => el('div', { className:'muted pack-hint', textContent:text });

  async function prepare(file, type, single) {
    const side = type === 'emoji' ? 128 : 512;
    const title = type === 'emoji' ? 'Создать смайлик' : 'Создать стикер';
    if (file.size > 2 * MB || ![...Object.keys(extensions), 'image/jpeg'].includes(file.type)) {
      throw Error('Выберите PNG, JPG, WebP или GIF до 2 МБ.');
    }
    const bitmap = await createImageBitmap(file).catch(() => { throw Error('Не удалось открыть картинку.'); });
    const { width, height } = bitmap;
    bitmap.close();
    if (Math.max(width,height) > 4096) throw Error('Сторона должна быть не больше 4096 пикселей.');
    const animatedWebP = file.type === 'image/webp' && await file.slice(12,16).text() === 'VP8X' &&
      (new Uint8Array(await file.slice(20,21).arrayBuffer())[0] & 2);
    if (file.type === 'image/gif' || animatedWebP) {
      if (Math.max(width,height) > side) throw Error('Для анимации максимум ' + side + ' × ' + side + ' пикселей.');
      return file;
    }
    if (single) return makeAvatarBlob(file, { title, round:false, width:side, limit:MB });
    const scale = Math.min(1, side / Math.max(width,height));
    const canvas = el('canvas', { width:Math.max(1,Math.round(width*scale)), height:Math.max(1,Math.round(height*scale)) });
    const source = await createImageBitmap(file);
    try { canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height); }
    finally { source.close(); }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.94));
    if (!blob) throw Error('Не удалось обработать картинку.');
    return blob;
  }

  function open(type, target = null, slug = '', editor = null) {
    if (!state.me || view?.busy || cropOpen()) return;
    const v = view = { packs:[], type, target, key:target?.draftKey, owner:JSON.stringify(identityContext()), current:currentIdentitySession() };
    v.opener = editor?.opener;
    const active = () => view === v && v.current();
    function page(title) {
      clear();
      const heading = el('h3', { id:'packs-title', textContent:title });
      const exit = smallButton('Закрыть','secondary',close);
      card.append(row(heading, exit));
      v.status = hint('');
      v.status.setAttribute('role','status');
      card.append(v.status);
    }
    async function run(task, notice = '') {
      if (v.busy || !active()) return;
      v.busy = true;
      const status = v.status;
      status.textContent = notice;
      try { await task(); }
      catch (err) {
        if (active()) v.status.textContent = err instanceof DOMException ? 'Не удалось сохранить набор. Проверьте свободное место.' : err.message;
      } finally { if (status.textContent === notice) status.textContent = ''; v.busy = false; }
    }

    function createPack() {
      if (!v.busy) display({ id:crypto.randomUUID(), name:'', items:[], type:v.type }, 'edit');
    }

    function library() {
      page(v.type === 'sticker' ? 'Стикеры' : 'Мои смайлики');
      const create = smallButton('Создать набор','primary',createPack);
      card.append(row(create));
      if (window.desktop?.importStickers) {
        const input = el('input', { id:'pack-url', type:'text', maxLength:256, placeholder:'Ссылка на набор или его имя', value:slug });
        const preview = smallButton('Показать набор','secondary', () => run(async () => {
          const key = packName(input.value);
          if (!key) throw Error('Вставьте ссылку tlgrm.ru/stickers/…, t.me/addstickers/… или tg://addstickers?set=…');
          const id = v.type + '-' + key.toLowerCase();
          const saved = v.packs.find(pack => pack.id === id);
          if (saved) return display(saved);
          const data = await window.desktop.importStickers(key);
          if (!active()) return;
          if (data.error) throw Error(data.error);
          const items = [];
          for (const bytes of data.items) {
            const blob = new Blob([bytes], { type:'image/webp' });
            const bitmap = await createImageBitmap(blob).catch(() => { throw Error('Повреждённый стикер. Набор не сохранён.'); });
            const side = Math.max(bitmap.width, bitmap.height);
            bitmap.close();
            if (!active()) return;
            if (side > 512) throw Error('Слишком большое изображение. Набор не сохранён.');
            items.push(blob);
          }
          display({ id, name:data.name, type:v.type, items }, 'install');
        },'Загружаем предпросмотр…'));
        input.onkeydown = e => { if (e.key === 'Enter') preview.click(); };
        card.append(row(input,preview), hint('Поиск по имени в открытом каталоге tlgrm.ru · Статические наборы WebP до 120 шт.'));
      }
      card.append(hint('Наборы хранятся на этом устройстве. Добавляйте только те изображения, которыми можете пользоваться.'));
      const shelf = el('div', { className:'pack-list' });
      card.append(shelf);
      run(async () => {
        v.packs = await list(v.owner,v.type);
        if (!active()) return;
        for (const pack of v.packs.filter(p => p.type === v.type)) {
          const button = smallButton('', 'secondary', () => display(pack));
          button.append(picture(pack.items[0]), el('span', { textContent:pack.name }), hint(pack.items.length));
          shelf.append(button);
        }
        if (!shelf.childElementCount) shelf.append(hint('Здесь появятся ваши наборы.'));
      }).then(() => {
        if (slug && active()) {
          slug = '';
          $('pack-url')?.nextElementSibling.click();
        }
      });
    }

    function display(pack, mode = 'saved') {
      const editing = mode === 'edit';
      const installing = mode === 'install';
      const draft = { ...pack, owner:v.owner, items:[...pack.items], itemIds:[...idsFor(pack)],
        labels:pack.items.map((_, i) => pack.labels?.[i] || '') };
      page(editing ? (draft.type === 'emoji' ? 'Набор смайликов' : 'Набор стикеров') : pack.name);
      const back = smallButton('К наборам','secondary', () => { if (!v.busy) library(); });
      const grid = el('div', { className:'pack-grid' });
      if (pack.builtin) grid.classList.add('sovon-grid');
      const count = hint('');
      const save = smallButton('Сохранить','primary', () => run(async () => {
        if (draft.labels.some(label => stickerKeys.tags(label) === null)) throw Error('Укажите до трёх эмодзи под каждой картинкой или оставьте поле пустым.');
        draft.labels = draft.labels.map(stickerKeys.tags);
        draft.name = draft.name.trim();
        if (!draft.name || !draft.items.length) throw Error('Укажите название и добавьте хотя бы одну картинку.');
        await storage(v.owner,'save',draft);
        if (active()) editor?.changed(draft);
        if (pack.type === 'sticker') forget(v.owner, idsFor(pack).filter(id => !draft.itemIds.includes(id)));
        if (active()) display(draft);
      }));
      function draw() {
        for (const url of urls.splice(0)) URL.revokeObjectURL(url);
        grid.replaceChildren();
        count.textContent = (draft.type === 'emoji' ? 'Смайлики · ' : 'Стикеры · ') + draft.items.length;
        if (installing) save.textContent = 'Добавить · ' + draft.items.length;
        draft.items.forEach((blob, i) => {
          const canSend = !editing && !installing && target;
          const label = (editing ? 'Убрать' : canSend ? pack.type === 'emoji' ? 'Вставить' : 'Отправить' : 'Изображение') + ' №' + (i+1);
          const tile = el('button', { type:'button', title:label, disabled:!editing && !canSend }, picture(blob));
          tile.setAttribute('aria-label',label);
          if (!editing && draft.labels[i]) tile.title += ' · ' + draft.labels[i];
          if (editing) {
            tile.append(el('span',{ textContent:'×' }));
            tile.onclick = () => { if (!v.busy) { draft.items.splice(i,1); draft.itemIds.splice(i,1); draft.labels.splice(i,1); draw(); } };
          } else if (canSend && pack.type === 'emoji') {
            tile.onclick = () => {
              if (v.busy || !active()) return;
              close();
              window.stickerSuggestions.pick(target,v.key,pack,i);
            };
          } else if (canSend) {
            tile.onclick = () => run(async () => {
              if (await send(target,v.key,pack,i) && active()) close();
            }, 'Отправляем…');
          }
          if (editing || installing) {
            const field = el('input',{ type:'text', className:'sticker-label', value:draft.labels[i], maxLength:96,
              placeholder:'＋ 😊', title:'До трёх эмодзи. Например, 👍 👌' });
            field.setAttribute('aria-label','Эмодзи для картинки №' + (i + 1));
            field.oninput = () => {
              draft.labels[i] = field.value;
              field.setAttribute('aria-invalid', String(stickerKeys.tags(field.value) === null));
            };
            grid.append(el('div',{ className:'sticker-entry' },tile,field));
          } else grid.append(tile);
        });
      }
      if (editing) {
        const name = el('input', { type:'text', placeholder:'Название набора', maxLength:80, value:draft.name });
        name.oninput = () => { draft.name = name.value; };
        const file = el('input', { type:'file', hidden:true, multiple:true, accept:'image/png,image/webp,image/gif,image/jpeg' });
        card.append(file);
        file.onchange = () => run(async () => {
          const files = Array.from(file.files);
          file.value = '';
          if (draft.items.length + files.length > 120) throw Error('Максимум 120 изображений в наборе.');
          const batch = [];
          for (const f of files) {
            const blob = await prepare(f, draft.type, files.length === 1);
            if (!blob || !active()) return;
            batch.push(blob);
            if ([...draft.items, ...batch].reduce((n,b) => n + b.size, 0) > 32*MB) throw Error('Максимум 32 МБ на набор.');
          }
          draft.items.push(...batch);
          for (const f of files) draft.labels.push(stickerKeys.tags(f.name.replace(/\.[^.]+$/, '')) || '');
          draft.itemIds.push(...batch.map(() => crypto.randomUUID()));
          draw();
        });
        const size = draft.type === 'emoji' ? 128 : 512;
        card.append(row(name, smallButton('Добавить картинки','secondary', () => { if (!v.busy) file.click(); })),
          hint('PNG, JPG, WebP, GIF до 2 МБ и 4096 px. Результат до ' + size + ' × ' + size + ' px. Одно фото можно кадрировать, несколько уменьшим целиком. Анимации — только в готовом размере.'));
      }
      if (editing || installing) card.append(hint('Добавьте до трёх эмодзи под каждой картинкой. Чтобы связать свой смайлик со стикером, укажите у обоих один и тот же эмодзи, например 😁. Открыть эмодзи — Win + точка или Ctrl + Cmd + пробел на Mac.'));
      card.append(count, grid);
      draw();
      if (editing || installing) card.append(row(back,save));
      else if (pack.builtin) card.append(row(back, hint('Введите эмодзи в чате, чтобы найти стикер.')));
      else {
        const remove = smallButton('Удалить','danger-outline', () => run(async () => {
          if (!await ask('Набор исчезнет на этом устройстве. Отправленные сообщения сохранятся.', { title:'Удалить набор?', ok:'Удалить', danger:true }) || !active()) return;
          await storage(v.owner,'remove',pack);
          if (active()) editor?.changed(pack, true);
          if (pack.type === 'sticker') forget(v.owner, idsFor(pack));
          if (active()) { v.busy = false; library(); }
        }));
        card.append(hint(target ? pack.type === 'emoji' ? 'Нажмите на смайлик, чтобы вставить его в поле сообщения.' : 'Нажмите на картинку, чтобы отправить её в чат.' : 'Чтобы отправить, откройте смайлики в чате.'), row(back, smallButton('Изменить','secondary', () => { if (!v.busy) display(pack,'edit'); }),remove));
      }
    }
    if (editor) createPack();
    else library();
    modal.classList.remove('hidden');
    const focus = editor ? card.querySelector('input[type=text]') : card.querySelector('button');
    focus?.focus({preventScroll:true});
  }

  window.desktop?.onStickerLink?.(slug => {
    if (!state.me || $('main').classList.contains('hidden')) return;
    if (!slug) {
      if (!view && !cropOpen()) window.desktop.requestStickerLink();
      else toast('Завершите редактирование и откройте ссылку ещё раз.');
    } else open('sticker',null,slug);
  });
  async function keep(pack) {
    const owner = JSON.stringify(identityContext());
    const id = 'copy-' + pack.id;
    const list = await storage(owner,'list');
    if (list.some(p => p.id === id)) return false;
    await storage(owner,'save',{id,name:pack.name,type:pack.type,items:pack.items,labels:pack.labels});
    return true;
  }
  return { sovon, open, create:(type,opener,changed) => open(type,null,'',{opener,changed}), close, keep, idsFor, usage, favorite, send, list };
})();
