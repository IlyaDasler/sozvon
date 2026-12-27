window.OwlPlaylist = (() => {
  const panel = $('owl-listen');
  let session;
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
        return {site:mix?'Микс YouTube':'Плейлист YouTube',url:'https://www.youtube.com/playlist?list='+id,music:'https://music.youtube.com'+link,mix};
      }
      if (!/^[\w-]{11}$/.test(video || '')) return;
      return {site:'Клип YouTube',url:'https://www.youtube.com/watch?v='+video,music:'https://music.youtube.com/watch?v='+video};
    }
    const spotify = path.match(/^\/(?:intl-[a-z]+\/)?playlist\/([a-zA-Z0-9]{22})\/?$/);
    if (host === 'open.spotify.com' && spotify) {
      return {site:'Spotify',url:'https://open.spotify.com/playlist/'+spotify[1],embed:'https://open.spotify.com/embed/playlist/'+spotify[1]};
    }
    if (['music.yandex.ru','music.yandex.com','music.yandex.kz','music.yandex.by'].includes(host)) {
      const match = path.match(/^\/users\/([\w.-]+)\/playlists\/(\d+)\/?$/);
      return {site:'Яндекс Музыка',url:url.origin+path,embed:match ? 'https://music.yandex.ru/iframe/#playlist/'+match[1]+'/'+match[2] : null};
    }
    return {site:host,url:safe};
  }
  function card(item) {
    const link = (url,text) => el('a',{href:url,rel:'noopener noreferrer',target:'_blank',textContent:text,title:url});
    const box = el('div',{className:'owl-playlist'},
      el('div',{className:'owl-art'},el('span',{textContent:'♫'})),
      el('div',{className:'owl-meta'},el('small',{textContent:'ТОЛЬКО У ТЕБЯ'}),el('b',{textContent:item.site}),
      el('span',{textContent:item.music ? 'Без запуска клипа в Созвоне' : 'Звук не передаётся в комнату'})));
    if (item.music) {
      box.append(el('div',{className:'owl-help',textContent:(item.mix?'Состав микса может меняться. ':'')+'Для прослушивания без видео выбери «Трек» в YouTube Music, если доступно по подписке.'}),
        link(item.music,'Открыть в YouTube Music ↗'),link(item.url,'Оригинал ↗'));
    } else box.append(link(item.url,'На сайте ↗'));
    if (item.embed) {
      const play = smallButton('Открыть плеер','',() => {
        if (box.querySelector('iframe')) return;
        const frame = el('iframe',{title:item.site,allow:'encrypted-media; fullscreen; picture-in-picture',
          referrerPolicy:'strict-origin-when-cross-origin',src:item.embed});
        frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation');
        box.append(frame);
        play.replaceWith(smallButton('Закрыть плеер','',()=>{frame.remove(); box.append(play);}));
      });
      box.append(play);
    }
    return box;
  }
  function close() {
    session = null;
    panel.replaceChildren();
    panel.classList.add('hidden');
  }
  function refresh(voice) {
    if (session && (voice !== session || !window.ChannelOwl.allowed(voice,'playlists') ||
        state.selectedRoomId !== voice.roomId || state.sovonOpen || !voice.owlInvited)) close();
  }
  $('owl-link').onclick = async () => {
    const v = state.room;
    if (!v?.owlInvited || !window.ChannelOwl.allowed(v,'playlists')) return;
    const value = await askText('Личная ссылка ведущего','',{hint:'Ссылка останется на этом устройстве. Онлайн-плеер слышишь только ты. Для общего эфира выбери свои файлы.',maxlength:2048,label:'Ссылка на трек или плейлист'});
    if (!value || state.room !== v || !v.owlInvited || state.selectedRoomId !== v.roomId || !window.ChannelOwl.allowed(v,'playlists')) return;
    const item = parse(value.trim());
    if (!item) return toast('Нужна публичная HTTPS-ссылка на плейлист.');
    const row = card(item);
    row.append(smallButton('Закрыть','',close));
    panel.replaceChildren(row);
    panel.classList.remove('hidden');
    session = v;
  };
  return {parse, card, refresh, close};
})();
