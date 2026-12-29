// One allowlist for the renderer and the isolated service window. Never follow redirects here.
(() => {
  const bases = {ya:'https://music.yandex.ru', zv:'https://zvuk.com', vk:'https://vk.ru', sp:'https://open.spotify.com'};
  const names = {ya:'Яндекс Музыка', zv:'Звук', vk:'VK Музыка', sp:'Spotify'};
  const labels = {artist:'Исполнитель', track:'Трек', playlist:'Плейлист', playlists:'Плейлист',
    release:'Альбом', album:'Альбом', podcast:'Подкаст', episode:'Эпизод', show:'Подкаст',
    station:'Станция', book:'Аудиокнига', compilation:'Подборка'};
  const sections = {tracks:'Треки',albums:'Альбомы',releases:'Релизы',popular:'Популярное',
    singles:'Синглы',similar:'Похожие исполнители',compilations:'Сборники',videos:'Клипы',also:'Участие'};
  const opaque = /^(?:token|access_token|auth|key|password|code|signature|access_key|hash|secret|oauth_token)$/i;
  // Paste only. Neither the shared resource nor a restored link may carry a query.
  function taggedVideo(raw,u) {
    if (!u.search || raw!==u.href) return;
    const host=u.hostname, path=u.pathname;
    if (!(host==='mover.uz' && /^\/(?:watch|video\/embed)\/[\w-]{4,39}\/?$/.test(path) ||
          /^(?:www\.)?vimeo\.com$/.test(host) && /^\/[1-9]\d{0,14}\/?$/.test(path) ||
          host==='player.vimeo.com' && /^\/video\/[1-9]\d{0,14}\/?$/.test(path) ||
          /^(?:www\.)?dailymotion\.com$/.test(host) && /^\/video\/x[a-z0-9]{3,15}\/?$/.test(path))) return;
    const seen=new Set();
    for (const tag of u.search.slice(1).split('&')) {
      if (!/^(?:t=\d{1,5}s?|utm_(?:source|medium|campaign|term|content)=[\w.-]{1,39})$/.test(tag)) return;
      const key=tag.split('=')[0];
      if (seen.has(key)) return;
      seen.add(key);
    }
    const page=publicPage(u.origin+path);
    // Generic pages must still pass the room dialog's public page check.
    if (page) return page.playerUrl ? page : {site:page.site,url:page.url};
  }
  function parse(raw) {
    if (typeof raw!=='string' || raw.length>2048 || !/^https:\/\//i.test(raw) ||
        /[\\#\s\u0000-\u001f]|\/\.{1,2}(?:[/?]|$)|%2e/i.test(raw)) return;
    let u;
    try { u=new URL(raw); } catch { return; }
    if (u.username || u.password || u.port || [...u.searchParams.keys()].some(k=>opaque.test(k))) return;
    const host=u.hostname;
    let path=u.pathname.slice(1).replace(/\/$/,'');
    if (!path || path.length>380) return;
    const video=taggedVideo(raw,u);
    if (video) return video;
    if (/^(?:(?:www|m)\.)?rutube\.ru$/.test(host)) {
      const clip=/^(?:video|shorts|play\/embed)\/([a-f0-9]{32})$/i.exec(path);
      if (!clip || [...u.searchParams.keys()].some(k=>!/^(?:utm_\w+|t|start|r|from|ref|autoplay)$/i.test(k))) return;
      return publicPage('https://rutube.ru/video/'+clip[1].toLowerCase()+'/');
    }
    function page(code,kind,share=true,extra={}) {
      const service=names[code];
      const section=kind==='artist' && sections[path.split('/').at(-1)];
      return {site:service+' · '+(section || labels[kind]),service,
        url:(code==='ya'?u.origin:bases[code])+'/'+path,
        ...(share?{resource:code+':'+path}:{}),...extra};
    }
    let m;
    if (/^music\.yandex\.(ru|by|kz|com|uz)$/.test(host)) {
      if (/^album\/\d{1,20}\/track\/\d{1,20}$/.test(path)) return page('ya','track');
      if (/^artist\/\d{1,20}(?:\/(?:tracks|albums|popular|singles|similar|compilations|videos|also))?$/.test(path)) return page('ya','artist');
      if ((m=/^(album|track|podcast|episode|book)\/\d{1,20}$/.exec(path))) return page('ya',m[1]);
      if ((m=/^users\/([\w.-]{1,128})\/playlists\/(\d{1,20})$/.exec(path))) {
        return page('ya','playlist',false,{embed:'https://music.yandex.ru/iframe/#playlist/'+m[1]+'/'+m[2]});
      }
      if (/^playlists\/[\w.-]{1,128}$/.test(path)) {
        return page('ya','playlist',/^playlists\/(?:\d{1,20}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(path));
      }
      if (/^playlists?\/[\w.-]{1,128}\/track\/\d{1,20}$/.test(path)) return page('ya','track',false);
    }
    if (/^(?:www\.|m\.)?zvuk\.com$/.test(host)) {
      if (/^artist\/\d{1,20}(?:\/(?:tracks|albums|releases|popular|singles|similar|compilations|videos|also))?$/.test(path)) return page('zv','artist');
      if ((m=/^(track|release|playlist|podcast|episode|book|compilation|station)\/\d{1,20}$/.exec(path))) return page('zv',m[1]);
      if (/^(?:release|playlist)\/\d{1,20}\/tracks$/.test(path)) return page('zv',path.split('/')[0]);
    }
    if (/^(?:(?:www|m)\.)?(?:vkvideo\.ru|vk\.ru|vk\.com)$/.test(host)) {
      let ref=path;
      if (path==='video_ext.php') ref='video'+u.searchParams.get('oid')+'_'+u.searchParams.get('id');
      else if (u.searchParams.get('z') && /^(?:video|videos|feed|wall|clips|public|club)/.test(path))
        ref=u.searchParams.get('z').split('/')[0];
      const video=/^(live|video|clip)(-?[1-9]\d{0,18})_([1-9]\d{0,18})$/.exec(ref);
      if (video) {
        const [,type,owner,id]=video;
        return {vkVideo:true,site:type==='live'?'VK Видео · Прямой эфир':'VK Видео',
          resource:'vkv:'+ref,url:'https://vkvideo.ru/'+ref,
          embed:'https://vkvideo.ru/video_ext.php?oid='+owner+'&id='+id+'&hd=2'};
      }
    }
    if (/^(?:(?:www|m|music)\.)?vk\.(ru|com)$/.test(host)) {
      if (/^(?:audio(?:s-?\d+)?|music)$/.test(path)) {
        const z=u.searchParams.get('z') || u.searchParams.get('w') || '';
        const playlist=u.searchParams.get('playlist');
        path=z ? z.split('/')[0] : playlist ? 'audio_playlist'+playlist : '';
      }
      if (/^audio_playlist-?\d+_/.test(path)) path='music/playlist/'+path.slice(14);
      if ((m=/^(?:music\/(playlist|album|track)\/|audio)(-?\d{1,20}_\d{1,20})(_[\w-]{1,96})?$/.exec(path))) {
        // A VK access suffix belongs to the sender. Never pass it to the room.
        const item=page('vk',m[1] || 'track',!m[3]);
        if (m[3]) item.publicCopy='vk:'+path.slice(0,-m[3].length);
        return item;
      }
      if (/^(?:music\/)?artist\/[\w-]{1,100}(?:\/(?:tracks|albums))?$/.test(path)) return page('vk','artist');
    }
    if (host==='open.spotify.com') {
      path=path.replace(/^(?:intl-[a-zA-Z-]+|embed)\//,'');
      if ((m=/^(playlist|album|track|artist|episode|show)\/[a-zA-Z0-9]{22}$/.exec(path))) {
        return page('sp',m[1],true,{embed:bases.sp+'/embed/'+path,service:undefined});
      }
    }
  }
  // Only public paths without query strings, userinfo, fragments or private hosts.
  function publicPage(url) {
    if (typeof url!=='string' || url.length>740 || !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/(?:[\w~-][\w.~-]*\/)*[\w~-][\w.~-]*\/?$/.test(url)) return;
    const host=new URL(url).hostname;
    if (/(?:^|\.)(?:localhost|local|lan|home\.arpa|internal|onion|invalid|test|example|vk\.com|vk\.ru|vkvideo\.ru|yandex\.ru|zvuk\.com|spotify\.com|youtube\.com|youtu\.be)$/.test(host) ||
        /\/(?:oauth|auth|login|logout|reset|invite|token|key|password|admin|api)(?:\/|$)/i.test(url) ||
        /(?:^|\/)[\w-]{40,}(?:\/|$)/.test(url)) return;
    if (/(^|\.)rutube\.ru$/.test(host)) {
      const clip=/^https:\/\/rutube\.ru\/video\/([a-f0-9]{32})\/$/.exec(url);
      if (!clip) return;
      return {website:true,site:'RUTUBE',url,resource:'web:'+url,playerUrl:'https://rutube.ru/play/embed/'+clip[1]};
    }
    const mover=host==='mover.uz' && /^\/(?:watch|video\/embed)\/([\w-]{4,64})\/?$/.exec(new URL(url).pathname);
    return {website:true,site:host,url,resource:'web:'+url,
      ...(mover?{playerUrl:'https://mover.uz/video/embed/'+mover[1]+'/'}:{})};
  }
  function fromResource(value) {
    if (typeof value==='string' && value.startsWith('web:')) return publicPage(value.slice(4));
    if (typeof value!=='string' || value.length>160) return;
    if (value.startsWith('vkv:')) {
      const item=parse('https://vkvideo.ru/'+value.slice(4));
      return item?.vkVideo && item.resource===value ? item : undefined;
    }
    if (!/^(?:ya|zv|vk|sp):/.test(value)) return;
    const result=parse(bases[value.slice(0,2)]+'/'+value.slice(3));
    if (result?.resource===value) return result;
  }
  function validTrack(resource,id) {
    if (typeof id!=='string' || typeof resource!=='string') return false;
    if (resource.startsWith('vk:')) return /^-?\d{1,20}_\d{1,20}$/.test(id);
    return /^(ya|zv):/.test(resource) && /^\d{1,20}$/.test(id);
  }
  const api=Object.freeze({parse,fromResource,publicPage,validTrack});
  if (typeof module!=='undefined' && module.exports) module.exports=api;
  else window.MusicLinks=api;
})();
