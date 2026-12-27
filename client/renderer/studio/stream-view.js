// The native view is above the DOM. Only expose the slot while completely
// inside its scroller, unobstructed and on the selected panel.
window.OwlSurface=(()=>{
  let current,revision=0,refreshTimer;
  const services=new Map();
  async function refreshServices(background=false) {
    clearTimeout(refreshTimer);
    const check=++revision,user=state.me?.id,base=Api.base;
    if (!background) for (const render of services.values()) render('checking');
    if (!user || !window.desktop?.musicServiceStatus) return;
    const result=await window.desktop.musicServiceStatus().catch(()=>null);
    if (revision!==check || user!==state.me?.id || base!==Api.base) return;
    for (const [code,render] of services) render(result?.[code] || 'unknown');
    refreshTimer=setTimeout(()=>{
      if (settingsOpen() && $('music-services-tab').classList.contains('active')) refreshServices(true);
    },3500);
  }
  if (window.desktop?.forgetMusicService && $('music-services-tab')) {
    $('music-services-tab').classList.remove('hidden');
    for (const [code,name] of Object.entries({ya:'Яндекс Музыка',vk:'VK Музыка',zv:'Звук',sp:'Spotify'})) {
      const label=el('span',{className:'owl-connection'});
      const connect=smallButton('Подключить','owl-connect',async()=>{
        connect.disabled=true;
        const user=state.me?.id,base=Api.base;
        const ok=await window.desktop.connectMusicService(code).catch(()=>false);
        if (!ok && user===state.me?.id && base===Api.base) toast('Не удалось открыть вход в сервис.');
        connect.disabled=false;
        refreshServices();
      });
      const clear=smallButton('Выйти','owl-forget',async()=>{
        const user=state.me?.id,base=Api.base;
        if (!await ask('Плеер этого сервиса закроется. Для личных записей потребуется войти снова.',
          {title:'Выйти из «'+name+'»?',danger:true,ok:'Выйти'})) return;
        if (!user || user!==state.me?.id || base!==Api.base) return;
        clear.disabled=true;
        const ok=await window.desktop.forgetMusicService(code).catch(()=>false);
        clear.disabled=false;
        refreshServices();
        if (user===state.me?.id && base===Api.base) toast(ok?'Данные сервиса удалены с этого устройства.':'Не удалось удалить данные. Попробуй ещё раз.');
      });
      const render=status=>{
        label.dataset.status=status;
        label.textContent=({connected:'Подключено',saved:'Вход сохранён на устройстве',guest:'Гостевой доступ',
          offline:'Не подключено',checking:'Проверяю…',auth:'Требуется вход'})[status] || 'Не удалось проверить вход';
        clear.hidden=status!=='connected' && status!=='saved';
        connect.hidden=status==='connected' || status==='checking' || !window.desktop.connectMusicService;
        connect.textContent=status==='saved'?'Проверить вход':'Подключить';
      };
      render('checking');
      services.set(code,render);
      $('music-services-list').append(el('div',{className:'owl-service-row'},el('div',{},el('b',{textContent:name}),label),clear,connect));
    }
  }
  function musicDeck(options,showService,reload) {
    const viewer=options.viewer;
    const album=/^https:\/\/music\.yandex\.[a-z]+\/album\//.test(options.url);
    let sample={},signature='',dragging=false,pending,notice='',emptySince,lastAttempt;
    const retry=smallButton('Повторить','owl-retry',async()=>{
      notice='';pending=null;emptySince=Date.now();
      retry.disabled=true;
      try {await reload();} catch {toast('Не удалось повторить загрузку.');}
      finally {retry.disabled=false;}
    });
    retry.hidden=true;
    const message=el('span',{className:'owl-feedback',role:'status'});
    const time=ms=>Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
    const status=el('b',{textContent:'Загружаю очередь…'});
    const subtitle=el('span');
    const disc=el('div',{className:'owl-disc'});
    const queue=el('div',{className:'owl-tracks',role:'list',ariaLabel:'Очередь'});
    const clock=el('span',{className:'owl-time'});
    const slider=el('input',{type:'range',min:0,max:1,step:1,value:0,ariaLabel:'Позиция',disabled:true});
    const volume=el('input',{type:'range',min:0,max:100,value:100,ariaLabel:'Громкость'});
    async function send(action,details={}) {
      if (viewer || pending) return;
      notice='';
      const request={action,track:details.track,previous:sample.track,playing:action!=='toggle' || !sample.playing,at:Date.now()};
      if (action!=='seek') {
        pending=request;
        lastAttempt=request.track || (action==='toggle' && request.playing ? sample.track : null);
        message.textContent='';
      }
      const result=await options.control(action,details).catch(()=>null);
      if (!root.isConnected || (action!=='seek' && pending!==request)) return;
      if (result?.auth || result?.challenge) {
        pending=null;
        if (result.challenge) showService(true);
      } else if (!result || result.changed===false || result.failed) {
        pending=null;
        notice='Не удалось управлять записью. Попробуй выбрать трек снова.';
        message.textContent=notice;
      }
    }
    const pick=id=>id===sample.track && !sample.waiting && !(album && !sample.playing && !sample.position) ?
      send('toggle') : send('pick',{track:id});
    slider.oninput=()=>{dragging=true;clock.textContent=time(+slider.value)+' / '+time(+slider.max);};
    slider.onchange=()=>{dragging=false;send('seek',{position:+slider.value});};
    slider.onpointercancel=slider.onblur=()=>{dragging=false;};
    const toggle=smallButton('▶','owl-toggle',()=>sample.track ? pick(sample.track) : sample.playing ? send('toggle') : pick(sample.queue[0].id));
    const previous=smallButton('◀','owl-previous',()=>send('previous'));
    const next=smallButton('▶','owl-next',()=>send('next'));
    previous.ariaLabel='Предыдущий трек';
    next.ariaLabel='Следующий трек';
    previous.disabled=next.disabled=toggle.disabled=true;
    const transport=el('div',{className:'owl-transport'},viewer?null:previous,viewer?null:toggle,viewer?null:next,
      el('label',{},'Громкость',volume));
    const root=el('div',{className:'owl-deck'},
      el('div',{className:'owl-playing'},
        el('div',{className:'owl-record'},disc,el('div',{},status,subtitle)),
        el('div',{className:'owl-progress'},slider,clock),transport,
        retry),queue,message);
    return {root,get volume(){return +volume.value/100;},update(value) {
      sample=value || {};
      const rows=sample.queue || [];
      const active=rows.find(r=>r.id===sample.track);
      const now=Date.now();
      const gate=sample.auth || sample.challenge;
      if (sample.loading || sample.restoring || rows.length || gate || sample.playing) emptySince=null;
      else emptySince ??= now;
      const empty=sample.denied || sample.cdnError && !rows.length || emptySince && now-emptySince>8000;
      if (pending) {
        const match=pending.track ? sample.track===pending.track :
          pending.action==='toggle' || (sample.track && sample.track!==pending.previous);
        if (gate || sample.failed || (match && sample.playing===pending.playing)) pending=null;
        else if (album && match && pending.action==='pick' && sample.playing===false &&
            !pending.retried && now-pending.at>1500) {
          // A selection may update the album bar without starting playback.
          // Recheck the exact ID in the service before sending a single Play.
          pending.retried=true;
          options.control('resume',{track:pending.track}).catch(()=>{});
        } else if (now-pending.at>(album?9000:5500)) {
          pending=null;
          notice='Воспроизведение не началось. Попробуй выбрать трек снова.';
        }
      }
      if (gate || sample.failed || sample.returned || sample.playing && !pending && sample.track===lastAttempt) notice='';
      message.textContent=notice;
      retry.hidden=!(sample.failed || empty || notice);
      const prompt=sample.denied?'VK ограничил доступ к плейлисту. Проверь аккаунт или вставь полную ссылку через «Заменить ссылку».':sample.cdnError?'Не удалось загрузить плеер с cdn-new.zvuk.com. Проверь доступ к сайту Звука и нажми «Повторить».':sample.failed?'Сервис не загрузился. Проверь соединение и нажми «Повторить».':
        sample.challenge?'Сервис просит пройти проверку.':sample.auth?'Подключи аккаунт в настройках «Музыкальные сервисы».':
          empty?'Сервис не показал доступных треков. Проверь вход или повтори загрузку.':'Загружаю список треков…';
      const key=JSON.stringify([rows.length?'':prompt,rows]);
      if (signature!==key) {
        signature=key;
        queue.replaceChildren(...rows.map((r,i)=>{
          const item=el(viewer?'div':'button',viewer?{}:{type:'button',onclick:()=>pick(r.id)},
            el('span',{textContent:String(i+1).padStart(2,'0')}),
            el('b',{textContent:r.title || 'Трек '+(i+1)}),el('span',{textContent:r.artist}));
          item.dataset.track=r.id;
          return el('div',{role:'listitem'},item);
        }));
        if (!rows.length) queue.append(el('span',{textContent:prompt}));
      }
      const current=sample.track || '';
      if (root.dataset.current!==current || queue.querySelector('[aria-current]')?.dataset.track!==sample.track) {
        root.dataset.current=current;
        queue.querySelector('[aria-current]')?.removeAttribute('aria-current');
        const node=current && Array.from(queue.children).find(row=>row.firstChild?.dataset?.track===current)?.firstChild;
        if (node) {
          node.setAttribute('aria-current','true');
          if (node.offsetTop<queue.scrollTop || node.offsetTop+node.offsetHeight>queue.scrollTop+queue.clientHeight)
            queue.scrollTop=node.offsetTop;
        }
      }
      const index=rows.indexOf(active);
      status.textContent=active?.title || (active?'Трек '+(index+1):sample.playing?'Идёт воспроизведение':sample.failed?'Ошибка загрузки':gate?'Нужна проверка':viewer?'Жду ведущего':rows.length?'Выбери трек':empty?'Нет доступных треков':'Загружаю очередь…');
      subtitle.textContent=active?.artist || (rows.length?'В очереди · '+rows.length:'Онлайн-плеер');
      root.classList.toggle('is-playing',!!sample.playing);
      toggle.textContent=sample.playing?'❚❚':'▶';
      toggle.ariaLabel=sample.playing?'Пауза':'Воспроизвести';
      previous.disabled=next.disabled=!!pending || !sample.track;
      toggle.disabled=!!pending || (!sample.playing && !sample.track && !rows.length);
      queue.inert=!!pending;
      slider.disabled=!!pending || !!viewer || sample.seekable===false || !sample.duration || !sample.track;
      if (!dragging) {
        slider.max=sample.duration || 1;
        slider.value=sample.duration ? sample.position || 0 : 0;
        clock.textContent=time(sample.position || 0)+' / '+(sample.duration ? time(sample.duration) : '—:—');
      }
    }};
  }
  function mount(parent,id,options) {
    current?.remove();
    const slot=el('div',{className:'owl-surface'});
    const screen=el('div',{className:'owl-screen',textContent:'Загружаю страницу…'});
    const controls=el('div',{className:'owl-web-controls'});
    const toggle=smallButton('Пауза','owl-toggle',options.toggle);
    const full=smallButton('На весь экран','owl-theater',async()=>{
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await slot.requestFullscreen();
      } catch {toast('Не удалось развернуть плеер.');}
    });
    controls.append(el('b',{textContent:new URL(options.url).hostname}),options.viewer?el('span',{textContent:'Ведёт участник комнаты'}):toggle,full);
    const retry=smallButton('Повторить','owl-retry',async()=>{
      retry.disabled=true;
      try { await window.desktop.musicPageClock(id,{action:'reload'}); }
      finally { retry.disabled=false; }
    });
    const modal=el('dialog',{className:'owl-check'});
    const verify=smallButton('Окно проверки','owl-verify',async()=>{
      if (document.fullscreenElement===slot) await document.exitFullscreen();
      if (current!==api || modal.open) return;
      modal.append(controls,screen);
      modal.showModal();
      verify.hidden=full.hidden=true;
      back.hidden=false;
      last='';
    });
    const back=smallButton('В плеер','owl-check-back',()=>modal.close());
    modal.onclose=()=>{
      if (current!==api) return;
      slot.prepend(controls,screen);
      back.hidden=true;
      full.hidden=false;
      last='';
    };
    back.hidden=verify.hidden=retry.hidden=true;
    full.before(verify,retry,back);
    slot.onfullscreenchange=()=>{full.textContent=document.fullscreenElement===slot?'Выйти из полноэкранного режима':'На весь экран';};
    slot.append(controls,screen,modal);
    const deck=options.catalogue ? musicDeck(options,showService,()=>window.desktop.musicPageClock(id,{action:'reload'})) : null;
    let manual=false;
    function showService(visible) {
      manual=visible;
      slot.classList.toggle('owl-music',!visible);
      deck.root.classList.toggle('hidden',visible);
      controls.classList.toggle('hidden',!visible);
      screen.classList.toggle('hidden',!visible);
      if (!visible) window.desktop.positionMusicPage(id,null);
    }
    if (deck) {
      controls.replaceChildren(el('b',{textContent:new URL(options.url).hostname}),
        verify,retry,back,smallButton('Вернуться в плеер','owl-return',async()=>{
          modal.close();
          showService(false);
          await window.desktop.musicPageClock(id,{action:'return'}).catch(()=>{});
        }));
      slot.append(deck.root);
      showService(false);
    }
    parent.append(slot);
    toggle.disabled=true;
    let last='', frame, stamp=0;
    function layout(now) {
      if (current!==api) return;
      frame=requestAnimationFrame(layout);
      if (now-stamp<30) return;
      stamp=now;
      let rect=null;
      const {top,left,width,height,right,bottom}=screen.getBoundingClientRect();
      if (width>120 && height>72 && top>=28 && bottom<=innerHeight+1 && left>=0 && right<=innerWidth+1 &&
          !document.querySelector('dialog[open]:not(.owl-check),#dialog:not(.hidden),#room-create:not(.hidden),.ask-backdrop:not(.hidden)') &&
          (document.fullscreenElement===slot || !settingsOpen()) &&
          [left+12,right-12,left+width/2].every(x=>[top+12,bottom-12,top+height/2].every(y=>document.elementFromPoint(x,y)===screen))) {
        rect={x:left,y:top,width,height};
      }
      const key=JSON.stringify(rect);
      if (key!==last) {last=key;window.desktop.positionMusicPage(id,rect);}
    }
    const api=current={
      get volume(){return deck?.volume;},
      update(sample) {
        if (sample?.returned) modal.close();
        if (deck && sample?.challenge && !manual) showService(true);
        if (deck && manual && (sample?.returned || sample?.auth || sample?.failed)) {
          modal.close();
          showService(false);
        }
        deck?.update(sample);
        verify.hidden=modal.open || !(sample?.challenge || sample?.auth || (sample?.waiting && manual));
        slot.classList.toggle('owl-verifying',!!(sample?.challenge || sample?.auth));
        if (screen.textContent) screen.textContent='';
        retry.hidden=!sample?.waiting || !!sample?.restoring;
        toggle.disabled=!sample || !!sample.waiting;
        toggle.textContent=sample?.playing?'Пауза':'Продолжить';
        toggle.hidden=!!sample?.waiting;
      },
      remove() {
        if (current!==api) return;
        current=null;
        modal.close();
        cancelAnimationFrame(frame);
        window.desktop.positionMusicPage(id,null);
        slot.remove();
      }
    };
    frame=requestAnimationFrame(layout);
    return api;
  }
  return {mount,refreshServices};
})();
