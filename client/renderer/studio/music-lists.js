window.MusicLists=(()=>{
  const parse=entry=>window.MusicLinks.parse(entry.url);
  const title=entry=>{
    const item=parse(entry);
    const path=new URL(item.url).pathname;
    const suffix=path.match(/\/(\d+)(?:\/tracks)?$/)?.[1] ||
      path.match(/(-?\d+_\d+)(?:_[\w-]+)?$/)?.[1];
    return entry.label || item.site+(suffix?' · '+suffix:'');
  };
  function allowed(voice) {
    return voice ? voice===state.room && voice.owlInvited && window.ChannelOwl.allowed(voice,'playlists') :
      state.sovonOpen;
  }
  function playable(item,voice) {
    return item?.service && (!voice || window.MusicLinks.fromResource(item.resource || item.publicCopy)?.service);
  }
  // Resolve a public VK copy on the presenter's own device only. Never
  // mutate the channel editor, or guess between different private links.
  async function forChannel(entries) {
    if (!entries.some(e=>parse(e)?.resource?.startsWith('vk:music/playlist/'))) return entries;
    const local=new Map();
    try {
      const {lists}=await window.desktop.musicLibrary();
      for (const list of lists) for (const entry of list.entries) {
        const item=parse(entry),id=item?.publicCopy;
        if (!id?.startsWith('vk:music/playlist/')) continue;
        local.set(id,local.has(id) && local.get(id)!==item.url ? null : item.url);
      }
    } catch {return entries;}
    return entries.map(e=>({...e,url:local.get(parse(e)?.resource) || e.url}));
  }
  async function prepareBroadcast(voice,valid,online=true) {
    const ready=()=>voice===state.room && window.ChannelOwl.allowed(voice,online?'playlists':'music') && !window.OwlPlaylist.watching();
    if (!ready()) throw Error('Для запуска нужны права ведущего и свободный эфир.');
    if (!voice.owlInvited) {
      const result=await Api.post('/hubs/'+roomById(voice.roomId).hubId+'/sovon/music',{room:voice.roomId,online});
      if (!valid()) return false;
      if (!result.allowed || !ready()) throw Error('Нет доступа к эфиру в этой комнате.');
      voice.owlInvited=true;
      window.ChannelOwl.refresh();
    }
    return true;
  }
  function start(list,index,voice) {
    if (!allowed(voice) || !list.entries[index]) return;
    if (voice && list.entries.some(entry=>!playable(parse(entry),voice)))
      return toast('В подборке есть личные ссылки. Удали их из очереди для голосовой.');
    const guard=Api.sessionGuard();
    function go(i) {
      try { guard(); } catch { return; }
      if ((voice && !allowed(voice)) || !list.entries[i]) return;
      const item=parse(list.entries[i]);
      const sequence={list,index:i,go:target=>{
        sequence.handoff=target===(i+1)%list.entries.length;
        go(target);
      }};
      window.OwlPlaylist.playListItem({...item,sequence},voice);
    }
    go(index);
  }

  const note=textContent=>el('div',{className:'small muted',textContent});
  function linkEditor({entries,launch,edit,commit,detail,message,current,channel=false,editable=true,canAdd=true,canPlay=true}) {
    const fields=el('div',{className:'mix-fields'});
    const split=value=>value.trim().split(/\s+/).filter(Boolean);
    function pair(value='') {
      const url=el('input',{className:'mix-url',type:'text',inputMode:'url',value,autocomplete:'off',spellcheck:false,
        placeholder:'Ссылка на музыку',ariaLabel:'Ссылка на музыку'});
      const label=el('input',{className:'mix-label',type:'text',maxLength:channel?80:100,autocomplete:'off',
        placeholder:'Название подборки',ariaLabel:'Название подборки (необязательно)'});
      const row=el('div',{className:'mix-pair'},url,label);
      const expand=urls=>{
        url.value=urls[0];
        row.after(...urls.slice(1).map(pair));
      };
      // Read line breaks before a single-line input strips them on paste.
      url.onpaste=e=>{
        const urls=split(e.clipboardData.getData('text/plain'));
        if (urls.length<2) return;
        e.preventDefault();
        expand(urls);
      };
      url.oninput=()=>{
        const urls=split(url.value);
        if (urls.length>1) expand(urls);
      };
      return row;
    }
    fields.append(pair());
    const add=(useCurrent=false)=>{
      if (!canAdd) return;
      const batch=[];
      for (const row of fields.children) {
        const input=row.querySelector('.mix-url');
        const raw=useCurrent?current.url:input.value.trim();
        if (!raw) continue;
        const item=window.MusicLinks.parse(raw);
        if (!item?.service || channel && !playable(item,true)) {
          message.textContent='Ссылка № '+(batch.length+1)+' не подходит. Вставь '+(channel?'публичную ':'')+'ссылку из Яндекс Музыки, VK Музыки или Звука.';
          input.focus();
          return;
        }
        const label=useCurrent && input.value.trim() ? '' : row.querySelector('.mix-label').value.trim();
        batch.push({url:item.url,label});
        if (useCurrent) break;
      }
      if (!batch.length) return fields.querySelector('.mix-url').focus();
      commit((_,l)=>l.entries.push(...batch),(updated=detail)=>{
        updated.querySelector('.mix-rows')?.lastElementChild?.scrollIntoView({block:'nearest'});
      });
    };
    const buttons=el('div',{className:'mix-line'},
      smallButton('Добавить в плейлист','mix-add',()=>add()),
      current?.service && smallButton('Добавить текущую ссылку','mix-current',()=>add(true)));
    const rows=el('div',{className:'mix-rows'});
    const move=(from,to)=>{
      if (from===to || !entries[from] || !entries[to]) return;
      commit((_,l)=>l.entries.splice(to,0,l.entries.splice(from,1)[0]),(updated=detail)=>{
        const row=updated.querySelector('.mix-rows').children[to];
        row.scrollIntoView({block:'nearest'});
        row.querySelector('.mix-grip').focus({preventScroll:true});
      });
    };
    let dragged;
    entries.forEach((entry,i)=>{
      const item=parse(entry);
      const label=title(entry);
      const launchRow=canPlay?smallButton('','mix-title', ()=>launch(i)):el('div',{className:'mix-title'});
      if (canPlay) launchRow.title='Начать отсюда · '+label;
      launchRow.append(window.OwlSurface.serviceBrand(item),el('span',{},el('b',{textContent:label}),
        note(!playable(item,true)?'Только для себя':entry.label || !canPlay?item.site:'Начать отсюда')));
      const action=(icon,description,fn)=>window.OwlSurface.action(smallButton('','',fn),icon,description+' · '+label);
      const grip=window.OwlSurface.action(el('button',{type:'button',className:'btn mix-grip',draggable:true}),
        'grip','Перетащи для изменения порядка или используй стрелки вверх и вниз');
      grip.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown');
      grip.onkeydown=e=>{
        if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        move(i,i+(e.key==='ArrowUp'?-1:1));
      };
      const row=el('div',{className:'mix-entry'},
        el('span',{className:'muted',textContent:String(i+1)}),launchRow,
        grip,
        action('edit','Переименовать подборку',()=>edit(label,'Название подборки',value=>commit((_,l)=>{l.entries[i].label=value;}))),
        action('trash','Убрать из плейлиста',()=>commit((_,l)=>l.entries.splice(i,1))));
      if (!editable) {
        row.classList.add('mix-readonly');
        row.replaceChildren(row.firstChild,launchRow);
        rows.append(row);
        return;
      }
      const reset=()=>{
        dragged=undefined;
        rows.querySelectorAll('.moving,.drop-target').forEach(n=>n.classList.remove('moving','drop-target'));
      };
      grip.ondragstart=e=>{
        dragged=i;
        row.classList.add('moving');
        e.dataTransfer.effectAllowed='move';
        e.dataTransfer.setData('text/plain',String(i+1));
        e.dataTransfer.setDragImage(row,grip.getBoundingClientRect().left-row.getBoundingClientRect().left,16);
      };
      grip.ondragend=reset;
      row.ondragover=e=>{
        if (dragged==null) return;
        e.preventDefault();
        e.dataTransfer.dropEffect='move';
        rows.querySelector('.drop-target')?.classList.remove('drop-target');
        if (dragged!==i) row.classList.add('drop-target');
      };
      row.ondrop=e=>{
        if (dragged==null) return;
        e.preventDefault();
        move(dragged,i);
        reset();
      };
      rows.append(row);
    });
    const nodes=[];
    if (canAdd) nodes.push(note('Можно вставить сразу несколько ссылок из Яндекс Музыки, VK Музыки и Звука.'),fields,buttons);
    if (entries.length) nodes.push(el('b',{textContent:'Порядок воспроизведения · '+entries.length}),rows,
      note('После последнего трека заиграет следующая подборка. В конце списка плеер вернётся к началу.'));
    return nodes;
  }

  let opened;
  async function open(voice=null,current=null,selected=null) {
    if (opened?.open || !allowed(voice)) return;
    // The destination is the connected room, even when opened from Sovon's
    // chat. Never silently move a launch to a different room or local player.
    const destination=voice || (state.room?.joined ? state.room : null);
    const guard=Api.sessionGuard();
    const modal=opened=el('dialog',{className:'modal mixes',ariaLabel:'Мои плейлисты'});
    const body=el('div',{className:'modal-card'});
    const message=el('div',{className:'mix-note',role:'status'});
    const close=()=>modal.close();
    const head=el('header',{},el('h2',{textContent:'Мои плейлисты'}),smallButton('Закрыть','',close));
    const form=el('form',{className:'mix-line'});
    const name=el('input',{placeholder:'Название плейлиста',maxLength:100,ariaLabel:'Название плейлиста',required:true});
    form.append(name,el('button',{className:'btn',type:'submit',textContent:'Создать'}));
    const tabs=el('div',{className:'mix-tabs'});
    const detail=el('section');
    const content=el('div',{className:'mix-content'},form,tabs,detail);
    body.append(head,note(destination?
      'Музыку услышат все в комнате «'+roomById(destination.roomId).name+'». Пауза общая, громкость у каждого своя.':
      'Чтобы включить музыку для всех, подключись к голосовой комнате.'),message,content);
    modal.append(body);
    document.body.append(modal);
    modal.onclose=()=>{clearInterval(check);if (opened===modal) opened=null;modal.remove();};
    modal.onclick=e=>{if(e.target===modal)close();};
    modal.showModal();
    const valid=()=>{
      try {guard();} catch {return false;}
      return modal.open && allowed(voice) && (!voice || state.selectedRoomId===voice.roomId) &&
        destination===(state.room?.joined ? state.room : null);
    };
    const check=setInterval(()=>{if(!valid())close();},400);
    let data;
    async function commit(change,after) {
      if (!valid() || content.inert || !data) return;
      const draft=structuredClone(data);
      change(draft.lists,draft.lists.find(l=>l.id===selected));
      content.inert=true;
      try {
        data=await window.desktop.musicLibrary(draft);
        if (!valid()) return;
        message.textContent='';
        render();
        // The newly rendered input or grip cannot receive focus while inert.
        content.inert=false;
        after?.();
      } catch {
        message.textContent='Не удалось сохранить изменения. Открой плейлисты заново и проверь хранилище устройства.';
      } finally {content.inert=false;}
    }
    form.onsubmit=e=>{
      e.preventDefault();
      const value=name.value.trim();
      if (!value) return name.focus();
      const id=crypto.randomUUID();
      commit(lists=>lists.push({id,name:value,entries:[]}),()=>{
        selected=id;
        name.value='';
        render();
        detail.querySelector('.mix-url').focus();
      });
    };
    const edit=async(value,prompt,save)=>{
      const result=await askText(prompt,value,{maxlength:100});
      if (result && result!==value && valid()) save(result);
    };
    function render() {
      const lists=data.lists;
      const list=lists.find(l=>l.id===selected) || lists[0];
      selected=list?.id;
      tabs.replaceChildren(...lists.map(l=>{
        const tab=smallButton(l.name,'',()=>{selected=l.id;message.textContent='';render();});
        tab.setAttribute('aria-pressed',String(l===list));
        tab.title=l.name;
        return tab;
      }));
      if (!list) return detail.replaceChildren(note('Создай первый плейлист и добавь в него ссылки на музыку.'));
      const entries=list.entries;
      async function launch(i) {
        if (!valid() || content.inert) return;
        if (destination && (!window.ChannelOwl.allowed(destination,'playlists') || window.OwlPlaylist.watching())) {
          message.textContent='Чтобы включить плейлист для всех, нужны права ведущего и свободный эфир.';
          return;
        }
        if (entries.some(entry=>!playable(parse(entry),destination))) {
          message.textContent='В плейлисте есть личные ссылки. Для эфира нужны публичные ссылки.';
          return;
        }
        if (destination && !destination.owlInvited) {
          content.inert=true;
          try {
            if (!await prepareBroadcast(destination,valid)) return;
          } catch(e) {message.textContent=e.message;return;}
          finally {content.inert=false;}
        }
        close();
        if (destination && !voice) openRoomChat(destination.roomId);
        start(list,i,destination);
      }
      const play=smallButton(destination?'Включить для канала':'Воспроизвести','primary mix-play',()=>launch(0));
      play.prepend(window.OwlSurface.icon('play'));
      play.disabled=!entries.length;
      const remove=smallButton('Удалить','mix-delete',()=>{
        remove.replaceWith(smallButton('Удалить плейлист?','danger',()=>commit(lists=>lists.splice(lists.findIndex(l=>l.id===selected),1))),
          smallButton('Отмена','',render));
      });
      const toolbar=el('div',{className:'mix-line'},play,
        smallButton('Переименовать','',()=>edit(list.name,'Название плейлиста',value=>commit((_,l)=>{l.name=value;}))),remove);
      detail.replaceChildren(toolbar,...linkEditor({entries,launch,edit,commit,detail,message,current}));
    }
    content.inert=true;
    message.textContent='Открываю плейлисты…';
    try {
      data=await window.desktop.musicLibrary();
      if (!valid()) return;
      message.textContent='';
      content.inert=false;
      render();
      if (!data.lists.length) name.focus();
    } catch {message.textContent='Не удалось открыть плейлисты этого профиля. Попробуй ещё раз.';}
  }

  // Playback deliberately uses an immutable snapshot. Editing a saved list
  // cannot retarget a live room or change the next link without a new launch.
  function controls(box,item,voice) {
    if (!window.desktop?.musicLibrary || !item.service) return;
    const seq=item.sequence;
    const edit=smallButton('Мои плейлисты','mix-open',()=>open(voice,item,seq?.list.id));
    if (!seq) {
      if (!voice) box.append(edit);
      return;
    }
    const {list,index,go}=seq;
    const prev=window.OwlSurface.action(smallButton('','mix-prev',()=>go((index+list.entries.length-1)%list.entries.length)),'left','Предыдущая подборка');
    const next=window.OwlSurface.action(smallButton('','mix-next',()=>go((index+1)%list.entries.length)),'right','Следующая подборка');
    prev.hidden=next.hidden=list.entries.length===1;
    const here=el('b',{textContent:list.name+' · '+(index+1)+' / '+list.entries.length});
    box.append(el('div',{className:'mix-playing'},here,prev,next,!voice && edit));
  }
  function follow(item) {
    const seq=item?.sequence;
    if (!seq) return;
    const single=/(?:\/track\/|\/audio)(-?\d+(?:_\d+)?)(?:_[\w-]+)?$/.exec(item.url)?.[1];
    let started=false,previous,completed=false,preparedAt;
    function followSample(s,play,restart,prepare) {
      if (completed || s.auth || s.challenge || s.failed || s.denied || s.restoring) return;
      // Start the next service's isolated catalogue alongside the active one.
      // The main process blocks media in this view until the handoff.
      const nextUrl=seq.list.entries[(seq.index+1)%seq.list.entries.length].url;
      if (prepare && nextUrl && nextUrl!==item.url && (preparedAt==null || Date.now()-preparedAt>90000)) {
        preparedAt=Date.now();
        prepare(nextUrl);
      }
      if (s.loading || s.buffering) return;
      const rows=s.queue || [];
      if (!started) {
        const index=single ? rows.findIndex(row=>row.id===single) : 0;
        if (!rows[index] || s.selecting) return;
        started=true;
        // A provider may restore the first song partway through it.
        if (s.track===rows[index].id && s.position>1000 && restart) {
          restart(s.track,index);
          return;
        }
        if (!s.playing || s.track!==rows[index].id) {
          play(rows[index].id,index);
          return;
        }
      }
      const changed=s.track && previous && s.track!==previous.track;
      const boundary=previous?.playing && previous.duration>=500 &&
        previous.position>=previous.duration-1100;
      // Some providers auto-advance, stop at the end or reset the same track
      // before the next poll. Ignore loading, stale clocks and manual picks.
      const same=previous && s.track===previous.track;
      const ended=previous && (s.ended===previous.track || boundary && !s.selecting &&
        !s.waiting && (changed || same && (!s.playing && s.position>=previous.duration-50 ||
          s.position<1000 && previous.position>1500)));
      if (ended && previous.last) {
        // Reuse a loaded queue for a single collection. Reopening its page
        // discards the provider's buffered state and rejoins the voice stream.
        // For ambiguous duplicate IDs keep the normal sequence handoff.
        const first=rows[0]?.id;
        if (seq.list.entries.length===1 && !single && first && first!==previous.track &&
            rows.at(-1)?.id===previous.track && !s.selecting) {
          previous=null;
          if (s.track!==first || !s.playing) play(first,0);
          return;
        }
        completed=true;
        seq.go((seq.index+1)%seq.list.entries.length);
        return true;
      }
      if (ended && !changed && !s.playing && previous.next && !s.selecting) {
        play(previous.next.id,previous.index+1);
        previous=null;
        return;
      }
      if (!s.waiting && !s.selecting && s.track && rows.length) {
        const row=rows.find(r=>r.id===s.track && r.current) || rows.find(r=>r.id===s.track);
        if (!row) return;
        const index=rows.indexOf(row);
        previous={track:s.track,position:s.position,playing:s.playing,duration:s.duration || row.duration,
          index,next:rows[index+1],
          last:single ? s.track===single : row===rows.at(-1)};
      }
    }
    // The list can already be clickable while the provider still marks it
    // as selecting. Its first ready sample must not undo the user's choice.
    followSample.manual=()=>{started=true;previous=null;};
    followSample.nearEnd=()=>previous?.playing && previous.duration>0 &&
      previous.duration-previous.position<=1800;
    return followSample;
  }
  return {open,controls,follow,linkEditor,start,prepareBroadcast,forChannel};
})();
