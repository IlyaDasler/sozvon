// The native view is above the DOM. Only expose the slot while completely
// inside its scroller, unobstructed and on the selected panel.
window.OwlSurface=(()=>{
  let current,revision=0,refreshTimer;
  const services=new Map();
  const paths={
    prev:'M5 5v14M19 5 9 12l10 7z',next:'M19 5v14M5 5l10 7-10 7z',
    pause:'M7 5h3v14H7zM14 5h3v14h-3z',play:'M7 4.5 19 12 7 19.5z',
    list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
    volume:'M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8M19 5q7 7 0 14'
  };
  // Official app artwork is bundled so opening settings never contacts a provider.
  const brands={ya:'Яндекс Музыка',vk:'VK Музыка',zv:'Звук',sp:'Spotify'};
  function brand(code) {
    return el('img',{className:'owl-brand',src:'studio/brands/'+code+'.webp',alt:'',width:38,height:38});
  }
  function serviceBrand(item) {
    const code=Object.keys(brands).find(key=>brands[key]===item.service || item.resource?.startsWith(key+':'));
    return code ? brand(code) : null;
  }
  function icon(name) {
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    const path=document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',paths[name]);
    if (['prev','next','play','pause'].includes(name)) path.setAttribute('fill','currentColor');
    svg.append(path);
    return svg;
  }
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
    for (const [code,name] of Object.entries(brands)) {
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
          offline:'Не подключено',checking:'Проверяю…',challenge:'Пройди проверку в окне Звука',verifyZvuk:'Звук просит пройти проверку',verifyService:'Сервис просит подтвердить вход',loginFailed:'Не удалось открыть вход в Звук',zvukHome:'Нажми «Войти» в окне Звука',zvukId:'Заверши вход по номеру телефона в окне Звука',signingIn:'Заверши вход в окне сервиса',auth:'Требуется вход'})[status] || 'Не удалось проверить вход';
        clear.hidden=status!=='connected' && status!=='saved';
        connect.hidden=status==='connected' || status==='checking' || !window.desktop.connectMusicService;
        connect.textContent=status==='loginFailed'?'Повторить вход':['challenge','zvukHome','zvukId','signingIn'].includes(status)?'Показать окно':['saved','unknown','verifyZvuk','verifyService'].includes(status)?'Проверить вход':'Подключить';
      };
      render('checking');
      services.set(code,render);
      $('music-services-list').append(el('div',{className:'owl-service-row'},
        brand(code),
        el('div',{},el('b',{textContent:name}),label),el('div',{className:'owl-service-actions'},connect,clear)));
    }
  }
  function musicDeck(options,showService,reload,id) {
    const viewer=options.viewer;
    const follow=options.sequence && window.MusicLists.follow(options);
    const album=/^https:\/\/music\.yandex\.[a-z]+\/album\//.test(options.url);
    let sample={},signature='',dragging=false,pending,notice='',emptySince,lastAttempt;
    const retry=smallButton('Повторить','owl-retry',async()=>{
      notice='';pending=null;emptySince=Date.now();
      retry.disabled=true;
      try {
        const previous=lastAttempt;
        if(!viewer && !sample.failed && !sample.auth && !sample.challenge && previous?.playing &&
            previous.track && sample.queue?.some(r=>r.id===previous.track)){
          const index=sample.queue[previous.index]?.id===previous.track?previous.index:sample.queue.findIndex(r=>r.id===previous.track);
          if(!sample.playing || sample.track!==previous.track)await send(sample.track===previous.track?(album?'resume':'toggle'):'pick',{track:previous.track,index});
        }else await reload();
      } catch {toast('Не удалось повторить загрузку.');}
      finally {retry.disabled=false;}
    });
    retry.hidden=true;
    const message=el('span',{className:'owl-feedback',role:'status'});
    const time=ms=>Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
    const lengthText=ms=>ms>=500 ? time(Math.round(ms/1000)*1000) : '—:—';
    const status=el('b',{textContent:'Загружаю очередь…'});
    const subtitle=el('span');
    const albumName=el('span',{className:'owl-album'});
    const fallback='studio/covers/vinyl.webp';
    const disc=el('img',{className:'owl-disc',src:fallback,alt:'',referrerPolicy:'no-referrer'});
    disc.onerror=()=>{if (disc.getAttribute('src')!==fallback) disc.src=fallback;};
    const queue=el('div',{className:'owl-tracks',role:'list',ariaLabel:'Очередь'});
    const clock=el('span',{className:'owl-time'});
    const slider=el('input',{type:'range',min:0,max:1,step:1,value:0,ariaLabel:'Позиция',disabled:true});
    const volume=el('input',{type:'range',min:0,max:100,value:window.OwlDeck.savedLevel(),ariaLabel:'Моя громкость'});
    const percent=el('span');
    const updateLevel=()=>{paintRange(volume);percent.textContent=volume.value+'%';};
    let levelFrame;
    volume.oninput=()=>{
      window.OwlDeck.rememberLevel(+volume.value);
      updateLevel();
      if (levelFrame) return;
      levelFrame=requestAnimationFrame(()=>{
        levelFrame=0;
        if(root.isConnected) window.desktop.musicPageClock(id,{action:'level',volume:+volume.value/100}).catch(()=>{});
      });
    };
    updateLevel();
    async function send(action,details={}) {
      if ((viewer && (!sample.linked || action!=='pick')) || (pending && action!=='pick')) return;
      notice='';
      const request={action,track:details.track,index:details.index,previous:sample.track,wasPlaying:sample.playing===true,position:sample.position,playing:action!=='toggle' || !sample.playing,at:Date.now()};
      if (action!=='seek') {
        pending=request;
        lastAttempt=request;
        message.textContent='';
      }
      if (action==='toggle' && sample.track) details={...details,track:sample.track,playing:request.playing};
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
    const activeRow=rows=>rows.find(r=>r.id===sample.track && r.current) || rows.find(r=>r.id===sample.track);
    const pick=(id,index)=>viewer && id===sample.track ? options.roomToggle() : id===sample.track && !sample.waiting && (index==null || sample.queue[index]===activeRow(sample.queue)) ?
      (album && !sample.playing ? send('resume',{track:id}) : send('toggle')) : send('pick',{track:id,index});
    slider.oninput=()=>{dragging=true;paintRange(slider);clock.textContent=time(+slider.value)+' / '+lengthText(+slider.max);};
    slider.onchange=()=>{dragging=false;send('seek',{position:+slider.value});};
    slider.onpointercancel=slider.onblur=()=>{dragging=false;};
    const toggle=smallButton('',viewer?'owl-room-toggle':'owl-toggle',()=>{
      if (viewer) return options.roomToggle();
      if (sample.track) return pick(sample.track);
      if (sample.playing) return send('toggle');
      if (sample.queue?.length) pick(sample.queue[0].id);
    });
    function step(delta) {
      if (viewer) {
        const id=delta>0 ? sample.after : sample.before;
        if (id) pick(id);
        return;
      }
      const rows=sample.queue || [],index=rows.indexOf(activeRow(rows));
      // The service's Previous may restart the current song or use shuffled order.
      const adjacent=index>=0 && rows[index+delta];
      if (adjacent) return pick(adjacent.id,index+delta);
      if (!viewer && !rows.length) return send(delta>0?'next':'previous');
    }
    const previous=smallButton('','owl-previous',()=>step(-1));
    const next=smallButton('','owl-next',()=>step(1));
    previous.append(icon('prev'));next.append(icon('next'));
    previous.title=previous.ariaLabel='Предыдущий трек';
    next.title=next.ariaLabel='Следующий трек';
    previous.disabled=next.disabled=toggle.disabled=true;
    const queueLabel=el('span',{textContent:'Очередь'});
    const list=smallButton('','owl-list-toggle',()=>{
      queue.hidden=!queue.hidden;
      list.setAttribute('aria-expanded',String(!queue.hidden));
      if (!queue.hidden) {
        const node=queue.querySelector('[aria-current]');
        if (node) queue.scrollTop=Math.max(0,node.offsetTop-queue.clientHeight/3);
      }
    });
    list.append(icon('list'),queueLabel);
    queue.hidden=true;
    queue.id='queue-'+crypto.randomUUID();
    list.setAttribute('aria-controls',queue.id);
    list.setAttribute('aria-expanded','false');
    const transport=el('div',{className:'owl-transport'},viewer?null:previous,toggle,viewer?null:next);
    const root=el('div',{className:'owl-deck'},
      el('div',{className:'owl-playing'},
        el('div',{className:'owl-record'},disc,el('div',{},status,subtitle,albumName)),
        transport,
        el('div',{className:'owl-progress'},slider,clock),
        el('label',{className:'owl-level',title:'Громкость только у тебя'},icon('volume'),volume,percent),list),
      queue,message,retry);
    return {root,get volume(){return +volume.value/100;},
    selectTrack(id) {
      if (!viewer && !pending && !sample.waiting && id!==sample.track &&
          sample.queue?.some(r=>r.id===id)) pick(id);
    },
    update(value) {
      sample=value || {};
      if (follow?.(sample,pick)) return true;
      const rows=sample.queue || [];
      const selectable=!viewer || sample.linked===true;
      const active=activeRow(rows);
      const now=Date.now();
      const gate=sample.auth || sample.challenge;
      if (sample.loading || sample.restoring || rows.length || gate || sample.playing) emptySince=null;
      else emptySince ??= now;
      const empty=sample.denied || sample.cdnError && !rows.length || emptySince && now-emptySince>8000;
      const confirmed=req=>req && !sample.waiting && sample.playing===req.playing &&
        (req.track ? sample.track===req.track : req.action==='toggle' || (sample.track && sample.track!==req.previous));
      // Only a known, still-playing previous row proves a failed switch.
      // Initial playback, delayed IDs and a restarted clock aren't that case.
      const unchanged=req=>req?.wasPlaying && req.track && req.previous && req.track!==req.previous &&
        sample.track===req.previous && !sample.waiting && sample.playing===true &&
        (!Number.isFinite(req.position) || sample.position>=req.position-500);
      if (pending) {
        const match=pending.track && sample.track===pending.track;
        if (gate || sample.failed || confirmed(pending)) pending=null;
        else if (!viewer && album && match && pending.action==='pick' && !sample.waiting && sample.playing===false &&
            !pending.retried && now-pending.at>1500) {
          // A selection may update the album bar without starting playback.
          // Recheck the exact ID in the service before sending a single Play.
          pending.retried=true;
          options.control('resume',{track:pending.track}).catch(()=>{});
        } else if (now-pending.at>(album?9000:5500)) {
          notice=!pending.playing?'Не удалось поставить на паузу.':
            sample.playing?(unchanged(pending)?'Трек не переключился. Нажми «Повторить».':''):
            album?'Яндекс Музыка не начала воспроизведение. Нажми «Повторить», чтобы запустить выбранный трек снова.':
            'Воспроизведение не началось. Попробуй ещё раз.';
          pending=null;
        }
      }
      if (gate || sample.failed || sample.returned || (!pending && (confirmed(lastAttempt) ||
          sample.playing && lastAttempt?.playing && !unchanged(lastAttempt)))) notice='';
      message.textContent=notice;
      retry.hidden=!(sample.failed || empty || notice);
      const prompt=sample.denied?'VK ограничил доступ к плейлисту. Проверь аккаунт или вставь полную ссылку через «Заменить ссылку».':sample.cdnError?'Не удалось загрузить плеер с cdn-new.zvuk.com. Проверь доступ к сайту Звука и нажми «Повторить».':sample.failed?'Сервис не загрузился. Проверь соединение и нажми «Повторить».':
        sample.challenge?'Сервис просит пройти проверку.':sample.auth?'Подключи аккаунт в настройках «Музыкальные сервисы».':
          empty?'Сервис не показал доступных треков. Проверь вход или повтори загрузку.':'Загружаю список треков…';
      if (gate || (!rows.length && !notice && !sample.loading && (empty || sample.failed))) message.textContent=prompt;
      list.disabled=!rows.length;
      queueLabel.textContent=rows.length?'Очередь · '+rows.length:'Очередь';
      const key=JSON.stringify([selectable,rows.length?'':prompt,rows]);
      if (signature!==key) {
        signature=key;
        const fragment=document.createDocumentFragment();
        rows.forEach((r,i)=>{
          const item=el(selectable?'button':'div',selectable?{type:'button',onclick:()=>pick(r.id,i)}:{},
            el('span',{textContent:String(i+1).padStart(2,'0')}),
            el('b',{textContent:r.title || 'Трек '+(i+1)}),el('span',{textContent:r.artist}));
          item.dataset.track=r.id;
          fragment.append(el('div',{role:'listitem'},item));
        });
        queue.replaceChildren(fragment);
        if (!rows.length) queue.append(el('span',{textContent:prompt}));
      }
      const current=sample.track || '';
      const index=rows.indexOf(active);
      if (root.dataset.current!==current || root.dataset.index!==String(index)) {
        root.dataset.index=String(index);
        dragging=false;
        slider.value=0;
        paintRange(slider);
      }
      if (root.dataset.current!==current || queue.querySelector('[aria-current]')?.dataset.track!==sample.track) {
        root.dataset.current=current;
        queue.querySelector('[aria-current]')?.removeAttribute('aria-current');
        const node=active && queue.children[rows.indexOf(active)]?.firstChild;
        if (node) {
          node.setAttribute('aria-current','true');
          if (node.offsetTop<queue.scrollTop || node.offsetTop+node.offsetHeight>queue.scrollTop+queue.clientHeight)
            queue.scrollTop=node.offsetTop;
        }
      }
      status.textContent=active?.title || (active?'Трек '+(index+1):sample.playing?'Идёт воспроизведение':sample.failed?'Ошибка загрузки':gate?'Нужна проверка':viewer?'Жду ведущего':rows.length?'Выбери трек':empty?'Нет доступных треков':'Загружаю очередь…');
      const shown=active || (!sample.playing && !viewer ? rows[0] : null);
      if (!active && shown && !viewer && !sample.track) status.textContent=shown.title || 'Трек 1';
      subtitle.textContent=shown?.artist || (rows.length?'В очереди · '+rows.length:'Онлайн-плеер');
      albumName.textContent=shown?.album || '';
      for (const n of [status,subtitle,albumName]) n.title=n.textContent;
      const art=shown?.cover || fallback;
      if (disc.dataset.art!==art) {disc.dataset.art=art;disc.src=art;}
      root.classList.toggle('is-playing',!!sample.playing);
      const playing=viewer?sample.roomPlaying:sample.playing;
      const action=playing?'pause':'play';
      if (toggle.dataset.icon!==action) {
        toggle.replaceChildren(icon(action));
        toggle.dataset.icon=action;
      }
      toggle.title=toggle.ariaLabel=(playing?'Пауза':'Воспроизвести')+(options.roomToggle?' для всех':'');
      if (viewer && selectable!==!!next.parentNode) transport.replaceChildren(selectable ? previous : toggle,...(selectable?[toggle,next]:[]));
      previous.disabled=!!pending || !sample.track || (viewer ? !sample.before : !!rows.length && index<=0);
      next.disabled=!!pending || !sample.track || (viewer ? !sample.after : !!rows.length && (index<0 || index===rows.length-1));
      toggle.disabled=viewer ? typeof sample.roomPlaying!=='boolean' : !!pending || (!sample.playing && !sample.track && !rows.length);
      queue.inert=!!pending && pending.action!=='pick';
      slider.disabled=!!pending || !!viewer || sample.seekable===false || !sample.duration || !sample.track;
      if (!dragging) {
        const duration=sample.duration>=500 ? sample.duration : shown?.duration || 0;
        slider.max=duration || 1;
        slider.value=duration ? sample.position || 0 : 0;
        paintRange(slider);
        clock.textContent=time(sample.position || 0)+' / '+lengthText(duration);
        slider.title=viewer?'Перематывает ведущий':sample.track && slider.disabled && !pending?'Сервис пока не разрешает перемотку':'Перемотать';
      }
    }};
  }
  function mount(parent,id,options) {
    current?.remove();
    const slot=el('div',{className:'owl-surface'});
    const screen=el('div',{className:'owl-screen',textContent:'Загружаю страницу…'});
    const controls=el('div',{className:'owl-web-controls'});
    const toggle=smallButton('Пауза',options.viewer?'owl-room-toggle':'owl-toggle',options.viewer?options.roomToggle:options.toggle);
    const full=smallButton('На весь экран','owl-theater',async()=>{
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await slot.requestFullscreen();
      } catch {toast('Не удалось развернуть плеер.');}
    });
    controls.append(el('b',{textContent:new URL(options.url).hostname}),toggle,full);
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
    const deck=options.catalogue ? musicDeck(options,showService,()=>window.desktop.musicPageClock(id,{action:'reload'}),id) : null;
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
    let floating, wasHere;
    if (options.voice && !deck && document.body.moveBefore) {
      floating=window.OwlPlaylist.popout(slot,()=>{
        if (state.room===options.voice) openRoomChat(options.voice.roomId);
      },options.stop,true);
      full.before(smallButton('Плавающее окно','owl-float',()=>floating.show(true)));
    }
    toggle.disabled=true;
    let last='', frame, stamp=0;
    function layout(now) {
      if (current!==api) return;
      frame=requestAnimationFrame(layout);
      if (now-stamp<30) return;
      stamp=now;
      if (floating && !modal.open && !document.fullscreenElement) {
        const here=state.selectedRoomId===options.voice.roomId && !state.sovonOpen && !settingsOpen();
        if (wasHere!==undefined && here!==wasHere) floating.show(!here);
        wasHere=here;
      }
      let rect=null;
      const {top,left,width,height,right,bottom}=screen.getBoundingClientRect();
      if (width>120 && height>72 && top>=28 && bottom<=innerHeight+1 && left>=0 && right<=innerWidth+1 &&
          !document.querySelector('dialog[open]:not(.owl-check),#dialog:not(.hidden),#room-create:not(.hidden),.ask-backdrop:not(.hidden)') &&
          (document.fullscreenElement===slot || slot.closest('.player-pop') || !settingsOpen()) &&
          [left+12,right-12,left+width/2].every(x=>[top+12,bottom-12,top+height/2].every(y=>document.elementFromPoint(x,y)===screen))) {
        rect={x:left,y:top,width,height};
      }
      const key=JSON.stringify(rect);
      if (key!==last) {last=key;window.desktop.positionMusicPage(id,rect);}
    }
    const api=current={
      get volume(){return deck?.volume;},
      selectTrack(id){deck?.selectTrack(id);},
      update(sample) {
        if (sample?.returned) modal.close();
        if (deck && sample?.challenge && !manual) showService(true);
        if (deck && manual && (sample?.returned || sample?.auth || sample?.failed)) {
          modal.close();
          showService(false);
        }
        if (deck?.update(sample)) return true;
        verify.hidden=modal.open || !(sample?.challenge || sample?.auth || (sample?.waiting && manual));
        slot.classList.toggle('owl-verifying',!!(sample?.challenge || sample?.auth));
        if (screen.textContent) screen.textContent='';
        retry.hidden=!sample?.waiting || !!sample?.restoring;
        toggle.disabled=!sample || !!sample.waiting;
        toggle.textContent=((options.viewer?sample?.roomPlaying:sample?.playing)?'Пауза':'Продолжить')+(options.roomToggle?' для всех':'');
        toggle.hidden=!!sample?.waiting;
      },
      remove() {
        if (current!==api) return;
        current=null;
        modal.close();
        cancelAnimationFrame(frame);
        window.desktop.positionMusicPage(id,null);
        floating?.dispose();
        slot.remove();
      }
    };
    frame=requestAnimationFrame(layout);
    return api;
  }
  return {mount,refreshServices,serviceBrand};
})();
