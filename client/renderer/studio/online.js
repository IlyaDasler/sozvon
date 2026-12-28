// A room controls the transport, never another client's volume or private playlist.
// Third-party code stays inside its sandboxed frame, outside the trusted renderer.
window.OwlOnline = (() => {
  const origin='https://www.youtube-nocookie.com';
  const videoId=/^[A-Za-z0-9_-]{11}$/;
  let active, target, pending, timeout, muted=false, ignored=false;
  const resumeBar=$('owl-resume');
  const inviteBar=$('owl-offer');
  let incoming, expiry;
  function refreshInvite(voice) {
    inviteBar.classList.toggle('hidden',!incoming || incoming.hidden || voice!==incoming.voice || !voice.joined || state.selectedRoomId!==voice.roomId);
    resumeBar.classList.toggle('hidden',!target || !ignored || state.selectedRoomId!==voice?.roomId);
  }
  let shared;
  function requestPlayback(voice,source) {
    if (!source || voice!==state.room || !voice.joined || voice.reconnecting || source.host===state.me.id) return;
    socket?.send({type:'room:transport',roomId:voice.roomId,host:source.host,playing:!source.playing,
      resource:source.resource || '',track:source.track || '',video:source.resource?'':source.video});
  }
  function applySelection(voice,msg) {
    const p=shared;
    if (!p || p.viewer || !p.sent || p.voice!==voice || !voice.joined || !voice.owlInvited ||
        p.resource!==msg.resource || p.track!==msg.track || p.track===msg.next ||
        !window.ChannelOwl.allowed(voice,'playlists') || !window.MusicLinks.validTrack(p.resource.slice(5),msg.next)) return;
    p.surface.selectTrack(msg.next);
  }
  function applyPlayback(voice,msg) {
    if (!voice.joined || typeof msg.playing!=='boolean') return;
    if (msg.local) return window.ChannelOwl.transport(msg.playing);
    const p=shared;
    if (p && !p.viewer && p.voice===voice && p.resource===msg.resource && (p.track || '')===msg.track && p.sent) {
      window.desktop.musicPageClock(p.id,{action:'transport',track:msg.track,playing:msg.playing,muted}).catch(()=>{});
      return;
    }
    const a=active;
    if (!a || a.viewer || !a.ready || a.voice!==voice || !a.sent || a.video!==(msg.resource || msg.video)) return;
    if (a.film) {
      if (!msg.playing) a.frame.pause();
      else a.frame.play().catch(()=>toast('Нажми ▶ для продолжения эфира.'));
    } else command(a,msg.playing?'playVideo':'pauseVideo');
  }
  function endShared(notify=true) {
    const p=shared;
    if (!p) return;
    shared=null;
    clearInterval(p.timer);
    clearTimeout(p.edge);
    p.surface?.remove();
    window.desktop.closeMusicPage(p.id,p.surface?.handoff);
    if (p.viewer) p.button.parentElement?.querySelector('.owl-close')?.removeAttribute('hidden');
    else window.OwlSurface.broadcasting(p.button,false);
    window.OwlSurface.action(p.button,'play',p.label);
    p.button.disabled=false;
    p.hint.textContent=p.text;
    if (!p.viewer && notify && p.sent && state.room===p.voice && p.voice.joined && !p.voice.reconnecting)
      socket?.send({type:'room:online',roomId:p.voice.roomId,stop:true});
  }
  async function together(voice,item,button,hint,viewer=false) {
    if (shared?.button===button) return endShared();
    if (!item) return toast('Эта ссылка не подходит для общего плеера.');
    if (voice!==state.room || !voice?.joined || voice.reconnecting ||
        (!viewer && (!voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists'))) ||
        (viewer && incoming?.resource!=='sync:'+item.resource)) return;
    if (!window.desktop?.musicPageClock || !(item?.resource || item?.publicCopy)) return toast('Обнови настольное приложение для совместного плеера.');
    endShared();
    if (!viewer) window.ChannelOwl.stop();
    window.OwlPlaylist.closePersonal();
    window.OwlPlaylist.closeEmbed();
    window.PersonalPlayer.close();
    const id=crypto.randomUUID();
    const p=shared={id,voice,viewer,button,hint,label:button.ariaLabel || button.textContent,text:hint.textContent,resource:'sync:'+(item.resource || item.publicCopy)};
    const catalogue=/^sync:(ya|zv|vk):/.test(p.resource);
    window.OwlSurface.action(button,'busy','Открываю…');
    button.disabled=true;
    const opened=window.desktop.openMusicPage(item.url,{id,viewer,resource:item.resource || item.publicCopy}).catch(()=>false);
    p.surface=window.OwlSurface.mount(button.closest('.owl-playlist,#owl-offer'),id,{url:item.url,viewer,voice,stop:()=>endShared(),sequence:viewer?undefined:item.sequence,website:!!item.website,
      catalogue,roomToggle:()=>requestPlayback(voice,incoming),control:async(action,details)=>{
        if (p!==shared || !voice.joined || voice.reconnecting || voice!==state.room) return;
        if (viewer) {
          if (!catalogue || action!=='pick' || !p.linked || incoming?.resource!==p.resource ||
              !incoming.track || incoming.track===details.track ||
              !window.MusicLinks.validTrack(item.resource,details.track)) return;
          socket?.send({type:'room:pick',roomId:voice.roomId,host:incoming.host,
            resource:p.resource,track:incoming.track,next:details.track});
          return {changed:true};
        }
        if (!voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists')) return;
        return window.desktop.musicPageClock(id,{...details,action,muted});
      }});
    const ok=await opened;
    if (shared!==p) return;
    if (!ok) {
      endShared();
      return toast('Не удалось открыть совместный плеер. Проверь доступ к странице.');
    }
    button.disabled=false;
    if (viewer) {
      button.parentElement?.querySelector('.owl-close')?.setAttribute('hidden','');
      window.OwlSurface.action(button,'close','Отключиться от эфира');
    }
    else window.OwlSurface.broadcasting(button,true);
    p.start=performance.now();
    async function tick() {
      if (p!==shared) return;
      if (p.busy) {
        if (performance.now()-p.busy>8000) endShared();
        return;
      }
      if (voice!==state.room || !voice.joined || voice.reconnecting ||
          (viewer ? incoming?.resource!==p.resource : !voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists'))) return endShared();
      const now=performance.now();
      if (!viewer && p.sent && now-(p.ack || p.sent)>15000) {
        endShared();return toast('Комната не подтвердила эфир.');
      }
      const cmd=viewer?{muted,track:incoming.track,playing:incoming.playing,position:Math.min(86500000,Math.round(incoming.position+(incoming.playing?now-incoming.at:0)))}:{muted};
      let sample;
      if (catalogue) cmd.volume=p.surface.volume;
      p.busy=now;
      try {sample=await window.desktop.musicPageClock(id,cmd);} catch {}
      p.busy=false;
      if (p!==shared) return;
      if (viewer && incoming?.resource!==p.resource) return endShared();
      // A room event may arrive while the provider processes the previous
      // command. Never paint a fresh track or pause over a stale response.
      if (viewer && (cmd.track!==incoming.track || cmd.playing!==incoming.playing)) return;
      if (!sample) return endShared();
      if (viewer && !catalogue && typeof sample.viewerRequest==='boolean' && sample.viewerRequest!==incoming.playing)
        requestPlayback(voice,incoming);
      p.linked=viewer && catalogue && sample.linked===true && !sample.waiting && sample.track===incoming.track;
      if (p.surface.update(viewer ? {...sample,linked:p.linked,roomPlaying:incoming.playing,before:incoming.before,after:incoming.after} : sample)) return;
      if (viewer && catalogue && sample.waiting && !sample.auth && !sample.challenge) {
        hint.textContent=sample.unmatched?'Жду выбора трека у ведущего.':sample.selecting?'Переключаю трек…':'Ищу трек ведущего. Проверь доступ к записи.';
        return;
      }
      const embedded=item.playerUrl || item.vkVideo;
      if (embedded && !viewer && !sample.auth && !sample.challenge && sample.waiting && !p.sent) {
        // Invite viewers as soon as the public embed opens, even before Play.
        sample={playing:false,position:0};
      }
      if (!viewer && (catalogue || embedded) && p.sent && sample.waiting && !sample.auth && !sample.challenge) {
        // Keep listeners connected through a provider's transient media reload.
        p.gap ??= now;
        if (embedded || now-p.gap<12000) {
          hint.textContent=embedded?'Нажми ▶ на видео. Если оно не загрузилось, нажми «Повторить».':'Жду загрузки следующего трека…';
          if (p.playing || now-p.last>3500) {
            p.last=now;p.playing=false;
            socket?.send({type:'room:online',roomId:voice.roomId,hub:roomById(voice.roomId)?.hubId,
              resource:p.resource,video:'',track:p.track,position:p.position,playing:false});
          }
          return;
        }
      } else p.gap=null;
      if (sample.waiting) {
        hint.textContent=sample.failed?'Страница не загрузилась. Нажми «Повторить».':sample.restoring?'Возвращаю запись…':catalogue ? (sample.auth?'Войди через настройки «Музыкальные сервисы».':sample.challenge?'Пройди проверку сервиса.':sample.queue?.length?'Выбери трек в очереди.':sample.loading?'Загружаю сервис…':sample.denied?'VK ограничил доступ к плейлисту.':'Проверяю доступ к трекам.') : sample.challenge?'Пройди проверку здесь или выбери «Окно проверки».':sample.auth?'Заверши вход на странице сервиса.':now-p.start<8000?'Выбери трек или видео и нажми ▶ в плеере.':'Плеер не найден. Запусти запись на странице. Если она защищена или не поддерживается, общий режим недоступен.';
        if (p.sent && !viewer) {
          socket?.send({type:'room:online',roomId:voice.roomId,stop:true});
          p.sent=p.ack=p.last=0;
        }
        return;
      }
      if (viewer) {
        hint.textContent=sample.blocked?(catalogue?'Сервис не запустил трек. Проверь доступ к записи.':'Нажми ▶ в плеере, чтобы разрешить звук.'):incoming.playing?'Общий плеер · Пауза для всех':'Общая пауза · Можно продолжить';
        return;
      }
      hint.textContent=!p.ack?'Подключаю комнату…':sample.playing?'Идёт эфир · Пауза общая':'Общая пауза · Нажми ▶ в плеере';
      const track=catalogue && window.MusicLinks.validTrack(p.resource.slice(5),sample.track)?sample.track:'';
      if (catalogue && !track) {
        hint.textContent='Жду выбранный трек от сервиса…';
        if (!p.sent || !p.track) return;
        if (!p.playing && now-p.last<3500) return;
        p.last=now;p.playing=false;
        socket?.send({type:'room:online',roomId:voice.roomId,hub:roomById(voice.roomId)?.hubId,
          resource:p.resource,video:'',track:p.track,position:p.position,playing:false});
        return;
      }
      let index=track ? sample.queue?.findIndex(row=>row.id===track && row.current) ?? -1 : -1;
      if (track && index<0) index=sample.queue?.findIndex(row=>row.id===track) ?? -1;
      const before=index>0 ? sample.queue[index-1].id : '';
      const after=index>=0 ? sample.queue[index+1]?.id || '' : '';
      if (p.last && p.track===track && p.before===before && p.after===after && now-p.last<4000 && p.playing===sample.playing &&
          Math.abs(sample.position-p.position-(sample.playing?now-p.last:0))<1200) return;
      if (!p.sent) p.sent=now;
      p.before=before;p.after=after;
      p.last=now;p.track=track;p.position=sample.position;p.playing=sample.playing;
      socket?.send({type:'room:online',roomId:voice.roomId,hub:roomById(voice.roomId)?.hubId,
        resource:p.resource,video:'',track,before,after,position:p.position,playing:p.playing});
    }
    async function poll() {
      if (p.busy) return tick();
      clearTimeout(p.edge);
      await tick();
      if (shared===p && p.surface.nearEnd) p.edge=setTimeout(poll,100);
    }
    p.timer=setInterval(poll,420);
    poll();
  }
  function receiveShared(voice,next) {
    const item=window.MusicLinks.fromResource(next.resource.slice(5));
    if (!item || !(item.vkVideo || item.service || item.website) || next.video || !Number.isSafeInteger(next.position) ||
        next.position<0 || next.position>86500000 || typeof next.playing!=='boolean') return;
    if (next.track && !window.MusicLinks.validTrack(item.resource,next.track)) return;
    if (next.host===state.me.id) {
      if (shared && !shared.viewer && shared.resource===next.resource) shared.ack=performance.now();
      return;
    }
    if (!incoming || incoming.host!==next.host || incoming.resource!==next.resource) {
      clearIncoming();
      incoming={voice,host:next.host,resource:next.resource};
      const hint=el('span',{textContent:item.playerUrl?(item.site==='RUTUBE'?'RUTUBE':'Mover')+' · Совместный просмотр':item.website?'Открыть '+item.url+' в плеере? Сайт увидит подключение.':item.site+' · Общая пауза'});
      const join=smallButton(item.playerUrl?'Смотреть вместе':'Подключиться','owl-sync-join',()=>together(voice,item,join,hint,true));
      // Only canonical provider links may connect automatically. Never auto-load
      // an arbitrary site supplied by another participant.
      if (item.service || item.vkVideo || item.playerUrl) incoming.autoJoin={join,hint};
      inviteBar.replaceChildren(hint,join,smallButton('Скрыть','owl-close',()=>{
        if (shared?.viewer) endShared();
        incoming.hidden=true;refreshInvite(voice);
      }));
      window.OwlSurface.toolbar(inviteBar);
    }
    Object.assign(incoming,{track:next.track || '',before:next.before,after:next.after,playing:next.playing,position:next.position,at:performance.now()});
    refreshInvite(voice);
    if (incoming.autoJoin && !incoming.hidden && !shared && window.desktop?.musicPageClock) {
      const {join,hint}=incoming.autoJoin;
      incoming.autoJoin=null;
      together(voice,item,join,hint,true);
    }
    clearTimeout(expiry);
    expiry=setTimeout(clearIncoming,18500);
  }
  function clearIncoming() {
    if (shared?.viewer) endShared();
    clearTimeout(expiry);
    if (incoming) window.OwlPlaylist.endOffer(incoming.resource);
    incoming=null;
    inviteBar.replaceChildren();
    inviteBar.classList.add('hidden');
  }
  function receiveInvite(voice,next) {
    const item=window.MusicLinks.fromResource(next.resource);
    if (!item || next.video || next.position!==0 || next.playing!==false) return;
    if (next.host===state.me.id) return;
    if (!incoming || incoming.host!==next.host || incoming.resource!==next.resource) {
      clearIncoming();
      incoming={voice,host:next.host,resource:next.resource};
      // Never load another participant's URL automatically. Rebuild a known catalogue link locally.
      inviteBar.replaceChildren(el('span',{textContent:item.site+(item.vkVideo?' · Ведущий приглашает посмотреть. У каждого своя пауза.':' · Ведущий предлагает послушать. Запусти у себя.')}),
        el('a',{href:item.url,rel:'noopener noreferrer',target:'_blank',textContent:'Открыть на сайте ↗'}),
        smallButton('Скрыть','',()=>{ incoming.hidden=true; refreshInvite(voice); }));
      if (item.vkVideo) inviteBar.querySelector('span').after(smallButton('Смотреть здесь','owl-watch-vk',()=>{
        if (incoming?.resource!==item.resource || voice!==state.room) return;
        window.OwlPlaylist.watchOffer(voice,item);
        incoming.hidden=true;
        refreshInvite(voice);
      }));
    }
    refreshInvite(voice);
    clearTimeout(expiry);
    expiry=setTimeout(clearIncoming,18500);
  }
  function restoreOffer(resource) {
    if (incoming?.resource===resource) {
      incoming.hidden=false;
      refreshInvite(state.room);
    }
  }
  const offer=()=>refreshInvite(state.room);
  resumeBar.querySelector('button').onclick=()=>{
    if (!target || !state.room?.joined) return;
    ignored=false;
    offer();
    window.OwlPlaylist.watch(state.room,target.video);
  };
  function send(p,stop=false) {
    if (p.voice!==state.room || !p.voice.joined || p.voice.reconnecting || p.viewer) return;
    if (stop) {
      if (p.sent) socket?.send({type:'room:online',roomId:p.voice.roomId,stop:true});
      return;
    }
    if (!p.video || !window.ChannelOwl.allowed(p.voice,'playlists') || !p.voice.owlInvited) return;
    const now=performance.now();
    const position=Math.round(p.position+(p.playing ? now-p.at : 0));
    const last=p.sent;
    if (last && last.video===p.video && last.playing===p.playing &&
        now-last.time<5000 && Math.abs(position-last.position-(last.playing?now-last.time:0))<1100) return;
    if (last && now-last.time<350) return;
    p.sent={video:p.video,position,playing:p.playing,time:now};
    socket?.send({type:'room:online',roomId:p.voice.roomId,hub:roomById(p.voice.roomId)?.hubId,
      ...(p.film?{resource:p.video,video:''}:{video:p.video}),position,playing:p.playing});
  }
  function post(p,message) {
    if (p===active) p.frame.contentWindow?.postMessage(JSON.stringify({...message,id:p.id,channel:'widget'}),origin);
  }
  const command=(p,func,...args)=>post(p,{event:'command',func,args});
  function viewerPlayback(p,playing) {
    if (p!==active || !p.viewer || !target || p.video!==target.video || target.playing===playing) return;
    if (p.pending?.playing===playing && performance.now()<p.pending.until) return;
    p.pending={playing,video:p.video,until:performance.now()+2200};
    requestPlayback(p.voice,target);
  }
  function sync(p) {
    if (!p.viewer || !target || !p.ready || p.voice!==state.room) return;
    const now=performance.now();
    if (p.pending && p.pending.video===target.video && p.pending.playing!==target.playing &&
        now<p.pending.until) return;
    p.pending=null;
    const seconds=(target.position+(target.playing ? now-target.received : 0))/1000;
    if (p.film) {
      const frame=p.frame;
      if (p.video!==target.video || frame.readyState<1 || frame.error) return;
      if (Math.abs(frame.currentTime-seconds)>1 && !frame.seeking) frame.currentTime=Math.min(frame.duration || seconds,seconds);
      if (target.playing && frame.paused && !p.blocked && !frame.ended) {
        frame.play().catch(err=>{
          if (p!==active || err.name==='AbortError') return;
          p.blocked=true;
          toast('Нажми ▶ в плеере, чтобы подключиться к просмотру.');
        });
      }
      if (!target.playing && !frame.paused) frame.pause();
      if (muted) frame.muted=true;
      return;
    }
    if (p.video!==target.video || (p.loaded && p.loaded!==target.video)) {
      p.loaded=null;
      p.video=target.video;
      command(p,target.playing?'loadVideoById':'cueVideoById',p.video,seconds);
    } else {
      const current=(p.position+(p.playing?now-p.at:0))/1000;
      if (Math.abs(current-seconds)>1.4 && p.status!==3) {
        p.seeking=true;
        clearTimeout(p.seekTimer);
        p.seekTimer=setTimeout(()=>{p.seeking=false;},650);
        command(p,'seekTo',seconds,true);
      }
      if (target.playing && !p.playing && p.status!==3) command(p,'playVideo');
      if (!target.playing && p.playing) command(p,'pauseVideo');
    }
    if (muted) command(p,'mute');
  }
  function onMessage(e) {
    const p=active;
    if (!p || p.film || e.origin!==origin || e.source!==p.frame.contentWindow || typeof e.data!=='string' || e.data.length>131072) return;
    let msg;
    try {msg=JSON.parse(e.data);} catch {return;}
    if (!msg || !['initialDelivery','infoDelivery','onReady','onStateChange','onError','onAutoplayBlocked'].includes(msg.event)) return;
    if (msg.event==='onError') {
      toast('YouTube не разрешил воспроизведение. Проверь доступность видео.');
      if (!p.viewer) {send(p,true);p.sent=null;p.video=null;}
      return;
    }
    if (msg.event==='onAutoplayBlocked') return toast('Нажми ▶ в плеере YouTube, чтобы слушать эфир.');
    const info=msg.info;
    const status=msg.event==='onStateChange'?info:info?.playerState;
    const wasPlaying=p.playing, known=p.ready && p.video===target?.video;
    if (typeof status==='number') {
      if (p.playing) p.position+=performance.now()-p.at;
      p.at=performance.now();
      p.status=status;
      p.playing=status===1;
    }
    if (Number.isFinite(info?.currentTime) && info.currentTime>=0 && info.currentTime<86400) {
      p.position=info.currentTime*1000;
      p.at=performance.now();
    }
    const video=info?.videoData?.video_id;
    if (typeof video==='string' && videoId.test(video)) {
      if (p.viewer) p.loaded=video;
      else p.video=video;
    }
    if (!p.ready) {
      p.ready=true;
      for (const name of ['onStateChange','onError','onAutoplayBlocked']) command(p,'addEventListener',name);
      if (muted) command(p,'mute');
      sync(p);
    }
    if (p.viewer && known && (status===1 || status===2) && p.loaded===p.video &&
        p.frame===document.activeElement && !p.seeking && p.playing!==wasPlaying)
      viewerPlayback(p,p.playing);
    if (!p.viewer && [0,1,2].includes(p.status)) send(p);
  }
  window.addEventListener('message',onMessage);
  function attach(frame,voice,viewer,video) {
    const p=active={id:crypto.randomUUID(),frame,voice,viewer,video,at:performance.now(),position:0,playing:false};
    if (frame.tagName==='VIDEO') {
      p.film=true;
      frame.volume=window.OwlDeck.savedLevel()/100;
      let previous=frame.volume;
      frame.onvolumechange=()=>{
        if (p===active && frame.volume!==previous) {
          previous=frame.volume;
          window.OwlDeck.rememberLevel(previous*100);
        }
      };
      frame.muted=muted;
      const update=event=>{
        if (p!==active || frame.readyState<1 || frame.error) return;
        p.ready=true;
        if (viewer) {
          if (!frame.paused) p.blocked=false;
          if (!frame.ended && !frame.seeking && (event?.type==='play' || event?.type==='pause'))
            viewerPlayback(p,!frame.paused);
          sync(p);
          return;
        }
        p.position=frame.currentTime*1000;
        p.at=performance.now();
        p.playing=!frame.paused && !frame.ended && frame.readyState>=3;
        send(p);
      };
      const events=['play','playing','pause','seeked','loadedmetadata','waiting','ended'];
      for (const event of events) frame.addEventListener(event,update);
      const timer=setInterval(update,500);
      return ()=>{
        frame.onvolumechange=null;
        clearInterval(timer);
        for (const event of events) frame.removeEventListener(event,update);
        if (p!==active) return;
        active=null;
        if (viewer) {ignored=!!target;offer();}
        else send(p,true);
      };
    }
    const listen=()=>post(p,{event:'listening'});
    frame.addEventListener('load',listen);
    const tick=setInterval(()=>{
      if (!p.ready) {
        listen();
        if (!p.warned && performance.now()-p.at>10000) {
          p.warned=true;
          toast('Нет связи с плеером YouTube. Синхронизация пока недоступна.');
        }
      }
      else if (!viewer && [0,1,2].includes(p.status)) send(p);
      else if (viewer && muted) command(p,'mute');
    },750);
    return ()=>{
      clearInterval(tick);
      clearTimeout(p.seekTimer);
      frame.removeEventListener('load',listen);
      if (active===p) {
        active=null;
        if (viewer) {ignored=!!target; offer();}
        else send(p,true);
      }
    };
  }
  function reset() {
    endShared(false);
    clearIncoming();
    clearTimeout(timeout);
    target=pending=null;
    ignored=false;
    offer();
    if (active) window.OwlPlaylist.close();
  }
  function receive(voice,msg) {
    if (voice!==state.room || voice.reconnecting) return;
    if (!voice.joined) { pending={voice,msg}; return; }
    if (msg.type==='room:pick') return applySelection(voice,msg);
    if (msg.type==='room:transport') return applyPlayback(voice,msg);
    if (msg.type==='room:online:denied') {
      if (shared && !shared.viewer) endShared(false);
      if (active && !active.viewer) window.OwlPlaylist.close();
      toast('Эфир занят или нет права вести его в этой комнате.');
      return;
    }
    const next=msg.playback;
    if (shared && !shared.viewer && shared.ack && (!next || next.host!==state.me.id || next.resource!==shared.resource)) endShared(false);
    const film=typeof next?.resource==='string' && next.resource.startsWith('film:');
    if (!next?.resource || film) clearIncoming();
    if ((!film && next?.resource) || !next || next.host===state.me.id) {
      target=null;
      ignored=false;
      clearTimeout(timeout);
      offer();
      if (active?.viewer) window.OwlPlaylist.close();
      if (next?.resource?.startsWith('sync:')) receiveShared(voice,next);
      else if (next?.resource && !film) receiveInvite(voice,next);
      return;
    }
    if ((!film && !videoId.test(next.video)) || !Number.isSafeInteger(next.position) ||
        next.position<0 || next.position>86500000 || typeof next.playing!=='boolean') return;
    const item=film && window.OwlPlaylist.parse(next.resource.slice(5));
    if (film && (!item?.film || item.video!==next.resource || next.video)) return;
    if (target?.host!==next.host || target?.resource!==next.resource) {
      if (active?.viewer) window.OwlPlaylist.close();
      ignored=film;
      resumeBar.querySelector('span').textContent=film?item.site:'Совон · Эфир YouTube';
      resumeBar.querySelector('button').textContent=film?'Смотреть':'Слушать';
    }
    target={...next,video:film?next.resource:next.video,received:performance.now()};
    clearTimeout(timeout);
    timeout=setTimeout(()=>{
      target=null;
      ignored=false;
      offer();
      if (active?.viewer) window.OwlPlaylist.close();
    },18500);
    offer();
    if (ignored) return;
    if (!active?.viewer) window.OwlPlaylist.watch(voice,next.video);
    else sync(active);
  }
  function resume(voice) {
    if (pending?.voice===voice) receive(voice,pending.msg);
    pending=null;
  }
  function deafen(value) {
    if (muted===value) return;
    muted=value;
    if (active?.film) active.frame.muted=value;
    else if (active) command(active,value?'mute':'unMute');
  }
  return {sharing:()=>!!shared,together,endShared,attach,receive,reset,resume,deafen,refreshInvite,restoreOffer};
})();
