// The viewer never opens the provider. The session owns both tracks and
// routes audio separately so the viewer's volume cannot affect the host.
window.RoomFilm=(()=>{
  function time(ms) {
    const seconds=Math.floor(ms/1000);
    const pad=n=>String(n).padStart(2,'0');
    return (seconds>=3600?Math.floor(seconds/3600)+':'+pad(Math.floor(seconds/60)%60):Math.floor(seconds/60))+':'+pad(seconds%60);
  }
  function title(source) {
    if (source.video) return 'YouTube';
    const key=source.resource || '';
    if (key.startsWith('sync:ytlist:')) return 'YouTube';
    if (key.startsWith('sync:')) return window.MusicLinks.fromResource(key.slice(5))?.site || 'Совместный просмотр';
    return 'Совместный просмотр';
  }
  function mount(slot,voice,initial,hidden=false) {
    const {action}=window.OwlSurface;
    const {host}=initial;
    const volumeProfile=window.OwlDeck.volumeProfile;
    let source,received,session,disposed=false,here,dragging=false,previous=0,seekUntil=0;
    const button=(cls,name,label,click)=>action(smallButton('',cls,click),name,label);
    const hint=el('span');
    const meta=el('div',{className:'owl-meta'},el('b',{textContent:title(initial)}),hint);
    const video=el('video',{autoplay:true,playsInline:true,muted:true,disablePictureInPicture:true});
    const toggle=button('owl-room-toggle','play','Воспроизвести для всех',()=>send({playing:!source.playing}));
    const position=el('input',{type:'range',min:0,max:0,value:0,step:1,ariaLabel:'Позиция'});
    const clock=el('span',{className:'owl-time'});
    const volume=el('input',{type:'range',min:0,max:100,value:window.OwlDeck.savedLevel('video'),ariaLabel:'Громкость'});
    const sound=button('room-film-sound','volume','Выключить звук у себя',()=>{
      volume.value=+volume.value?0:previous || 28;
      changeLevel();
    });
    const shrink=button('room-film-shrink','shrink','Выйти из полноэкранного режима',fullscreen);
    const controls=el('div',{className:'room-film-controls',ariaLive:'off'},toggle,position,clock,sound,volume,shrink);
    const player=el('div',{className:'owl-surface room-film-player'},video,controls);
    const pop=button('owl-float','float','Плавающее окно',()=>{
      floating.show(!floating.open);
      layout();
    });
    const full=button('owl-full','full','На весь экран',fullscreen);
    const close=button('owl-close','close','Закрыть у себя',hide);
    const tools=el('div',{className:'player-tools',role:'group',ariaLabel:'Управление плеером'},pop,full,close);
    const reopen=smallButton('Вернуться к просмотру','room-film-reopen',()=>{
      hidden=false;
      layout();
      tick();
    });
    const header=el('div',{className:'room-film-header'},meta,tools,reopen);
    slot.classList.add('room-film');
    slot.append(header,player);
    const companion=window.SovonCompanion?.room(meta,'cinema');
    const floating=document.body.moveBefore ? window.OwlPlaylist.popout(player,()=>{
      if (state.room===voice) openRoomChat(voice.roomId);
      requestAnimationFrame(()=>{if (!disposed) layout();});
    },hide,true,'Закрыть у себя') : null;

    function send(command) {
      if (disposed || hidden || voice!==state.room || !voice.joined || voice.reconnecting || preparing()) return;
      socket?.send({type:'room:transport',roomId:voice.roomId,host,resource:source.resource || '',
        video:source.resource?'':source.video,track:'',...command});
    }
    function listen() {
      session?.listenMusic(host,source.playing && source.roomAudio===true ? +volume.value/100 : 0);
    }
    function levelLabel() {
      if (+volume.value) previous=+volume.value;
      volume.ariaValueText=volume.value+'%';
      sound.ariaPressed=String(!+volume.value);
      sound.dataset.tip=sound.ariaLabel=+volume.value?'Выключить звук у себя':'Включить звук у себя';
    }
    function changeLevel() {
      levelLabel();
      if (disposed || volumeProfile!==window.OwlDeck.volumeProfile) return;
      window.OwlDeck.rememberLevel(+volume.value,volumeProfile,'video');
      listen();
    }
    volume.oninput=changeLevel;
    position.oninput=()=>{dragging=true;paintClock();};
    position.onchange=()=>{
      dragging=false;
      if (position.disabled) return;
      seekUntil=performance.now()+1500;
      send({position:Number(position.value)});
    };
    position.onkeydown=event=>{
      const direction={ArrowLeft:-1,ArrowRight:1,ArrowUp:1,ArrowDown:-1}[event.key];
      if (!direction) return;
      event.preventDefault();
      position.value=+position.value+5000*direction;
      position.oninput();
      position.onchange();
    };
    position.onpointercancel=position.onblur=()=>{dragging=false;};
    video.onclick=()=>toggle.click();
    function paintClock() {
      const duration=+position.max;
      const elapsed=source.position+(source.playing?performance.now()-received:0);
      const preview=dragging || performance.now()<seekUntil;
      const ms=preview?+position.value:Math.min(duration || Infinity,Math.max(0,elapsed));
      if (!preview && duration) position.value=Math.round(ms);
      const text=time(ms)+(duration?' / '+time(duration):'');
      if (text!==clock.textContent) clock.textContent=position.ariaValueText=text;
    }
    function detach() {
      if (session?.musicHost===host) session.listenMusic(null,0);
      session=null;
      video.pause();
      video.srcObject=null;
      companion?.play(false);
    }
    // Embedded streams carry both tracks once connected. Direct files may
    // legitimately be silent even while paused at their first frame.
    function preparing() {
      return !source.roomAudio && !source.playing && !source.position && !source.duration &&
        !source.resource?.startsWith('film:');
    }
    function tick() {
      if (disposed || hidden) return;
      if (voice!==state.room || !voice.joined || voice.session?.closed) return detach();
      if (session!==voice.session) {
        detach();
        session=voice.session;
      }
      if (preparing()) {
        detach();
        hint.textContent='Ведущий запускает видео…';
        player.hidden=pop.hidden=full.hidden=true;
        toggle.disabled=position.disabled=true;
        return;
      }
      player.hidden=full.hidden=false;
      pop.hidden=!floating;
      listen();
      const track=session?.roomVideoTrack(host);
      if (track!==(video.srcObject?.getVideoTracks()[0] || null)) {
        video.srcObject=track?new MediaStream([track]):null;
        if (track) video.play().catch(()=>{});
      }
      const receiving=track && !track.muted && video.readyState>=2 && !video.paused;
      const text=voice.reconnecting?'Восстанавливаю связь…':
        source.browserTab && !source.playing?'Передача на паузе':
        !source.playing?'На паузе':receiving?(source.browserTab?'Прямой эфир вкладки · Пауза останавливает передачу':'Идёт эфир'):'Подключаю видео…';
      if (hint.textContent!==text) hint.textContent=text;
      companion?.play(source.playing && receiving);
      toggle.disabled=!!voice.reconnecting;
      position.disabled=toggle.disabled || !+position.max;
      paintClock();
    }
    function update(next) {
      if (disposed || next.host!==host) return;
      source=next;
      received=performance.now();
      seekUntil=0;
      position.max=next.duration || 0;
      action(toggle,next.playing?'pause':'play',next.playing?'Пауза для всех':'Воспроизвести для всех');
      tick();
    }
    async function fullscreen() {
      try {
        if (document.fullscreenElement===player) await document.exitFullscreen();
        else await player.requestFullscreen();
      } catch { if (!disposed) toast('Не удалось развернуть видео. Попробуй ещё раз.'); }
    }
    function layout() {
      player.hidden=hidden || !!source && preparing();
      tools.hidden=hidden;
      reopen.hidden=!hidden;
      full.hidden=!!source && preparing();
      pop.hidden=!floating || full.hidden;
      if (floating) action(pop,floating.open?'dock':'float',floating.open?'Вернуть в комнату':'Плавающее окно');
      if (hidden) hint.textContent='Просмотр закрыт у тебя';
    }
    function hide() {
      hidden=true;
      floating?.show(false);
      detach();
      layout();
    }
    function refresh(current) {
      if (disposed) return;
      if (preparing()) {
        // A poster has no picture to float. Re-evaluate the viewer's location
        // on the first live snapshot even when the selected chat didn't change.
        if (floating?.open) floating.show(false);
        here=undefined;
      } else if (here!==current && !hidden && !document.fullscreenElement) {
        floating?.show(!current);
        here=current;
      }
      layout();
    }
    function dispose() {
      if (disposed) return;
      disposed=true;
      clearInterval(timer);
      detach();
      floating?.dispose();
      companion?.remove();
      slot.remove();
    }
    levelLabel();
    layout();
    update(initial);
    const timer=setInterval(tick,200);
    return {update,refresh,dispose,get hidden(){return hidden;}};
  }
  return {mount};
})();
