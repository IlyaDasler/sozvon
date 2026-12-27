window.OwlPlaylist = (() => {
  const panel = $('owl-listen');
  const room = panel.parentElement;
  let session, closeEmbed, inVoice = false, detached = false;
  let current, watching = false;
  const replace = () => smallButton('Заменить ссылку','owl-replace',chooseLink);
  const frameBar = el('div',{className:'owl-float-bar'},
    el('b',{textContent:'Плеер · Только у тебя'}),
    smallButton('В комнату','',() => requestAnimationFrame(() => {
      if (!session) return;
      detached = false;
      if (settingsOpen()) closeSettings();
      if (state.selectedRoomId !== session.roomId) openRoomChat(session.roomId);
      refresh(state.room);
    })),
    replace(), smallButton('Закрыть','',()=>requestAnimationFrame(close)));
  const sizeGrip = el('button',{type:'button',className:'owl-resize',ariaLabel:'Размер плеера',title:'Потяни за угол или используй стрелки'});
  function place(floating) {
    if (!room.moveBefore || panel.parentElement === (floating ? document.body : room)) return;
    if (floating) {
      // Keep the embedded player and its browsing context alive across navigation.
      document.body.moveBefore(panel,null);
      frameBar.querySelector('b').textContent = current?.music ? (watching?'В эфире':'Ведущий') : 'Личный';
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
    if (!panel.classList.contains('owl-floating')) return;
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
    const safe = window.sozvonUrlPolicy.safeHttpUrl(raw);
    if (!safe || !safe.startsWith('https://') || safe.length > 2048) return;
    const url = new URL(safe), host = url.hostname, path = url.pathname;
    if (url.port || !host.includes('.') || /^\d+\./.test(host) || path === '/') return;
    for (const key of url.searchParams.keys()) if (/^(token|access_token|auth|key|password|code|signature)$/i.test(key)) return;
    const id = url.searchParams.get('list');
    if (['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com','youtu.be'].includes(host)) {
      const video = host === 'youtu.be' ? path.slice(1) : url.searchParams.get('v') || path.match(/^\/shorts\/([\w-]{11})/)?.[1];
      if (id && /^[\w-]{5,128}$/.test(id)) {
        const mix = /^RD/.test(id);
        const seed = /^RD([\w-]{11})$/.exec(id)?.[1];
        const link = seed ? '/watch?v='+seed+'&list='+id : '/playlist?list='+id;
        return {site:mix?'Микс YouTube':'Плейлист YouTube',url:'https://www.youtube.com/playlist?list='+id,music:'https://music.youtube.com'+link,mix,embed:youtube(seed,id)};
      }
      if (!/^[\w-]{11}$/.test(video || '')) return;
      return {site:'Клип YouTube',url:'https://www.youtube.com/watch?v='+video,music:'https://music.youtube.com/watch?v='+video,embed:youtube(video)};
    }
    const spotify = path.match(/^\/(?:intl-[a-z]+\/)?playlist\/([a-zA-Z0-9]{22})\/?$/);
    if (host === 'open.spotify.com' && spotify) {
      return {site:'Spotify',url:'https://open.spotify.com/playlist/'+spotify[1],embed:'https://open.spotify.com/embed/playlist/'+spotify[1]};
    }
    if (['music.yandex.ru','music.yandex.com','music.yandex.kz','music.yandex.by'].includes(host)) {
      const match = path.match(/^\/users\/([\w.-]+)\/playlists\/(\d+)\/?$/);
      const modern=/^\/playlists\/[a-zA-Z0-9._-]{1,128}\/?$/.test(path);
      const track=/^\/(?:album\/\d+\/)?track\/\d+\/?$/.test(path);
      if (modern || match || track) return {site:track?'Яндекс Музыка · Трек':'Яндекс Музыка · Плейлист',
        url:url.origin+path.replace(/\/$/,''),service:'Яндекс Музыка',
        embed:match ? 'https://music.yandex.ru/iframe/#playlist/'+match[1]+'/'+match[2] : null};
      return {site:'Яндекс Музыка',url:url.origin+path};
    }
    if (host === 'zvuk.com' || host === 'www.zvuk.com') {
      const match = /^\/(track|playlist|release|artist)\/([0-9]{1,20})\/?$/.exec(path);
      if (match) {
        const type = {track:'Трек',playlist:'Плейлист',release:'Альбом',artist:'Исполнитель'}[match[1]];
        return {site:'Звук · '+type,url:'https://zvuk.com/'+match[1]+'/'+match[2],service:'Звук'};
      }
    }
    return {site:host,url:safe};
  }
  function card(item, voice = false, viewer = false) {
    const share = voice && !!item.music;
    const link = (url,text) => el('a',{href:url,rel:'noopener noreferrer',target:'_blank',textContent:text,title:url});
    const box = el('div',{className:'owl-playlist'},
      el('div',{className:'owl-art'},el('span',{textContent:'♫'})),
      el('div',{className:'owl-meta'},el('small',{textContent:share ? (viewer?'В ГОЛОСОВОЙ':'ВЫ ВЕДУЩИЙ') : 'ТОЛЬКО У ТЕБЯ'}),el('b',{textContent:item.site}),
      el('span',{textContent:item.service ? 'Откроется окно сервиса. Может потребоваться вход. Звук в комнату не передаётся.' :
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
    if (item.music && !share) {
      box.append(el('div',{className:'owl-help',textContent:item.mix ?
        'YouTube может ограничить воспроизведение микса. Для режима «Трек» открой YouTube Music.' :
        'Для прослушивания без видео выбери «Трек» в YouTube Music, если доступно по подписке.'}));
    }
    if (item.embed) {
      const play = smallButton(share ? 'В эфир' : item.music ? 'Плеер YouTube' : 'Открыть плеер','owl-open',() => {
        if (box.querySelector('iframe')) { if (viewer) close(); else closeEmbed?.(); return; }
        closeEmbed?.();
        window.PersonalPlayer.close();
        const src = new URL(item.embed);
        if (share) {
          src.searchParams.set('enablejsapi','1');
          if (!viewer) window.ChannelOwl.stop();
        }
        const frame = el('iframe',{title:item.site,allow:'autoplay; encrypted-media; fullscreen; picture-in-picture',
          referrerPolicy:'strict-origin-when-cross-origin',src:src.href});
        frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation');
        const label = play.textContent;
        play.textContent = viewer ? 'Не слушать' : share ? 'Завершить' : 'Закрыть плеер';
        play.setAttribute('aria-expanded','true');
        if (item.music) {
          frame.className='owl-youtube';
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
        let floatButton;
        if (voice && room.moveBefore) {
          floatButton = smallButton('Плавающее окно','owl-float',()=>{
            detached = true;
            refresh(state.room);
          });
          play.after(floatButton);
        }
        closeEmbed = () => {
          if (release) release();
          floatButton?.remove();
          if (voice) { detached=false; place(false); }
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
    if (inVoice) closeEmbed?.();
    session = current = null;
    watching = false;
    $('owl-link').classList.toggle('hidden',!state.room?.owlInvited || !window.ChannelOwl.allowed(state.room,'playlists'));
    detached = false;
    place(false);
    panel.replaceChildren();
    panel.classList.add('hidden');
  }
  function refresh(voice) {
    if (!session) return;
    if (voice !== session || !voice.joined || voice.reconnecting ||
        (!watching && (!voice.owlInvited || !window.ChannelOwl.allowed(voice,'playlists')))) return close();
    $('owl-link').classList.add('hidden');
    const here = state.selectedRoomId === voice.roomId && !state.sovonOpen && !settingsOpen();
    const floating = !!panel.querySelector('iframe') && (detached || !here);
    place(floating);
    panel.classList.toggle('hidden', !here && !(floating && room.moveBefore));
  }
  function show(v,item,viewer=false) {
    closeEmbed?.();
    place(false);
    session=v;
    current=item;
    watching=viewer;
    detached=false;
    const row=card(item,true,viewer);
    if (!viewer) row.append(replace(),smallButton('Закрыть','',close));
    $('owl-link').classList.add('hidden');
    panel.replaceChildren(row);
    panel.classList.remove('hidden');
    if (viewer) row.querySelector('.owl-open').click();
    refresh(v);
  }
  function watch(v,video) {
    if (v!==state.room || !v.joined || !/^[\w-]{11}$/.test(video)) return;
    show(v,{...parse('https://www.youtube.com/watch?v='+video),video},true);
  }
  async function chooseLink() {
    const v = state.room;
    if (!v?.owlInvited || watching || !window.ChannelOwl.allowed(v,'playlists')) return;
    const previous=current;
    const value=await askText(previous?'Заменить ссылку':'Онлайн-эфир',previous?.url||'',{
      hint:'YouTube синхронизируется у участников голосовой. Они увидят текущее видео. Яндекс Музыка, Звук и Spotify открываются отдельно у тебя.',
      maxlength:2048,label:'Ссылка на трек или плейлист'});
    if (!value || state.room!==v || !v.owlInvited || current!==previous || !window.ChannelOwl.allowed(v,'playlists')) return;
    const item=parse(value.trim());
    if (!item || (!item.embed && !item.service)) return toast('Вставь ссылку на трек или плейлист YouTube, Яндекс Музыки, Звука или Spotify.');
    if (item.url===previous?.url) return;
    show(v,item);
  }
  $('owl-link').onclick=chooseLink;
  return {parse, card, watch, refresh, close, closePersonal:()=>{ if (!inVoice) closeEmbed?.(); }, closeEmbed:()=>closeEmbed?.()};
})();
