window.ChannelLibrary = (() => {
  const button=$('owl-library');
  const dialog=el('dialog',{id:'music-library',ariaLabel:'Плейлисты канала'});
  document.body.append(dialog);
  let current;
  function can(hub,bit) {
    if (!hub?.sovon?.music || !state.me) return false;
    const m=hub.members.find(x=>x.id===state.me.id);
    const role=hub.roles?.find(x=>x.id===m?.roleId);
    if (bit===PERMS.playlists) return !!m && (hub.ownerId===state.me.id || !!(role?.perms & PERMS.admin));
    return !!m && (hub.ownerId===state.me.id || !!((m.musicPerms|role?.perms)&bit));
  }
  function refresh(hub) {
    button.classList.toggle('hidden',!hub?.sovon?.music);
    if (current && (!hub?.sovon?.music || hub.id!==current.hub || state.me?.id!==current.user || !hub.members.some(m=>m.id===current.user))) dialog.close();
  }
  dialog.onclose=()=>{ current=null; dialog.replaceChildren(); };
  button.onclick=()=>{
    if (dialog.open) return;
    const roomId=state.selectedRoomId;
    const hubId=roomById(roomId)?.hubId;
    if (!hubById(hubId)?.sovon?.music) return;
    const guard=Api.sessionGuard();
    const context=current={hub:hubId,user:state.me.id,expanded:new Set()};
    const base='/hubs/'+hubId+'/music';
    const note=textContent=>el('div',{className:'muted small',textContent});
    const status=note('Загрузка…');
    status.setAttribute('role','status');
    const body=el('div',{className:'music-body'});
    dialog.replaceChildren(el('header',{},el('h2',{textContent:'Плейлисты канала'}),smallButton('Закрыть','',()=>dialog.close())),
      note('Плейлисты видны всему каналу. Музыку слышат все в этой голосовой комнате.'),status,body);
    dialog.showModal();
    const check=()=>{
      guard();
      if (current!==context || !dialog.open) throw Error('Окно закрыто.');
    };
    async function perform(task) {
      if (body.inert) return;
      body.inert=true;
      try {
        check();
        const data=await task();
        if (!data) return;
        check();
        status.textContent='';
        render(data.lists);
        return true;
      } catch (e) {
        if (current===context) {
          status.textContent=e.message;
          status.append(smallButton('Обновить','',reload));
        }
      } finally {body.inert=false;}
    }
    function reload(){return perform(()=>Api.get(base));}
    async function play(list,tracks) {
      const voice=state.room;
      const valid=()=>current===context && dialog.open && state.selectedRoomId===roomId && state.room===voice &&
        voice?.roomId===roomId && window.ChannelOwl.allowed(voice) && !voice.session.local.muted;
      if (!valid()) throw Error('Проверь подключение к голосовой, микрофон и права ведущего.');
      if (!voice.owlInvited && !await window.MusicLists.prepareBroadcast(voice,valid,false)) return;
      const files=[];
      const headers={...Api.versionHeaders(),...await Api.deviceHeaders(),Authorization:'Bearer '+Api.token};
      for (const t of tracks) {
        check();
        if (!valid() || !voice.owlInvited) throw Error('Подключение изменилось.');
        status.textContent='Подготовка трека '+(files.length+1)+' из '+tracks.length+'…';
        const res=await fetch(Api.base+'/api'+base+'/'+list.id+'/'+t.id+'?room='+voice.roomId,
          {headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
        if (!res.ok) throw Error('Не удалось получить трек. Проверь подключение и права.');
        const blob=await res.blob();
        files.push(new File([blob],t.name,{type:blob.type}));
      }
      check();
      if (!valid() || !voice.owlInvited) throw Error('Подключение изменилось.');
      dialog.close();
      await window.ChannelOwl.playLibrary(voice,files);
    }
    function remove(path,title) {
      const btn=smallButton('','music-remove',()=>{
        if (btn.dataset.confirm) return perform(()=>Api.del(path));
        btn.dataset.confirm='true';
        btn.ariaLabel=btn.title='Подтвердить удаление · '+title;
        btn.replaceChildren(window.OwlSurface.icon('confirm'));
        setTimeout(reset,4000);
      });
      function reset(){
        delete btn.dataset.confirm;
        btn.ariaLabel=btn.title='Удалить · '+title;
        btn.replaceChildren(window.OwlSurface.icon('trash'));
      }
      reset();
      return btn;
    }
    function publicLinks(entries) {
      return entries.map(({url,label},i)=>{
        const item=window.MusicLinks.parse(url);
        const resource=item?.resource || item?.publicCopy;
        if (!window.MusicLinks.fromResource(resource)?.service)
          throw Error('Подборка № '+(i+1)+' доступна только в личном плеере. Выбери плейлист с публичными ссылками.');
        return {resource,label};
      });
    }
    function importPicker(lists) {
      const panel=el('details',{className:'music-links music-import'});
      const editor=el('div',{className:'music-link-editor'});
      panel.append(el('summary',{},window.OwlSurface.icon('lists'),el('span',{textContent:'Добавить из моих'})),editor);
      panel.ontoggle=async()=>{
        if (!panel.open || !panel.isConnected) return;
        editor.replaceChildren(note('Открываю личные плейлисты…'));
        try {
          const library=await window.desktop.musicLibrary();
          check();
          if (!panel.isConnected || !panel.open) return;
          const sources=library.lists.filter(l=>l.entries.length);
          if (!sources.length) return editor.replaceChildren(note('В «Моих плейлистах» пока нет подборок со ссылками.'));
          const source=el('select',{ariaLabel:'Мой плейлист',className:'music-source'},
            ...sources.map((l,i)=>new Option(l.name+' · '+l.entries.length,i)));
          const target=el('select',{ariaLabel:'Куда добавить',className:'music-target'},
            new Option('Новый плейлист канала',''),...lists.map(l=>new Option('В конец · '+l.name,l.id)));
          const name=el('input',{ariaLabel:'Название копии',placeholder:'Название копии',maxLength:80});
          const summary=note('');
          const submit=smallButton('','primary music-copy',async()=>{
            const list=sources[+source.value];
            const dest=lists.find(l=>String(l.id)===target.value);
            if (!dest && !name.value.trim()) return name.focus();
            await perform(async()=>{
              const links=publicLinks(list.entries);
              const data=dest ? await Api.put(base+'/'+dest.id+'/links',{links:dest.links.concat(links),revision:dest.linksRevision}) :
                await Api.put(base+'/import',{name:name.value.trim(),links});
              const saved=data.lists.find(l=>dest?l.id===dest.id:l.name===name.value.trim());
              if (saved) context.expanded.add(saved.id);
              return data;
            });
          });
          function update(){
            const list=sources[+source.value];
            name.hidden=!!target.value;
            submit.textContent=target.value?'Добавить в конец':'Создать копию в канале';
            try{
              publicLinks(list.entries);
              summary.textContent='Участники канала увидят названия и публичные ссылки в твоём порядке. Личный плейлист останется без изменений.';
              submit.disabled=false;
            }catch(e){summary.textContent=e.message;submit.disabled=true;}
          }
          source.onchange=()=>{name.value=sources[+source.value].name.slice(0,80);update();};
          target.onchange=update;
          source.onchange();
          editor.replaceChildren(el('div',{className:'mix-pair'},source,target),name,summary,submit);
        }catch {editor.replaceChildren(note('Не удалось открыть «Мои плейлисты». Закрой и открой этот раздел ещё раз.'));}
      };
      return panel;
    }
    function linkPanel(list,url,owner,hub,row) {
      const canAdd=can(hub,PERMS.tracks);
      if (!Array.isArray(list.links) || (!canAdd && !list.links.length)) return;
      const entries=list.links.map(({resource,label})=>({url:window.MusicLinks.fromResource(resource)?.url,label}));
      if (entries.some(e=>!e.url)) return note('Обнови приложение, чтобы открыть подборки этого плейлиста.');
      const canPlay=state.room?.roomId===roomId && window.ChannelOwl.allowed(state.room,'playlists');
      const panel=el('details',{className:'music-links',open:context.expanded.has(list.id)});
      const summary=el('summary',{},window.OwlSurface.icon('link'),el('span',{textContent:entries.length?'Онлайн-подборки · '+entries.length:'Добавить ссылки'}));
      const detail=el('div',{className:'music-link-editor'});
      const message=el('div',{className:'mix-note',role:'status'});
      const feedback=el('div',{className:'mix-note',role:'status'});
      const launch=async index=>{
        if (body.inert) return;
        const voice=state.room;
        const valid=()=>current===context && row.isConnected && dialog.open && state.selectedRoomId===roomId;
        body.inert=true;
        try {
          check();
          if (!valid() || !voice?.joined || voice.roomId!==roomId)
            throw Error('Сначала подключись к этой голосовой комнате.');
          feedback.textContent='';
          if (!await window.MusicLists.prepareBroadcast(voice,valid)) return;
          const playback=owner || list.mine ? await window.MusicLists.forChannel(entries) : entries;
          check();
          if (!valid() || voice!==state.room || !voice.owlInvited) return;
          dialog.close();
          window.MusicLists.start({name:list.name,entries:playback},index,voice);
        } catch(e) {
          if (current===context) feedback.textContent=e.message;
        } finally {body.inert=false;}
      };
      const commit=async(change,after)=>{
        if (!panel.isConnected || current!==context || body.inert) return;
        const draft={entries:structuredClone(entries)};
        change(null,draft);
        // Only canonical public catalogue IDs leave the device, never access suffixes.
        const links=publicLinks(draft.entries);
        context.expanded.add(list.id);
        if (await perform(()=>Api.put(url+'/links',{links,revision:list.linksRevision}))) {
          const updated=body.querySelector('[data-list="'+list.id+'"] .music-link-editor');
          if (updated) after?.(updated);
        }
      };
      const edit=async(value,prompt,save)=>{
        const result=await askText(prompt,value,{maxlength:80});
        if (result && result!==value && panel.isConnected && current===context) save(result);
      };
      if (entries.length) {
        const play=smallButton('Включить для канала','primary music-action music-online-play',()=>launch(0));
        play.title='Включить онлайн-подборки в текущей голосовой комнате';
        play.prepend(window.OwlSurface.icon('play'));
        row.firstElementChild.after(play);
        row.after(feedback);
      }
      detail.append(message,...window.MusicLists.linkEditor({channel:true,editable:owner || list.mine,
        canAdd,canPlay,entries,launch,edit,commit,detail,message}));
      panel.append(summary,detail);
      panel.ontoggle=()=>{
        if (!panel.isConnected) return;
        if (panel.open) context.expanded.add(list.id);
        else context.expanded.delete(list.id);
      };
      return panel;
    }
    function render(lists) {
      const hub=hubById(hubId);
      const owner=state.me.id===hub.ownerId;
      const voice=state.room;
      const lead=voice?.roomId===roomId && state.selectedRoomId===roomId && window.ChannelOwl.allowed(voice);
      const playButton=list=>{
        const queued=!!voice.session.local.music;
        const btn=smallButton(queued?'В очередь':list.links?.length?'Включить файлы':'Включить для канала','music-action music-file-play',()=>perform(()=>play(list,list.tracks)));
        btn.prepend(window.OwlSurface.icon(queued?'list':'play'));
        return btn;
      };
      body.replaceChildren();
      const createLists=can(hub,PERMS.playlists);
      if (createLists) {
        const name=el('input',{placeholder:'Название плейлиста',maxLength:80,ariaLabel:'Название плейлиста'});
        const create=()=>perform(()=>Api.post(base,{name:name.value.trim()}));
        name.onkeydown=e=>{if(e.key==='Enter')create();};
        body.append(el('div',{className:'music-row'},name,smallButton('Создать плейлист','primary',create)));
      }
      if (createLists && window.desktop?.musicLibrary)
        body.append(importPicker(can(hub,PERMS.tracks)?lists:[]));
      if (!lists.length) body.append(note('Здесь пока нет плейлистов.'));
      if (can(hub,PERMS.tracks)) body.append(note('Загружай только свои треки или файлы с разрешением на распространение. Они хранятся на сервере. MP3, WAV, OGG, M4A до 25 МБ. До 20 треков и 64 МБ на список, 10 списков и 128 МБ на канал.'));
      if (!lead && lists.some(l=>l.tracks.length)) body.append(note('Для запуска файлов подключись к голосовой с правами ведущего.'));
      for (const list of lists) {
        const url=base+'/'+list.id;
        const row=el('div',{className:'music-row music-list-head'},el('b',{textContent:list.name}));
        if (list.tracks.length || !list.links?.length) row.append(note('Файлов · '+list.tracks.length));
        const box=el('section',{},row);
        box.dataset.list=list.id;
        if (lead && list.tracks.length) row.append(playButton(list));
        const actions=el('div',{className:'music-edit-actions'});
        if (can(hub,PERMS.tracks)) {
          const input=el('input',{type:'file',accept:'.mp3,.wav,.ogg,.m4a',hidden:true,multiple:true});
          input.onchange=()=>perform(async()=>{
            const items=Array.from(input.files);
            input.value='';
            if (items.length+list.tracks.length>20 || items.some(f=>!f.size||f.size>25*1024*1024)) throw Error('Проверь размер и количество файлов.');
            let result;
            for (const f of items) {
              check();
              status.textContent='Загрузка · '+f.name;
              result=await Api.upload('POST',url,new Blob([f.name,'\0',f],{type:'application/octet-stream'}));
            }
            return result;
          });
          const upload=smallButton('Добавить треки','music-action music-upload',()=>input.click());
          upload.prepend(window.OwlSurface.icon('plus'));
          actions.append(input,upload);
        }
        if (owner||list.mine) actions.append(remove(url,list.name));
        if (actions.childElementCount) row.append(actions);
        list.tracks.forEach((t,i)=>{
          const title=el(lead?'button':'span',{className:'music-file-name',textContent:t.name});
          if (lead) {
            const queued=!!voice.session.local.music;
            title.type='button';
            title.title=title.ariaLabel=(queued?'Добавить трек в очередь · ':'Начать с этого трека для всей комнаты · ')+t.name;
            title.onclick=()=>perform(()=>play(list,queued?[t]:list.tracks.slice(i)));
          }
          const line=el('div',{className:'music-row'},note(String(i+1).padStart(2,'0')),title);
          if (owner||list.mine||t.mine) line.append(remove(url+'/'+t.id,t.name));
          box.append(line);
        });
        const panel=linkPanel(list,url,owner,hub,row);
        if (panel) box.append(panel);
        body.append(box);
      }
    }
    reload();
  };
  return {refresh,canUpload:hub=>can(hub,PERMS.tracks)};
})();
