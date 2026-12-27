window.OwlPlaylist = (() => {
  const panel = $('owl-listen');
  const room = panel.parentElement;
  let session, closeEmbed, inVoice = false, detached = false;
  let current, watching = false, docked = false;
  const replace = () => smallButton('Заменить ссылку','owl-replace',chooseLink);
  function fullButton() {
    const button=smallButton('На весь экран','owl-full',async ()=>{
      const frame=panel.querySelector('iframe,video');
      if (!frame) return;
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await frame.requestFullscreen();
      } catch { toast('Не удалось развернуть видео. Попробуй ещё раз.'); }
    });
    button.title='На весь экран';
    button.setAttribute('aria-label',button.title);
    return button;
  }
  const frameBar = el('div',{className:'owl-float-bar'},
    el('b',{textContent:'Плеер · Только у тебя'}),
    smallButton('В комнату','',() => requestAnimationFrame(() => {
      if (!session) return;
      detached = false;
      if (settingsOpen()) closeSettings();
      if (state.selectedRoomId !== session.roomId) openRoomChat(session.roomId);
      refresh(state.room);
    })),
    fullButton(),replace(), smallButton('Свернуть','owl-collapse',()=>{
      detached=false;
      docked=true;
      refresh(state.room);
    }));
  const restore = smallButton('Развернуть','owl-restore',()=>{
    docked=false;
    detached=true;
    refresh(state.room);
  });
  const dockBar=el('div',{className:'owl-dock-bar'},el('b',{textContent:'Эфир'}),restore);
  function dock(value) {
    panel.classList.toggle('owl-docked',value);
    if (value) {
      if (!dockBar.isConnected) panel.prepend(dockBar);
      panel.style.cssText='';
    } else {
      dockBar.remove();
    }
  }
  const sizeGrip = el('button',{type:'button',className:'owl-resize',ariaLabel:'Размер плеера',title:'Потяни за угол или используй стрелки'});
  function place(floating) {
    if (!floating) dock(false);
    if (!room.moveBefore || panel.parentElement === (floating ? document.body : room)) return;
    if (floating) {
      // Keep the embedded player and its browsing context alive across navigation.
      document.body.moveBefore(panel,null);
      frameBar.querySelector('b').textContent = (current?.music || current?.film) ? (watching?'В эфире':'Ведущий') : 'Личный';
      frameBar.querySelector('.owl-replace').hidden=watching;
      panel.prepend(frameBar);
      panel.append(sizeGrip);
      panel.classList.add('owl-floating');
      fit();
    } else {
      room.moveBefore(panel,$('owl-live'));
      frameBar.remove();
      sizeGrip.remove();
      panel.classList.remove('owl-floating');
      panel.style.cssText = '';
    }
  }
  let bounds;
  function fit(rect=bounds) {
    if (!panel.classList.contains('owl-floating') || panel.classList.contains('owl-docked')) return;
    const top = Math.ceil($('titlebar').getBoundingClientRect().bottom)+8;
    const maxW = innerWidth-24, maxH = innerHeight-top-12;
    const width = Math.min(maxW,Math.max(400,rect?.width ?? 460));
    const height = Math.min(maxH,Math.max(264,rect?.height ?? 314));
    const left = Math.max(12,Math.min(innerWidth-width-12,rect?.left ?? innerWidth-width-24));
    const y = Math.max(top,Math.min(innerHeight-height-12,rect?.top ?? innerHeight-height-100));
    bounds = {left,top:y,width,height};
    Object.assign(panel.style,{left:left+'px',top:y+'px',width:width+'px',height:height+'px'});
  }
  window.addEventListener('resize',()=>fit());
  for (const handle of [frameBar,sizeGrip]) {
    let drag;
    handle.onpointerdown = e => {
      if (e.button!==0 || (handle===frameBar && e.target.closest('button'))) return;
      drag={x:e.clientX,y:e.clientY,rect:bounds};
      handle.setPointerCapture(e.pointerId);
      panel.classList.add('owl-dragging');
    };
    handle.onpointermove = e => {
      if (!drag || !handle.hasPointerCapture(e.pointerId)) return;
      const x=e.clientX-drag.x, y=e.clientY-drag.y, r=drag.rect;
      fit(handle===frameBar ? {...r,left:r.left+x,top:r.top+y} : {...r,width:r.width+x,height:r.height+y});
    };
    handle.onlostpointercapture = () => {drag=null;panel.classList.remove('owl-dragging');};
  }
  sizeGrip.onkeydown=e=>{
    if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    fit({...bounds,width:bounds.width+24*((e.key==='ArrowRight')-(e.key==='ArrowLeft')),
      height:bounds.height+24*((e.key==='ArrowDown')-(e.key==='ArrowUp'))});
  };
  const youtube = (video, list) => {
    const resource = video || 'videoseries';
    const params = new URLSearchParams({controls:'1',playsinline:'1',autoplay:'0'});
    if (list) { params.set('listType','playlist'); params.set('list',list); }
    return 'https://www.youtube-nocookie.com/embed/'+resource+'?'+params;
  };
  // No network access while parsing, announcing or restoring a link from history.
  function parse(raw) {
    if (typeof raw !== 'string' || raw.length > 2048 || /[\\#\s]/.test(raw)) return;
    const candidate = /^https?:\/\//i.test(raw) ? raw : 'https://'+raw;
    const safe = window.sozvonUrlPolicy.safeHttpUrl(candidate);
    if (!safe || !safe.startsWith('https://') || safe.length > 2048) return;
    const url = new URL(safe), host = url.hostname, path = url.pathname;
    if (url.port || !host.includes('.') || /^\d+\./.test(host) || path === '/') return;
    for (const key of url.searchParams.keys()) if (/^(token|access_token|auth|key|password|code|signature|access_key|hash|secret|oauth_token)$/i.test(key)) return;
    const page = window.MusicLinks.parse(candidate);
    if (page) return page;
    const id = url.searchParams.get('list');
    if (['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com','youtu.be'].includes(host)) {
      const video = host === 'youtu.be' ? path.slice(1) : url.searchParams.get('v') || path.match(/^\/(?:shorts|embed|live)\/([\w-]{11})\/?$/)?.[1];
      if (id && /^[\w-]{5,128}$/.test(id)) {
        const mix = /^RD/.test(id);
        const seed = /^RD([\w-]{11})$/.exec(id)?.[1];
        const link = seed ? '/watch?v='+seed+'&list='+id : '/playlist?list='+id;
        return {site:mix?'Микс YouTube':'Плейлист YouTube',url:'https://www.youtube.com/playlist?list='+id,music:'https://music.youtube.com'+link,mix,embed:youtube(seed,id)};
      }
      if (!/^[\w-]{11}$/.test(video || '')) return;
      return {site:'Клип YouTube',url:'https://www.youtube.com/watch?v='+video,music:'https://music.youtube.com/watch?v='+video,embed:youtube(video)};
    }
    if (safe.length<=763 && /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/(?:[\w~-][\w.~/-]*\/)?[\w~-][\w.~-]*\.(mp4|webm|mov|ogv|m4v)$/i.test(safe) &&
        path.split('/').slice(1).every(part=>/^[\w~-]/.test(part))) {
      return {site:'Видео · '+host,url:safe,film:true,video:'film:'+safe};
    }
    return {site:host,url:safe};
  }
  function explain(item) {
    if (item?.film) return 'По кнопке «В эфир» адрес файла станет доступен участникам голосовой. Используй только публичное видео.';
    if (item?.music) return 'YouTube синхронизируется в голосовой после запуска. Участники увидят текущее видео.';
    if (item?.resource) return 'Можно предложить эту страницу участникам голосовой. Каждый запускает музыку у себя, без общей перемотки.';
    if (item?.service) return 'Личная ссылка. Откроется только у тебя, без отправки в комнату.';
    return '';
  }
  function linkError(value) {
    const item=parse(value);
    if (item?.service || item?.embed || item?.film) return '';
    if (item && ['vk.cc','spoti.fi','spotify.link','share.zvuk.com','vk.me','ya.cc','yandex.ru'].includes(item.site))
      return 'Открой короткую ссылку в браузере и скопируй полный адрес музыкальной страницы.';
    return 'Нужна публичная HTTPS-ссылка на видео или музыку. Убери пароли, токены и параметры доступа.';
  }
  function card(item, voice = false, viewer = false) {
    const share = voice && !!(item.music || item.film);
    const link = (url,text) => el('a',{href:url,rel:'noopener noreferrer',target:'_blank',textContent:text,title:url});
    const box = el('div',{className:'owl-playlist'},
      el('div',{className:'owl-art'},el('span',{textContent:'♫'})),
      el('div',{className:'owl-meta'},el('small',{textContent:share ? (viewer?'В ГОЛОСОВОЙ':'ВЫ ВЕДУЩИЙ') : 'ТОЛЬКО У ТЕБЯ'}),el('b',{textContent:item.site}),
      el('span',{textContent:voice && !share ? explain(item) : item.service ? 'Откроется окно сервиса. Может потребоваться вход. Звук в комнату не передаётся.' :
        item.film ? (voice ? explain(item) : 'Видео откроется только у тебя') :
        share ? 'Запусти видео, чтобы участники голосовой подключились к эфиру.' :
        item.music ? 'Видео откроется только по нажатию' : item.embed ? 'Звук не передаётся в комнату' : 'Прослушивание доступно на сайте сервиса'})));
    if (item.service && window.desktop?.openMusicPage) {
      const play = smallButton('Открыть · '+item.service,'owl-open',async () => {
        if (play.disabled) return;
        closeEmbed?.();
        window.PersonalPlayer.close();
        play.disabled = true;
        inVoice = voice;
        const stop = () => {
          window.desktop.closeMusicPage();
          closeEmbed = null;
          play.disabled = false;
        };
        closeEmbed = stop;
        let ok = false;
        try { ok = await window.desktop.openMusicPage(item.url); } catch {}
        if (closeEmbed !== stop) return;
        play.disabled = false;
        if (!ok) {
          stop();
          toast('Не удалось открыть плеер. Попробуй «На сайте» в обычном браузере.');
        }
      });
      box.append(play);
    }
    if (voice && !viewer && item.resource) {
      const offer = smallButton('Предложить в голосовой','owl-share',()=>{
        if (session && item===current) window.OwlOnline.invite(session,item.resource,offer);
      });
      box.append(offer);
    }
    if (item.music && !share) {
      box.append(el('div',{className:'owl-help',textContent:item.mix ?
        'YouTube может ограничить воспроизведение микса. Для режима «Трек» открой YouTube Music.' :
        'Для прослушивания без видео выбери «Трек» в YouTube Music, если доступно по подписке.'}));
    }
    if (item.embed || item.film) {
      const play = smallButton(share ? 'В эфир' : item.music ? 'Плеер YouTube' : 'Открыть плеер','owl-open',() => {
        if (box.querySelector('iframe,video')) { if (viewer) close(); else closeEmbed?.(); return; }
        closeEmbed?.();
        window.PersonalPlayer.close();
        const src = new URL(item.embed || item.url);
        if (share) {
          src.searchParams.set('enablejsapi','1');
          if (!viewer) window.ChannelOwl.stop();
        }
        const frame = item.film ? el('video',{controls:true,playsInline:true,preload:'metadata',title:item.site}) : el('iframe',{title:item.site,allow:'autoplay; encrypted-media; fullscreen; picture-in-picture',
          referrerPolicy:'strict-origin-when-cross-origin',src:src.href});
        if (item.film) {
          frame.className='owl-youtube';
          frame.setAttribute('controlslist','noplaybackrate nodownload');
          frame.src=window.sozvonUrlPolicy.previewMediaUrl(item.url,'video');
          frame.onerror=()=>{
            if (!frame.isConnected) return;
            closeEmbed?.();
            toast('Видео недоступно. Проверь доступ без входа, формат файла и поддержку загрузки по частям.');
          };
        } else frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation');
        const label = play.textContent;
        play.textContent = viewer ? (item.film?'Отключиться':'Не слушать') : share ? 'Завершить' : 'Закрыть плеер';
        play.setAttribute('aria-expanded','true');
        if (item.music) {
          frame.className='owl-youtube';
          frame.allowFullscreen=true;
          // Release pointer focus after leaving. The provider owns its controls and timing.
          let release;
          frame.onpointerenter = () => clearTimeout(release);
          frame.onpointerleave = e => {
            if (e.pointerType !== 'mouse') return;
            clearTimeout(release);
            release = setTimeout(() => {
              if (document.activeElement === frame && !frame.matches(':hover,:focus-visible')) frame.blur();
            }, 1600);
          };
        }
        inVoice = voice;
        box.append(frame);
        const release = share && window.OwlOnline.attach(frame,session,viewer,item.video);
        let floatButton,full;
        if (voice && room.moveBefore) {
          floatButton = smallButton('Плавающее окно','owl-float',()=>{
            detached = true;
            refresh(state.room);
          });
          play.after(floatButton);
          if (item.music || item.film) {
            full=fullButton();
            floatButton.after(full);
          }
        }
        closeEmbed = () => {
          if (release) release();
          floatButton?.remove();
          full?.remove();
          if (voice) { detached=false; place(false); }
          if (item.film) {
            frame.onerror=null;
            frame.removeAttribute('src');
            frame.load();
          }
          frame.remove();
          play.textContent = label;
          play.setAttribute('aria-expanded','false');
          closeEmbed = null;
        };
        if (!viewer) frame.scrollIntoView({block:'nearest'});
      });
      play.setAttribute('aria-expanded','false');
      box.append(play);
    }
    if (item.music) box.append(link(item.music,'YouTube Music ↗'));
    box.append(link(item.url,item.music?'Оригинал ↗':'На сайте ↗'));
    if (!voice) box.append(smallButton('Свои треки','owl-local',()=>window.PersonalPlayer.open()));
    return box;
  }
  function close() {
    window.OwlOnline.cancelInvite();
    if (inVoice) closeEmbed?.();
    session = current = null;
    watching = docked = false;
    $('owl-link').classList.toggle('hidden',!state.room?.owlInvited || !window.ChannelOwl.allowed(state.room,'playlists'));
    detached = false;
    place(false);
    panel.replaceChildren();
    panel.classList.add('hidden');
  }
  function refresh(voice) {
    window.OwlOnline.refreshInvite(voice);
    if (!session) return;
    if (voice !== session || !voice.joined || voice.reconnecting ||
        (!watching && (!voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists')))) return close();
    $('owl-link').classList.add('hidden');
    const here = state.selectedRoomId === voice.roomId && !state.sovonOpen && !settingsOpen();
    if (here) docked=false;
    const floating = !!panel.querySelector('iframe,video') && (detached || !here);
    place(floating);
    if (floating && room.moveBefore) {
      dock(docked);
      if (!docked) fit();
      frameBar.querySelector('.owl-collapse').textContent=here?'Закрепить':'Свернуть';
    }
    panel.classList.toggle('hidden', !here && !(floating && room.moveBefore));
  }
  function show(v,item,viewer=false) {
    window.OwlOnline.cancelInvite();
    closeEmbed?.();
    place(false);
    session=v;
    current=item;
    watching=viewer;
    docked=detached=false;
    const row=card(item,true,viewer);
    if (!viewer) row.append(replace(),smallButton('Закрыть','',close));
    $('owl-link').classList.add('hidden');
    panel.replaceChildren(row);
    panel.classList.remove('hidden');
    if (viewer && (item.music || item.film)) row.querySelector('.owl-open').click();
    refresh(v);
  }
  function watch(v,video) {
    if (v!==state.room || !v.joined) return;
    if (video.startsWith('film:')) {
      const item=parse(video.slice(5));
      if (item?.film && item.video===video) show(v,item,true);
      return;
    }
    if (!/^[\w-]{11}$/.test(video)) return;
    show(v,{...parse('https://www.youtube.com/watch?v='+video),video},true);
  }
  async function chooseLink() {
    const v = state.room;
    if (!v?.owlInvited || watching || !window.ChannelOwl.allowed(v,'playlists')) return;
    const previous=current;
    let resolved;
    const canCheck=item=>item && !item.resource && !item.embed && !item.service && !item.film &&
      !/[?#]/.test(item.url) && !/\.(?:m3u8|mpd|mp4|webm|ogv|mov|m4v)$/i.test(item.url) &&
      !/(^|\.)(vk\.cc|vk\.me|ya\.cc|yandex\.ru|spoti\.fi|spotify\.link|zvuk\.com|vk\.com|vk\.ru)$/.test(item.site);
    async function validate(raw) {
      const item=parse(raw);
      resolved=null;
      if (!canCheck(item)) return linkError(raw);
      const preview=await window.desktop?.preview(item.url);
      const source=parse(preview?.video);
      if (!source?.film) return 'Страница не указала открытый видеофайл. Попробуй прямую ссылку на MP4 или WebM без параметров доступа.';
      resolved=source;
      return '';
    }
    const value=await askText(previous?'Заменить ссылку':'Онлайн-эфир',previous?.url||'',{
      hint:'YouTube и открытые видео — вместе. VK Музыка, Яндекс Музыка, Звук и Spotify — у каждого отдельно.',
      validate, describe:value=>canCheck(parse(value))?'При сохранении проверим, есть ли на странице открытое видео. Сайт увидит запрос с твоего устройства.':explain(parse(value)),
      maxlength:2048,label:'Видео, трек, альбом, исполнитель или плейлист'});
    if (!value || state.room!==v || !v.owlInvited || current!==previous || !window.ChannelOwl.allowed(v,'playlists')) return;
    const item=resolved || parse(value.trim());
    if (!item || (!item.embed && !item.service && !item.film)) return;
    if (item.url===previous?.url) return;
    show(v,item);
  }
  $('owl-link').onclick=chooseLink;
  return {parse, card, watch, refresh, close, closePersonal:()=>{ if (!inVoice) closeEmbed?.(); }, closeEmbed:()=>closeEmbed?.()};
})();
