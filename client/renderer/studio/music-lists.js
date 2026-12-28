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
  function start(list,index,voice) {
    if (!allowed(voice) || !list.entries[index]) return;
    if (voice && list.entries.slice(index).some(entry=>!playable(parse(entry),voice)))
      return toast('В подборке есть личные ссылки. Удали их из очереди для голосовой.');
    const guard=Api.sessionGuard();
    function go(i) {
      try { guard(); } catch { return; }
      if ((voice && !allowed(voice)) || !list.entries[i]) return;
      const item=parse(list.entries[i]);
      const sequence={list,index:i,go};
      window.OwlPlaylist.playListItem({...item,sequence},voice);
    }
    go(index);
  }

  let opened;
  async function open(voice=null,current=null,selected=null) {
    if (opened || !allowed(voice)) return;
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
    const note=textContent=>el('div',{className:'small muted',textContent});
    body.append(head,note(voice?'Плейлисты видны только тебе. В голосовой запустится общий плеер.':
      'Сохранено на этом устройстве. Музыку слышишь только ты.'),message,content);
    modal.append(body);
    document.body.append(modal);
    modal.onclose=()=>{clearInterval(check);opened=null;modal.remove();};
    modal.onclick=e=>{if(e.target===modal)close();};
    modal.showModal();
    const valid=()=>{
      try {guard();} catch {return false;}
      return modal.open && allowed(voice) && (!voice || state.selectedRoomId===voice.roomId);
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
        detail.querySelector('textarea').focus();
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
      function launch(i) {
        if (!valid()) return;
        if (entries.slice(i).some(entry=>!playable(parse(entry),voice))) {
          message.textContent='Среди следующих записей есть личные ссылки. Для эфира нужны публичные ссылки.';
          return;
        }
        close();
        start(list,i,voice);
      }
      const play=smallButton(voice?'Запустить в голосовой':'Воспроизвести','primary mix-play',()=>launch(0));
      play.disabled=!entries.length;
      const remove=smallButton('Удалить','mix-delete',()=>{
        remove.replaceWith(smallButton('Удалить плейлист?','danger',()=>commit(lists=>lists.splice(lists.findIndex(l=>l.id===selected),1))),
          smallButton('Отмена','',render));
      });
      const toolbar=el('div',{className:'mix-line'},play,
        smallButton('Переименовать','',()=>edit(list.name,'Название плейлиста',value=>commit((_,l)=>{l.name=value;}))),remove);
      const input=el('textarea',{rows:2,spellcheck:false,ariaLabel:'Ссылки на музыку',placeholder:'По одной ссылке на строку'});
      const add=urls=>{
        const batch=[];
        for (const raw of urls) {
          const item=window.MusicLinks.parse(raw);
          if (!item?.service) {
            message.textContent='Ссылка № '+(batch.length+1)+' не подходит. Вставь полный адрес из Яндекс Музыки, VK Музыки или Звука.';
            return;
          }
          batch.push({url:item.url,label:''});
        }
        if (!batch.length) return input.focus();
        commit((_,l)=>l.entries.push(...batch),()=>{
          detail.querySelector('.mix-rows')?.lastElementChild?.scrollIntoView({block:'nearest'});
        });
      };
      const buttons=el('div',{className:'mix-line'},
        smallButton('Добавить ссылки','mix-add',()=>add(input.value.trim().split(/\s+/).filter(Boolean))),
        current?.service && smallButton('＋ Текущая ссылка','mix-current',()=>add([current.url])));
      const rows=el('div',{className:'mix-rows'});
      const move=(from,to)=>{
        if (from===to || !entries[from] || !entries[to]) return;
        commit((_,l)=>l.entries.splice(to,0,l.entries.splice(from,1)[0]),()=>{
          const row=detail.querySelector('.mix-rows').children[to];
          row.scrollIntoView({block:'nearest'});
          row.querySelector('.mix-title').focus();
        });
      };
      let dragged;
      entries.forEach((entry,i)=>{
        const item=parse(entry);
        const label=title(entry);
        const launchRow=smallButton('','mix-title',()=>launch(i));
        launchRow.title='Начать отсюда · '+label;
        launchRow.append(window.OwlSurface.serviceBrand(item),el('span',{},el('b',{textContent:label}),
          note(!playable(item,true)?'Только для себя':entry.label?item.site:'Начать отсюда')));
        const action=(text,description,fn,disabled=false)=>{
          const b=smallButton(text,'',fn);
          b.title=b.ariaLabel=description;
          b.disabled=disabled;
          return b;
        };
        const row=el('div',{className:'mix-entry',draggable:true},
          el('span',{className:'muted',textContent:String(i+1)}),launchRow,
          action('↑','Выше',()=>move(i,i-1),!i),action('↓','Ниже',()=>move(i,i+1),i===entries.length-1),
          action('✎','Название записи',()=>edit(label,'Название записи',value=>commit((_,l)=>{l.entries[i].label=value;}))),
          action('×','Убрать из плейлиста',()=>commit((_,l)=>l.entries.splice(i,1))));
        row.ondragstart=e=>{dragged=i;e.dataTransfer.setData('text/plain',String(i+1));};
        row.ondragend=()=>{dragged=undefined;};
        row.ondragover=e=>{if(dragged!=null)e.preventDefault();};
        row.ondrop=e=>{e.preventDefault();move(dragged,i);};
        rows.append(row);
      });
      detail.replaceChildren(toolbar,note('Треки, альбомы и подборки Яндекс Музыки, VK Музыки и Звука'),input,buttons,
        el('b',{textContent:'Порядок воспроизведения · '+entries.length}),rows);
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
    const prev=smallButton('←','mix-prev',()=>go(index-1));
    const next=smallButton('→','mix-next',()=>go(index+1));
    prev.title=prev.ariaLabel='Предыдущая ссылка';
    next.title=next.ariaLabel='Следующая ссылка';
    prev.disabled=!index;
    next.disabled=index===list.entries.length-1;
    const here=el('b',{textContent:list.name+' · '+(index+1)+' / '+list.entries.length});
    box.append(el('div',{className:'mix-playing'},here,prev,next,!voice && edit));
  }
  function follow(item) {
    const seq=item?.sequence;
    if (!seq) return;
    const single=/(?:\/track\/|\/audio)(-?\d+(?:_\d+)?)(?:_[\w-]+)?$/.exec(item.url)?.[1];
    let started=false,previous,completed=false;
    return (s,play)=>{
      if (completed || s.auth || s.challenge || s.failed || s.denied || s.restoring || s.loading) return;
      const rows=s.queue || [];
      if (!started) {
        const index=single ? rows.findIndex(row=>row.id===single) : 0;
        if (!rows[index] || s.selecting) return;
        started=true;
        if (!s.playing || s.track!==rows[index].id) {
          play(rows[index].id,index);
          return;
        }
      }
      const changed=s.track && previous && s.track!==previous.track;
      const boundary=previous?.playing && previous.duration>=500 &&
        previous.position>=previous.duration-1100;
      // Do not advance on network stalls, an ordinary pause, or a stale timer.
      const ended=previous && (s.ended===previous.track || boundary && (changed ||
        !s.playing && !s.waiting && s.track===previous.track && s.position>=previous.duration-50));
      if (ended && previous.last) {
        completed=true;
        if (seq.index+1<seq.list.entries.length) seq.go(seq.index+1);
        else seq.finish?.();
        return true;
      }
      if (ended && !changed && !s.playing && previous.next && !s.selecting) {
        play(previous.next.id,previous.index+1);
        previous=null;
        return;
      }
      if (!s.waiting && s.track && rows.length) {
        const row=rows.find(r=>r.id===s.track && r.current) || rows.find(r=>r.id===s.track);
        if (row) previous={track:s.track,position:s.position,playing:s.playing,duration:s.duration || row.duration,
          index:rows.indexOf(row),next:rows[rows.indexOf(row)+1],
          last:single ? s.track===single : row===rows.at(-1)};
      }
    };
  }
  return {open,controls,follow};
})();
