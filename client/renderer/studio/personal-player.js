window.PersonalPlayer = (() => {
  const panel=$('personal-player'), toggle=$('sovon-music');
  const part=id=>$('personal-'+id);
  function copy(id) {
    const node=$('owl-'+id).cloneNode(true);
    for (const item of [node,...node.querySelectorAll('[id]')]) item.id=item.id.replace(/^owl-/,'personal-');
    return node;
  }
  panel.append(copy('deck'),el('div',{className:'owl-actions'},
    el('span',{className:'muted small',textContent:'Слышишь только ты'}),
    copy('volume'),copy('files'),copy('pick'),copy('tracks')),copy('queue'));
  part('pick').before(smallButton('Онлайн по ссылке','personal-link',()=>window.OwlPlaylist.personalLink()));
  if (window.desktop?.musicLibrary) part('pick').before(smallButton('Мои плейлисты','personal-lists',()=>window.MusicLists.open()));
  const float=smallButton('Плавающее окно','local-float',()=>window.OwlPlaylist.floatLocal(true));
  part('tracks').after(float);
  const {action,sourceTools}=window.OwlSurface;
  action(toggle,'headphones','Мой плеер');
  action(part('pick'),'add','Свои треки · до 20 файлов по 25 МБ');
  action(panel.querySelector('.personal-link'),'link','Онлайн по ссылке');
  if (panel.querySelector('.personal-lists')) action(panel.querySelector('.personal-lists'),'lists','Мои плейлисты');
  action(part('tracks'),'list','Очередь');
  action(float,'float','Плавающее окно');
  sourceTools(panel);
  part('volume').title='Громкость';
  part('volume').setAttribute('aria-label','Громкость');
  part('pick').classList.remove('hidden');
  const view=window.OwlDeck.create('personal');
  let audio, url, tracks=[], index=-1;
  function refresh() {
    panel.classList.toggle('playing',!!audio);
    float.classList.toggle('hidden',!audio || !document.body.moveBefore);
    if (!audio && !tracks.length) window.OwlPlaylist?.floatLocal(false);
    part('deck').classList.toggle('hidden',!audio);
    window.OwlDeck.queue('personal',tracks,index,play);
    if (!audio) return;
    part('number').textContent='ЛИЧНЫЙ ПЛЕЕР   ·   '+(index+1)+' / '+tracks.length;
    part('prev').disabled=!index;
    part('next').disabled=index===tracks.length-1;
    part('pause').classList.toggle('paused',audio.paused);
    part('pause').setAttribute('aria-label',audio.paused?'Продолжить':'Пауза');
  }
  function stop() {
    if (audio) {
      unwatch?.();
      unwatch=null;
      audio.onended=audio.onerror=audio.onplaying=audio.onpause=audio.ontimeupdate=audio.onloadedmetadata=null;
      audio.pause();
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
      audio=null;
    }
    view.clear();
    index=-1;
    refresh();
  }
  let unwatch;
  function play(i) {
    if (!tracks[i]) return;
    stop();
    index=i;
    const a=audio=new Audio();
    unwatch=window.SovonCompanion?.watch(a,'soundtrack');
    a.onpause=a.onplaying=refresh;
    a.onended=()=>tracks[i+1]?play(i+1):part('stop').click();
    const failed=()=>{
      if (audio===a) { stop(); toast('Не удалось воспроизвести файл.'); }
    };
    a.onerror=failed;
    a.src=url=URL.createObjectURL(tracks[i]);
    view.update({file:tracks[i]});
    view.bind({audio:a});
    refresh();
    a.play().catch(failed);
  }
  part('prev').onclick=()=>play(index-1);
  part('next').onclick=()=>play(index+1);
  part('pause').onclick=()=>audio.paused?audio.play().catch(()=>toast('Не удалось продолжить.')):audio.pause();
  part('stop').onclick=()=>{stop();window.OwlPlaylist.floatLocal(false);};
  const files=part('files');
  part('pick').onclick=()=>files.click();
  files.onchange=()=>{
    const items=Array.from(files.files);
    files.value='';
    if (panel.classList.contains('hidden') || !items.length) return;
    if (tracks.length+items.length>20 || items.some(f=>!f.size||f.size>25*1024*1024||!/[.](mp3|wav|ogg|m4a)$/i.test(f.name))) {
      return toast('До 20 файлов MP3, WAV, OGG или M4A по 25 МБ.');
    }
    tracks.push(...items);
    if (audio) refresh(); else play(0);
  };
  function close() {
    tracks=[];
    stop();
    panel.classList.add('hidden');
    action(toggle,'headphones','Мой плеер');
    toggle.setAttribute('aria-expanded','false');
  }
  function open() {
    window.OwlPlaylist.closePersonal();
    panel.classList.remove('hidden');
    action(toggle,'close','Закрыть личный плеер');
    toggle.setAttribute('aria-expanded','true');
    refresh();
  }
  toggle.onclick=()=>panel.classList.contains('hidden')?open():close();
  return {open,close};
})();
