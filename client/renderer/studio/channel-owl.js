window.ChannelOwl = (() => {
  const panel = $('owl-player'), pick = $('owl-pick'), files = $('owl-files');
  const pause = $('owl-pause'), next = $('owl-next'), end = $('owl-stop');
  const avatar = () => el('span', {className:'owl studio-owl-icon',ariaHidden:'true'});
  const {action,sourceTools}=window.OwlSurface;
  action($('owl-link'),'radio','Онлайн-эфир по ссылке');
  action($('owl-lists'),'lists','Мои плейлисты');
  action($('owl-tracks'),'list','Очередь');
  sourceTools(panel);
  let player, picking;
  function member(hub) {
    const row = el('button', { type:'button', className:'member-item owl-member',
      onclick:() => selectContact(null, {sovon:true}) }, avatar(),
      el('span', {className:'member-text'}, el('b', {textContent:'Совон'}),
        el('span', {className:'muted small', textContent:hub.sovon.music ? 'Помощник · музыка' : 'Помощник'})));
    return row;
  }
  function pane(hub) {
    const owner = hub.ownerId === state.me.id;
    const save = data => {
      for (const key of ['guestRole','djRole']) {
        if (data[key] && !hub.roles?.some(r=>r.id===data[key])) data[key] = 0;
      }
      return hubAction(Api.put('/hubs/'+hub.id+'/sovon',data));
    };
    const role = hub.sovon;
    const note = textContent => el('p',{className:'muted small',textContent});
    const block = el('div', {className:'owl-role'}, el('div', {className:'row'}, avatar(),
      el('h3', {textContent:'Совон · Помощник'})),
      note('Совон не получает ключи и историю комнаты. Настройки действуют на весь канал.'));
    if (role) {
      function group(title, description, fields) {
        const card = el('section',{},el('b',{textContent:title}),note(description));
        for (const [key,label] of fields) {
          const check = el('input',{type:'checkbox', name:key, checked:role[key], disabled:!owner});
          check.onchange = async () => {
            const update = {...role,[key]:check.checked};
            if (!update.replies) update.cloud = update.adminOnly = false;
            if (!update.adminOnly) update.guestRole = 0;
            if (!update.music && !update.playlists) {
              update.djRole = 0;
              update.djEveryone = false;
            }
            block.inert = true;
            if (!await save({...update,enabled:true})) check.checked = role[key];
            block.inert = false;
          };
          card.append(el('label',{},check,label));
        }
        block.append(card);
        return card;
      }
      function delegate(card,key,title) {
        const everyone = key === 'djRole' ? role.djEveryone : !role.adminOnly;
        const select = el('select',{disabled:!owner,ariaLabel:title,name:key},
          new Option('Только администрация','0'), new Option('Для всех','all'));
        for (const r of hub.roles || []) select.append(new Option(r.name,String(r.id)));
        select.value = everyone ? 'all' : String(role[key] || 0);
        if (!select.value) select.value = '0';
        const previous = select.value;
        select.onchange = async () => {
          block.inert = true;
          const all = select.value === 'all';
          const update = {...role,enabled:true,[key]:all ? 0 : Number(select.value)};
          if (key === 'djRole') update.djEveryone = all;
          else update.adminOnly = !all;
          if (!await save(update)) select.value = previous;
          block.inert = false;
        };
        card.append(el('div',{className:'owl-delegate'},el('span',{textContent:title}),select),
          note('Если выбрана роль, доступ есть у неё и у администрации канала.'));
      }
      const questions = group('Вопросы в комнатах','Упомяни @Совон. Перед отправкой клиент покажет, куда попадёт вопрос. Ответ увидят участники комнаты.',[
        ['replies','Отвечать на @Совон'],
        ...(role.replies ? [['cloud','Разрешить внешний ИИ для свободного диалога']] : [])
      ]);
      if (role.replies) delegate(questions,'guestRole','Кто может спрашивать');
      const audio = group('Голосовые комнаты','Ведущему нужно право говорить. Файлы звучат до выхода или отключения микрофона. Ведущий синхронизирует YouTube или предлагает открыть музыку на сайте сервиса. Каждый слушает со своего аккаунта.',[
        ['music','Проигрывать файлы ведущего'],['playlists','Разрешить онлайн-эфир и музыкальные приглашения']
      ]);
      if (role.music || role.playlists) delegate(audio,'djRole','Кто может вести эфир');
      const filter = group('Модерация','Клиент сворачивает подозрительные сообщения после расшифровки. Их можно раскрыть. Удалять чужие сообщения могут только модераторы с нужными правами.',[
        ['links','Скрывать сообщения со ссылками'],['repeats','Скрывать третье и следующие повторы за минуту']
      ]);
      const words = el('input',{type:'text',placeholder:'Слова или фразы через запятую',value:role.words,maxLength:500,disabled:!owner,ariaLabel:'Стоп-слова'});
      const edit = el('div',{className:'owl-words'},words);
      if (owner) edit.append(smallButton('Сохранить','',async () => {
        block.inert = true;
        await save({...role,enabled:true,words:words.value.trim()});
        block.inert = false;
      }));
      filter.append(edit,note('До 30 фраз по 48 символов, всего до 500. Список виден участникам. Очисти поле, чтобы отключить фильтр слов.'));
    }
    if (!owner) block.append(note('Только создатель канала может изменить эту роль.'));
    else block.append(role ? smallButton('Убрать из канала','danger-outline',()=>save({enabled:false})) :
      smallButton('Добавить в канал','primary',()=>save({enabled:true,replies:true})));
    return [block];
  }
  function leader(hub,delegate) {
    const member = hub.members.find(m => m.id === state.me.id);
    return hub.ownerId === state.me.id || !!member?.manager || hub.roles?.some(r => r.id === member?.roleId && (r.id === delegate || (r.perms & PERMS.admin)));
  }
  function allowed(voice, key = 'music') {
    const room = roomById(voice?.roomId);
    const hub = room && hubById(room.hubId);
    return !!(voice?.joined && !voice.reconnecting && hub?.sovon?.[key] && can(room, PERMS.speak) && (hub.sovon.djEveryone || leader(hub,hub.sovon.djRole)));
  }
  function dismiss() {
    if (state.room) state.room.owlInvited = false;
    window.OwlPlaylist.close();
    stop();
    refresh();
  }
  $('owl-invite').onclick = async () => {
    const v = state.room;
    if (!v) return;
    if (v.owlInvited) return dismiss();
    const online = !allowed(v);
    if (!allowed(v,online?'playlists':'music')) return;
    try {
      const result = await Api.post('/hubs/'+roomById(v.roomId).hubId+'/sovon/music',{room:v.roomId,online});
      if (result.allowed && v === state.room && state.selectedRoomId === v.roomId) v.owlInvited = true;
      refresh();
    } catch (e) {toast(e.message);}
  };
  let listenerOwl;
  function refresh() {
    const voice = state.room;
    const hosts = voice?.joined && !voice.reconnecting && state.selectedRoomId === voice.roomId && !player ? voice.owlHosts || [] : [];
    const gains = $('owl-gains');
    $('owl-live').classList.toggle('hidden',!hosts.length);
    if (hosts.length) {
      listenerOwl ??=window.SovonCompanion?.room($('owl-live').querySelector('img'),'soundtrack');
      listenerOwl?.play(hosts.some(id=>!voice.owlPaused?.has(id)));
    } else {
      listenerOwl?.remove();
      listenerOwl=null;
    }
    const signature=hosts.map(id=>id+':'+!!voice.owlPaused?.has(id)).join(',');
    if (gains.dataset.hosts !== signature) {
      gains.dataset.hosts = signature;
      gains.replaceChildren(...hosts.flatMap((id,i)=>[
        action(smallButton('','owl-room-toggle',()=>{
          if (state.room!==voice || !voice.joined || voice.reconnecting) return;
          socket?.send({type:'room:transport',roomId:voice.roomId,host:id,local:true,playing:!!voice.owlPaused?.has(id)});
        }),voice.owlPaused?.has(id)?'play':'pause',voice.owlPaused?.has(id)?'Продолжить для всех':'Пауза для всех'),
        volumeSlider('Музыка и голос ведущего ' + (i + 1), 'volume:'+id, v => state.room?.session.setVolume(id,v))
      ]));
    }
    const active = allowed(voice);
    if (player && (!active || player.voice !== voice || voice.session.local.muted)) return stop();
    const online = allowed(voice,'playlists');
    if (voice && !active && !online) voice.owlInvited = false;
    const invited = !!voice?.owlInvited;
    action($('owl-invite'),invited?'power':'headphones',invited?'Отпустить Совона и закрыть плеер':'Позвать Совона в голосовую');
    const selected=roomById(state.selectedRoomId);
    const hub=selected && hubById(selected.hubId);
    window.ChannelLibrary?.refresh(hub);
    const upload=active && window.ChannelLibrary?.canUpload(hubById(roomById(voice.roomId).hubId));
    if (player?.localFiles && !upload) return stop();
    pick.classList.toggle('hidden',!upload || !invited);
    $('owl-link').classList.toggle('hidden',!online || !invited);
    $('owl-lists').classList.toggle('hidden',!online || !invited || !window.desktop?.musicLibrary);
    window.OwlPlaylist.refresh(voice);
    panel.classList.toggle('hidden', !(active || online) || state.selectedRoomId !== voice?.roomId);
    panel.classList.toggle('playing',!!player);
    $('owl-deck').classList.toggle('hidden',!player);
    $('owl-intro').classList.toggle('hidden',!!player);
    $('owl-intro').textContent = !invited ? 'Музыка для этой голосовой' : 'Музыка и видео — для всех в этой голосовой';
    next.disabled = !player?.queue.length;
    action(pick,'add',player?'Добавить треки в очередь':'Свои треки · до 20 файлов по 25 МБ');
    const tracks = player ? [...player.past,player.file,...player.queue] : [];
    window.OwlDeck.queue('owl',tracks,player?.past.length,i=>advance(player,false,i));
    if (!player) return;
    $('owl-prev').disabled = !player.past.length;
    $('owl-number').textContent = 'В ГОЛОСОВОЙ    ·    '+(player.past.length+1)+' / '+(player.past.length+player.queue.length+1);
    pause.setAttribute('aria-label',player.audio.paused ? 'Продолжить' : 'Пауза');
    pause.title = pause.ariaLabel;
    pause.classList.toggle('paused',player.audio.paused);
    window.OwlDeck.update(player);
  }
  function stop() {
    const p = player;
    if (!p) return;
    player = null;
    const local = p.voice.session.local;
    if (local.music === p) local.music = null;
    window.OwlDeck.clear();
    p.companion?.remove();
    p.audio.onplaying = p.audio.onpause = p.audio.onwaiting = null;
    p.audio.onended = p.audio.onerror = p.audio.ontimeupdate = p.audio.onloadedmetadata = null;
    p.audio.pause();
    p.audio.removeAttribute('src');
    if (p.url) URL.revokeObjectURL(p.url);
    p.track.stop();
    void p.ctx.close().catch(()=>{});
    if (!local.closed) local.onChange('mic');
    if (state.room === p.voice && !local.closed) sendRoomState();
    refresh();
  }
  async function advance(p,back = false,jump = null) {
    if (!p || player !== p) return;
    if (jump !== null) {
      const all=[...p.past,p.file,...p.queue];
      if (!all[jump]) return;
      p.past=all.slice(0,jump);
      p.queue=all.slice(jump);
    } else if (back) {
      if (!p.past.length) return;
      p.queue.unshift(p.past.pop(),p.file);
    } else if (p.url) p.past.push(p.file);
    if (!p.queue.length) return stop();
    const file = p.file = p.queue.shift();
    p.audio.pause();
    if (p.url) URL.revokeObjectURL(p.url);
    p.url = URL.createObjectURL(file);
    p.audio.src = p.url;
    refresh();
    try {
      await p.audio.play();
      if (p === player && p.file === file) refresh();
    } catch {
      if (p === player && p.file === file) { stop(); toast('Не удалось воспроизвести файл. Проверь формат аудио.'); }
    }
  }
  pick.onclick = () => {
    if (!state.room?.owlInvited) return;
    if (state.room.session.local.muted) return toast('Для передачи музыки нужен включённый микрофон.');
    picking = state.room;
    files.click();
  };
  files.onchange = async () => {
    const voice = picking;
    const queue = Array.from(files.files);
    files.value = '';
    return startTracks(voice,queue);
  };
  async function startTracks(voice,queue,library=false) {
    if (!queue.length || !voice?.owlInvited || voice !== state.room || !allowed(voice)) return;
    if (queue.length + (player ? player.past.length + player.queue.length + 1 : 0) > 20 ||
        queue.some(f => f.size > 25*1024*1024 || !/\.(mp3|wav|ogg|m4a)$/i.test(f.name))) {
      toast('Выбери до 20 треков MP3, WAV, OGG или M4A по 25 МБ.'); return;
    }
    const local = voice.session.local;
    if (local.muted || !local.tracks.mic) return;
    const hub = roomById(voice.roomId).hubId;
    if (!library && !window.ChannelLibrary.canUpload(hubById(hub))) return;
    pick.disabled = true;
    const previous = player;
    let ctx;
    try {
      const result = await Api.post('/hubs/'+hub+'/sovon/music', {room:voice.roomId});
      if (!result.allowed || voice !== state.room || !voice.owlInvited || !allowed(voice) || local.muted || local.closed || player !== previous) return;
      if (!library && !window.ChannelLibrary.canUpload(hubById(hub))) return;
      if (player) { player.localFiles ||= !library; player.queue.push(...queue); refresh(); return; }
      if ($('owl-listen').children.length) window.OwlPlaylist.close();
      window.OwlOnline.endShared();
      ctx = new AudioContext();
      if (state.settings.speakerId && ctx.setSinkId) await ctx.setSinkId(state.settings.speakerId);
      await ctx.resume();
      if (voice !== state.room || !voice.owlInvited || !allowed(voice) || local.muted || local.closed ||
          player!==previous || (!library && !window.ChannelLibrary.canUpload(hubById(hub)))) { await ctx.close(); return; }
      const audio = new Audio();
      const mixed = ctx.createMediaStreamDestination();
      const gain = ctx.createGain();
      const broadcast=ctx.createGain();
      broadcast.gain.value=0.28;
      const source=ctx.createMediaElementSource(audio);
      source.connect(broadcast).connect(mixed);
      source.connect(gain);
      gain.connect(ctx.destination);
      // The microphone feeds the room only. Never connect it to local playback.
      ctx.createMediaStreamSource(new MediaStream([local.tracks.mic])).connect(mixed);
      const p = player = local.music = {voice, queue, ctx, audio, gain, localFiles:!library, past:[], file:queue[0], track:mixed.stream.getAudioTracks()[0], stop};
      window.OwlDeck.bind(p);
      p.companion=window.SovonCompanion?.room(panel.querySelector('.owl-actions img'),'soundtrack');
      audio.onwaiting=()=>p.companion?.play(false);
      audio.onplaying = audio.onpause = () => {
        p.companion?.play(!audio.paused);
        if (p === player && state.room === voice) sendRoomState();
      };
      audio.onended = () => advance(p);
      audio.onerror = () => { if (p === player) { stop(); toast('Не удалось прочитать аудиофайл.'); } };
      local.onChange('mic');
      await advance(p);
    } catch {
      if (ctx && player?.ctx === ctx) stop();
      else if (ctx) void ctx.close().catch(()=>{});
      toast('Не удалось запустить музыку. Проверь подключение и права в комнате.');
    } finally { pick.disabled = false; }
  }
  $('owl-prev').onclick = () => advance(player,true);
  next.onclick = () => advance(player);
  pause.onclick = async () => {
    const p = player;
    if (!p) return;
    if (!p.audio.paused) p.audio.pause();
    else try { await p.audio.play(); } catch { if (p === player) stop(); }
    refresh();
  };
  end.onclick = stop;
  function transport(playing) {
    if (player && player.voice===state.room && playing===player.audio.paused && !player.audio.ended) pause.click();
  }
  return { transport, member, pane, refresh, stop, leader, allowed, dismiss, playLibrary:(voice,tracks)=>startTracks(voice,tracks,true) };
})();
