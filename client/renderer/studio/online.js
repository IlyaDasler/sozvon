// A room controls the transport, never another client's volume or private playlist.
// Third-party code stays inside its sandboxed frame, outside the trusted renderer.
window.OwlOnline = (() => {
  const origin='https://www.youtube-nocookie.com';
  const videoId=/^[A-Za-z0-9_-]{11}$/;
  let active, target, pending, timeout, muted=false, ignored=false;
  const resumeBar=$('owl-resume');
  const inviteBar=$('owl-offer');
  let invitation, incoming, expiry;
  function refreshInvite(voice) {
    inviteBar.classList.toggle('hidden',!incoming || incoming.hidden || voice!==incoming.voice || !voice.joined || state.selectedRoomId!==voice.roomId);
    resumeBar.classList.toggle('hidden',!target || !ignored || state.selectedRoomId!==voice?.roomId);
  }
  function clearIncoming() {
    clearTimeout(expiry);
    if (incoming) window.OwlPlaylist.endOffer(incoming.resource);
    incoming=null;
    inviteBar.replaceChildren();
    inviteBar.classList.add('hidden');
  }
  function cancelInvite(notify=true) {
    const p=invitation;
    if (!p) return;
    invitation=null;
    clearInterval(p.timer);
    p.button.textContent=p.label;
    p.button.setAttribute('aria-pressed','false');
    if (notify && p.voice===state.room && p.voice.joined && !p.voice.reconnecting)
      socket?.send({type:'room:online',roomId:p.voice.roomId,stop:true});
  }
  function invite(voice,resource,button) {
    if (invitation) return cancelInvite();
    if (active || !window.MusicLinks.fromResource(resource) || voice!==state.room ||
        !voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists')) return;
    const p=invitation={voice,resource,button,label:button.textContent,lastAck:performance.now()};
    button.textContent='Отправляю…';
    function announce() {
      if (p!==invitation) return;
      if (voice!==state.room || !voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists')) return cancelInvite();
      if (performance.now()-p.lastAck>15000) {
        cancelInvite();
        return toast('Комната не подтвердила приглашение. Попробуй ещё раз.');
      }
      socket?.send({type:'room:online',roomId:voice.roomId,hub:roomById(voice.roomId)?.hubId,
        resource,video:'',position:0,playing:false});
    }
    p.timer=setInterval(announce,5000);
    announce();
  }
  function receiveInvite(voice,next) {
    const item=window.MusicLinks.fromResource(next.resource);
    if (!item || next.video || next.position!==0 || next.playing!==false) return;
    if (next.host===state.me.id) {
      if (invitation?.resource===item.resource) {
        invitation.lastAck=performance.now();
        invitation.button.textContent='Убрать приглашение';
        invitation.button.setAttribute('aria-pressed','true');
      }
      return;
    }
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
  function sync(p) {
    if (!p.viewer || !target || !p.ready || p.voice!==state.room) return;
    const now=performance.now();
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
      if (Math.abs(current-seconds)>1.4 && p.status!==3) command(p,'seekTo',seconds,true);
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
    if (!p.viewer && [0,1,2].includes(p.status)) send(p);
  }
  window.addEventListener('message',onMessage);
  function attach(frame,voice,viewer,video) {
    const p=active={id:crypto.randomUUID(),frame,voice,viewer,video,at:performance.now(),position:0,playing:false};
    if (frame.tagName==='VIDEO') {
      p.film=true;
      frame.muted=muted;
      const update=()=>{
        if (p!==active || frame.readyState<1 || frame.error) return;
        p.ready=true;
        if (viewer) {
          if (!frame.paused) p.blocked=false;
          sync(p);
          return;
        }
        p.position=frame.currentTime*1000;
        p.at=performance.now();
        p.playing=!frame.paused && !frame.ended && frame.readyState>=3;
        send(p);
      };
      const events=['playing','pause','seeked','loadedmetadata','waiting','ended'];
      for (const event of events) frame.addEventListener(event,update);
      const timer=setInterval(update,500);
      return ()=>{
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
      frame.removeEventListener('load',listen);
      if (active===p) {
        active=null;
        if (viewer) {ignored=!!target; offer();}
        else send(p,true);
      }
    };
  }
  function reset() {
    cancelInvite(false);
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
    if (msg.type==='room:online:denied') {
      cancelInvite(false);
      if (active && !active.viewer) window.OwlPlaylist.close();
      toast('Эфир занят или нет права вести его в этой комнате.');
      return;
    }
    const next=msg.playback;
    const film=typeof next?.resource==='string' && next.resource.startsWith('film:');
    if (!next?.resource || film) clearIncoming();
    if ((!film && next?.resource) || !next || next.host===state.me.id) {
      target=null;
      ignored=false;
      clearTimeout(timeout);
      offer();
      if (active?.viewer) window.OwlPlaylist.close();
      if (next?.resource && !film) receiveInvite(voice,next);
      else if (!next && invitation?.button.getAttribute('aria-pressed')==='true') cancelInvite(false);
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
  return {attach,receive,reset,resume,deafen,invite,cancelInvite,refreshInvite,restoreOffer};
})();
