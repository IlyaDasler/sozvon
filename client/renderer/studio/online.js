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
    incoming?.film?.refresh(voice===incoming.voice && voice.joined && state.selectedRoomId===voice.roomId &&
      !state.sovonOpen && !settingsOpen());
    inviteBar.classList.toggle('hidden',!incoming || incoming.hidden || voice!==incoming.voice || !voice.joined || state.selectedRoomId!==voice.roomId);
    resumeBar.classList.toggle('hidden',!target || !ignored || state.selectedRoomId!==voice?.roomId);
  }
  let shared;
  // Only the active host's isolated music tab can issue this one-use ID.
  // Never fall back to a microphone, desktop capture or a speaker loopback.
  async function startRoomAudio(p) {
    let stream;
    if (p.browserAudio) {
      p.browserCapture=window.BrowserMusicAudio.start(p.id,()=>{
        if (p!==shared) return;
        endShared();
        toast('Браузер перестал передавать звук. Открой подборку ещё раз.');
      });
      stream=await p.browserCapture.ready;
      // Recheck the selection and room on the next clock sample if the user
      // changed tracks or pressed pause while the bridge was connecting.
      stream.getAudioTracks()[0].enabled=false;
    } else {
      const source=await window.desktop.roomMusicSource(p.id);
      if (!source || shared!==p) throw Error('Music tab unavailable');
      stream=await navigator.mediaDevices.getUserMedia({video:false,audio:{
        mandatory:{chromeMediaSource:'tab',chromeMediaSourceId:source}
      }});
    }
    const [track]=stream.getAudioTracks();
    if (!track || shared!==p || p.voice!==state.room || !p.voice.joined || p.voice.session.closed) {
      stream.getTracks().forEach(t=>t.stop());
      p.browserCapture?.close();
      throw Error('Music source lost');
    }
    p.stream=stream;
    track.contentHint='music';
    const monitor=p.monitor=new Audio();
    monitor.volume=p.surface.volume;
    monitor.muted=muted;
    monitor.srcObject=stream;
    if (p.voice.session.sinkId && monitor.setSinkId) await monitor.setSinkId(p.voice.session.sinkId);
    if (shared!==p) return;
    track.onended=()=>{if (p===shared) endShared();};
    await monitor.play();
  }
  function publishRoomAudio(p) {
    const track=p.stream?.getAudioTracks()[0];
    if (!track || track.readyState!=='live' || !p.ack || !p.relayAccepted || p!==shared || !p.voice.joined ||
        p.voice!==state.room || !window.ChannelOwl.allowed(p.voice,'playlists')) return;
    const local=p.voice.session.local;
    if (local.tracks.roomMusic!==track) local.replace('roomMusic',track);
  }

  // Only publish the two tracks of the authorised source. Neither the camera
  // nor the user's screen is ever a fallback for an unavailable video.
  function publishVideo(p) {
    if (!p.videoMode || !p.stream || !p.relayAccepted || !p.ack || p.viewer ||
        (p!==active && p!==shared) || p.voice!==state.room || !p.voice.owlInvited ||
        !window.ChannelOwl.allowed(p.voice,'playlists')) return;
    const local=p.voice.session?.local;
    const [picture]=p.stream.getVideoTracks(),[sound]=p.stream.getAudioTracks();
    if (!local || local.closed || picture?.readyState!=='live') return;
    // A server echo may arrive between a manual tab pause and the next
    // outgoing clock sample. Never reopen either track on that stale state.
    const playing=p.tabLive ? p.tabLive.playing : !!p.playing;
    if (sound?.readyState==='live') {
      sound.enabled=playing;
      if (local.tracks.roomMusic!==sound) local.replace('roomMusic',sound);
    }
    if (p.tabLive) picture.enabled=playing;
    if (local.tracks.roomVideo!==picture) local.replace('roomVideo',picture);
  }
  function releaseVideo(p) {
    const local=p.voice.session?.local;
    const stream=p.stream;
    p.pendingPause=null;
    p.tabLive=null;
    if (p.monitor) {p.monitor.pause();p.monitor.srcObject=null;p.monitor=null;}
    p.surface?.presenting?.(false);
    p.stream=null;
    p.relayAccepted=false;
    p.capture?.close();
    p.capture=null;
    for (const track of stream?.getTracks() || []) {
      const slot=track.kind==='video'?'roomVideo':'roomMusic';
      if (local?.tracks[slot]===track) local.replace(slot,null);
      track.stop();
    }
  }
  function stopVideo(voice) {
    if (shared?.videoMode && shared.voice===voice) endShared();
    if (active?.videoMode && active.voice===voice) window.OwlPlaylist.close();
  }
  function withdrawVideo(p) {
    releaseVideo(p);
    if (p.sent && state.room===p.voice && p.voice.joined && !p.voice.reconnecting)
      socket?.send({type:'room:online',roomId:p.voice.roomId,stop:true});
    p.sent=p.ack=p.last=0;
    p.preparing=false;
  }
  const captureFailures = new Map([
    ['video-restricted','Браузер запретил передачу этого видео. Выбери другой источник.'],
    ['video-missing-picture','Сайт не передал видеодорожку.'],
    ['video-missing-audio','Сайт не передал звуковую дорожку.'],
    ['video-tracks','Этот набор дорожек пока не поддерживается.'],
    ['video-clock','Не удалось подготовить звук видео.'],
    ['video-negotiation','Не удалось соединить плеер с комнатой.'],
    ['video-timeout','Истекло время подключения видео.'],
  ]);
  function resetCapture(p) {
    p.videoError='';
    p.videoRestricted=false;
    p.videoAttempts=0;
    p.retryVideoAt=0;
  }
  // Announce a public embed without loading it on the listener. No media
  // is attached until a separate, live snapshot is acknowledged.
  function announceVideo(p,item,now) {
    if (p.preparing && now-p.last<4000) return;
    p.preparing=true;
    p.sent ||= now;
    p.last=now;
    socket?.send({type:'room:online',roomId:p.voice.roomId,hub:roomById(p.voice.roomId)?.hubId,
      resource:item.youtubeId?'':p.resource,video:item.youtubeId || '',roomVideo:true,
      roomAudio:false,playing:false,position:0,duration:0});
  }
  async function connectVideo(p) {
    let capture;
    const revision=p.revision;
    try {
      capture=await window.RoomVideoCapture.start(p.id,()=>{
        if (p===shared && p.capture===capture) withdrawVideo(p);
      });
    } catch (error) {
      if (p!==shared || revision!==p.revision) return;
      p.videoAttempts=(p.videoAttempts || 0)+1;
      const blocked=error?.code==='video-restricted';
      p.videoRestricted=blocked;
      p.videoError=captureFailures.get(error?.code) || 'Сайт прервал передачу видео.';
      // Allow one retry for a player that is still attaching its tracks.
      p.retryVideoAt=blocked || p.videoAttempts>=2 ? Infinity : performance.now()+1000;
      return;
    }
    if (p!==shared || revision!==p.revision || p.voice!==state.room || !p.voice.joined || p.voice.reconnecting) {
      capture.close();
      return;
    }
    resetCapture(p);
    p.capture=capture;
    p.stream=capture.stream;
  }
  // Cut both tracks immediately. Only the exact tab confirmed by the picker
  // may also pause the original. Serialize rapid commands from the room.
  async function toggleTab(p,playing) {
    if (shared!==p || !p.tabLive || !p.stream || !p.relayAccepted ||
        p.voice!==state.room || !p.voice.joined || p.voice.reconnecting) return;
    const tab=p.tabLive;
    if (typeof playing!=='boolean' || (tab.desired ?? tab.playing)===playing) return;
    tab.desired=playing;
    if (tab.pending) return;
    tab.pending=true;
    try {
      while (shared===p && p.tabLive===tab && tab.playing!==tab.desired) {
        const next=tab.desired;
        if (!next) gateTab(p,false);
        let changed=false;
        if (!next || tab.sourcePaused) {
          try {changed=await p.capture.setPlaying?.(next)===true;} catch {}
        }
        if (shared!==p || p.tabLive!==tab || !p.stream) return;
        if (next && tab.sourcePaused && !changed) {
          toast('Запусти видео во вкладке браузера, затем продолжи эфир.');
          tab.desired=false;
          tab.sourcePaused=false;
          return;
        }
        tab.sourcePaused=!next && changed;
        if (next && tab.desired) gateTab(p,true);
        else if (next) {
          try {tab.sourcePaused=await p.capture.setPlaying?.(false)===true;} catch {}
        }
        p.clock.wake();
      }
    } finally {tab.pending=false;}
  }
  function gateTab(p,playing) {
    p.tabLive.playing=playing;
    p.monitor.muted=muted || !playing;
    for (const track of p.stream.getTracks()) track.enabled=playing;
    p.surface.tabState(playing);
    p.revision++;
    p.clock.wake();
  }
  async function showBrowser(p) {
    const session=p.voice.session;
    const valid=()=>p===shared && p.videoMode && !p.viewer && !p.stream &&
      p.voice===state.room && p.voice.joined && !p.voice.reconnecting && p.voice.owlInvited &&
      activeSession()===session && p.voice.session===session && !session?.closed &&
      window.ChannelOwl.allowed(p.voice,'playlists') && !noVideoRight();
    if (p.presentPending || !valid()) return;
    p.presentPending=p.browserPending=true;
    p.revision++;
    let capture,monitor;
    try {
      if (p.preparing) withdrawVideo(p);
      p.hint.textContent='Выбери вкладку с видео в браузере и подтверди показ со звуком.';
      capture=await window.RoomVideoCapture.browser(p.id,()=>{
        if (p===shared && p.capture===capture) endShared();
      });
      if (!valid()) return;
      monitor=new Audio();
      monitor.volume=window.OwlDeck.savedLevel('video')/100;
      monitor.muted=true;
      monitor.srcObject=new MediaStream(capture.stream.getAudioTracks());
      if (p.voice.session.sinkId && monitor.setSinkId) await monitor.setSinkId(p.voice.session.sinkId);
      await monitor.play();
      if (!valid() || capture.stream.getTracks().some(t=>t.readyState!=='live')) return;
      p.surface.previewTab(capture.stream);
      p.monitor=monitor;
      monitor.muted=muted;
      p.capture=capture;
      p.stream=capture.stream;
      p.tabLive={playing:true,since:performance.now(),session};
      p.revision++;
      resetCapture(p);
    } catch (error) {
      if (p===shared && error?.code!=='video-cancelled') toast(error?.code==='video-timeout'
        ? 'Время подключения истекло. Нажми «Показать вкладку» ещё раз.'
        : 'Не удалось подключить вкладку. Проверь разрешение на показ вкладки со звуком.');
    } finally {
      if (!capture || p.capture!==capture) {
        if (monitor) {monitor.pause();monitor.srcObject=null;}
        capture?.close();
      }
      p.presentPending=p.browserPending=false;
      if (p===shared) p.clock.wake();
    }
  }
  async function presentMover(p) {
    const revision=p.revision;
    const valid=()=>p===shared && revision===p.revision && p.videoMode && p.videoRestricted && !p.viewer && !p.stream &&
      p.voice===state.room && p.voice.joined && !p.voice.reconnecting && p.voice.owlInvited &&
      window.ChannelOwl.allowed(p.voice,'playlists') && !noVideoRight();
    if (!valid() || p.presentPending) return;
    p.presentPending=true;
    let capture,monitor;
    try {
      capture=await window.RoomVideoCapture.present(p.id,()=>{
        if (p===shared && p.capture===capture) withdrawVideo(p);
      });
      if (!valid()) return;
      monitor=new Audio();
      monitor.volume=window.OwlDeck.savedLevel('video')/100;
      monitor.muted=true;
      monitor.srcObject=new MediaStream(capture.stream.getAudioTracks());
      if (p.voice.session.sinkId && monitor.setSinkId) await monitor.setSinkId(p.voice.session.sinkId);
      await monitor.play();
      if (!valid() || capture.stream.getTracks().some(t=>t.readyState!=='live')) return;
      p.revision++;
      monitor.muted=muted;
      p.monitor=monitor;
      p.capture=capture;
      p.stream=capture.stream;
      resetCapture(p);
      p.surface.presenting(true);
      p.clock?.wake();
    } catch (e) {
      if (valid() && e?.code!=='video-cancelled') toast('Не удалось показать вкладку Mover.');
    } finally {
      if (p.capture!==capture) {
        if (monitor) {monitor.pause();monitor.srcObject=null;}
        capture?.close();
      }
      p.presentPending=false;
    }
  }
  // Keep only the identity of a locally closed broadcast, never its tracks.
  const hiddenOnReconnect=new WeakMap();
  function receiveVideo(voice,next) {
    if (!voice.roomVideo || !Number.isSafeInteger(next.position) || next.position<0 ||
        typeof next.playing!=='boolean') return;
    const source=next.resource || next.video;
    const closed=hiddenOnReconnect.get(voice);
    hiddenOnReconnect.delete(voice);
    if (next.host===state.me.id) {
      const p=shared?.resource===source ? shared : active?.video===source ? active : null;
      if (p?.videoMode && p.voice===voice && p.sent && p.preparing && !next.roomAudio) {
        p.ack=performance.now();
      } else if (p?.videoMode && p.voice===voice && p.sent && p.stream && (p!==shared || next.roomAudio)) {
        // A previous host source may have used this same public URL. A
        // browser tab is live, with no duration. Older servers omit the tag.
        if (p===shared && (p.tabLive ? next.duration>0 || next.browserTab===false : next.browserTab)) return;
        p.ack=performance.now();
        p.relayAccepted=true;
        publishVideo(p);
      }
      return;
    }
    target=null;
    ignored=false;
    clearTimeout(timeout);
    if (active?.viewer) window.OwlPlaylist.close();
    if (incoming?.film && incoming.host===next.host && incoming.source===source && incoming.voice===voice) {
      incoming.film.update(next);
    } else {
      clearIncoming();
      const slot=el('div');
      inviteBar.append(slot);
      const hidden=closed?.host===next.host && closed?.source===source;
      incoming={voice,source,host:next.host,resource:next.resource,film:window.RoomFilm.mount(slot,voice,next,hidden)};
    }
    clearTimeout(expiry);
    expiry=setTimeout(clearIncoming,18500);
    refreshInvite(voice);
  }
  // The host keeps the original service queue. Only public IDs and short
  // display labels travel over the room socket, never media or provider URLs.
  const queueLimit=10000,chunkSize=60;
  const queueLabel=s=>typeof s==='string' && !/[\x00-\x1f]/.test(s)?s.slice(0,96):'';
  function prepareQueue(p,rows,index,now) {
    const previous=p.queue;
    const total=Math.min(queueLimit,rows.length);
    let base=previous?.base || 0;
    if (base+total>rows.length || index<base || index>=base+total)
      base=Math.max(0,Math.min(rows.length-total,index-Math.floor(total/2)));
    if (previous && previous.base===base && previous.entries.length===total &&
        previous.entries.every((e,i)=>{
          const row=rows[base+i];
          return e.id===row.id && e.title===queueLabel(row.title) && e.artist===queueLabel(row.artist);
        })) return previous;
    // Coalesce updates while a long virtualized list fills in. Never throttle
    // playback or selections that still fit in the already published window.
    if (previous && total>600 && now-previous.sent<5000) return previous;
    const entries=rows.slice(base,base+total).map(({id,title,artist})=>({id,title:queueLabel(title),artist:queueLabel(artist)}));
    return {base,entries,sent:now};
  }
  function sendQueue(p,queue) {
    p.queue=queue;
    let offset=0;
    const {entries}=queue;
    function sendBatch() {
      if (shared!==p || p.queue!==queue || !p.sent || state.room!==p.voice ||
          !p.voice.joined || p.voice.reconnecting || !p.voice.owlInvited ||
          !window.ChannelOwl.allowed(p.voice,'playlists')) return;
      // Labels already pass the main process's 96-character limit. Split
      // large queues over turns so a pick or pause can run between batches.
      for (let i=0;i<4 && offset<entries.length;i++,offset+=chunkSize) {
        if (socket?.send({type:'room:queue',roomId:p.voice.roomId,host:state.me.id,resource:p.resource,
          offset,total:entries.length,entries:entries.slice(offset,offset+chunkSize)})===false) {
          p.queue=null;
          return;
        }
      }
      if (offset<entries.length) setTimeout(sendBatch,16);
    }
    sendBatch();
  }
  function receiveQueue(source,msg) {
    if (!source?.roomAudio || typeof source.resource!=='string' || msg.host!==source.host || msg.resource!==source.resource ||
        !Number.isInteger(msg.offset) || msg.offset<0 || !Number.isInteger(msg.total) ||
        msg.total<1 || msg.total>queueLimit || !Array.isArray(msg.entries) || !msg.entries.length ||
        msg.entries.length>chunkSize || msg.offset+msg.entries.length>msg.total) return;
    const resource=source.resource.slice(5);
    if (!msg.entries.every(row=>window.MusicLinks.validTrack(resource,row?.id))) return;
    if (!msg.offset) source.partial={total:msg.total,rows:[]};
    const part=source.partial;
    if (part?.total!==msg.total || part.rows.length!==msg.offset) return;
    for (const row of msg.entries) part.rows.push({id:row.id,title:queueLabel(row.title),artist:queueLabel(row.artist)});
    if (part.rows.length!==msg.total) return;
    source.queue=part.rows;
    source.displayRows=null;
    source.partial=null;
    if (source===incoming && shared?.relay) renderListener(shared);
  }
  const startFailureText='Не удалось запустить трек. Попробуй ещё раз или выбери другой';
  function renderListener(p) {
    if (p!==shared || !incoming || incoming.resource!==p.resource) return;
    const {host,playing,position,at,track,before,after,duration}=incoming;
    const elapsed=position+(playing?performance.now()-at:0);
    const session=p.voice.session;
    if (!session || session.closed || state.room!==p.voice || !p.voice.joined || p.voice.reconnecting) return endShared(false);
    session.listenMusic(host,p.surface.volume);
    const audio=session.peers.get(host)?.audio.roomMusic;
    const receiving=audio?.srcObject?.getAudioTracks()[0]?.muted===false;
    p.hint.classList.toggle('owl-start-failed',incoming.startFailed);
    p.hint.textContent=incoming.startFailed?startFailureText:
      incoming.retryId?'Трек долго загружается. Можно повторить запуск.':
      incoming.buffering?'Загружаю музыку…':!playing?'На паузе':receiving?'Идёт эфир':'Подключаю звук…';
    p.companion?.play(playing && receiving);
    if (!incoming.displayRows) {
      const rows=incoming.queue;
      const index=rows?.[incoming.activeIndex]?.id===track?incoming.activeIndex:rows?.findIndex(row=>row.id===track) ?? -1;
      const row=rows?.[index];
      const current={id:track,current:true,title:incoming.card?.title || row?.title || p.site,
        artist:incoming.card?.artist || row?.artist,album:incoming.card?.album,duration};
      incoming.displayRows=row ? rows.slice() : [current];
      if (row) incoming.displayRows[index]=current;
    }
    p.surface.update({playing,roomPlaying:playing || incoming.buffering===true,startFailed:incoming.startFailed,retryId:incoming.retryId,track,before,after,duration,
      position:duration?Math.min(elapsed,duration):elapsed,queue:incoming.displayRows});
  }
  function requestPlayback(voice,source) {
    if (!source || voice!==state.room || !voice.joined || voice.reconnecting || source.host===state.me.id) return;
    socket?.send({type:'room:transport',roomId:voice.roomId,host:source.host,playing:!(source.playing || source.buffering),
      resource:source.resource || '',track:source.track || '',video:source.resource?'':source.video});
  }
  function applySelection(voice,msg) {
    const p=shared;
    if (!p || p.viewer || !p.sent || p.voice!==voice || !voice.joined || !voice.owlInvited ||
        p.resource!==msg.resource || p.track!==msg.track ||
        !window.ChannelOwl.allowed(voice,'playlists') || !window.MusicLinks.validTrack(p.resource.slice(5),msg.next)) return;
    if (msg.index!=null && (!Number.isInteger(msg.index) || p.queue?.entries[msg.index]?.id!==msg.next)) return;
    if (msg.retryId!=null) {
      if (!p.retryId || msg.retryId!==p.retryId || msg.next!==p.track || msg.index!==p.activeIndex ||
          !p.buffering || p.playing || p.hold || p.retryRevision!==p.revision) return;
      p.retryId=undefined;
      p.surface.retryLoading?.(p.track);
      return;
    }
    if (p.track===msg.next && (msg.index==null || msg.index===p.activeIndex)) return;
    p.surface.selectTrack(msg.next,msg.index==null?undefined:p.queue.base+msg.index);
  }
  function applyPlayback(voice,msg) {
    if (!voice.joined || typeof msg.playing!=='boolean') return;
    if (msg.local) return window.ChannelOwl.transport(msg.playing);
    if (msg.position!=null) {
      if (!Number.isSafeInteger(msg.position) || msg.position<0 || msg.position>86400000) return;
      const source=msg.resource || msg.video;
      if (active?.videoMode && active.voice===voice && active.video===source && active.relayAccepted) {
        active.frame.currentTime=msg.position/1000;
      } else if (shared?.videoMode && shared.voice===voice && shared.resource===source && shared.relayAccepted) {
        if (shared.tabLive) return;
        const host=shared;
        host.revision++;
        window.desktop.musicPageClock(host.id,{action:'seek',position:msg.position,muted}).catch(()=>{})
          .finally(()=>{if (host===shared) host.clock?.wake();});
      }
      return;
    }
    const p=shared;
    if (p && !p.viewer && p.voice===voice && p.resource===(msg.resource || msg.video) && p.sent && !p.preparing) {
      if (p.tabLive) return toggleTab(p,msg.playing);
      // Only a fresh provider sample can end a selection. A late listener
      // command for the previous snapshot cannot cancel an active transfer.
      const track=p.selection?.track || p.hold?.track || p.track || '';
      if (msg.track && msg.track!==track) return;
      // Two listeners can retry the same failure before the host publishes
      // buffering. A pick is already in progress, even in this short gap.
      if (msg.playing && !p.hold && (p.buffering ||
          p.startFailed && track && p.surface.bufferingTrack===track)) return;
      const recovery=p.surface.recovery;
      if (recovery) {
        // A provider navigation has no media element to control. Route a
        // room command to the queued choice, never the restored mini-player.
        if (recovery.track!==track) return;
        if (msg.playing) p.surface.resumeRecovery();
        else p.surface.cancelStart();
        return;
      }
      // Play after a pause at zero or a failed start (including an automatic
      // album advance) must reselect the exact row through the host deck.
      if (msg.playing && track && !p.position && p.resource.startsWith('sync:ya:') &&
          (p.hold?.track===track || p.startFailed && p.surface.startFailed)) {
        // A missing row or a sign-in prompt must never turn a rejected pick
        // into Play on the provider's current (possibly unrelated) song.
        p.surface.retryTrack?.(track);
        return;
      }
      const revision=++p.revision;
      const reselect=msg.playing && p.hold?.reselect;
      if (msg.playing) {
        p.hold=null;
        if (reselect) p.selection={track,at:performance.now()};
      }
      else if (p.buffering && track && track===p.track) {
        p.hold={track,at:performance.now()};
        p.selection=null;
      }
      if (!msg.playing) p.surface.cancelStart?.();
      const pause=p.videoMode && p.resource.startsWith('sync:vkv:') && !msg.playing && p.stream
        ? {revision,requested:performance.now(),stream:p.stream} : null;
      p.pendingPause=null;
      const command=reselect ? {action:'pick',track,muted} : {action:'transport',track,playing:msg.playing,muted};
      window.desktop.musicPageClock(p.id,command).catch(()=>null)
        .then(result=>{
          if (p!==shared) return;
          // VK can render the pause button before its click handler is ready.
          // A click is not an acknowledgement. Verify on a later clock sample.
          if (pause && revision===p.revision && pause.stream===p.stream && p.playing && result?.playing!==false &&
              !result?.auth && !result?.challenge && !result?.failed)
            p.pendingPause=pause;
          p.clock?.wake();
        });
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
    p.clock?.stop();
    if (p.relay) p.voice.session?.listenMusic(null,0);
    if (p.monitor) {p.monitor.pause();p.monitor.srcObject=null;}
    p.browserCapture?.close();
    if (p.videoMode) releaseVideo(p);
    if (p.stream) {
      const local=p.voice.session?.local;
      const [track]=p.stream.getAudioTracks();
      if (local?.tracks.roomMusic===track) local.replace('roomMusic',null);
      track.onended=null;
      track.stop();
    }
    p.companion?.remove();
    p.surface?.remove();
    if (!p.relay) window.desktop.closeMusicPage(p.id,p.surface?.handoff);
    if (p.viewer) p.button.parentElement?.querySelector('.owl-close')?.removeAttribute('hidden');
    else window.OwlSurface.broadcasting(p.button,false);
    window.OwlSurface.action(p.button,'play',p.label);
    p.button.disabled=false;
    p.hint.textContent=p.text;
    if (!p.viewer && notify && p.sent && state.room===p.voice && p.voice.joined && !p.voice.reconnecting)
      socket?.send({type:'room:online',roomId:p.voice.roomId,stop:true});
  }
  function windowHandoff(voice) {
    const source=shared;
    if (!source?.videoMode || source.voice!==voice) return;
    return ()=>{
      if (shared===source && state.room===voice) endShared();
    };
  }
  async function together(voice,item,button,hint,viewer=false) {
    if (shared?.button===button) return endShared();
    if (!item) return toast('Эта ссылка не подходит для общего плеера.');
    if (voice!==state.room || !voice?.joined || voice.reconnecting ||
        (!viewer && (!voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists'))) ||
        (viewer && incoming?.resource!=='sync:'+item.resource)) return;
    // A validated room track arrives over WebRTC. Only the publisher and
    // legacy page-based playback need a native service window.
    const relay=viewer && incoming.roomAudio===true;
    if ((!relay && !window.desktop?.musicPageClock) || !(item.resource || item.publicCopy)) return toast('Обнови настольное приложение для совместного плеера.');
    endShared();
    if (!viewer) window.ChannelOwl.stop();
    window.OwlPlaylist.closePersonal();
    window.OwlPlaylist.closeEmbed();
    window.PersonalPlayer.close();
    const id=crypto.randomUUID();
    const p=shared={id,voice,viewer,button,hint,revision:0,label:button.ariaLabel || button.textContent,text:hint.textContent,
      resource:item.youtubeId || 'sync:'+(item.resource || item.publicCopy)};
    const catalogue=/^sync:(ya|zv|vk):/.test(p.resource);
    if (!catalogue) p.companion=window.SovonCompanion?.room(hint.closest('.owl-meta') || hint,'cinema');
    window.OwlSurface.action(button,'busy','Открываю…');
    button.disabled=true;
    p.site=item.site;
    p.relay=relay;
    p.broadcast=catalogue && !viewer && !!window.desktop.roomMusicSource;
    p.videoMode=!!(!catalogue && !viewer && voice.roomVideo && window.RoomVideoCapture && (item.website || item.vkVideo || item.youtubeRoom));
    if (p.videoMode) p.volumeProfile=window.OwlDeck.volumeProfile;
    const ok=p.relay || await window.desktop.openMusicPage(item.url,{id,viewer,roomAudio:p.broadcast,roomVideo:p.videoMode,waitForViewport:!!item.website,
      videoLevel:p.videoMode?window.OwlDeck.savedLevel('video')/100:undefined,resource:item.resource || item.publicCopy}).catch(()=>false);
    if (shared!==p) return;
    p.broadcast=p.broadcast && ok?.roomAudio===true;
    p.browserAudio=ok?.browserAudio===true;
    const engines=p.videoMode && (item.website || item.vkVideo) ? await window.desktop.mediaBrowsers?.().catch(()=>null) : null;
    if (shared!==p) return;
    const browserEngine=engines?.engine || 'builtin';
    const vkBrowser=!!(item.vkVideo && browserEngine!=='builtin');
    if (p.videoMode && ok && !ok.roomVideo) {
      endShared();
      return toast('Обнови настольное приложение для передачи видео в комнату.');
    }
    p.surface=window.OwlSurface.mount(button.closest('.owl-playlist,#owl-offer'),id,{url:item.url,viewer,voice,stop:()=>endShared(),sequence:viewer?undefined:item.sequence,website:!!item.website,
      relay:p.relay,
      vkBrowser,browserEngine,browserAudio:p.browserAudio,
      showBrowser:p.videoMode && (item.website || vkBrowser) && window.desktop.browserTabSource && window.RoomVideoCapture.browser ?
        ()=>showBrowser(p) : null,
      pauseBrowser:()=>{if (p.tabLive) toggleTab(p,!p.tabLive.playing);},
      startInline:p.videoMode && item.website && !item.playerUrl ? async()=>{
        if (p!==shared || state.room!==voice || !voice.joined || voice.reconnecting ||
            !voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists') ||
            p.stream || p.viewer || noVideoRight()) return;
        await window.desktop.musicPageClock(id,{action:'startInline',muted}).catch(()=>{});
        if (p===shared) p.clock?.wake();
      }:undefined,
      presentTab:p.videoMode && item.playerUrl?.startsWith('https://mover.uz/video/embed/') &&
        window.desktop.presentRoomVideo && window.RoomVideoCapture.present ? ()=>presentMover(p) : null,
      changeTabLevel:level=>{
        if (p===shared && p.monitor && window.OwlDeck.rememberLevel(level,p.volumeProfile,'video')) {
          p.monitor.volume=level/100;
          if (p.tabLive) return;
          window.desktop.musicPageClock(id,{action:'monitorLevel',volume:level/100}).catch(()=>{});
        }
      },
      chooseWindow:p.videoMode && item.website && window.desktop?.screen ? ()=>{
        // This only opens the normal picker. Never select a source or
        // enable system audio on behalf of the publisher.
        if (p!==shared || state.room!==voice || !voice.joined || voice.reconnecting ||
            !voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists') ||
            !window.desktop?.screen || activeSession()!==voice.session || noVideoRight()) return;
        const change=!!voice.session.local.tracks.screen;
        return openScreenPicker({change,initialTab:'window',onStarted:windowHandoff(voice)});
      }:undefined,
      onDisc:disc=>{ p.companion=window.SovonCompanion?.room(disc,'soundtrack',{inside:true}); },
      localLevel:p.relay || p.broadcast ? level=>{
        if (p!==shared) return;
        if (p.relay) voice.session.listenMusic(incoming.host,level);
        else if (p.monitor) p.monitor.volume=level;
      }:undefined,
      refreshClock:()=>p.clock?.wake(),
      retryVideo:()=>{
        if (p!==shared || !p.videoMode) return;
        p.revision++;
        if (p.stream) withdrawVideo(p);
        resetCapture(p);
      },
      catalogue,retryLoading:retryId=>{
        if (p!==shared || !p.relay || !incoming?.buffering || !retryId || retryId!==incoming.retryId ||
            p.lastRetryId===retryId || incoming.resource!==p.resource || !voice.joined || voice.reconnecting ||
            voice!==state.room || !Number.isInteger(incoming.activeIndex)) return;
        p.lastRetryId=retryId;
        socket?.send({type:'room:pick',roomId:voice.roomId,host:incoming.host,resource:p.resource,
          track:incoming.track,next:incoming.track,index:incoming.activeIndex,retryId});
      },roomToggle:retryTrack=>{
        if (p!==shared || incoming?.resource!==p.resource) return;
        if (retryTrack) {
          // A stale Retry must never pause a late start or select a new row.
          if (!incoming.startFailed || incoming.track!==retryTrack || p.retriedAt===incoming.at) return;
          p.retriedAt=incoming.at;
        }
        requestPlayback(voice,incoming);
      },control:async(action,details)=>{
        if (p!==shared || !voice.joined || voice.reconnecting || voice!==state.room) return;
        if (viewer) {
          if (!catalogue || action!=='pick' || !(p.relay || p.linked) || incoming?.resource!==p.resource ||
              !incoming.track ||
              !window.MusicLinks.validTrack(item.resource,details.track)) return;
          const index=p.relay?details.index:undefined;
          if (index!=null && (!Number.isInteger(index) || incoming.queue?.[index]?.id!==details.track)) return;
          if (incoming.track===details.track && (index==null || index===incoming.activeIndex)) return;
          socket?.send({type:'room:pick',roomId:voice.roomId,host:incoming.host,
            resource:p.resource,track:incoming.track,next:details.track,index});
          return {changed:true};
        }
        if (!voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists')) return;
        // The deck can show a confirmed loading selection before the service
        // bar (and the room snapshot) has caught up with that selection.
        if (action==='transport' && details.playing===false && details.track &&
            (p.buffering && details.track===p.track ||
             p.resource.startsWith('sync:ya:') && details.track===p.selection?.track && !p.surface.recovery))
          p.hold={track:details.track,at:performance.now(),reselect:details.track!==p.track};
        else if (['pick','resume','toggle','next','previous','reload'].includes(action) ||
                 action==='transport' && details.playing) {
          if (p.hold?.reselect && p.hold.track===details.track && (action==='resume' || action==='transport')) action='pick';
          p.hold=null;
        }
        const revision=++p.revision;
        const recovering=p.resource.startsWith('sync:ya:') && (action==='resume' || action==='reload' || action==='pick' && details?.ifCurrent);
        const requested=recovering && (details?.ifIdle || details?.track);
        // Do not leak the outgoing song between a selection and the
        // first authoritative sample for the requested row.
        if (p.stream && action==='pick' && details.track && details.track!==p.track &&
            p.surface.bufferingTrack===details.track) p.stream.getAudioTracks()[0].enabled=false;
        if (action==='pick' && details.track) p.selection={track:details.track,at:performance.now()};
        else if (!requested || requested!==p.selection?.track) p.selection=null;
        let result;
        try {
          result=await window.desktop.musicPageClock(id,{...details,action,muted});
          return result;
        } finally {
          if (revision===p.revision && !result?.changed &&
              !(requested && result?.superseded && result.receivingTrack===requested)) p.selection=null;
        }
      }});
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
    if (p.relay) {
      p.timer=setInterval(()=>renderListener(p),400);
      renderListener(p);
      return;
    }
    async function tick() {
      if (p!==shared) return;
      if (voice!==state.room || !voice.joined || voice.reconnecting ||
          (viewer ? incoming?.resource!==p.resource : !voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists'))) return endShared();
      const now=performance.now();
      if (!viewer && p.sent && now-(p.ack || p.sent)>15000) {
        endShared();return toast('Комната не подтвердила эфир.');
      }
      if (p.tabLive || p.browserPending) {
        if (activeSession()!==voice.session || voice.session.closed || noVideoRight() ||
            (p.tabLive && p.tabLive.session!==voice.session)) return endShared();
        if (!p.tabLive) return;
        const playing=p.tabLive.playing;
        p.companion?.play(playing);
        hint.textContent=!p.ack?'Подключаю комнату…':playing?'Вкладка в эфире':
          p.tabLive.sourcePaused?'Видео в браузере на паузе':p.tabLive.pending?'Приостанавливаю видео…':
          'Передача на паузе · При продолжении вернёшься в прямой эфир.';
        if (p.sent && p.playing===playing && now-p.last<3500) return;
        p.last=now;
        p.sent ||= now;
        p.playing=playing;
        publishVideo(p);
        socket?.send({type:'room:online',roomId:voice.roomId,hub:roomById(voice.roomId)?.hubId,
          resource:p.resource,video:'',track:'',roomVideo:true,roomAudio:true,browserTab:true,
          duration:0,position:Math.min(86400000,Math.round(now-p.tabLive.since)),playing});
        return;
      }
      const cmd=viewer?{muted,track:incoming.track,playing:incoming.playing,position:Math.min(86500000,Math.round(incoming.position+(incoming.playing?now-incoming.at:0)))}:{muted};
      let sample;
      // IPC and initial capture can both settle after a newer transport
      // command. Only the current revision may gate audio or publish state.
      const revision=p.revision;
      if (catalogue) cmd.volume=p.surface.volume;
      try {sample=await window.desktop.musicPageClock(id,cmd);} catch {}
      if (p!==shared || revision!==p.revision || sample?.superseded) return;
      if (viewer && incoming?.resource!==p.resource) return endShared();
      // A room event may arrive while the provider processes the previous
      // command. Never paint a fresh track or pause over a stale response.
      if (viewer && (cmd.track!==incoming.track || cmd.playing!==incoming.playing)) return;
      if (!sample) return endShared();
      // An explicit pause at zero still belongs to the last acknowledged
      // album row during sign-in. Never publish the login page's clock or
      // catalogue, and do not start a relay from a verification document.
      const heldCheck=!viewer && p.stream && p.sent && p.ack && p.hold && p.track===p.hold.track &&
        !p.position && p.resource.startsWith('sync:ya:') && (sample.auth || sample.challenge);
      if (heldCheck) sample={waiting:true,auth:!!sample.auth,challenge:!!sample.challenge};
      // A late media start can arrive after the listener paused a pending
      // request. Gate the actual room track before publishing any clock.
      if (p.hold && !sample.waiting) {
        const hold=p.hold;
        if (p.resource.startsWith('sync:ya:') && !p.position &&
            (sample.auth || sample.challenge || sample.failed ||
             sample.track!==hold.track && !sample.queue?.some(r=>r.id===hold.track))) {
          // Keep the accepted pause through transient queue or login gaps.
          sample={...sample,track:hold.track,position:0,playing:false,buffering:false,receiving:false,receivingTrack:undefined};
        }
        else if (sample.auth || sample.challenge || sample.failed) p.hold=null;
        else if (sample.track!==hold.track) {
          // A pause can restore the old bar. Keep the chosen row available
          // for Play, but never send a transport command to the old song.
          const row=p.resource.startsWith('sync:ya:') && sample.queue?.find(r=>r.id===hold.track);
          if (!row) p.hold=null;
          else {
            hold.reselect=true;
            sample={...sample,track:hold.track,position:0,duration:row.duration || 0,
              seekable:false,playing:false,buffering:false,receiving:false,receivingTrack:undefined,ended:undefined};
          }
        } else {
          hold.reselect=false;
          if (sample.playing && now-p.hold.at>=800) {
            p.hold.at=now;
            window.desktop.musicPageClock(id,{action:'transport',track:sample.track,playing:false,muted}).catch(()=>{});
          }
          sample={...sample,playing:false,buffering:false,receiving:false,receivingTrack:undefined,
            position:p.track===sample.track ? p.position || 0 : 0};
        }
      }
      // Even a new poll may still describe the outgoing row until the
      // provider commits the selection. Don't publish its transitional pause.
      if (p.selection) {
        const selection=p.selection,age=now-selection.at;
        const match=sample.track===selection.track;
        const album=p.resource.startsWith('sync:ya:');
        const receiving=album && sample.receivingTrack===selection.track && age<45000;
        // The album label can switch before its clock, then temporarily
        // revert to the old paused row. Keep the guard until a real start,
        // an explicit failure, or expiry with no matching range in flight.
        if (sample.auth || sample.challenge || sample.failed ||
            match && (!album || sample.playing || sample.position>0) ||
            !receiving && age>=1500) p.selection=null;
        else if (!match && !p.surface.pendingRow?.(sample)) {
          if (receiving) {
            // Still report slow transfers and allow Retry on the host. A
            // 15-second room timeout is shorter than a valid album transfer.
            if (p.surface.update(sample) || p!==shared || revision!==p.revision) return;
            if (p.sent && p.track && now-Math.max(selection.beat || 0,p.last)>=4000) {
              selection.beat=now;
              socket?.send({type:'room:online',roomId:voice.roomId,hub:roomById(voice.roomId)?.hubId,
                resource:p.resource,video:'',roomAudio:!!p.stream,track:p.track,playing:p.playing,
                ...(p.buffering?{buffering:true}:{}),
                ...(p.startFailed?{startFailed:true}:{}),
                position:Math.min(p.duration || 86400000,Math.round(p.position+(p.playing?now-p.last:0))),
                activeIndex:p.activeIndex,before:p.before,after:p.after});
            }
          }
          return;
        }
      }
      if (p.broadcast && sample.track && !sample.waiting && !p.stream &&
          (!p.browserAudio || sample.playing && !sample.auth && !sample.challenge && !sample.failed)) {
        try {await startRoomAudio(p);}
        catch {
          if (p!==shared) return;
          endShared();
          return toast('Не удалось передать звук плеера в голосовую. Открой подборку ещё раз.');
        }
        if (p!==shared || revision!==p.revision) return;
      }
      p.linked=viewer && catalogue && sample.linked===true && !sample.waiting && sample.track===incoming.track;
      // The deck may synchronously start another row or hand off the whole
      // collection during update. The old end sample cannot pause that row.
      if (p.surface.update(viewer ? {...sample,linked:p.linked,roomPlaying:incoming.playing,before:incoming.before,after:incoming.after} : sample) ||
          p!==shared || revision!==p.revision) return;
      // An empty clock during a cold album reload does not end a broadcast.
      // Keep the host's queue and publish a paused row until real playback.
      const recovery=p.stream && !viewer && (p.surface.recovery || p.surface.pendingRow?.(sample));
      if (recovery) sample=recovery;
      const checkHint=sample.checkPending ? 'Сайт ещё не подтвердил доступ.' :
        sample.checkLoading ? 'Жду результат проверки сайта…' :
        p.surface.repeatedCheck ? 'Сайт снова просит проверку. Можно открыть видео в браузере.' :
        'Пройди проверку здесь или выбери «Окно проверки».';
      if (p.videoMode) {
        if (!p.monitor && Number.isFinite(sample.videoLevel)) window.OwlDeck.rememberLevel(sample.videoLevel*100,p.volumeProfile,'video');
        const safe=!sample.auth && !sample.challenge && !sample.checkPending && !sample.failed;
        if (!safe || !sample.externalPlayer || !sample.waiting) p.externalSince=null;
        const ready=safe && sample.videoReady && !sample.waiting;
        if (!ready && p.stream) withdrawVideo(p);
        const pause=p.pendingPause;
        if (pause) {
          const age=now-pause.requested;
          if (pause.revision!==revision || pause.stream!==p.stream || !sample.playing || age>1500) p.pendingPause=null;
          else if (age>=300 && ready && p.relayAccepted) {
            // Repeat the absolute pause once, never a toggle or an optimistic
            // room update. The next sample must confirm the actual position.
            p.pendingPause=null;
            await window.desktop.musicPageClock(id,{action:'transport',track:'',playing:false,muted}).catch(()=>{});
            if (p===shared && revision===p.revision) p.clock?.wake();
            return;
          }
        }
        if (!safe) {
          if (p.preparing) withdrawVideo(p);
          resetCapture(p);
          p.companion?.play(false);
          hint.textContent=sample.failed?'Страница не загрузилась. Нажми «Повторить».':
            sample.auth?'Заверши вход на странице сервиса.':checkHint;
          return;
        }
        if (!p.stream && !p.videoError && (sample.startPoster || sample.waiting || !sample.playing)) {
          if (p.preparing && !item.vkVideo && !item.playerUrl && !item.youtubeId && !sample.videoReady &&
              !sample.inlinePoster && !sample.loading) withdrawVideo(p);
          if (sample.waiting && sample.externalPlayer && !item.playerUrl && !sample.inlinePoster) {
            p.externalSince??=now;
            if (now-p.externalSince>=2500) {
              p.surface.showVideoRetry?.(true,false);
              hint.textContent='Созвон не видит видео во вложенном плеере. Можно выбрать окно для показа.';
              return;
            }
          }
          if (item.vkVideo || item.playerUrl || item.youtubeId || sample.videoReady || sample.inlinePoster) announceVideo(p,item,now);
          hint.textContent=sample.canStartInline ? 'Нажми «Запустить видео», чтобы начать общий просмотр.' :
            sample.waiting && !sample.startPoster && !sample.inlinePoster && now-p.start<5000 ?
            'Загружаю видео…' : 'Нажми ▶ в плеере, чтобы начать общий просмотр.';
          return;
        }
        if (ready && !p.stream && !(p.retryVideoAt>now)) {
          await connectVideo(p);
          if (p!==shared || revision!==p.revision) return;
        }
        if (!p.stream && (!sample.waiting || p.videoError)) {
          if (!ready && p.preparing) withdrawVideo(p);
          const stopped=p.retryVideoAt===Infinity;
          if (stopped && p.preparing) withdrawVideo(p);
          if (stopped) p.surface.showVideoRetry?.(p.videoRestricted,sample.canPresent);
          if (stopped && p.videoRestricted && sample.canPresent) {
            hint.textContent='Для общего просмотра нажми «Показать вкладку Mover».';
            return;
          }
          hint.textContent=p.videoError ? p.videoError+(stopped?'':' Повторяю подключение…') :
            sample.videoReady?'Подключаю видеопоток…':'Этот источник не передаёт видео в комнату.';
          return;
        }
      } else if (p.stream) {
        p.stream.getAudioTracks()[0].enabled=!!(sample.playing && !sample.auth && !sample.challenge && !sample.waiting &&
          (p.relayAccepted || !voice.session.local.tracks.roomMusic));
        p.browserCapture?.playing(p.stream.getAudioTracks()[0].enabled);
        publishRoomAudio(p);
      }
      p.companion?.play(sample.playing && !sample.waiting && !sample.failed && !sample.blocked &&
        !sample.restoring && !sample.buffering && (!viewer || incoming.playing));
      if (viewer && !catalogue && typeof sample.viewerRequest==='boolean' && sample.viewerRequest!==incoming.playing)
        requestPlayback(voice,incoming);
      if (viewer && catalogue && sample.waiting && !sample.auth && !sample.challenge) {
        hint.textContent=sample.unmatched?'Жду выбора трека у ведущего.':sample.selecting?'Переключаю трек…':'Ищу трек ведущего. Проверь доступ к записи.';
        return;
      }
      const embedded=item.playerUrl || item.vkVideo;
      if (!p.videoMode && embedded && !viewer && !sample.auth && !sample.challenge && sample.waiting && !p.sent) {
        // Invite viewers as soon as the public embed opens, even before Play.
        sample={playing:false,position:0};
      }
      if (!viewer && !p.videoMode && (catalogue || embedded) && p.sent && sample.waiting && (heldCheck || !sample.auth && !sample.challenge)) {
        // Keep listeners connected through a provider's transient media reload.
        // Time spent on a manual check is not a media reload.
        if (heldCheck) p.gap=null;
        else p.gap ??= now;
        if (heldCheck || embedded || now-p.gap<12000) {
          hint.textContent=heldCheck && p.browserAudio?'Нажми «Проверить вход» в плеере.':
            heldCheck?(sample.auth?'Войди через настройки «Музыкальные сервисы».':'Пройди проверку сервиса.'):
            embedded?'Нажми ▶ на видео. Если оно не загрузилось, нажми «Повторить».':'Жду загрузки следующего трека…';
          if (p.playing || p.buffering || p.startFailed || now-p.last>3500) {
            p.last=now;p.playing=false;p.buffering=p.startFailed=false;
            socket?.send({type:'room:online',roomId:voice.roomId,hub:roomById(voice.roomId)?.hubId,
              resource:p.resource,video:'',roomAudio:!!p.stream,track:p.track,position:p.position,playing:false,
              activeIndex:p.activeIndex,before:p.before,after:p.after});
          }
          return;
        }
      } else p.gap=null;
      if (sample.waiting) {
        hint.textContent=p.browserAudio && (sample.auth || sample.challenge) ? 'Нажми «Проверить вход» в плеере.' :
          sample.failed?'Страница не загрузилась. Нажми «Повторить».':sample.restoring?'Возвращаю запись…':catalogue ? (sample.auth?'Войди через настройки «Музыкальные сервисы».':sample.challenge?'Пройди проверку сервиса.':sample.queue?.length?'Выбери трек в очереди.':sample.loading?'Загружаю сервис…':sample.denied?'VK ограничил доступ к плейлисту.':'Проверяю доступ к трекам.') : (sample.challenge || sample.checkPending)?checkHint:sample.auth?'Заверши вход на странице сервиса.':'Запусти видео на странице. Общий просмотр начнётся после подключения потока.';
        if (p.sent && !viewer) {
          socket?.send({type:'room:online',roomId:voice.roomId,stop:true});
          p.sent=p.ack=p.last=0;
          p.queue=null;
          p.relayAccepted=false;
        }
        return;
      }
      if (viewer) {
        hint.textContent=sample.blocked?(catalogue?'Сервис не запустил трек. Проверь доступ к записи.':'Нажми ▶ в плеере, чтобы разрешить звук.'):incoming.playing?'Идёт эфир':'На паузе';
        return;
      }
      if (p.browserAudio && !p.stream) {
        hint.textContent=p.surface.startFailed?'Трек не запущен':'Жду звук от сервиса…';
        return;
      }
      const track=catalogue && window.MusicLinks.validTrack(p.resource.slice(5),sample.track)?sample.track:'';
      // The service can acknowledge the row seconds before it issues a
      // range request. Until playback or cancellation, both clients need
      // Pause even when the provider's buffering flag is still false.
      const startFailed=!!(track && catalogue && p.stream && p.surface.startFailed && !p.hold &&
        !sample.playing && !sample.auth && !sample.challenge && !sample.failed && !sample.denied);
      const buffering=!!(track && !p.surface.startFailed && !sample.playing && !sample.auth && !sample.failed && !sample.challenge &&
        (sample.buffering || sample.receivingTrack===track || !p.hold && p.surface.bufferingTrack===track));
      hint.textContent=startFailed?'Трек не запущен':buffering?'Загружаю музыку…':!p.ack?'Подключаю комнату…':sample.playing?'Идёт эфир':'На паузе';
      if (catalogue && !track) {
        hint.textContent=p.surface.startFailed?'Трек не запущен':'Жду выбранный трек от сервиса…';
        if (!p.sent || !p.track) return;
        if (!p.playing && !p.buffering && !p.startFailed && now-p.last<3500) return;
        p.last=now;p.playing=false;p.buffering=p.startFailed=false;
        socket?.send({type:'room:online',roomId:voice.roomId,hub:roomById(voice.roomId)?.hubId,
          resource:p.resource,video:'',roomAudio:!!p.stream,track:p.track,position:p.position,playing:false,
          activeIndex:p.activeIndex,before:p.before,after:p.after});
        return;
      }
      let index=recovery ? recovery.index : track ? sample.queue?.findIndex(row=>row.id===track && row.current) ?? -1 : -1;
      if (track && index<0) index=sample.queue?.findIndex(row=>row.id===track) ?? -1;
      const before=index>0 ? sample.queue[index-1].id : '';
      const after=index>=0 ? sample.queue[index+1]?.id || '' : '';
      const row=p.stream && index>=0 ? sample.queue[index] : null;
      const card=row ? {title:row.title,artist:row.artist,album:row.album} : undefined;
      const duration=sample.duration>=500 ? sample.duration : row?.duration || 0;
      const queue=row ? prepareQueue(p,sample.queue,index,now) : p.queue;
      const activeIndex=queue?.entries[index-queue.base]?.id===track ? index-queue.base : undefined;
      // Bind a manual retry to this specific stalled selection, including
      // the occurrence of repeated tracks. Pause remains a separate action.
      const canRetry=buffering && !p.hold && !sample.position && activeIndex!=null &&
        p.surface.retryableTrack===track;
      const retryId=canRetry ? (p.retryId && p.retryRevision===revision && track===p.track &&
        activeIndex===p.activeIndex ? p.retryId : 1+parseInt(crypto.randomUUID().slice(0,7),16)) : undefined;
      const stamp=JSON.stringify(card);
      const changed=!p.sent || p.preparing || p.track!==track || p.stamp!==stamp || queue!==p.queue || p.activeIndex!==activeIndex || p.retryId!==retryId;
      p.preparing=false;
      if (!changed && p.startFailed===startFailed && p.buffering===buffering && p.duration===duration && p.last && p.before===before && p.after===after && now-p.last<4000 && p.playing===sample.playing &&
          Math.abs(sample.position-p.position-(sample.playing?now-p.last:0))<1200) return;
      if (!p.sent) p.sent=now;
      p.before=before;p.after=after;p.activeIndex=activeIndex;
      p.stamp=stamp;p.duration=duration;p.buffering=buffering;p.startFailed=startFailed;
      p.retryId=retryId;p.retryRevision=revision;
      p.last=now;p.track=track;p.position=sample.position;p.playing=sample.playing;
      if (p.videoMode) publishVideo(p);
      socket?.send({type:'room:online',roomId:voice.roomId,hub:roomById(voice.roomId)?.hubId,
        resource:item.youtubeId?'':p.resource,video:item.youtubeId || '',track,before,after,activeIndex,
        roomAudio:!!p.stream,roomVideo:p.videoMode,card,...(buffering && p.stream?{buffering:true}:{}),
        ...(startFailed?{startFailed:true}:{}),...(retryId?{retryId}:{}),
        duration,position:p.position,playing:p.playing});
      if (queue && queue!==p.queue) sendQueue(p,queue);
    }
    p.clock=window.OwlSurface.watchClock(id,tick,()=>p.surface.nearEnd,420,()=>{
      if (shared===p) endShared();
    },p.videoMode?13500:8000);
  }
  function receiveShared(voice,next) {
    const item=window.MusicLinks.fromResource(next.resource.slice(5));
    if (!item || !(item.vkVideo || item.service || item.website) || next.video || !Number.isSafeInteger(next.position) ||
        next.position<0 || next.position>86500000 || typeof next.playing!=='boolean') return;
    if (next.track && !window.MusicLinks.validTrack(item.resource,next.track)) return;
    if (next.host===state.me.id) {
      if (shared && !shared.viewer && shared.resource===next.resource) {
        shared.ack=performance.now();
        shared.relayAccepted=next.roomAudio===true;
        if (shared.relayAccepted) publishRoomAudio(shared);
      }
      return;
    }
    const roomAudio=next.roomAudio===true && !!next.track && /^(ya|vk|zv):/.test(item.resource) && !!voice.session?.listenMusic;
    if (!incoming || incoming.host!==next.host || incoming.resource!==next.resource || incoming.roomAudio!==roomAudio) {
      clearIncoming();
      incoming={voice,host:next.host,resource:next.resource,roomAudio};
      const hint=el('span',{textContent:roomAudio?'Подключаю звук…':item.playerUrl?(item.site==='RUTUBE'?'RUTUBE':'Mover')+' · Совместный просмотр':item.website?'Открыть '+item.url+' в плеере? Сайт увидит подключение.':item.site});
      const join=smallButton(item.playerUrl?'Смотреть вместе':'Подключиться','owl-sync-join',()=>together(voice,item,join,hint,true));
      // Only canonical provider links may connect automatically. Never auto-load
      // an arbitrary site supplied by another participant.
      if (item.service || item.vkVideo || item.playerUrl) incoming.autoJoin={join,hint};
      const heading=roomAudio ? [window.OwlSurface.serviceBrand(item),el('div',{className:'owl-meta'},el('b',{textContent:item.site}),hint)] : [hint];
      inviteBar.replaceChildren(...heading,join,smallButton('Скрыть','owl-close',()=>{
        if (shared?.viewer) endShared();
        incoming.hidden=true;refreshInvite(voice);
      }));
      window.OwlSurface.toolbar(inviteBar);
    }
    incoming.displayRows=null;
    if (incoming.track!==next.track) {
      incoming.card=null;
      incoming.duration=0;
    }
    if (roomAudio && next.card) incoming.card=next.card;
    Object.assign(incoming,{track:next.track || '',activeIndex:next.activeIndex,before:next.before,after:next.after,playing:next.playing,position:next.position,at:performance.now()});
    incoming.buffering=!!(roomAudio && !next.playing && next.buffering===true);
    incoming.retryId=incoming.buffering && next.resource?.startsWith('sync:ya:') &&
      Number.isInteger(next.retryId) && next.retryId>0 && next.retryId<=2147483647 &&
      Number.isInteger(next.activeIndex) && !next.position ? next.retryId : undefined;
    incoming.startFailed=!!(roomAudio && !next.playing && !incoming.buffering && next.startFailed===true);
    incoming.duration=next.duration || incoming.duration || 0;
    if (shared?.relay) renderListener(shared);
    refreshInvite(voice);
    if (incoming.autoJoin && !incoming.hidden && !shared && (roomAudio || window.desktop?.musicPageClock)) {
      const {join,hint}=incoming.autoJoin;
      incoming.autoJoin=null;
      together(voice,item,join,hint,true);
    }
    clearTimeout(expiry);
    expiry=setTimeout(clearIncoming,18500);
  }
  function clearIncoming() {
    incoming?.film?.dispose();
    if (shared?.viewer) endShared();
    clearTimeout(expiry);
    if (incoming && !incoming.film) window.OwlPlaylist.endOffer(incoming.resource);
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
    if (last && now-last.time<350 && last.playing===p.playing) return;
    p.sent={video:p.video,position,playing:p.playing,time:now};
    socket?.send({type:'room:online',roomId:p.voice.roomId,hub:roomById(p.voice.roomId)?.hubId,
      ...(p.film?{resource:p.video,video:''}:{video:p.video}),position,playing:p.playing,
      ...(p.videoMode?{roomVideo:true,roomAudio:!!p.stream?.getAudioTracks().length,duration:p.duration}:{})});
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
      p.companion?.play(false);
      toast('YouTube не разрешил воспроизведение. Проверь доступность видео.');
      if (!p.viewer) {send(p,true);p.sent=null;p.video=null;}
      return;
    }
    if (msg.event==='onAutoplayBlocked') {
      p.companion?.play(false);
      return toast('Нажми ▶ в плеере YouTube, чтобы слушать эфир.');
    }
    const info=msg.info;
    const status=msg.event==='onStateChange'?info:info?.playerState;
    const wasPlaying=p.playing, known=p.ready && p.video===target?.video;
    if (typeof status==='number') {
      if (p.playing) p.position+=performance.now()-p.at;
      p.at=performance.now();
      p.status=status;
      p.playing=status===1;
      p.companion?.play(p.playing);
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
  // captureStream() takes the source audio before these local output controls.
  // Room deafen is temporary and must never overwrite a profile's mute choice.
  function bindFilmLevel(frame,p) {
    const user=state.me?.id, server=typeof Api!=='undefined' && Api.base;
    const profile=window.OwlDeck.volumeProfile;
    let saved=window.OwlDeck.savedLevel('video'), localMute=saved===0;
    const syncMute=()=>{frame.muted=localMute || !!(p && muted);};
    frame.volume=(saved || 28)/100; // Native unmute needs a nonzero slider.
    syncMute();
    if (p) p.syncMute=syncMute;
    const change=()=>{
      if ((p && p!==active) || state.me?.id!==user || (typeof Api!=='undefined' && Api.base)!==server) return;
      if (p && muted) {
        if (!frame.muted) syncMute();
      } else localMute=frame.muted;
      const next=localMute?0:Math.round(frame.volume*100);
      if (saved===next) return;
      saved=next;
      window.OwlDeck.rememberLevel(next,profile,'video');
    };
    frame.addEventListener('volumechange',change);
    return ()=>frame.removeEventListener('volumechange',change);
  }
  function bindPersonalFilm(frame) {
    const unbindLevel=bindFilmLevel(frame), unbindRetry=bindFilmRetry(frame);
    return ()=>{unbindLevel();unbindRetry();};
  }
  // HTMLMediaElement exposes MediaError, not the underlying HTTP status.
  // Keep the original URL and wait for an explicit retry, including on 429.
  function bindFilmRetry(frame,viewer=false,onFailure) {
    let panel,position=0,disposed=false;
    const clear=()=>{
      if (!panel) return;
      panel.remove();
      panel=null;
      frame.style.removeProperty('display');
    };
    const restore=()=>{
      if (position>0 && Number.isFinite(frame.duration) && position<frame.duration)
        frame.currentTime=position;
      position=0;
    };
    const fail=()=>{
      if (disposed || panel || !frame.isConnected || !frame.error) return;
      if (!viewer && frame.currentTime>0 && Number.isFinite(frame.currentTime)) position=frame.currentTime;
      onFailure?.();
      if (document.fullscreenElement===frame) document.exitFullscreen().catch(()=>{});
      const message=frame.error.code===3?'Не удалось декодировать запись.':'Запись недоступна. Попробуй ещё раз позже.';
      const retry=smallButton('Повторить','owl-retry',()=>{
        if (disposed || !panel || !frame.isConnected) return;
        clear();
        frame.load();
        // A listener must rejoin at the host's position without sending Play.
        if (!viewer) frame.play().catch(err=>{
          if (disposed || err.name==='AbortError') return;
          if (frame.error) fail();
          else toast('Нажми ▶ в плеере, чтобы продолжить.');
        });
      });
      panel=el('div',{className:'owl-film-retry',role:'alert'},el('span',{textContent:message}),retry);
      // Floating players hide ordinary playlist controls. Keep retry reachable.
      Object.assign(panel.style,{display:'flex',gridColumn:'1/-1',alignItems:'center',justifyContent:'center',
        gap:'10px',flexWrap:'wrap',padding:'12px',width:'100%'});
      frame.style.display='none';
      frame.after(panel);
    };
    frame.addEventListener('loadedmetadata',restore);
    frame.addEventListener('error',fail);
    if (frame.error) fail();
    return ()=>{
      disposed=true;
      frame.removeEventListener('loadedmetadata',restore);
      frame.removeEventListener('error',fail);
      clear();
    };
  }
  function attach(frame,voice,viewer,video) {
    const p=active={id:crypto.randomUUID(),frame,voice,viewer,video,at:performance.now(),position:0,playing:false};
    p.companion=window.SovonCompanion?.room(frame.closest('.owl-playlist')?.querySelector('.owl-meta'),frame.classList.contains('owl-audio')?'soundtrack':'cinema');
    if (frame.tagName==='VIDEO') {
      p.film=true;
      p.videoMode=!!(!viewer && voice.roomVideo && !frame.classList.contains('owl-audio'));
      const unbindLevel=bindFilmLevel(frame,p);
      const unbindRetry=bindFilmRetry(frame,viewer,()=>{
        if (p!==active) return;
        p.companion?.play(false);
        p.ready=p.playing=p.warned=p.blocked=false;
        if (!viewer && (p.sent || p.stream)) withdrawVideo(p);
      });
      const update=event=>{
        p.companion?.play(!frame.paused && !frame.ended && !frame.error && frame.readyState>=3 && event?.type!=='waiting');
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
        if (p.videoMode) {
          if (frame.ended) {
            if (p.sent || p.stream) withdrawVideo(p);
            return;
          }
          if (!p.stream) {
            if (frame.readyState<2 || !frame.videoWidth || p.warned) return;
            try {p.stream=frame.captureStream();} catch {}
            if (!p.stream?.getVideoTracks().length) {
              releaseVideo(p);
              p.warned=true;
              return toast('Источник не поддерживает передачу видео в комнату.');
            }
          }
          if (p.sent && performance.now()-(p.ack || p.sent.time)>15000) {
            stopVideo(voice);
            return toast('Комната не подтвердила эфир.');
          }
          p.duration=Number.isFinite(frame.duration)?Math.round(frame.duration*1000):0;
          publishVideo(p);
        }
        send(p);
      };
      const events=['play','playing','pause','seeked','loadedmetadata','waiting','ended'];
      for (const event of events) frame.addEventListener(event,update);
      const timer=setInterval(update,500);
      return ()=>{
        unbindRetry();
        p.companion?.remove();
        unbindLevel();
        clearInterval(timer);
        for (const event of events) frame.removeEventListener(event,update);
        if (p.videoMode) releaseVideo(p);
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
      p.companion?.remove();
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
    if (incoming?.film?.hidden && incoming.voice.reconnecting)
      hiddenOnReconnect.set(incoming.voice,{host:incoming.host,source:incoming.source});
    else if (state.room && !state.room.reconnecting) hiddenOnReconnect.delete(state.room);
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
    if (msg.type==='room:queue') {
      if (msg.roomId===voice.roomId) receiveQueue(voice.joined ? incoming : pending?.snapshot,msg);
      return;
    }
    if (!voice.joined) {
      // SFU setup can still be awaiting the connection when the initial
      // playback snapshot and queue arrive. Retain them as one unit.
      if (msg.type==='room:online') {
        const next=msg.playback,old=pending?.snapshot;
        const snapshot=next?.roomAudio ? {resource:next.resource,host:next.host,roomAudio:true} : null;
        pending={voice,msg,snapshot:snapshot && old?.host===next.host && old.resource===next.resource ? old : snapshot};
      }
      return;
    }
    if (msg.type==='room:pick') return applySelection(voice,msg);
    if (msg.type==='room:transport') return applyPlayback(voice,msg);
    if (msg.type==='room:online:denied') {
      if (shared && !shared.viewer) endShared(false);
      if (active && !active.viewer) window.OwlPlaylist.close();
      toast('Эфир занят или нет права вести его в этой комнате.');
      return;
    }
    const next=msg.playback;
    if (shared && !shared.viewer && shared.ack && (!next || next.host!==state.me.id || (next.resource || next.video)!==shared.resource ||
        (shared.videoMode && !next.roomVideo))) endShared(false);
    if (active?.videoMode && active.ack && (!next?.roomVideo || next.host!==state.me.id || next.resource!==active.video)) {
      active.sent=null;
      window.OwlPlaylist.close();
    }
    if (next?.roomVideo===true) return receiveVideo(voice,next);
    hiddenOnReconnect.delete(voice);
    if (incoming?.film) clearIncoming();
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
    if (pending?.voice===voice) {
      receive(voice,pending.msg);
      const snapshot=pending.snapshot;
      if (snapshot && incoming?.host===snapshot.host && incoming.resource===snapshot.resource) {
        incoming.queue=snapshot.queue;
        incoming.displayRows=null;
        incoming.partial=snapshot.partial;
        if (shared?.relay) renderListener(shared);
      }
    }
    pending=null;
  }
  function deafen(value) {
    if (muted===value) return;
    muted=value;
    if (shared?.monitor) shared.monitor.muted=value || shared.tabLive?.playing===false;
    if (active?.film) active.syncMute();
    else if (active) command(active,value?'mute':'unMute');
  }
  return {sharing:()=>!!shared,together,endShared,windowHandoff,attach,bindPersonalFilm,receive,reset,resume,deafen,refreshInvite,restoreOffer,stopVideo};
})();
