window.OwlPlaylist = (() => {
  const {action,broadcasting,toolbar}=window.OwlSurface;
  const panel = $('owl-listen');
  const room = panel.parentElement;
  let session, closeEmbed, inVoice = false, detached = false;
  let current, watching = false, docked = false;
  const replace = () => smallButton('Заменить ссылку','owl-replace',chooseLink);
  function fullButton(target=panel) {
    const button=smallButton('На весь экран','owl-full',async ()=>{
      const frame=target.matches('.owl-surface') ? target : target.querySelector('iframe,video,.owl-surface');
      if (!frame) return;
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await frame.requestFullscreen();
      } catch { toast('Не удалось развернуть видео. Попробуй ещё раз.'); }
    });
    return action(button,'full','На весь экран');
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
  const [backButton,,linkButton,collapse]=frameBar.querySelectorAll('button');
  action(backButton,'back','В комнату');
  action(linkButton,'link','Заменить ссылку');
  action(collapse,'dock','Свернуть');
  const restore = smallButton('Развернуть','owl-restore',()=>{
    docked=false;
    detached=true;
    refresh(state.room);
  });
  action(restore,'float','Развернуть');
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
      frameBar.querySelector('b').textContent = current?.vkVideo ? 'VK Видео' : (current?.music || current?.film) ? (watching?'В эфире':'Ведущий') : 'Личный';
      frameBar.querySelector('.owl-replace').hidden=watching;
      panel.prepend(frameBar);
      panel.append(sizeGrip);
      panel.classList.add('owl-floating');
      roomFloat.fit();
    } else {
      room.moveBefore(panel,$('owl-live'));
      frameBar.remove();
      sizeGrip.remove();
      panel.classList.remove('owl-floating');
      panel.style.cssText = '';
    }
  }
  function draggable(panel,frameBar,sizeGrip) {
    let bounds;
    function fit(rect=bounds) {
      if (!(panel.classList.contains('owl-floating') || panel.classList.contains('player-pop')) || panel.classList.contains('owl-docked')) return;
      const top = Math.ceil($('titlebar').getBoundingClientRect().bottom)+8;
      const maxW = innerWidth-24, maxH = innerHeight-top-12;
      const width = Math.min(maxW,Math.max(400,rect?.width ?? 460));
      const height = Math.min(maxH,Math.max(264,rect?.height ?? 314));
      const left = Math.max(12,Math.min(innerWidth-width-12,rect?.left ?? innerWidth-width-24));
      const y = Math.max(top,Math.min(innerHeight-height-12,rect?.top ?? innerHeight-height-100));
      bounds = {left,top:y,width,height};
      Object.assign(panel.style,{left:left+'px',top:y+'px',width:width+'px',height:height+'px'});
    }
    const resize=()=>fit();
    window.addEventListener('resize',resize);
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
    return {fit,dispose:()=>window.removeEventListener('resize',resize)};
  }
  const roomFloat=draggable(panel,frameBar,sizeGrip);

  // Move the existing node, preserving the iframe document, native view and clock.
  function popout(node,back,stop,video=false,closeLabel='Закрыть плеер') {
    const home=node.parentElement;
    const anchor=document.createComment('player');
    node.before(anchor);
    const grip=el('button',{type:'button',className:'owl-resize',ariaLabel:'Размер плеера'});
    const bar=el('div',{className:'owl-float-bar'},el('b',{textContent:back?'Голосовая':'Личный плеер'}),
      smallButton(back?'В комнату':'К Совону','pop-return',()=>{
        if (settingsOpen()) closeSettings();
        if (back) back();
        else if (!state.sovonOpen) selectContact(null,{sovon:true});
        show(false);
      }),video && fullButton(node),smallButton('Закрыть','pop-close',stop));
    action(bar.querySelector('.pop-return'),'back',back?'В комнату':'К Совону');
    action(bar.querySelector('.pop-close'),'close',closeLabel);
    const win=el('div',{className:'player-pop'},bar,grip);
    const drag=draggable(win,bar,grip);
    function show(value) {
      if (value===win.isConnected || !home.moveBefore || !anchor.isConnected) return;
      if (value) {
        const full=bar.querySelector('.owl-full');
        if (full) full.hidden=!!node.querySelector('.owl-deck');
        document.body.append(win);
        win.moveBefore(node,grip);
        drag.fit();
      } else {
        home.moveBefore(node,anchor);
        win.remove();
      }
    }
    return {show,get open(){return win.isConnected;},dispose(){show(false);win.remove();anchor.remove();drag.dispose();}};
  }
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
    if (/(^|\.)rutube\.ru$/.test(host)) return;
    if (host==='mover.uz') {
      const mover=window.MusicLinks.publicPage(safe);
      if (mover?.playerUrl) return mover;
    }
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
    if (safe.length<=763 && /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/(?:[\w~-][\w.~/-]*\/)?[\w~-][\w.~-]*\.(mp4|webm|mov|ogv|m4v|mp3|wav|m4a|ogg|flac)$/i.test(safe) &&
        path.split('/').slice(1).every(part=>/^[\w~-]/.test(part))) {
      const audio=/\.(mp3|wav|m4a|ogg|flac)$/i.test(path);
      return {site:(audio?'Аудио · ':'Видео · ')+host,url:safe,film:true,audio,video:'film:'+safe};
    }
    return {site:host,url:safe};
  }
  function explain(item) {
    if (item?.vkVideo) return 'Открой общий плеер и запусти видео. Для прямого эфира позиция зависит от сервиса.';
    if (item?.playerUrl) return 'Открой плеер в комнате и запусти видео. Каждый участник может развернуть его на весь экран.';
    if (item?.website) return 'Встроенное видео не найдено. Открой страницу в плеере. Для общей паузы нужна совместимая запись.';
    if (item?.publicCopy) return 'Музыку услышат все в голосовой. Ключ из ссылки останется у тебя.';
    if (item?.film) return 'При запуске адрес файла увидят участники голосовой комнаты. Используй только публичные записи.';
    if (item?.music) return 'Запусти видео YouTube в плеере. Участники увидят его в голосовой комнате.';
    if (item?.service && item.resource) return 'Выбери трек для всей голосовой. Пауза общая, громкость каждый настраивает у себя.';
    if (item?.resource) return 'Для этой ссылки доступен личный плеер.';
    if (item?.service) return 'Личная ссылка. Откроется только у тебя, без отправки в комнату.';
    return '';
  }
  function linkError(value) {
    const item=parse(value);
    if (item?.service || item?.embed || item?.film || item?.playerUrl) return '';
    if (item && ['vk.cc','spoti.fi','spotify.link','share.zvuk.com','vk.me','ya.cc','yandex.ru'].includes(item.site))
      return 'Открой короткую ссылку в браузере и скопируй полный адрес музыкальной страницы.';
    return 'Нужна публичная HTTPS-ссылка на видео или музыку. Убери пароли, токены и параметры доступа.';
  }
  const personal=$('personal-online');
  const personalPop=popout(personal,null,closePersonal,true);
  const localPop=popout($('personal-player'),null,()=>window.PersonalPlayer.close());
  function visitPersonal(here) {
    if (!here && !$('personal-player').classList.contains('playing')) window.PersonalPlayer?.close();
    localPop.show(!here && $('personal-player').classList.contains('playing'));
    personalPop.show(!here && !personal.classList.contains('hidden') && !inVoice && !!closeEmbed);
  }
  function closePersonal() {
    personalPop.show(false);
    if (!inVoice) closeEmbed?.();
    personal.classList.add('hidden');
    personal.replaceChildren();
  }
  async function lastCollection() {
    try {
      const value=await window.desktop?.lastMusicPlaylist?.();
      const item=value && parse(value);
      if (item?.service && item.url===value) return {value,label:'Последняя подборка · '+item.service};
    } catch { /* Older desktop versions only support pasting the link. */ }
  }
  async function personalLink(initial) {
    if (!state.sovonOpen && !initial?.sequence) return;
    let item=initial;
    if (!item) {
      const user=state.me?.id,base=Api.base,recent=await lastCollection();
      if (!state.sovonOpen || user!==state.me?.id || base!==Api.base) return;
      const raw=await askText('Онлайн-плеер','',{recent,
        label:'Ссылка на музыку или видео',maxlength:2048,
        hint:'Откроется только у тебя. Ссылка не отправляется в чат.',
        validate:value=>window.MusicLinks.publicPage(value) ? '' : linkError(value)
      });
      if (!raw || !state.sovonOpen || user!==state.me?.id || base!==Api.base) return;
      item=parse(raw.trim());
    }
    if (!item) return;
    if (window.OwlOnline.sharing() || inVoice && closeEmbed)
      return toast('Сейчас работает плеер голосовой. Останови его, чтобы запустить личный.');
    const keepFloating=personal.parentElement?.classList.contains('player-pop');
    closePersonal();
    window.PersonalPlayer.close();
    const row=card(item,false,false,true);
    if (document.body.moveBefore) row.append(smallButton('Плавающее окно','owl-float',()=>personalPop.show(true)));
    if (item.film || item.music) row.append(fullButton(personal));
    window.MusicLists.controls(row,item,null);
    row.append(smallButton('Заменить ссылку','owl-replace',()=>personalLink()),smallButton('Закрыть плеер','owl-close',closePersonal));
    toolbar(row);
    personal.append(row);
    personal.classList.remove('hidden');
    row.querySelector('.owl-open')?.click();
    if (!state.sovonOpen || keepFloating) personalPop.show(true);
  }
  function card(item, voice = false, viewer = false, personalView = false) {
    const together=voice && !viewer && (item.service || item.vkVideo) && (item.resource || item.publicCopy);
    const share = voice && !!(item.music || item.film);
    const link = (url,text) => el('a',{className:'btn owl-external',href:url,rel:'noopener noreferrer',target:'_blank',textContent:text,title:url});
    const box = el('div',{className:'owl-playlist'},
      window.OwlSurface.serviceBrand(item) || el('div',{className:'owl-art'},el('span',{textContent:item.vkVideo || item.website || item.film ? '▶' : '♫'})),
      el('div',{className:'owl-meta'},el('small',{textContent:together?'ГОЛОСОВАЯ КОМНАТА':share ? (viewer?'В ГОЛОСОВОЙ':'ВЫ ВЕДУЩИЙ') : item.vkVideo ? 'VK ВИДЕО' : item.website ? 'В БРАУЗЕРЕ' : 'ТОЛЬКО У ТЕБЯ'}),el('b',{textContent:item.site}),
      el('span',{textContent:voice && !share ? explain(item) : item.service ? 'Личный плеер. Вход нужен, только если его запросит сервис.' :
        item.film ? (voice ? explain(item) : 'Видео откроется только у тебя') :
        item.youtubeRoom ? 'Запусти видео в плеере. Участники увидят общий поток, если запись разрешает передачу.' :
        share ? 'YouTube откроется у каждого участника. Пауза и перемотка синхронизируются.' :
        item.music ? 'Видео откроется только по нажатию' : item.embed ? 'Звук не передаётся в комнату' : 'Прослушивание доступно на сайте сервиса'})));
    if (voice && item.website && window.desktop?.screen) {
      const page=window.MusicLinks.publicPage(item.url);
      if (page) {
        box.querySelector('.owl-meta small').textContent=page.playerUrl?'ВИДЕО':'СТРАНИЦА С ВИДЕО';
        box.classList.add('owl-catalogue');
        const hint=box.querySelector('.owl-meta span');
        hint.textContent=page.playerUrl?explain(page):'Общая пауза доступна для открытого плеера на самой странице. Для вложенных или защищённых плееров она может не работать.';
        const start=smallButton('Открыть для всех в комнате','owl-sync',async()=>{
          if (!await ask('Участники голосовой увидят адрес '+page.url+' и смогут открыть его у себя. Используй только общедоступные страницы, которыми можно делиться.',{title:'Открыть страницу вместе?',ok:'Открыть'})) return;
          if (session===state.room && item===current) window.OwlOnline.together(session,page,start,hint);
        });
        box.append(start);
      }
      if (page?.playerUrl) return box;
      box.append(link(item.url,'Открыть сайт ↗'),smallButton('Выбрать окно для показа','owl-window',()=>{
        if (state.room!==session || !session?.joined || activeSession()!==session.session ||
            !window.ChannelOwl.allowed(session,'playlists') || noVideoRight()) return;
        openScreenPicker({change:!!session.session.local.tracks.screen,initialTab:'window',fromPlayer:true,
          onStarted:window.OwlOnline.windowHandoff(session)});
      }));
      return box;
    }
    if (together || item.youtubeRoom) {
      box.classList.add('owl-catalogue');
      const start=smallButton('Включить для всех в комнате','owl-sync',()=>{
        if (session===state.room && item===current) window.OwlOnline.together(session,
          item,start,box.querySelector('.owl-meta span'));
      });
      box.append(start);
      if (item.youtubeRoom) return box;
    }
    const privatePage=!voice && !item.music && !item.film && !item.embed && window.MusicLinks.publicPage(item.url);
    const spotify=item.resource?.startsWith('sp:') && !!window.desktop?.openMusicPage;
    const vkMusic=item.service==='VK Музыка';
    if ((item.service || spotify || privatePage || (!voice && item.vkVideo)) && !together && window.desktop?.openMusicPage) {
      const play=smallButton('Открыть в плеере','owl-open',async()=>{
        if (!voice && !personalView) return personalLink(item);
        if (play.disabled) return;
        if (box.querySelector('.owl-surface')) return closeEmbed?.();
        if (window.OwlOnline.sharing()) return toast('Сначала заверши общий плеер.');
        closeEmbed?.();
        window.PersonalPlayer.close();
        const id=crypto.randomUUID();
        const hint=box.querySelector('.owl-meta span');
        const text=hint.textContent;
        const volumeProfile=window.OwlDeck?.volumeProfile;
        const opened=window.desktop.openMusicPage(item.url,{id,personal:true,waitForViewport:!!privatePage,
          videoLevel:privatePage || item.vkVideo ? window.OwlDeck.savedLevel('video')/100 : undefined}).catch(()=>false);
        let revision=0,clock,browserCapture,monitor;
        const options={url:item.url,sequence:item.sequence,website:!!privatePage,catalogue:!!item.service,
          refreshClock:()=>clock?.wake(),
          control:(action,details)=>{
            revision++;
            return window.desktop.musicPageClock(id,{...details,action});
          }};
        const surface=window.OwlSurface.mount(box,id,options);
        inVoice=voice;
        play.disabled=true;
        if (personalView) action(play,'busy','Открываю…');
        else play.textContent='Открываю…';
        const stop=closeEmbed=()=>{
          clock?.stop();
          browserCapture?.close();
          if (monitor) {monitor.pause();monitor.srcObject=null;}
          if (personalView) window.SovonCompanion?.media(id,null);
          surface.remove();
          window.desktop.closeMusicPage(id,surface.handoff);
          closeEmbed=null;
          play.disabled=false;
          if (personalView) action(play,'play','Открыть в плеере');
          else play.textContent='Открыть в плеере';
          hint.textContent=text;
        };
        const ok=await opened;
        if (closeEmbed!==stop) return;
        if (!ok) {
          stop();
          hint.textContent='Сайт не открылся. Проверь ссылку и доступ к записи.';
          return;
        }
        options.browserAudio=!!ok.browserAudio;
        const browserAudio=ok.browserAudio===true;
        if (browserAudio) options.localLevel=level=>{if (monitor) monitor.volume=level;};
        function lostAudio(){
          if (closeEmbed!==stop) return;
          stop();
          hint.textContent='Не удалось получить звук из браузера. Попробуй открыть подборку ещё раз.';
        }
        play.disabled=false;
        if (personalView) action(play,'close','Закрыть плеер');
        else play.textContent='Закрыть плеер';
        async function tick() {
          let sample;
          const requested=revision;
          try {sample=await window.desktop.musicPageClock(id,{volume:browserAudio?1:surface.volume});} catch {}
          if (closeEmbed!==stop || revision!==requested || sample?.superseded) return;
          if (!sample) return stop();
          if (browserAudio) {
            const playing=!!(sample.playing && !sample.waiting && !sample.auth && !sample.challenge && !sample.failed);
            if (playing && !browserCapture) {
              try {
                browserCapture=window.BrowserMusicAudio.start(id,lostAudio);
                const stream=await browserCapture.ready;
                if (closeEmbed!==stop) return;
                monitor=new Audio();
                monitor.muted=true;
                monitor.volume=surface.volume;
                monitor.srcObject=stream;
                if (state.settings.speakerId && monitor.setSinkId) await monitor.setSinkId(state.settings.speakerId);
                if (closeEmbed!==stop) return;
                await monitor.play();
                if (closeEmbed!==stop || revision!==requested) return;
              } catch {return lostAudio();}
            }
            if (monitor) {
              monitor.muted=!playing;
              browserCapture.playing(playing);
            }
          }
          if (Number.isFinite(sample.videoLevel)) window.OwlDeck.rememberLevel(sample.videoLevel*100,volumeProfile,'video');
          if (personalView) {
            const playing=sample.playing && !sample.waiting && !sample.failed && !sample.buffering && !sample.restoring;
            window.SovonCompanion?.media(id,playing?(item.service || spotify?'soundtrack':'cinema'):null);
          }
          if (surface.update(sample)) return;
          if (sample.checkPending) {
            hint.textContent='Сайт ещё не подтвердил доступ.';
            return;
          }
          if (sample.checkLoading) {
            hint.textContent='Жду результат проверки сайта…';
            return;
          }
          if (surface.repeatedCheck) {
            hint.textContent='Сайт снова просит проверку. Можно открыть видео в браузере.';
            return;
          }
          hint.textContent=ok.browserAudio && (sample.auth || sample.challenge) ? 'Нажми «Проверить вход» в плеере.' :
          sample.failed?'Страница не загрузилась. Нажми «Повторить».':sample.restoring?'Возвращаю запись…':item.service && sample.waiting ? (sample.auth?'Войди через настройки «Музыкальные сервисы».':sample.challenge?'Пройди проверку сервиса.':sample.queue?.length?'Выбери трек в очереди.':sample.loading?'Загружаю сервис…':sample.denied?'VK ограничил доступ к плейлисту.':'Проверяю доступ к трекам.') : sample.challenge?'Пройди проверку здесь или выбери «Окно проверки».':sample.auth?'Заверши вход у сервиса.':sample.waiting?'Выбери запись на странице. Если сервис запросит вход, войди у него.':'Личный плеер · Слышишь только ты';
        }
        clock=window.OwlSurface.watchClock(id,tick,()=>surface.nearEnd,600,stop);
      });
      box.append(play);
    }
    if (!spotify && (item.embed || item.film) && !item.service && (!item.vkVideo || viewer)) {
      const play = smallButton(item.vkVideo ? 'Смотреть здесь' : share ? 'Включить для всех в комнате' : item.music ? 'Плеер YouTube' : 'Открыть плеер','owl-open',() => {
        if (!voice && !personalView) return personalLink(item);
        if (!voice && (window.OwlOnline.sharing() || inVoice && closeEmbed)) return toast('Сначала останови плеер голосовой.');
        if (voice) {window.OwlOnline.endShared();closePersonal();}
        if (box.querySelector('iframe,video')) { if (viewer) close(); else closeEmbed?.(); return; }
        closeEmbed?.();
        window.PersonalPlayer.close();
        const src = new URL(item.embed || item.url);
        if (personalView && item.music) src.searchParams.set('enablejsapi','1');
        if (share) {
          src.searchParams.set('enablejsapi','1');
          if (!viewer) window.ChannelOwl.stop();
        }
        const frame = item.film ? el('video',{controls:true,playsInline:true,preload:'metadata',title:item.site}) : el('iframe',{title:item.site,allow:'autoplay; encrypted-media; fullscreen; picture-in-picture',
          referrerPolicy:'strict-origin-when-cross-origin',src:src.href});
        if (item.film) {
          frame.className=item.audio?'owl-audio':'owl-youtube';
          if (share && !viewer && !item.audio && session?.roomVideo) frame.crossOrigin='anonymous';
          frame.setAttribute('controlslist','noplaybackrate nodownload');
          frame.src=window.sozvonUrlPolicy.previewMediaUrl(item.url,'video');
        } else frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation');
        const label = play.ariaLabel || play.textContent;
        if (voice && !viewer) broadcasting(play,true);
        else if (viewer) action(play,'close','Отключиться от эфира');
        else if (personalView) action(play,'close','Закрыть плеер');
        else play.textContent='Закрыть плеер';
        play.setAttribute('aria-expanded','true');
        if (item.music || item.vkVideo) {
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
        const unwatch=personalView && (item.film || item.music) ? window.SovonCompanion?.watch(frame,item.audio?'soundtrack':'cinema') : null;
        const release = share ? window.OwlOnline.attach(frame,session,viewer,item.video) :
          item.film && window.OwlOnline.bindPersonalFilm(frame);
        let floatButton,full;
        if (voice && room.moveBefore) {
          floatButton = smallButton('Плавающее окно','owl-float',()=>{
            detached = true;
            refresh(state.room);
          });
          play.after(action(floatButton,'float','Плавающее окно'));
          if (item.music || item.film || item.vkVideo) {
            full=fullButton();
            floatButton.after(full);
          }
        }
        closeEmbed = () => {
          unwatch?.();
          if (release) release();
          floatButton?.remove();
          full?.remove();
          if (voice) { detached=false; place(false); }
          if (item.film) {
            frame.removeAttribute('src');
            frame.load();
          }
          frame.remove();
          if (voice && !viewer) broadcasting(play,false);
          if (voice || personalView) action(play,'play',label);
          else play.textContent = label;
          play.setAttribute('aria-expanded','false');
          closeEmbed = null;
        };
        if (!viewer) frame.scrollIntoView({block:'nearest'});
      });
      play.setAttribute('aria-expanded','false');
      box.append(play);
    }
    if (!item.music && !vkMusic && !together) box.append(link(item.url,'На сайте ↗'));
    if (!voice && !personalView) {
      box.append(smallButton('Свои треки','owl-local',()=>window.PersonalPlayer.open()));
      toolbar(box);
    }
    return box;
  }
  function close() {
    window.OwlOnline.endShared();
    if (inVoice) closeEmbed?.();
    if (watching && current?.vkVideo) window.OwlOnline.restoreOffer(current.resource);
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
      if (!docked) roomFloat.fit();
      const label=here?'Закрепить':'Свернуть';
      if (collapse.ariaLabel!==label) action(collapse,'dock',label);
    }
    panel.classList.toggle('hidden', !here && !(floating && room.moveBefore));
  }
  function show(v,item,viewer=false) {
    window.OwlOnline.endShared();
    if (!inVoice) closePersonal();
    closeEmbed?.();
    place(false);
    session=v;
    // Keep playlist identifiers local. Room controls use an opaque session
    // identifier, even for mixes whose URL contains the seed video.
    if (!viewer && v.roomVideo && item.music && window.desktop?.roomVideoSource) {
      const params=new URL(item.url).searchParams,id=params.get('v');
      if (/^[A-Za-z0-9_-]{11}$/.test(id || '')) item={...item,youtubeRoom:true,youtubeId:id,resource:'yt:'+id};
      else if (params.has('list')) item={...item,youtubeRoom:true,resource:'ytlist:'+crypto.randomUUID()};
    }
    current=item;
    watching=viewer;
    docked=detached=false;
    const row=card(item,true,viewer);
    if (!viewer) window.MusicLists.controls(row,item,v);
    if (!viewer) row.append(replace(),smallButton('Закрыть плеер','owl-close',close));
    toolbar(row);
    if (!viewer && item.service && window.ChannelOwl.allowed(v)) {
      row.append(el('div',{className:'owl-source-options'},
        el('span',{textContent:'В голосовой комнате все могут слушать и переключать треки без входа в сервис.'}),
        action(smallButton('Плейлисты канала','owl-library-link',()=>{
          if (v===state.room && state.selectedRoomId===v.roomId && window.ChannelOwl.allowed(v)) $('owl-library').click();
        }),'lists','Плейлисты канала')));
    }
    $('owl-link').classList.add('hidden');
    panel.replaceChildren(row);
    panel.classList.remove('hidden');
    if (viewer && (item.music || item.film || item.vkVideo)) row.querySelector('.owl-open').click();
    refresh(v);
  }
  function watchOffer(v,item) {
    if (state.room===v && v.joined && item.vkVideo) show(v,item,true);
  }
  function endOffer(resource) {
    if (watching && current?.vkVideo && current.resource===resource) close();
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
  async function fromChat(roomId,url) {
    const v=state.room;
    if (!v?.joined || v.roomId!==roomId || state.selectedRoomId!==roomId) {
      toast('Открой чат голосовой комнаты, к которой ты подключён. Ссылка осталась у тебя.');
      return false;
    }
    if (!window.ChannelOwl.allowed(v,'playlists') || watching) {
      toast('Нужно право вести онлайн-эфир в этой голосовой. Ссылка осталась у тебя.');
      return false;
    }
    const item=parse(url);
    if (!item) {toast(linkError(url));return false;}
    if (!v.owlInvited) await $('owl-invite').onclick();
    if (state.room!==v || !v.owlInvited || state.selectedRoomId!==roomId || !window.ChannelOwl.allowed(v,'playlists')) return false;
    if (current || !(item.embed || item.service || item.film || item.playerUrl)) return chooseLink(url);
    show(v,item);
    return true;
  }
  async function chooseLink(prefill) {
    const v = state.room;
    if (!v?.owlInvited || watching || !window.ChannelOwl.allowed(v,'playlists')) return;
    const previous=current;
    let resolved,confirmedVideo;
    // The address is public to the room. Only start from this dialog's
    // explicit broadcast action, never a recent link or a silent edit.
    const canCheck=item=>item && !item.resource && !item.embed && !item.service && !item.film &&
      !/[?#]/.test(item.url) && !/\.(?:m3u8|mpd|mp4|webm|ogv|mov|m4v)$/i.test(item.url) &&
      !/(^|\.)(vk\.cc|vk\.me|ya\.cc|yandex\.ru|spoti\.fi|spotify\.link|zvuk\.com|vk\.com|vk\.ru)$/.test(item.site);
    const directVideo=item=>v.roomVideo && window.desktop?.roomVideoSource &&
      window.RoomVideoCapture && window.desktop.screen && item &&
      (item.vkVideo || item.music ? item : (item.playerUrl || canCheck(item)) && window.MusicLinks.publicPage(item.url));
    async function validate(raw) {
      const item=parse(raw);
      resolved=null;
      confirmedVideo=directVideo(item);
      if (confirmedVideo) {
        resolved=confirmedVideo;
        return '';
      }
      if (!canCheck(item)) return linkError(raw);
      let preview;
      try { preview=await window.desktop?.preview(item.url); } catch { /* A site may block metadata requests. */ }
      const source=parse(preview?.video);
      resolved=source?.film?source:{...item,website:true};
      return '';
    }
    const user=state.me?.id,base=Api.base,recent=typeof prefill==='string'?null:await lastCollection();
    if (state.room!==v || current!==previous || user!==state.me?.id || base!==Api.base) return;
    const value=await askText(previous?'Заменить ссылку':'Онлайн-эфир',typeof prefill==='string'?prefill:previous?.url||'',{
      hint:v.roomVideo?'Вставь ссылку и нажми ▶ в плеере. Для общего потока достаточно доступа у ведущего. Защищённые записи не передаются.':'Вставь ссылку и нажми ▶ в плеере. На сайтах общая пауза доступна для совместимых записей. У каждого должен быть доступ к ним.',
      recent,validate,actionLabel:value=>directVideo(parse(value))?'Открыть для комнаты':'',
      describe:value=>directVideo(parse(value))?'Участники увидят публичный адрес видео. Открывай только записи, которыми можно делиться. Если видео не начнётся само, нажми ▶ в плеере.':
        canCheck(parse(value))?'При сохранении проверим, есть ли на странице открытое видео. Сайт увидит запрос с твоего устройства.':explain(parse(value)),
      maxlength:2048,label:'Видео, трек, альбом, исполнитель или плейлист'});
    if (!value || user!==state.me?.id || base!==Api.base || state.room!==v || !v.owlInvited || current!==previous || !window.ChannelOwl.allowed(v,'playlists')) return;
    const item=resolved || parse(value.trim());
    if (!item || (!item.embed && !item.service && !item.film && !item.website)) return;
    if (item.url===previous?.url && !confirmedVideo) return true;
    if (!confirmedVideo && item.website && !item.playerUrl && previous && !await ask('На странице нет прямой ссылки на видео. Открыть страницу в плеере вместо текущей записи?',{title:'Открыть страницу вместо плеера?',ok:'Заменить'})) return;
    if (state.room===v && v.owlInvited && current===previous && window.ChannelOwl.allowed(v,'playlists')) {
      show(v,item);
      if (confirmedVideo && v.joined && !v.reconnecting && v.roomVideo) {
        const start=panel.querySelector('.owl-sync');
        if (start && item.website) await window.OwlOnline.together(v,item,start,panel.querySelector('.owl-meta span'));
        else start?.click();
      }
      return true;
    }
  }
  function playListItem(item,voice) {
    if (!voice) return personalLink(item);
    if (watching || state.room!==voice || !voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists')) return;
    show(voice,item);
    panel.querySelector('.owl-sync')?.click();
  }
  $('owl-lists').onclick=()=>window.MusicLists.open(state.room,current,current?.sequence?.list.id);
  $('owl-link').onclick=chooseLink;
  return {parse,popout,visitPersonal,floatLocal:value=>localPop.show(value),playListItem, watching:()=>watching, fromChat, card, watch, watchOffer, endOffer, refresh, close, closePersonal,personalLink, closeEmbed:()=>closeEmbed?.()};
})();
