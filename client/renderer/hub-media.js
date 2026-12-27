// Channel media are immutable snapshots. A personal copy has a separate identity.
window.hubMedia = (() => {
  const names = {sticker:'Стикеры',emoji:'Смайлики и реакции',gif:'GIF'};
  const owner = () => JSON.stringify(identityContext());
  const endpoint = hub => '/hubs/' + hub.id + '/packs';
  const cache = new Map();
  function forKey(key) {
    const id = /^(?:room|thread):(\d+)/.exec(key)?.[1];
    if (!id) return null;
    const room = roomById(Number(id));
    if (!room || (room.hubId && !hubById(room.hubId))) throw Error('Канал пока недоступен');
    return hubById(room.hubId) || null;
  }
  async function load(hub, meta) {
    const current = currentIdentitySession();
    const id = 'channel-' + hub.id + '-' + meta.id;
    const key = owner() + ':' + id;
    const available = () => current() && hubById(hub.id)?.packs?.some(p => p.id === meta.id);
    if (!available()) throw Error('Набор недоступен');
    if (!cache.has(key)) {
      if (cache.size >= 8) cache.delete(cache.keys().next().value);
      const request = Api.get(endpoint(hub) + '/' + meta.id).then(data => {
        if (data.kind !== meta.kind || data.items.length !== meta.count) throw Error('Неверный формат набора');
        return data.items.map(item => {
          if (!['image/png','image/gif','image/webp'].includes(item.type)) throw Error('Неверный формат изображения');
          return new Blob([Uint8Array.fromBase64(item.data)],{type:item.type});
        });
      });
      cache.set(key,request);
      request.catch(() => { if (cache.get(key) === request) cache.delete(key); });
    }
    const items = await cache.get(key);
    if (!available()) throw Error('Набор недоступен');
    return {id,owner:owner(),type:meta.kind,name:meta.name,items,labels:meta.labels};
  }
  async function list(hub, type, active) {
    const result = [];
    for (const meta of hub.packs || []) {
      if (!active()) break;
      if (meta.kind !== type) continue;
      try { result.push(await load(hub,meta)); }
      catch (error) { if (active()) toast(error.message); }
    }
    return result;
  }
  const gifName = (pack,i) => pack.name + ' ' + (i+1) + (pack.items[i].type === 'image/gif' ? '.gif' : '.webp');
  function copyButton(getPack) {
    const current = currentIdentitySession();
    const save = smallButton('Добавить себе','secondary',async () => {
      save.disabled = true;
      try {
        const pack = await getPack();
        if (!current()) return;
        if (pack.type === 'gif') {
          await keepGifPack(pack);
        } else await stickerPacks.keep(pack);
        save.textContent = 'В коллекции';
        toast('Набор доступен в личных чатах');
      } catch (error) {
        save.disabled = false;
        if (current()) toast(error.message);
      }
    });
    save.classList.add('pack-copy');
    return save;
  }
  function publisher(hub) {
    const current = currentIdentitySession();
    const sources = [];
    const select = el('select',{ariaLabel:'Личный набор'},el('option',{textContent:'Выберите свой набор',value:''}));
    const name = el('input',{placeholder:'Название в канале',maxLength:80,ariaLabel:'Название в канале'});
    const submit = smallButton('Добавить в канал','primary',async () => {
      const pack = sources[select.value];
      if (!pack || !name.value.trim()) return toast('Выберите набор и укажите название');
      if (pack.items.length>120 || pack.items.reduce((n,f)=>n+f.size,0)>32*1024*1024) return toast('До 120 картинок и 32 МБ на набор');
      submit.disabled = true;
      try {
        const items = [];
        for (const blob of pack.items) items.push({type:blob.type,data:new Uint8Array(await blob.arrayBuffer()).toBase64()});
        if (!current() || !submit.isConnected || !canManagePacks(hubById(hub.id))) return;
        const published = await hubAction(Api.post(endpoint(hub),{name:name.value.trim(),kind:pack.type,items,labels:pack.labels}),'Набор добавлен в канал');
        if (published && select.isConnected) {
          select.value = '';
          select.dispatchEvent(new Event('change'));
        }
      } catch (err) { if (current()) toast(err.message); }
      finally { submit.disabled = !sources[select.value]; }
    });
    submit.disabled = true;
    select.onchange = () => {
      name.value = sources[select.value]?.name.slice(0,80) || '';
      submit.disabled = !sources[select.value];
    };
    function option(pack) {
      const existing = pack.id ? sources.findIndex(p => p?.id === pack.id) : -1;
      const index = existing < 0 ? sources.length : existing;
      sources[index] = pack;
      const entry = existing < 0 ? el('option',{value:String(index)}) : select.querySelector('option[value="'+index+'"]');
      entry.textContent = names[pack.type] + ' · ' + pack.name + ' (' + pack.items.length + ')';
      if (existing < 0) select.append(entry);
      return String(index);
    }
    function changed(pack,removed) {
      if (!select.isConnected || !current()) return;
      if (removed) {
        const index = sources.findIndex(p => p?.id === pack.id);
        if (index < 0) return;
        const selected = select.value === String(index);
        select.querySelector('option[value="'+index+'"]').remove();
        sources[index] = null;
        if (selected) select.dispatchEvent(new Event('change'));
      } else {
        const value = option(pack);
        if (!select.value && !name.value) {
          select.value = value;
          select.dispatchEvent(new Event('change'));
        }
      }
    }
    const files = el('input',{type:'file',multiple:true,accept:'image/gif,image/webp',hidden:true});
    files.onchange = () => {
      if (!files.files.length) return;
      select.value = option({name:files.files[0].name.replace(/\.[^.]+$/,''),type:'gif',items:[...files.files]});
      select.dispatchEvent(new Event('change'));
    };
    Promise.all([stickerPacks.list(owner()),listGifs()]).then(([packs,gifs]) => {
      if (!current() || !select.isConnected) return;
      for (const p of packs) option(p);
      for (const g of gifs) option({type:'gif',name:g.name,items:[new Blob([g.data],{type:g.type})]});
    }).catch(() => { if (current()) toast('Не удалось открыть личную коллекцию'); });
    const panel = el('section',{className:'hub-publisher'},
      el('div',{className:'hub-media-actions'},smallButton('Создать стикеры','secondary',event=>stickerPacks.create('sticker',event.currentTarget,changed)),
        smallButton('Создать смайлики','secondary',event=>stickerPacks.create('emoji',event.currentTarget,changed)),
        smallButton('Выбрать GIF','secondary',()=>files.click()),files),
      el('div',{className:'hub-publish-row'},select,name,submit),
      el('p',{className:'muted small',textContent:'До 120 файлов и 32 МБ на набор. Стикеры и смайлики до 512 × 512 и 2 МБ. GIF и WebP до 4096 × 4096 и 10 МБ. Участники могут сохранить копию.'}));
    window.enhanceGlassSelect(select);
    return panel;
  }
  function settings(hub) {
    const manage = canManagePacks(hub);
    const parts = [];
    if (!manage) parts.push(el('p',{className:'muted small',textContent:'В комнатах доступны наборы этого канала. Сохраните их себе для личных чатов.'}));
    if (!hub.packs?.length) parts.push(el('p',{className:'muted small',textContent:'В канале пока нет наборов.'}));
    for (const meta of hub.packs || []) {
      const remove = manage && smallButton('Удалить','danger-outline',async () => {
        if (await ask('Удалить набор «'+meta.name+'» из канала?',{title:'Удаление набора',ok:'Удалить',danger:true}) && remove.isConnected)
          await hubAction(Api.del(endpoint(hub)+'/'+meta.id),'Набор удалён');
      });
      parts.push(el('div',{className:'hub-media-row'},
        el('div',{className:'grow'},el('b',{textContent:meta.name}),el('div',{className:'muted small',textContent:names[meta.kind]+' · '+meta.count})),
        copyButton(()=>load(hub,meta)),remove));
    }
    if (hub.emojis.length) parts.push(el('div',{className:'hub-media-row'},
      el('div',{className:'grow',textContent:'Отдельные смайлики · '+hub.emojis.length}),copyButton(async () => {
        const items = await Promise.all(hub.emojis.map(async e => {
          if (!/^\/api\/avatars\/[a-f0-9]+\.webp$/i.test(e.url)) throw Error('Смайлик недоступен');
          const response = await fetch(Api.base+e.url);
          if (!response.ok) throw Error('Смайлик недоступен');
          return new Blob([await response.arrayBuffer()],{type:'image/webp'});
        }));
        return {items,name:hub.name,type:'emoji',id:'emoji-'+hub.id+'-'+hub.emojis.map(e=>e.id).join('-')};
      })));
    return parts;
  }

  function reactionIcon(hub, token) {
    const [,kind,id,index] = /^(e|p):(\d+)(?::(\d+))?$/.exec(token) || [];
    if (!kind || !hub) return null;
    const item = kind==='e' ? hub.emojis.find(e=>e.id===Number(id)) : hub.packs?.find(p=>p.kind==='emoji' && p.id===Number(id));
    if (!item) return null;
    const img = el('img',{alt:item.name,draggable:false});
    if (kind==='e') img.src = Api.base+item.url;
    else load(hub,item).then(pack => {
      if (!img.isConnected || !pack.items[index]) return;
      const src = URL.createObjectURL(pack.items[index]);
      img.onload = img.onerror = () => URL.revokeObjectURL(src);
      img.src = src;
    }).catch(() => { img.alt = '◌'; });
    return img;
  }
  function reactions(pop,roomId,choose) {
    const hub = hubById(roomById(roomId)?.hubId);
    if (!hub) return;
    function add(token,label) {
      const b = el('button',{type:'button',title:label,ariaLabel:label,onclick:event=>{event.stopPropagation(); choose(token);}},reactionIcon(hub,token));
      b.dataset.reaction = token;
      pop.append(b);
    }
    const heading = title => pop.append(el('div',{className:'media-caption',textContent:title}));
    if (hub.emojis.length) heading('Реакции канала');
    for (const e of hub.emojis) add('e:'+e.id,e.name);
    for (const p of hub.packs || []) {
      if (p.kind !== 'emoji') continue;
      heading(p.name);
      for (let i=0;i<p.count;i++) add('p:'+p.id+':'+i,p.name+' · '+(i+1));
    }
    if (pop.childElementCount) heading('Стандартные');
  }
  return {publisher,settings,forKey,load,list,reactionIcon,reactions,gifName};
})();
