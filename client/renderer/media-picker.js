// One anchored panel for direct messages, rooms and threads.
window.mediaPicker = (() => {
  const panel = el('div', { className:'emoji-popover media-picker hidden' });
  const tabs = el('div',{ className:'media-tabs',role:'tablist',ariaLabel:'Выбор медиа' });
  const tools = el('div',{ className:'media-tools' });
  const content = el('div',{ className:'media-content' });
  const rail = el('div',{ className:'media-rail' });
  const body = el('div',{ className:'media-body',role:'tabpanel' },tools,content,rail);
  const packs = window.stickerPacks;
  const types = [['emoji','Эмодзи'],['sticker','Стикеры'],['gif','GIF']];
  const paths = {
    star:'M12 2.8l2.86 5.84 6.44.94-4.66 4.54 1.1 6.42L12 17.5l-5.74 3.04 1.1-6.42L2.7 9.58l6.44-.94Z',
    recent:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
    frequent:'M4 19V9m5 10V4m6 15V7m5 12v-6',
    search:'M18 10.5A7.5 7.5 0 1 1 3 10.5a7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5',
    add:'M12 5v14M5 12h14',
  };
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns,'svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    const path = document.createElementNS(ns,'path');
    path.setAttribute('d',paths[name]);
    svg.append(path);
    return svg;
  }
  function button(cls, title, child, onclick) {
    return el('button',{ type:'button', className:cls, title, ariaLabel:title, onclick },child);
  }
  let view;
  const urls = new Map();
  function image(blob) {
    if (!urls.has(blob)) urls.set(blob,URL.createObjectURL(blob));
    return el('img',{src:urls.get(blob),alt:'',loading:'lazy',draggable:false});
  }
  function reset() {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
    for (const part of [tools,content,rail]) part.replaceChildren();
    rail.scrollLeft = content.scrollTop = 0;
  }
  function close(target) {
    if (!view || (target && view.target !== target)) return;
    view = null;
    panel.classList.add('hidden');
    reset();
  }
  function position() {
    if (!view) return;
    const rect = view.target.emojiBtn.getBoundingClientRect();
    if (!rect.width || rect.top < 80) return close();
    panel.style.bottom = Math.round(innerHeight - rect.top + 9) + 'px';
    panel.style.maxHeight = Math.floor(rect.top - 20) + 'px';
    panel.style.right = Math.max(8,Math.min(innerWidth - rect.right,innerWidth-panel.offsetWidth-8)) + 'px';
  }
  function empty(text) {
    content.replaceChildren(el('div',{className:'media-empty',textContent:text}));
  }
  function filters(placeholder, title, add, update) {
    const input = el('input',{type:'search',placeholder,ariaLabel:placeholder,maxLength:80});
    input.oninput = () => update(input.value.trim().toLowerCase());
    const plus = button('media-add',title,icon('add'),add);
    if (view.hub) {
      const hub = view.hub;
      plus.title = plus.ariaLabel = 'Наборы канала';
      plus.onclick = () => { close(); openHubSettings(hub.id,'emojis'); };
    }
    plus.append(el('span',{textContent:view.hub ? 'Наборы' : 'Добавить'}));
    tools.append(el('label',{className:'media-search'},icon('search'),input),plus);
    return input;
  }
  function section(title,cls) {
    const grid = el('div',{className:cls});
    content.append(el('div',{className:'media-caption',textContent:title}),grid);
    return grid;
  }
  function mark(strip,active) {
    for (const b of strip.children) {
      b.classList.toggle('active',b===active);
      b.setAttribute('aria-pressed',String(b===active));
    }
    active?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function visible(v) {
    return view === v && v.current() && v.target.draftKey === v.key && !panel.classList.contains('hidden');
  }
  function send(v, job) {
    if (!visible(v) || !v.key || v.target.area.disabled) return close();
    close();
    job().catch(error => { if (v.current()) toast(error.message); });
  }

  function renderGifs(v) {
    const picker = el('input',{type:'file',accept:'image/gif,image/webp',multiple:true,hidden:true});
    picker.onchange = async () => {
      for (const file of picker.files) {
        if (!visible(v)) return;
        try { await addGif(file); } catch (error) { toast(error.message); }
      }
      if (visible(v)) select('gif');
    };
    let gifs = [];
    function render(query) {
      content.replaceChildren();
      const grid = section(v.hub ? 'GIF канала' : 'Мои GIF','gif-grid');
      for (const g of gifs) {
        if (!g.name.toLowerCase().includes(query)) continue;
        const b = button('gif-item',g.name,image(g.blob),() => send(v, () =>
          v.target.sendFileNow(new File([g.blob],g.name,{type:g.type}))));
        if (!v.hub) b.oncontextmenu = async event => {
          event.preventDefault();
          if (!visible(v)) return;
          close();
          if (await ask('Убрать «' + g.name + '» из ваших гифок?', {title:'Убрать GIF?',ok:'Убрать',danger:true}) && v.current()) {
            try { await removeGif(g.id); } catch { toast('Не удалось удалить GIF'); }
          }
        };
        grid.append(b);
      }
      if (!grid.childElementCount) empty(query ? 'Ничего не найдено' : v.hub ? 'В этом канале пока нет GIF' : 'Здесь появятся сохранённые GIF. Добавьте файл с компьютера или сохраните GIF из чата.');
      content.scrollTop = 0;
    }
    const input = filters('Поиск GIF','Добавить GIF',() => picker.click(),render);
    if (v.hub) {
      rail.append(el('span',{textContent:'Сохранить GIF себе можно в наборах канала'}));
      hubMedia.list(v.hub,'gif',()=>visible(v)).then(list => {
        if (!visible(v)) return;
        gifs = list.flatMap(p => p.items.map((blob,i)=>({blob,type:blob.type,name:hubMedia.gifName(p,i)})));
        render(input.value.trim().toLowerCase());
      });
      return;
    }
    tools.append(picker);
    rail.append(el('span',{textContent:'GIF или WebP до 10 МБ · Удаление правой кнопкой'}));
    listGifs().then(list => {
      if (!visible(v)) return;
      gifs = list.map(g => ({id:g.id,name:g.name,type:g.type,blob:new Blob([g.data],{type:g.type})}));
      render(input.value.trim().toLowerCase());
    }).catch(() => { if (visible(v)) empty('Не удалось загрузить GIF'); });
  }

  function renderPacks(v) {
    const sticker = v.type === 'sticker';
    const groups = [];
    let selected;
    const hub = v.hub?.emojis || [];
    const input = filters(sticker ? 'Поиск по наборам' : 'Поиск эмодзи и наборов',
      sticker ? 'Добавить стикеры' : 'Добавить смайлики', () => {
        if (!visible(v)) return;
        close();
        packs.open(v.type,v.target);
      },search);
    const categories = el('div',{className:'emoji-tabs'});
    const strip = el('div',{className:'media-strip'});
    if (!sticker) tools.append(categories);
    rail.append(strip);
    function group(name, node, draw, standard = false) {
      const stripEl = standard ? categories : strip;
      const item = { name,draw };
      const b = button(standard ? 'emoji-tab' : 'media-pack',name,node,() => {
        input.value = '';
        show(item);
      });
      if (standard) b.dataset.group = name;
      item.button = b;
      groups.push(item);
      stripEl.append(b);
      return item;
    }
    function show(item) {
      selected = item;
      for (const row of [categories,strip]) mark(row,item?.button?.parentElement === row ? item.button : null);
      content.replaceChildren();
      if (item) item.draw('');
      else empty(v.hub ? 'В канале пока нет таких наборов' : sticker ? 'Добавьте набор по ссылке или создайте свои стикеры.' : 'Смайликов пока нет');
      content.scrollTop = 0;
    }
    function search(query) {
      if (!query) return show(selected);
      content.replaceChildren();
      for (const g of groups) {
        if (g.quick || g.button.classList.contains('hidden')) continue;
        if (g.name.toLowerCase().includes(query)) g.draw('');
        else if (g.standard) g.draw(query);
      }
      if (!content.childElementCount) empty('Ничего не найдено');
      content.scrollTop = 0;
    }
    function stickerTile(entry) {
      const { pack,i,id } = entry;
      const tile = el('div',{className:'media-tile'});
      const label = pack.name + ' · ' + (pack.labels?.[i] || (i+1));
      const sendButton = button('media-send',label,image(pack.items[i]),() => send(v,async () => {
        if (pack.type === 'emoji') window.stickerSuggestions.pick(v.target,v.key,pack,i);
        else await packs.send(v.target,v.key,pack,i);
      }));
      tile.append(sendButton);
      if (sticker) {
        function updateStar(starred) {
          star.title = star.ariaLabel = starred ? 'Убрать из избранного' : 'В избранное';
          star.setAttribute('aria-pressed',String(starred));
        }
        function toggleStar() {
          if (!visible(v)) return;
          const starred = packs.favorite(v.owner,id);
          stats = packs.usage(v.owner);
          updateStar(starred);
          if (!starred && selected?.key === 'star' && !input.value.trim()) show(selected);
        }
        const star = button('media-star','В избранное',icon('star'),toggleStar);
        updateStar(!!stats[id]?.star);
        tile.oncontextmenu = event => { event.preventDefault(); toggleStar(); };
        tile.append(star);
      }
      return tile;
    }
    let stats = packs.usage(v.owner);
    const all = [];
    function drawTiles(name,entries) {
      if (!entries.length) return;
      const area = section(name,sticker ? 'media-stickers' : 'media-custom');
      for (const entry of entries) area.append(stickerTile(entry));
    }
    function quick(key,title,field,tip) {
      const item = group(title,icon(key),() => {
        stats = packs.usage(v.owner);
        const entries = all.filter(e => stats[e.id]?.[field]).sort((a,b) =>
          stats[b.id][field]-stats[a.id][field] || stats[b.id].last-stats[a.id].last);
        if (!entries.length) return empty(tip);
        drawTiles(title,field === 'star' ? entries : entries.slice(0,24));
      });
      item.quick = true;
      item.key = item.button.dataset.quick = key;
      return item;
    }
    if (sticker) {
      quick('star','Избранное','star','Нажмите звёздочку на стикере или кликните по нему правой кнопкой.');
      quick('frequent','Часто используемые','count','Здесь появятся стикеры, которые вы отправляете чаще всего.');
      quick('recent','Недавние','last','Здесь появятся последние отправленные стикеры.');
    } else {
      const recent = store.get('recentEmoji',[]);
      for (const [name,source] of [['Канал',hub],['Недавние',recent],...EMOJI_GROUPS]) {
        const list = typeof source === 'string' ? source.split(' ') : source;
        const item = group(name,name === 'Канал' ? '⭐' : name === 'Недавние' ? '🕐' : list[0],query => {
          const matches = list.filter(e => !query || (e.name || e).toLowerCase().includes(query));
          if (!matches.length) {
            if (!query) empty('Использованные эмодзи появятся здесь');
            return;
          }
          const grid = section(name,'emoji-grid');
          for (const e of matches) {
            const custom = !!e.name;
            const face = custom ? el('img',{className:'hub-emoji',src:Api.base+e.url,alt:e.name}) : e;
            grid.append(button('emoji',custom ? ':'+e.name+':' : e,face,() => {
              if (!visible(v)) return close();
              if (custom) insertHubEmoji(v.target,e.name);
              else insertEmoji(v.target,e);
            }));
          }
        },true);
        item.standard = true;
        if (name === 'Канал') item.button.classList.toggle('hidden',!hub.length);
      }
      show(groups[hub.length ? 0 : recent.length ? 1 : 2]);
    }
    const pending = v.hub ? hubMedia.list(v.hub,v.type,()=>visible(v)) : packs.list(v.owner,v.type);
    pending.then(list => {
      if (!visible(v)) return;
      const installed = list.filter(p => p.type === v.type && p.items.length);
      const last = store.get('last-sticker-pack:' + v.owner,'');
      let first;
      for (const pack of installed) {
        const ids = packs.idsFor(pack);
        const entries = pack.items.map((_,i) => ({pack,i,id:ids[i]}));
        all.push(...entries);
        const item = group(pack.name,image(pack.items[0]),() => drawTiles(pack.name,entries));
        item.button.dataset.pack = pack.id;
        if (!first || last === pack.id) first = item;
      }
      if (!sticker && !installed.length) rail.append(el('span',{textContent:v.hub ? 'Здесь доступны смайлики канала' : 'Свои эмодзи можно добавить по кнопке «Добавить»'}));
      if (input.value.trim()) search(input.value.trim().toLowerCase());
      else if (sticker) show(selected || first);
    }).catch(() => { if (visible(v)) toast('Не удалось открыть наборы'); });
  }

  function select(type) {
    if (!view) return;
    view = {...view,type};
    reset();
    panel.dataset.type = type;
    panel.classList.toggle('gif-popover',type === 'gif');
    tabs.style.setProperty('--tab',types.findIndex(([id]) => id===type));
    for (const tab of tabs.children) {
      tab.setAttribute('aria-selected',String(type===tab.dataset.type));
      tab.tabIndex = type===tab.dataset.type ? 0 : -1;
    }
    empty('Загрузка…');
    if (type === 'gif') renderGifs(view);
    else renderPacks(view);
  }
  function toggle(target,type) {
    window.stickerSuggestions?.close();
    closeReactionPicker();
    if (view?.target === target && view.type === type && !panel.classList.contains('hidden')) return close();
    let hub;
    try { hub = hubMedia.forKey(target.draftKey); }
    catch (error) { close(); return toast(error.message); }
    view = {target,hub,key:target.draftKey,owner:JSON.stringify(identityContext()),current:currentIdentitySession()};
    panel.classList.remove('hidden');
    select(type);
    position();
  }
  for (const [type,label] of types) {
    const tab = button('media-tab',label,label,() => select(type));
    tab.dataset.type = type;
    tab.setAttribute('role','tab');
    tabs.append(tab);
  }
  tabs.onkeydown = e => {
    if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const i = types.findIndex(([type]) => type === view.type);
    const next = tabs.children[(i+(e.key==='ArrowRight' ? 1 : 2))%3];
    next.click();
    next.focus();
  };
  for (const strip of [tools,rail]) strip.addEventListener('wheel',e => {
    const row = e.target.closest('.media-strip,.emoji-tabs');
    if (row && row.scrollWidth > row.clientWidth && Math.abs(e.deltaY)>Math.abs(e.deltaX)) {
      e.preventDefault();
      row.scrollLeft += e.deltaY;
    }
  },{passive:false});
  panel.append(tabs,body);
  panel.onclick = e => e.stopPropagation();
  document.body.append(panel);
  document.addEventListener('click',() => close());
  window.addEventListener('resize',position);
  return {toggle,close,refreshHub:id => { if (view?.hub?.id===id) close(); },closeThread:() => { if (view?.target.area.id==='thread-input') close(); }};
})();
