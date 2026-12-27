window.ChannelLibrary = (() => {
  const button=$('owl-library');
  const dialog=el('dialog',{id:'music-library',ariaLabel:'Плейлисты канала'});
  document.body.append(dialog);
  let current;
  function can(hub,bit) {
    if (!hub?.sovon?.music || !state.me) return false;
    const m=hub.members.find(x=>x.id===state.me.id);
    const role=hub.roles?.find(x=>x.id===m?.roleId);
    return !!m && (hub.ownerId===state.me.id || !!((m.musicPerms|role?.perms)&bit));
  }
  function refresh(hub) {
    button.classList.toggle('hidden',!hub?.sovon?.music);
    if (current && (!hub?.sovon?.music || hub.id!==current.hub || state.me?.id!==current.user || !hub.members.some(m=>m.id===current.user))) dialog.close();
  }
  dialog.onclose=()=>{ current=null; dialog.replaceChildren(); };
  button.onclick=()=>{
    if (dialog.open) return;
    const hubId=roomById(state.selectedRoomId)?.hubId;
    if (!hubById(hubId)?.sovon?.music) return;
    const guard=Api.sessionGuard();
    const context=current={hub:hubId,user:state.me.id};
    const base='/hubs/'+hubId+'/music';
    const note=textContent=>el('div',{className:'muted small',textContent});
    const status=note('Загрузка…');
    status.setAttribute('role','status');
    const body=el('div',{className:'music-body'});
    dialog.replaceChildren(el('header',{},el('h2',{textContent:'Плейлисты канала'}),smallButton('Закрыть','',()=>dialog.close())),
      note('Список видят все участники. Эфир слышат только в голосовой.'),status,body);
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
      if (!voice?.owlInvited || voice.roomId!==state.selectedRoomId || !window.ChannelOwl.allowed(voice) || voice.session.local.muted) throw Error('Войди в голосовую, включи микрофон и позови Совона.');
      const files=[];
      const headers={...Api.versionHeaders(),...await Api.deviceHeaders(),Authorization:'Bearer '+Api.token};
      for (const t of tracks) {
        check();
        if (state.room!==voice || !voice.owlInvited) throw Error('Подключение изменилось.');
        status.textContent='Подготовка трека '+(files.length+1)+' из '+tracks.length+'…';
        const res=await fetch(Api.base+'/api'+base+'/'+list.id+'/'+t.id+'?room='+voice.roomId,
          {headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
        if (!res.ok) throw Error('Не удалось получить трек. Проверь подключение и права.');
        const blob=await res.blob();
        files.push(new File([blob],t.name,{type:blob.type}));
      }
      check();
      dialog.close();
      await window.ChannelOwl.playLibrary(voice,files);
    }
    function remove(path,title) {
      const btn=smallButton('Удалить','danger-outline',()=>{
        if (btn.textContent==='Подтвердить') return perform(()=>Api.del(path));
        btn.textContent='Подтвердить';
        setTimeout(()=>{btn.textContent='Удалить';},4000);
      });
      btn.setAttribute('aria-label','Удалить '+title);
      return btn;
    }
    function render(lists) {
      const hub=hubById(hubId);
      const owner=state.me.id===hub.ownerId;
      const voice=state.room;
      const lead=voice?.owlInvited && voice.roomId===state.selectedRoomId && window.ChannelOwl.allowed(voice);
      body.replaceChildren();
      if (can(hub,PERMS.playlists)) {
        const name=el('input',{placeholder:'Название плейлиста',maxLength:80,ariaLabel:'Название плейлиста'});
        const create=()=>perform(()=>Api.post(base,{name:name.value.trim()}));
        name.onkeydown=e=>{if(e.key==='Enter')create();};
        body.append(el('div',{className:'music-row'},name,smallButton('Создать плейлист','primary',create)));
      }
      if (!lists.length) body.append(note('Здесь пока нет плейлистов.'));
      if (can(hub,PERMS.tracks)) body.append(note('Загружай только свои треки или файлы с разрешением на распространение. Они хранятся на сервере. MP3, WAV, OGG, M4A до 25 МБ. До 20 треков и 64 МБ на список, 10 списков и 128 МБ на канал.'));
      if (!lead && lists.length) body.append(note('Для запуска ведущий должен позвать Совона в голосовую.'));
      for (const list of lists) {
        const url=base+'/'+list.id;
        const row=el('div',{className:'music-row'},el('b',{textContent:list.name}),note(String(list.tracks.length)));
        const box=el('section',{},row);
        if (lead && list.tracks.length) row.append(smallButton('▶ В эфир','',()=>perform(()=>play(list,list.tracks))));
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
          row.append(input,smallButton('＋ Треки','',()=>input.click()));
        }
        if (owner||list.mine) row.append(remove(url,list.name));
        list.tracks.forEach((t,i)=>{
          const line=el('div',{className:'music-row'},note(String(i+1).padStart(2,'0')),el('span',{textContent:t.name}));
          if (lead) line.append(smallButton('В очередь','',()=>perform(()=>play(list,[t]))));
          if (owner||list.mine||t.mine) line.append(remove(url+'/'+t.id,t.name));
          box.append(line);
        });
        body.append(box);
      }
    }
    reload();
  };
  return {refresh,canUpload:hub=>can(hub,PERMS.tracks)};
})();
