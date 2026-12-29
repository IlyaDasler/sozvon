// The native view is above the DOM. Only expose the slot while completely
// inside its scroller, unobstructed and on the selected panel.
window.OwlSurface=(()=>{
  let current,revision=0,refreshTimer;
  const services=new Map();
  const paths={
    prev:'M5 5v14M19 5 9 12l10 7z',next:'M19 5v14M5 5l10 7-10 7z',
    pause:'M7 5h3v14H7zM14 5h3v14h-3z',play:'M7 4.5 19 12 7 19.5z',
    replay:'M3 4v6h6M3.3 10a9 9 0 1 1 .7 6M10 9l5 3-5 3z',
    list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
    volume:'M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8M19 5q7 7 0 14'
  };
  // Official app artwork is bundled so opening settings never contacts a provider.
  const brands={ya:'Яндекс Музыка',vk:'VK Музыка',zv:'Звук',sp:'Spotify'};
  const browserName=key=>key==='edge'?'Edge':key==='chrome'?'Chrome':'';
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
  // Preserve the actual button nodes (handlers, disabled state, fullscreen
  // activation and focus) when moving actions into a common header.
  Object.assign(paths,{
    add:'M9 17V6l11-2v12M9 10l11-2M9 17a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0M20 16a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0M2 7h4M4 5v4',
    radio:'M9 8a5 5 0 0 0 0 8M15 8a5 5 0 0 1 0 8M6 5a9 9 0 0 0 0 14M18 5a9 9 0 0 1 0 14M13.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
    headphones:'M3 15v-3a9 9 0 0 1 18 0v3M3 15a2 2 0 0 1 2-2h2v7H5a2 2 0 0 1-2-2zM21 15a2 2 0 0 0-2-2h-2v7h2a2 2 0 0 0 2-2z',
    trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
    edit:'M4 16 16 4a2.83 2.83 0 0 1 4 4L8 20l-5 1zM14 6l4 4',
    plus:'M5 12h14M12 5v14',left:'M20 12H4m7-7-7 7 7 7',right:'M4 12h16m-7-7 7 7-7 7',
    confirm:'M4 12l5 5L20 6',
    power:'M12 3v9M6.5 6.5a8.5 8.5 0 1 0 11 0',
    close:'M6 6l12 12M18 6 6 18',
    link:'M10 13.9a4.7 4.7 0 0 0 6.7 0l3.2-3.2a4.75 4.75 0 0 0-6.7-6.7l-1.6 1.6M14 10.1a4.7 4.7 0 0 0-6.7 0l-3.2 3.2a4.75 4.75 0 0 0 6.7 6.7l1.6-1.6',
    float:'M20.5 9V5.5a1 1 0 0 0-1-1h-16a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h5M12 12h9.5v7.5H12Z',
    full:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
    shrink:'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5',
    back:'M10 5 3 12l7 7M3 12h12a5 5 0 0 1 5 5v1',
    dock:'M5 17h14', screen:'M3 4h18v13H3zM8 21h8M12 17v4M9 10l3-3 3 3M12 7v7',
    lists:'M3 5h13M3 10h8m-8 5h5m7 3V10l6-1.5V12M15 18a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0Z',
    external:'M14 4h6v6M20 4 10 14M10 5H4v15h15v-6',
    grip:'M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01',
    busy:'M20 12a8 8 0 1 1-8-8'
  });
  function action(node,name,label) {
    if(node.dataset.action===name && node.ariaLabel===label)return node;
    node.classList.add('player-action');
    node.dataset.action=name;
    node.dataset.tip=node.ariaLabel=label;
    node.removeAttribute('title');
    node.replaceChildren(icon(name));
    return node;
  }
  function broadcasting(start,on) {
    start.hidden=on;
    const close=start.closest('.player-tools')?.querySelector('.owl-close');
    if(close) action(close,'close',on?'Завершить эфир для всех и закрыть плеер':'Закрыть плеер');
  }
  function sourceTools(panel) {
    const row=panel.querySelector('.owl-actions');
    const group=el('div',{className:'player-tools',role:'group',ariaLabel:'Источники и управление плеером'});
    for(const node of row.querySelectorAll('button'))group.append(node);
    row.append(group);
  }
  function toolbar(box) {
    const group=el('div',{className:'player-tools',role:'group',ariaLabel:'Управление плеером'});
    const actions={ 'owl-local':'add','owl-external':'external','owl-open':'play','owl-sync':'play','owl-sync-join':'play','owl-window':'screen',
      'owl-float':'float','owl-full':'full','owl-replace':'link','mix-open':'lists','owl-close':'close'};
    for(const node of box.querySelectorAll(':scope > button,:scope > .owl-external,:scope > .mix-playing > .mix-open')){
      const name=Object.keys(actions).find(key=>node.classList.contains(key));
      if(!name)continue;
      group.append(action(node,actions[name],node.ariaLabel || node.textContent));
    }
    const meta=box.querySelector(':scope > .owl-meta, :scope > span');
    if(meta)meta.after(group);
    else box.prepend(group);
    return group;
  }
  function renderBrowser(info) {
    const selector=$('media-browser');
    if (!selector) return;
    $('media-browser-settings').classList.toggle('hidden',!info?.available?.length);
    if (!info?.available?.length) return;
    for (const option of selector.options) option.hidden=option.value!=='builtin' && !info.available.includes(option.value);
    if (!selector.disabled) selector.value=info.engine;
    const engine=browserName(info.engine);
    $('media-browser-note').textContent=info.engine==='builtin'?
      'Музыка открывается в Созвоне. Здесь можно выбрать установленный браузер для входа и запуска музыки.':
      'Яндекс Музыка, VK и Звук используют отдельные профили '+engine+' в Созвоне. VK Видео использует вход VK. При смене браузера может потребоваться вход заново.';
    selector.onchange=async()=>{
      if (selector.disabled) return;
      const user=state.me?.id,base=Api.base;
      selector.disabled=true;
      const changed=await window.desktop.selectMediaBrowser(selector.value).catch(()=>false);
      selector.disabled=false;
      if (user!==state.me?.id || base!==Api.base) return refreshServices();
      if (!changed) {
        selector.value=info.engine;
        toast('Не удалось сменить браузер. Закрой плеер и окна входа в сервисы и повтори попытку.');
      }
      return refreshServices();
    };
  }
  async function refreshServices(background=false) {
    clearTimeout(refreshTimer);
    const check=++revision,user=state.me?.id,base=Api.base;
    if (!background) for (const render of services.values()) render('checking');
    if (!user || !window.desktop?.musicServiceStatus) return;
    const [result,engines]=await Promise.all([window.desktop.musicServiceStatus().catch(()=>null),
      window.desktop.mediaBrowsers?.().catch(()=>null)]);
    if (revision!==check || user!==state.me?.id || base!==Api.base) return;
    renderBrowser(engines);
    for (const [code,render] of services) render(result?.[code] || 'unknown');
    refreshTimer=setTimeout(()=>{
      if (settingsOpen() && $('music-services-tab').classList.contains('active')) refreshServices(true);
    },3500);
  }
  if (window.desktop?.clearMusicCache && $('music-cache-clear')) {
    $('music-cache').classList.remove('hidden');
    const clear=$('music-cache-clear');
    clear.onclick=async()=>{
      const user=state.me?.id,base=Api.base;
      if (!user || clear.disabled) return;
      clear.disabled=true;
      const ok=await window.desktop.clearMusicCache().catch(()=>false);
      clear.disabled=false;
      if (user===state.me?.id && base===Api.base)
        toast(ok?'Кэш плеера очищен.':'Не удалось очистить кэш плеера. Попробуй ещё раз.');
    };
  }
  if (window.desktop?.forgetMusicService && $('music-services-tab')) {
    window.desktop.onMusicConnected?.(()=>refreshServices(true));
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
        if (!await ask('Плеер этого сервиса закроется. Выход действует только для выбранного профиля плеера.',
          {title:'Выйти из «'+name+'»?',danger:true,ok:'Выйти'})) return;
        if (!user || user!==state.me?.id || base!==Api.base) return;
        clear.disabled=true;
        const ok=await window.desktop.forgetMusicService(code).catch(()=>false);
        clear.disabled=false;
        refreshServices();
        if (user===state.me?.id && base===Api.base) toast(ok?'Данные сервиса удалены из выбранного профиля.':'Не удалось удалить данные. Попробуй ещё раз.');
      });
      const render=status=>{
        label.dataset.status=status;
        label.textContent=({connected:'Подключено',saved:'Вход сохранён на устройстве',guest:'Гостевой доступ',
          zvukAssets:'Страница Звука загрузилась не полностью',
          offline:'Не подключено',checking:'Проверяю…',challenge:'Пройди проверку в окне Звука',verifyZvuk:'Звук просит пройти проверку',verifyService:'Сервис просит подтвердить вход',loginFailed:'Не удалось открыть вход в Звук',zvukHome:'Нажми «Войти» в окне Звука',zvukId:'Заверши вход по номеру телефона в окне Звука',signingIn:'Заверши вход в окне сервиса',auth:'Требуется вход'})[status] || 'Не удалось проверить вход';
        clear.hidden=status!=='connected' && status!=='saved';
        connect.hidden=status==='connected' || status==='checking' || !window.desktop.connectMusicService;
        connect.textContent=status==='zvukAssets'?'Загрузить ещё раз':status==='loginFailed'?'Повторить вход':['challenge','zvukHome','zvukId','signingIn'].includes(status)?'Показать окно':['saved','unknown','verifyZvuk','verifyService'].includes(status)?'Проверить вход':'Подключить';
      };
      render('checking');
      services.set(code,render);
      $('music-services-list').append(el('div',{className:'owl-service-row'},
        brand(code),
        el('div',{},el('b',{textContent:name}),label),el('div',{className:'owl-service-actions'},connect,clear)));
    }
  }
  function musicDeck(options,showService,reload,id,code) {
    const viewer=options.viewer;
    const follow=options.sequence && window.MusicLists.follow(options);
    const yandex=/^https:\/\/music\.yandex\.[a-z]+\//.test(options.url);
    const zvuk=options.url.startsWith('https://zvuk.com/');
    let sample={},renderedRows=[],renderedSelectable,dragging=false,pending,notice='',emptySince,lastAttempt,stall,recoveredZero;
    let zvukPaused=false,commandRevision=0,albumRestore;
    // The room's hold can suppress a late start even without an explicit pick.
    const watchAlbum=yandex && !viewer && options.roomToggle && /\/album\/\d+\/?$/.test(options.url);
    let tail,advance;
    // The provider can change rows at the end of a song without a pick.
    // Observe only the adjacent row at zero. Never create a pending command
    // here: its recovery path can click Play or reload the provider.
    function observeAdvance(rows,active,now) {
      if (!watchAlbum) return;
      if (pending || albumRestore || sample.auth || sample.challenge || sample.denied || sample.failed ||
          sample.returned || sample.restoring || sample.loading || sample.waiting || !active) {
        tail=advance=null;
        return;
      }
      if (sample.playing) {
        advance=tail=null;
        const duration=sample.duration || active.duration;
        if (duration>2000 && sample.position>=duration-2000 && sample.position<=duration+500) {
          const index=rows.indexOf(active)+1,track=rows[index]?.id;
          if (track && track!==active.id) tail={from:active.id,track,index,at:now};
        }
        return;
      }
      const expected=advance || tail;
      if (!expected) return;
      if (tail && sample.ended===tail.from && active.id===tail.from && now-tail.at<3000) return;
      tail=null;
      if (sample.playing!==false || sample.position!==0 || active.id!==expected.track ||
          rows[expected.index]!==active || rows[expected.index-1]?.id!==expected.from ||
          !advance && now-expected.at>=3000) {
        advance=null;
        return;
      }
      if (!advance) {
        lastAttempt=null;
        notice='';
        advance={...expected,at:now};
      }
      // Same observation budget as AlbumTransfers. Expiry only exposes Retry.
      advance.failed=now-advance.at>=36000;
    }
    // The old rows remain usable for choosing a target, never for driving
    // the new document. Only the provider's returned rows can resolve a pick.
    function restoredIndex(rows,track,index) {
      if (rows===albumRestore.rows && rows[index]?.id===track) return index;
      // When IDs repeat, wait for the requested occurrence to arrive.
      const old=albumRestore.rows;
      let occurrence=0;
      if (old[index]?.id===track) for (let i=0;i<index;i++) if (old[i].id===track) occurrence++;
      for (let i=0;i<rows.length;i++) if (rows[i].id===track && occurrence--===0) return i;
      return -1;
    }
    function restoreSnapshot() {
      const {rows,request:{track,index}}=albumRestore;
      const selected=restoredIndex(rows,track,index);
      return {queue:rows,track,position:0,playing:false,seekable:false,index:selected,
        ...(pending?.playing?{buffering:true}:{})};
    }
    function restoredPick(track,index,automatic) {
      return send('pick',{track,index,...(automatic?{retryAfterReload:true}:{})},true);
    }
    function restoreChoice(track,index,automatic=false) {
      const state=albumRestore,request=state.request;
      const fresh=state.ready && state.source?.queue;
      const row=fresh?.length ? restoredIndex(fresh,track,index) : -1;
      // A different row has its own recovery budget, even when selected
      // while the preceding row's document is still reloading.
      if (!automatic && (track!==request.track ||
          index!=null && index!==restoredIndex(state.rows,request.track,request.index)))
        state.newChoice=true;
      if (row!==-1) {
        albumRestore=pending=null;
        if (state.newChoice) return send('pick',{track,index:row});
        return restoredPick(track,row,automatic);
      }
      if (state.failed) return recoverQueue({action:'pick',track,index,playing:true});
      request.track=track;
      request.index=index;
      // Selecting even the same row while the document loads is a fresh
      // user request. Only an uninterrupted automatic retry shares a deadline.
      request.automatic=automatic;
      sample=restoreSnapshot();
      lastAttempt=pending=request;
      notice='';
      options.refreshClock?.();
    }
    // Keep the requested row across a single cold reload. Never restart an
    // already moving player or replay a request after a different selection.
    async function recoverQueue(request,automatic=false,manualRetry=false) {
      commandRevision++;
      follow?.manual();
      stall=null;
      const current=pending=lastAttempt={...request,reloading:true,recovered:true,automatic:yandex && automatic,ready:false,at:Date.now()};
      if (yandex && !viewer && request.track && renderedRows.some(row=>row.id===request.track))
        albumRestore={request:current,rows:renderedRows};
      notice=message.textContent='';
      retry.hidden=true;
      const guarded=yandex && (automatic || manualRetry) && request.track;
      const result=await options.control('reload',guarded?{ifIdle:request.track,...(manualRetry?{manualRetry:true}:{})}:{}).catch(()=>null);
      if (guarded && albumRestore?.request===current && result?.superseded) {
        // A concurrent pause still owns this selection. The old document
        // stayed open, so allow manual play on its next valid clock sample.
        if (pending!==current) {
          albumRestore.ready=true;
          options.refreshClock?.();
          return;
        }
        // The last clock tick can arrive just before the deadline and its
        // guarded reload just after. The old document is still usable.
        if (result.expired && current.automatic) {
          albumRestore.ready=albumRestore.failed=albumRestore.awaitingLateStart=true;
          albumRestore.source=sample;
          pending=null;
          notice=message.textContent='Не удалось загрузить выбранный трек. Повтори запуск или выбери другой трек.';
          retry.hidden=false;
          options.refreshClock?.();
          return;
        }
        albumRestore=null;
        if (current.track!==request.track || current.index!==request.index || result.expired) {
          pending=null;
          return send('pick',{track:current.track,index:current.index});
        }
      }
      if (guarded && pending===current && result?.superseded) {
        pending=lastAttempt=result.receivingTrack===request.track ? request : null;
        return;
      }
      if (albumRestore?.request===current && (!result || result.failed)) albumRestore.failed=true;
      if (pending===current && (!result || result.failed)) {
        pending=null;
        notice='Не удалось заново открыть подборку. Нажми «Повторить».';
      }
    }
    let pressedEarly;
    const retry=smallButton('Повторить','owl-retry',async event=>{
      if (retry.hidden || retry.disabled) return;
      if (viewer && options.relay && yandex) {
        const pressed=pressedEarly;
        pressedEarly=undefined;
        if (sample.retryId && (!event?.detail || pressed===sample.retryId))
          options.retryLoading?.(sample.retryId);
        return;
      }
      if (advance?.failed) return send('pick',{track:advance.track,index:advance.index});
      notice='';pending=null;emptySince=Date.now();
      retry.disabled=true;
      try {
        const previous=lastAttempt;
        if (zvuk && !viewer && !sample.auth && !sample.challenge && !sample.playing && previous?.playing &&
            previous.track && (sample.failed || previous.reloading || !sample.queue?.length)) {
          // A failed navigation has no current row. Keep the explicit selection
          // across Retry and resolve its ID only in the newly loaded document.
          await recoverQueue(previous);
        } else if (zvuk && !viewer && !sample.auth && !sample.challenge && !sample.playing &&
            sample.track && (stall || sample.buffering || sample.streamTimeout)) {
          // A stalled media element is often already unpaused, so another
          // play() on it does nothing. Reopen the catalogue only on Retry.
          const track=stall?sample.track:previous?.track || sample.track;
          await recoverQueue({action:'pick',playing:true,track,index:sample.queue?.findIndex(r=>r.id===track)});
        } else if (yandex && !viewer && !sample.auth && !sample.challenge && previous?.playing && previous.track &&
            !sample.playing && !sample.position) {
          await recoverQueue(previous);
        } else if(!viewer && !sample.failed && !sample.auth && !sample.challenge && previous?.playing &&
            previous.track && sample.queue?.some(r=>r.id===previous.track)){
          const index=sample.queue[previous.index]?.id===previous.track?previous.index:sample.queue.findIndex(r=>r.id===previous.track);
          if(!sample.playing || sample.track!==previous.track)await send(sample.track===previous.track?(yandex?'resume':'toggle'):'pick',{track:previous.track,index});
        }else await reload();
      } catch {toast('Не удалось повторить загрузку.');}
      finally {retry.disabled=false;}
    });
    retry.hidden=true;
    if (viewer && options.relay && yandex) retry.onpointerdown=()=>{pressedEarly=sample.retryId;};
    const message=el('span',{className:'owl-feedback',role:'status'});
    // Managed audio has no visible WebContentsView. A login needs the same
    // profile, so only an explicit host click may replace the headless player.
    const checkLogin=smallButton('Проверить вход','owl-profile-login',async()=>{
      if (checkLogin.hidden || checkLogin.disabled || !root.isConnected || viewer || options.relay ||
          !options.browserAudio || !code || !window.desktop?.connectMusicService) return;
      checkLogin.disabled=true;
      const user=state.me?.id,base=Api.base;
      const ok=await window.desktop.connectMusicService(code).catch(()=>false);
      checkLogin.disabled=false;
      if (!ok && user===state.me?.id && base===Api.base)
        toast('Не удалось открыть вход. Закрой плеер и проверь аккаунт в настройках «Музыкальные сервисы».');
    });
    checkLogin.hidden=true;
    function profilePrompt() {
      checkLogin.hidden=!(code && window.desktop?.connectMusicService);
      retry.hidden=true;
      return checkLogin.hidden?'Закрой плеер и проверь вход в настройках «Музыкальные сервисы».':
        '«Проверить вход» закроет плеер и откроет сервис в отдельном окне. После проверки запусти подборку снова.';
    }
    const time=ms=>Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
    const lengthText=ms=>ms>=500 ? time(Math.round(ms/1000)*1000) : '—:—';
    const status=el('b',{textContent:'Загружаю очередь…'});
    const subtitle=el('span');
    const albumName=el('span',{className:'owl-album'});
    // Keep a single local cover mounted across queue and transport updates.
    const disc=el('div',{className:options.voice?'owl-disc owl-sovon':'owl-disc owl-vinyl',ariaHidden:'true'});
    if (options.voice) options.onDisc?.(disc);
    const queue=el('div',{className:'owl-tracks',role:'list',ariaLabel:'Очередь'});
    function reveal(node,center=false) {
      if (!node || queue.hidden) return;
      const box=queue.getBoundingClientRect(),row=node.getBoundingClientRect();
      const top=row.top-box.top-queue.clientTop;
      if (center) queue.scrollTop+=top-(queue.clientHeight-row.height)/2;
      else if (top<0) queue.scrollTop+=top;
      else if (top+row.height>queue.clientHeight) queue.scrollTop+=top+row.height-queue.clientHeight;
    }
    queue.onkeydown=e=>{
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const item=e.target.closest('button[data-track]')?.parentElement;
      if (!item || item.parentElement!==queue) return;
      const choices={Home:queue.firstElementChild,End:queue.lastElementChild,
        ArrowUp:item.previousElementSibling,ArrowDown:item.nextElementSibling};
      if (!Object.hasOwn(choices,e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const button=choices[e.key]?.firstElementChild;
      button?.focus({preventScroll:true});
      reveal(button);
    };
    const clock=el('span',{className:'owl-time'});
    const slider=el('input',{type:'range',min:0,max:1,step:1,value:0,ariaLabel:'Позиция',disabled:true});
    const volumeProfile=window.OwlDeck.volumeProfile;
    const volume=el('input',{type:'range',min:0,max:100,value:window.OwlDeck.savedLevel(),ariaLabel:'Моя громкость'});
    const percent=el('span');
    const updateLevel=()=>{paintRange(volume);percent.textContent=volume.value+'%';};
    let levelFrame;
    volume.oninput=()=>{
      if (!window.OwlDeck.rememberLevel(+volume.value,volumeProfile)) return;
      updateLevel();
      if (options.localLevel) return options.localLevel(+volume.value/100);
      if (levelFrame) return;
      levelFrame=requestAnimationFrame(()=>{
        levelFrame=0;
        if(root.isConnected && volumeProfile===window.OwlDeck.volumeProfile)
          window.desktop.musicPageClock(id,{action:'level',volume:+volume.value/100}).catch(()=>{});
      });
    };
    updateLevel();
    async function send(action,details={},recovered=false) {
      if ((viewer && (!(options.relay || sample.linked) || action!=='pick')) || (pending && action!=='pick')) return;
      // The room snapshot is authoritative. Another participant can win a
      // simultaneous pick, so never lock the guest's deck on a local request.
      if (viewer && options.relay) return options.control(action,details).catch(()=>{});
      tail=advance=null;
      const revision=++commandRevision;
      follow?.manual();
      notice='';
      stall=null;
      const request={action,track:details.track ?? ((zvuk || yandex) && action==='toggle'?sample.track:undefined),index:details.index,recovered,previous:sample.track,wasPlaying:sample.playing===true,position:sample.position,playing:action!=='toggle' || !sample.playing,at:Date.now()};
      const restored=details.retryAfterReload ? sample : null;
      if (action!=='seek') {
        if (zvuk && !viewer) zvukPaused=!request.playing;
        pending=request;
        lastAttempt=request;
        message.textContent='';
        retry.hidden=true;
      }
      if (action==='toggle' && sample.track) details={...details,track:sample.track,playing:request.playing};
      const result=await options.control(action,details).catch(()=>null);
      // Seek is intentionally non-blocking. Its late IPC error must not
      // discard a newer queue selection or display Retry on another row.
      if (!root.isConnected || revision!==commandRevision ||
          (action==='seek' ? sample.track!==request.previous : pending!==request)) return;
      if (restored && result?.superseded && result.expired) {
        // The main process declined this click before dispatch. Preserve the
        // intended row and don't accept a late start without a fresh gesture.
        albumRestore={request,rows:restored.queue,source:restored,ready:true,failed:true};
        pending=null;
        notice=message.textContent='Не удалось загрузить выбранный трек. Повтори запуск или выбери другой трек.';
        retry.hidden=false;
        options.refreshClock?.();
      } else if (result?.auth || result?.challenge) {
        pending=null;
        if (options.browserAudio && !viewer && !options.relay) message.textContent=profilePrompt();
        else if (result.challenge) showService(true);
      } else if (!result || result.changed===false || result.failed) {
        pending=null;
        if (action==='seek') lastAttempt=null;
        notice=yandex && action==='pick' && result?.changed===false
          ? 'Кнопка воспроизведения трека пока недоступна. Нажми «Повторить».'
          : 'Не удалось управлять записью. Попробуй выбрать трек снова.';
        message.textContent=notice;
        retry.hidden=false;
        options.refreshClock?.();
      } else if (!viewer) options.refreshClock?.();
    }
    const activeRow=rows=>albumRestore && rows[sample.index]?.id===sample.track
      ? rows[sample.index] : rows.find(r=>r.id===sample.track && r.current) || rows.find(r=>r.id===sample.track);
    function pick(id,index) {
      if (viewer && id===sample.track && (index==null || sample.queue[index]===activeRow(sample.queue))) return options.roomToggle(failedRoomTrack());
      if (albumRestore) return restoreChoice(id,index);
      if (advance?.failed && id===advance.track && (index==null || index===advance.index))
        return send('pick',{track:id,index:advance.index});
      if ((yandex || zvuk) && pending?.playing && pending.track===id && (index==null || pending.index==null || index===pending.index)) return;
      if (!pending && id===sample.track && !sample.waiting && (index==null || sample.queue[index]===activeRow(sample.queue)))
        return yandex && !sample.playing ? send('resume',{track:id,index}) : send('toggle');
      return send('pick',{track:id,index});
    }
    async function restart(track,index) {
      const initial=sample;
      if (initial.seekable!==false) await send('seek',{position:0});
      if (root.isConnected && sample.track===track && !sample.playing && !pending) pick(track,index);
    }
    slider.oninput=()=>{dragging=true;paintRange(slider);clock.textContent=time(+slider.value)+' / '+lengthText(+slider.max);};
    slider.onchange=()=>{dragging=false;send('seek',{position:+slider.value});};
    slider.onpointercancel=slider.onblur=()=>{dragging=false;};
    // The album can acknowledge a selection well before requesting its
    // first range. Keep Pause available during that gap, including after
    // a reload, without targeting a different row in the provider bar.
    const bufferingTrack=()=>yandex && !viewer && pending?.playing ? pending.track :
      advance && !advance.failed ? advance.track : undefined;
    function pendingRow(value) {
      const track=bufferingTrack();
      if (!pending || !track || !options.roomToggle || albumRestore || track===value.track || value.auth || value.challenge ||
          value.failed || value.denied || value.waiting || value.restoring || value.loading) return;
      const queue=value.queue;
      const index=queue?.[pending.index]?.id===track ? pending.index : queue?.findIndex(row=>row.id===track);
      if (index>=0) return {queue,track,index,playing:false,position:0,
        duration:queue[index].duration || 0,seekable:false,buffering:true};
    }
    const canInterrupt=()=>!!(advance && !advance.failed) || !viewer && (yandex || zvuk) && !albumRestore && !sample.playing &&
      !!sample.track && pending?.playing && pending.track===sample.track && !pending.reloading &&
      (bufferingTrack()===sample.track || sample.buffering || sample.receivingTrack===sample.track);
    const failedRoomTrack=()=>viewer && options.relay && yandex && sample.startFailed &&
      !sample.roomPlaying && !sample.playing ? sample.track : undefined;
    let pressedRetry;
    const toggle=smallButton('',viewer?'owl-room-toggle':'owl-toggle',event=>{
      if (viewer) {
        // A late start can repaint Retry as Pause between press and click.
        const pressed=pressedRetry;
        pressedRetry=undefined;
        if (event?.detail>0 && pressed && pressed!==failedRoomTrack()) return;
        return options.roomToggle(failedRoomTrack());
      }
      if (albumRestore && pending) return cancelStart();
      // Returning from reload dispatches the pick before the next paint.
      // The visible Pause belongs to the requested row, not the old bar
      // that the new document may still be showing.
      const requested=toggle.dataset.icon==='pause' && pending?.action==='pick' && bufferingTrack();
      if (requested || canInterrupt()) {
        cancelStart();
        return options.control('transport',{track:requested || sample.track,playing:false}).catch(()=>{}).finally(()=>options.refreshClock?.());
      }
      if (sample.track) return pick(sample.track);
      if (sample.playing) return send('toggle');
      if (sample.queue?.length) pick(sample.queue[0].id);
    });
    if (viewer && options.relay && yandex) toggle.onpointerdown=()=>{pressedRetry=failedRoomTrack();};
    function step(delta) {
      if (viewer) {
        const id=delta>0 ? sample.after : sample.before;
        const index=sample.queue.indexOf(activeRow(sample.queue))+delta;
        const adjacent=options.relay && sample.queue[index]?.id===id?index:undefined;
        if (id && (id!==sample.track || adjacent!=null)) pick(id,adjacent);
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
    const queueLabel=el('span',{ariaHidden:'true'});
    const list=smallButton('','owl-list-toggle',()=>{
      queue.hidden=!queue.hidden;
      list.setAttribute('aria-expanded',String(!queue.hidden));
      if (!queue.hidden) {
        const node=queue.querySelector('[aria-current]');
        reveal(node,true);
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
      queue,message,checkLogin,retry);
    const prepare=url=>window.desktop.musicPageClock(id,{action:'prepare',url}).catch(()=>{});
    function cancelStart(){
      tail=advance=null;
      commandRevision++;
      // A room pause at the very end is still a manual action. Discard the
      // previous boundary before the provider reports a stopped clock.
      follow?.manual();
      // A timed-out selection can still start after pending has been cleared.
      if (albumRestore?.awaitingLateStart) albumRestore.awaitingLateStart=false;
      if (zvuk && !viewer) {
        // A paused preload at zero can still report buffering for many ticks.
        // Cancel both the pending command and the independent stall watchdog.
        zvukPaused=true;
        stall=null;
      } else if (!yandex || !pending?.playing) return;
      pending=lastAttempt=null;
      if (albumRestore) options.refreshClock?.();
    }
    return {root,get volume(){return +volume.value/100;},
    get startFailed(){
      return !!advance?.failed || !!(notice && !pending && !sample.playing && lastAttempt?.playing &&
        lastAttempt.track && lastAttempt.track===sample.track);
    },
    get bufferingTrack(){return bufferingTrack();},
    get retryableTrack(){
      return yandex && !viewer && !albumRestore && !pending?.recovered && sample.manualRetry &&
        !sample.playing && pending?.playing && !pending.reloading && pending.track===sample.track
        ? pending.track : undefined;
    },
    pendingRow,
    get nearEnd(){return (pending?.playing && !viewer && Date.now()-pending.at<2000) || follow?.nearEnd();},
    cancelStart,
    get recovery(){return albumRestore && restoreSnapshot();},
    resumeRecovery(){
      if (albumRestore && !pending) restoreChoice(albumRestore.request.track,albumRestore.request.index);
    },
    retryLoading(track) {
      if (!track || this.retryableTrack!==track) return;
      recoverQueue(pending,false,true);
    },
    retryTrack(track) {
      // Guest Play after a pause at zero is a new selection. The provider
      // may still display the previous song, so resolve the held ID in the
      // queue and reuse the host's pending/timeout handling, never toggle.
      if (!yandex || viewer || !track || pending || albumRestore || sample.auth || sample.challenge ||
          sample.denied || sample.failed || sample.waiting || sample.loading || sample.restoring || !sample.queue?.length) return false;
      const index=sample.queue.indexOf(sample.track===track ? activeRow(sample.queue) : sample.queue.find(r=>r.id===track));
      if (index<0) return false;
      send('pick',{track,index});
      return true;
    },
    selectTrack(id,index) {
      if (viewer || !sample.queue?.length || !albumRestore && (pending && (!pending.playing || pending.reloading) || sample.waiting)) return;
      const row=index==null ? sample.queue.find(r=>r.id===id) : sample.queue[index];
      if (row?.id===id && (row!==activeRow(sample.queue) ||
          albumRestore?.failed && !pending && id===albumRestore.request.track)) pick(id,index);
    },
    update(value) {
      sample=value || {};
      // The personal player learns its engine after mount. A managed browser
      // can be receiving the requested song while its bar still names the old
      // one. An absent range report alone is never permission to reload it.
      const browserAlbum=yandex && !viewer && !options.relay && options.browserAudio;
      const browserBusy=browserAlbum && (sample.receiving || sample.receivingTrack || sample.buffering);
      if (!sample.auth && !sample.challenge) checkLogin.hidden=true;
      if (albumRestore && (sample.auth || sample.challenge || sample.denied)) {
        albumRestore=pending=lastAttempt=null;
        notice='';
      }
      // The service may keep its buffering icon on the requested row or
      // revert to a paused predecessor. Neither remains an active retry
      // once the last transfer has expired. Keep the choice available.
      const expiredSelection=yandex && !viewer && !albumRestore && pending?.playing && pending.track &&
          (sample.expiredTrack===pending.track ||
           !browserBusy && pending.recovered && pending.action==='pick' && pending.bufferedAt && sample.streamTimeout) &&
          !sample.receivingTrack && !sample.receiving && !sample.playing &&
          // A paused predecessor can keep its own nonzero clock after reload.
          // Only the requested row's position can invalidate its start timeout.
          (!sample.position || sample.expiredTrack===pending.track && sample.track && sample.track!==pending.track) &&
          !sample.selecting && !sample.waiting && !sample.loading &&
          !sample.restoring && !sample.auth && !sample.challenge && !sample.denied &&
          !sample.failed && !sample.ended && sample.queue?.some(r=>r.id===pending.track);
      // Remember a stable idle rollback across the provider's own retry. After
      // a reset, leave that retry alone until the transfer budget expires.
      if (yandex && !viewer && !albumRestore && pending?.recovered && pending.action==='pick' &&
          pending.playing && !pending.reloading && !pending.rollbackTried && pending.track) {
        const ready=!browserBusy && !sample.waiting && !sample.selecting && !sample.auth && !sample.challenge &&
          !sample.failed && !sample.denied && !sample.loading && !sample.restoring && !sample.ended;
        if (ready && sample.track===pending.track) pending.observed=true;
        const delayed=sample.streamDelayed && sample.receivingTrack===pending.track;
        if (!ready || !pending.observed || !sample.track || sample.track===pending.track || sample.playing ||
            sample.position!==0 || (!expiredSelection && !delayed) || sample.queue?.[pending.index]?.id!==pending.track)
          pending.rollback=null;
        else if (pending.rollback?.track!==sample.track) pending.rollback={track:sample.track,at:Date.now()};
        else if ((!sample.streamTimeout || expiredSelection) && Date.now()-pending.rollback.at>=800) {
          const request=pending;
          request.rollbackTried=true;
          const details={track:request.track,index:request.index,ifCurrent:sample.track,ifPaused:true};
          if (!expiredSelection) {
            options.control('pick',details).catch(()=>{});
            return true;
          }
          // Let the room publish the paused selection before the correction
          // changes its revision. An intervening pause or pick cancels it.
          Promise.resolve().then(()=>{
            if (albumRestore?.request===request && albumRestore.awaitingLateStart && root.isConnected)
              options.control('pick',{...details,ifIdle:request.track}).catch(()=>{});
          });
        }
      }
      if (expiredSelection) {
        albumRestore={request:pending,rows:sample.queue,ready:true,failed:true,awaitingLateStart:true};
        pending=null;
        notice='Не удалось загрузить выбранный трек. Повтори запуск или выбери другой трек.';
      }
      if (albumRestore?.awaitingLateStart && sample.track===albumRestore.request.track &&
          sample.playing && sample.position>0 && !sample.waiting && !sample.failed) {
        albumRestore=null;
        notice='';
      }
      if (albumRestore) {
        const state=albumRestore,{request}=state;
        if (sample.returned) state.ready=true;
        state.source=!sample.loading && !sample.restoring && !sample.selecting && !sample.failed ? sample : null;
        if (sample.failed || Date.now()-request.at>20000) {
          state.failed=true;
          if (pending) {
            pending=null;
            notice='Не удалось восстановить выбранный трек. Нажми «Повторить».';
          }
        }
        if (pending && state.ready && state.source?.queue?.length &&
            restoredIndex(state.source.queue,request.track,request.index)!==-1) {
          if (sample.track===request.track && sample.playing && !sample.waiting) albumRestore=null;
          else {
            restoreChoice(request.track,request.index,request.automatic);
            return true;
          }
        }
        if (albumRestore) {
          // A restored provider may resume its own previous row. Silence it
          // once if a pause or the absence of the requested ID forbids play.
          if (!sample.playing) state.pausing=null;
          else if (sample.track && state.pausing!==sample.track) {
            state.pausing=sample.track;
            options.control('transport',{track:sample.track,playing:false}).catch(()=>{});
          }
          sample=restoreSnapshot();
        }
      }
      if (yandex && !viewer && !sample.auth && !sample.challenge && !sample.failed) {
        // A pause addresses the outgoing track only. Retire its response and
        // Retry state if the provider advanced while the command was in flight.
        if (lastAttempt?.action==='toggle' && lastAttempt.track && sample.track &&
            sample.track!==lastAttempt.track && !sample.waiting && !sample.selecting) {
          pending=lastAttempt=null;
          notice='';
        }
        // A restored provider session can start another row during initial
        // hydration. A range alone cannot tell which recording is audible.
        // Require two advancing samples and never interrupt an outgoing song
        // that was already playing when the user made the selection.
        if (pending?.action==='pick' && !pending.wasPlaying && !pending.reloading &&
            !pending.retried && !pending.recovered && pending.track) {
          const other=sample.track;
          const index=sample.queue?.[pending.index]?.id===pending.track ? pending.index :
            sample.queue?.findIndex(row=>row.id===pending.track) ?? -1;
          if (!other || other===pending.track || index<0 || !sample.playing || !sample.position ||
              sample.waiting || sample.loading || sample.restoring || sample.selecting || sample.ended ||
              sample.denied || sample.buffering || browserBusy || !sample.queue.some(row=>row.id===other)) pending.other=null;
          else {
            const now=Date.now(), prior=pending.other;
            if (prior?.track!==other || sample.position<prior.position)
              pending.other={track:other,at:now,position:sample.position};
            else if (now-prior.at>=800 && sample.position>prior.position && now-pending.at<8000) {
              pending.retried=now;
              options.control('pick',{track:pending.track,index,ifCurrent:other}).catch(()=>{});
              return true;
            }
          }
        }
        // During a confirmed transfer the previous bar can temporarily reappear.
        // Use the requested row for display only, never its predecessor's clock.
        if (pending?.playing && !pending.reloading && pending.track && sample.receivingTrack===pending.track &&
            pending.track!==sample.track && Date.now()-pending.at<45000 && sample.queue?.some(r=>r.id===pending.track)) {
          sample={...sample,track:pending.track,playing:false,position:0,duration:0,seekable:false,selecting:true};
        }
      }
      // A paused mini-player restored from another page does not describe
      // this queue. Its buffering flag must not block a playlist handoff.
      if ((yandex || zvuk && sample.track) && !viewer && !sample.playing && sample.queue?.length && !activeRow(sample.queue)) {
        sample={...sample,track:undefined,position:0,duration:0,seekable:false,...(zvuk?{buffering:false,streamTimeout:false}:{})};
      }
      if (zvukPaused && sample.playing && sample.position>0) zvukPaused=false;
      if (!albumRestore && !zvukPaused && !((yandex || zvuk) && pending?.playing) && follow?.(sample,pick,restart,prepare)) return true;
      const rows=sample.queue || [];
      const selectable=!viewer || options.relay || sample.linked===true;
      let active=activeRow(rows);
      const now=Date.now();
      const gate=sample.auth || sample.challenge;
      observeAdvance(rows,active,now);
      // The service bar can still name the previous row or have no ID while
      // the new range is loading. Only protect the explicitly requested ID.
      const receiving=yandex && pending?.track && (sample.receivingTrack===pending.track ||
        sample.receiving && pending.track===sample.track);
      if (yandex && !viewer && pending?.playing && !pending.reloading) {
        if (receiving || browserBusy || sample.buffering && pending.track===sample.track && !sample.playing) pending.bufferedAt=now;
        pending.accepted=receiving || !!pending.bufferedAt && now-pending.bufferedAt<800 && !sample.playing;
      }
      const atStart=sample.position===0;
      if (yandex && pending?.playing && pending.track===sample.track && pending.previous!==sample.track &&
          !sample.playing && !sample.waiting) sample={...sample,position:0};
      if (yandex && !sample.playing && !sample.position && active?.duration) sample={...sample,duration:active.duration};
      const albumLoading=yandex && pending?.accepted && !sample.playing;
      const buffering=!viewer && !gate && !sample.failed && !sample.playing &&
        (albumLoading || zvuk && !zvukPaused &&
          (sample.buffering || sample.streamTimeout && pending?.playing));
      if (sample.playing && sample.position>0) recoveredZero=null;
      if (!buffering || pending || !sample.track) stall=null;
      else if (stall?.track!==sample.track || stall.position!==sample.position)
        stall={track:sample.track,position:sample.position,at:now};
      const stalled=stall && now-stall.at>=12000;
      // Automatic advances have no pending click. An empty media element
      // at 0:00 must not wait forever, or restart on every clock tick.
      if (zvuk && stall && !sample.receiving && !sample.position && now-stall.at>=5000 && recoveredZero!==sample.track &&
          active && !sample.waiting && !sample.selecting && !sample.loading && !sample.restoring && !notice) {
        recoveredZero=sample.track;
        recoverQueue({action:'pick',playing:true,track:sample.track,index:rows.indexOf(active)});
        return true;
      }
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
      if (pending && !albumRestore) {
        const match=pending.track && sample.track===pending.track;
        if (gate || sample.failed || confirmed(pending)) pending=null;
        else if (pending.reloading) {
          if (sample.returned) pending.ready=true;
          if (pending.ready && !sample.loading && !sample.restoring && !sample.selecting && rows.length) {
            const {track,index,automatic}=pending;
            const row=rows[index]?.id===track?index:rows.findIndex(r=>r.id===track);
            if (row!==-1) {
              pending=null;
              restoredPick(track,row,automatic);
            }
          }
          // Zvuk permits a 34 s page load. Allow the renderer to deliver its
          // first fresh sample before retiring the saved selection.
          if (pending?.reloading && now-pending.at>(zvuk?36000:20000)) {
            pending=null;
            notice='Не удалось восстановить выбранный трек. Нажми «Повторить».';
          }
        } else if (!viewer && (zvuk || yandex) && match && pending.playing && !pending.recovered &&
            sample.streamTimeout && !browserBusy && !receiving && !sample.receiving && !sample.waiting && !sample.playing && atStart &&
            !sample.loading && !sample.restoring && !sample.selecting && active && now-pending.at>1500) {
          if (yandex && pending.action==='pick' && !pending.retried && sample.canResume) {
            pending.retried=now;
            options.control('resume',{track:pending.track,silentStart:true}).catch(()=>{});
          } else if (!pending.retried || now-pending.retried>=1000) recoverQueue(pending,true);
        } else if (!viewer && yandex && !browserAlbum && !pending.accepted && match && pending.action==='pick' && !sample.waiting && !sample.selecting &&
            !sample.loading && !sample.restoring && !sample.streamTimeout && sample.playing===false &&
            !pending.retried && now-pending.at>1000) {
          // A selection may update the album bar without starting playback.
          // Recheck the exact ID in the service before sending a single Play.
          pending.retried=now;
          options.control('resume',{track:pending.track,ifIdle:pending.track}).catch(()=>{});
        } else if (!viewer && yandex && !browserAlbum && !pending.accepted && pending.playing && pending.track && !pending.recovered &&
            now-pending.at>4500 && (!pending.retried || now-pending.retried>1000) && !sample.playing && !sample.position && !sample.selecting &&
            !sample.loading && !sample.restoring && rows.some(r=>r.id===pending.track)) {
          recoverQueue(pending,true);
        } else if ((!pending.retried || now-pending.retried>1000) &&
            now-pending.at>((buffering || receiving) && pending.playing?(yandex?45000:25000):yandex?9000:5500)) {
          notice=!pending.playing?'Не удалось поставить на паузу.':
            sample.playing?(unchanged(pending)?'Трек не переключился. Нажми «Повторить».':''):
            buffering?'Трек долго загружается. Выбери другой или нажми «Повторить».':
            yandex?'Яндекс Музыка не начала воспроизведение. Нажми «Повторить», чтобы запустить выбранный трек снова.':
            'Воспроизведение не началось. Попробуй ещё раз.';
          pending=null;
        }
      }
      if (gate || sample.failed || sample.returned || (!pending && (confirmed(lastAttempt) ||
          sample.playing && lastAttempt?.playing && !unchanged(lastAttempt)))) notice='';
      // The service can return its old bar before the first range and
      // between retries. Use the actual clock for recovery above, but
      // keep Pause and the room card on the requested queue entry.
      const waitingRow=pendingRow(value || sample);
      if (waitingRow) {
        sample=waitingRow;
        active=rows[waitingRow.index];
      }
      if (zvuk && !pending && (gate || sample.playing && !notice)) lastAttempt=null;
      // The service can keep its buffering flag after the last transfer failed.
      // Don't let it suppress Retry or restart the selection a second time.
      const delayed=!!(!gate && !sample.failed && pending?.playing && !pending.reloading && !sample.playing &&
        (receiving && sample.streamDelayed || browserAlbum && !albumRestore && pending.track &&
          !sample.loading && !sample.restoring && !sample.position && now-pending.at>=4500));
      const interrupted=(yandex || zvuk) && pending?.recovered && !receiving && !sample.receiving && !sample.selecting &&
        pending.playing && !pending.reloading && sample.streamTimeout &&
        pending.track===sample.track && !sample.playing && !gate;
      message.textContent=advance?.failed?'Следующий трек не запустился. Нажми «Повторить» или выбери другой трек.':
        advance?'Яндекс Музыка загружает следующий трек…':notice || (albumRestore && pending?'Восстанавливаю подборку. Можно выбрать другой трек.':
        delayed?'Яндекс Музыка загружает трек дольше обычного. Можно подождать или выбрать другой трек.':
        interrupted?'Соединение с потоком прервалось. Можно повторить запуск или выбрать другой трек.':
        albumLoading && pending && now-pending.at>1200?
          (sample.streamTimeout?'Яндекс Музыка повторно загружает трек…':'Яндекс Музыка загружает трек…'):
        zvuk && pending?.playing && now-pending.at>1200 && !sample.playing ?
        'Звук загружает трек…':stalled?'Загрузка остановилась. Можно повторить или выбрать другой трек.':
        stall?(stall.position?'Звук загружает продолжение…':'Звук загружает трек…'):'');
      retry.hidden=!(advance?.failed || sample.failed || empty || notice || stalled || interrupted || delayed);
      if (viewer && options.relay && yandex) retry.hidden=!sample.retryId;
      const prompt=gate && options.relay?'Жду подтверждения входа у ведущего.':
        gate && options.browserAudio && !viewer ? profilePrompt():
        sample.denied?'VK ограничил доступ к плейлисту. Проверь аккаунт или вставь полную ссылку через «Заменить ссылку».':sample.cdnError?'Не удалось загрузить плеер с cdn-new.zvuk.com. Проверь доступ к сайту Звука и нажми «Повторить».':sample.failed?'Сервис не загрузился. Проверь соединение и нажми «Повторить».':
        sample.challenge?'Сервис просит пройти проверку.':sample.auth?'Подключи аккаунт в настройках «Музыкальные сервисы».':
          empty?'Сервис не показал доступных треков. Проверь вход или повтори загрузку.':'Загружаю список треков…';
      if (gate || (!rows.length && !notice && !sample.loading && (empty || sample.failed))) message.textContent=prompt;
      list.disabled=!rows.length;
      list.hidden=!!options.relay && rows.length<2;
      queueLabel.textContent=rows.length?String(rows.length):'';
      list.dataset.tip=list.ariaLabel=rows.length?'Очередь · '+rows.length:'Очередь';
      // Changing position, cover or active row must not replace the list
      // between pointerdown and click. Labels can arrive after the queue.
      const rebuild=renderedSelectable!==selectable || renderedRows.length!==rows.length ||
        (!rows.length && queue.textContent!==prompt) ||
        (rows!==renderedRows && rows.some((r,i)=>r.id!==renderedRows[i].id));
      if (rebuild) {
        const focused=document.activeElement;
        const focusIndex=queue.contains(focused)?Array.prototype.indexOf.call(queue.children,focused.parentElement):-1;
        renderedSelectable=selectable;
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
        if (focusIndex>=0 && selectable && rows[focusIndex]?.id===focused.dataset.track)
          queue.children[focusIndex].firstChild.focus({preventScroll:true});
      } else if (rows!==renderedRows) {
        rows.forEach((r,i)=>{
          const prev=renderedRows[i];
          if (prev.title===r.title && prev.artist===r.artist) return;
          const item=queue.children[i].firstChild;
          item.children[1].textContent=r.title || 'Трек '+(i+1);
          item.children[2].textContent=r.artist || '';
        });
      }
      renderedRows=rows;
      const current=sample.track || '';
      const index=rows.indexOf(active);
      const changedRow=root.dataset.current!==current || root.dataset.index!==String(index);
      if (changedRow) {
        root.dataset.index=String(index);
        dragging=false;
        slider.value=0;
        paintRange(slider);
      }
      if (changedRow || rebuild) {
        root.dataset.current=current;
        queue.querySelector('[aria-current]')?.removeAttribute('aria-current');
        const node=active && queue.children[rows.indexOf(active)]?.firstChild;
        if (node) {
          node.setAttribute('aria-current','true');
          if (changedRow) reveal(node);
        }
      }
      status.textContent=active?.title || (active?'Трек '+(index+1):sample.playing?'Идёт воспроизведение':sample.failed?'Ошибка загрузки':gate?'Нужна проверка':viewer?'Жду ведущего':rows.length?'Выбери трек':empty?'Нет доступных треков':'Загружаю очередь…');
      const requested=!viewer && pending?.action==='pick' && !gate && !sample.failed &&
        rows.find(r=>r.id===pending.track);
      const shown=active || requested || (!sample.playing && !viewer ? rows[0] : null);
      if (!active && shown && !viewer && !sample.track) status.textContent=shown.title || 'Трек '+(rows.indexOf(shown)+1);
      subtitle.textContent=shown?.artist || (options.relay?'':rows.length?'В очереди · '+rows.length:'Онлайн-плеер');
      albumName.textContent=shown?.album || '';
      for (const n of [status,subtitle,albumName]) n.title=n.textContent;
      root.classList.toggle('is-playing',!!sample.playing);
      const interrupt=canInterrupt();
      const playing=viewer?sample.roomPlaying:albumRestore?!!pending:sample.playing || interrupt;
      const action=playing?'pause':'play',replay=!!failedRoomTrack();
      if (toggle.dataset.icon!==action || (toggle.dataset.retry==='true')!==replay) {
        toggle.replaceChildren(icon(replay?'replay':action));
        if (replay) toggle.dataset.retry='true';
        else delete toggle.dataset.retry;
        toggle.dataset.icon=action;
      }
      toggle.title=toggle.ariaLabel=(playing?'Пауза':replay?'Повторить':'Воспроизвести')+(options.roomToggle?' для всех':'');
      if (viewer && selectable!==!!next.parentNode) transport.replaceChildren(selectable ? previous : toggle,...(selectable?[toggle,next]:[]));
      const lockStep=!albumRestore && !!pending && !((zvuk || yandex) && !viewer && !pending.reloading && pending.playing && pending.track===sample.track);
      previous.disabled=lockStep || !sample.track || (viewer ? !sample.before : !!rows.length && index<=0);
      next.disabled=lockStep || !sample.track || (viewer ? !sample.after : !!rows.length && (index<0 || index===rows.length-1));
      toggle.disabled=viewer ? typeof sample.roomPlaying!=='boolean' : !albumRestore && !interrupt && (!!pending || (!sample.playing && !sample.track && !rows.length));
      queue.inert=!albumRestore && !!pending && pending.action!=='pick' && !((zvuk || yandex) && pending.playing && !pending.reloading);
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
  // One scheduler per deck. A wake during an IPC read needs a fresh sample
  // immediately afterwards, never a second concurrent read or duplicate timer.
  function watchClock(id,read,nearEnd,interval,expired,timeout=8000) {
    let timer,watchdog,unsubscribe,busy=false,dirty=false,closed=false;
    function schedule(ms) {
      clearTimeout(timer);
      timer=setTimeout(run,ms);
    }
    function wake() {
      if (closed) return;
      if (busy) dirty=true;
      else schedule(16);
    }
    async function run() {
      if (closed || busy) return;
      busy=true;
      dirty=false;
      if (expired) watchdog=setTimeout(expired,timeout);
      try {await read();}
      finally {
        clearTimeout(watchdog);
        busy=false;
        if (!closed) schedule(dirty?16:nearEnd()?100:interval);
      }
    }
    unsubscribe=window.desktop.onMusicClockWake?.(id,wake);
    schedule(0);
    return {wake,stop(){
      closed=true;
      clearTimeout(timer);
      clearTimeout(watchdog);
      unsubscribe?.();
    }};
  }
  function mount(parent,id,options) {
    current?.remove();
    const slot=el('div',{className:'owl-surface'});
    const screen=el('div',{className:'owl-screen',textContent:'Загружаю страницу…'});
    const controls=el('div',{className:'owl-web-controls'});
    const full=smallButton('На весь экран','owl-theater',async()=>{
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await slot.requestFullscreen();
      } catch {toast('Не удалось развернуть плеер.');}
    });
    controls.append(el('b',{textContent:new URL(options.url).hostname}),full);
    const retry=smallButton('Повторить','owl-retry',async()=>{
      if (retry.hidden || retry.disabled) return;
      retry.disabled=true;
      try {
        options.retryVideo?.();
        await window.desktop.musicPageClock(id,{action:'reload'});
      }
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
    // Only the original public watch URL may leave the player. A provider
    // login or a redirect may carry private verification parameters.
    const publicPage=!options.viewer && !options.catalogue && (options.vkBrowser ?
      window.MusicLinks?.parse(options.url) : options.website && window.MusicLinks?.publicPage(options.url));
    const engine=browserName(options.browserEngine);
    const managedHint='Нажми «Показать вкладку». В отдельном окне '+engine+' откроются сайт и выбор вкладки. Заверши вход или проверку на сайте, затем выбери вкладку с видео и звуком.';
    let alternative,explanation,checkingSince,chooseWindow,presentTab,monitorLevel,presentStatus,stopTab,startInline;
    let repeatedCheck=false;
    let browserButton,preview,tabToggle,choosing=false;
    function showAlternative(visible,restricted=false,canPresent=false) {
      if (!alternative) return;
      alternative.hidden=explanation.hidden=!visible;
      if (presentTab) presentTab.hidden=!visible || !restricted || !canPresent;
      if (chooseWindow) chooseWindow.hidden=!visible;
      if (!visible) return;
      if (engine && browserButton && !browserButton.hidden) {
        explanation.textContent=managedHint;
        return;
      }
      if (browserButton && !browserButton.hidden && !restricted) {
        explanation.textContent='Открой сайт в браузере и пройди проверку там. Затем нажми «Показать вкладку» и выбери видео со звуком. Весь экран не нужен.';
        return;
      }
      if (repeatedCheck && !restricted) {
        explanation.textContent=chooseWindow?
          'Выбери окно браузера. Звук ПК включается отдельно. Паузой управляет ведущий.':
          'Нажми «Открыть в браузере». Видео откроется отдельно, проверка в браузере действует только там.';
        return;
      }
      const reason=restricted?'В комнате нет видео.':'Проверка в браузере действует только там.';
      explanation.textContent=restricted && presentTab && canPresent ?
        'Показ вкладки передаёт изображение и звук Mover в комнату. Участники могут ставить на паузу, громкость у каждого своя.' : reason+(chooseWindow?
        ' Открой разрешённое видео в отдельном окне. Показ окна заменит эфир. Паузой управляет ведущий.':
        ' Видео откроется отдельно от Созвона.');
    }
    if (publicPage) {
      if (options.showBrowser) {
        browserButton=smallButton('Показать вкладку','owl-tab-browser',async()=>{
          if (current!==api || browserButton.hidden || choosing || preview) return;
          choosing=browserButton.disabled=true;
          try {
            if (document.fullscreenElement===slot) await document.exitFullscreen();
            if (modal.open) modal.close();
            if (current===api) await options.showBrowser();
          } finally {
            choosing=browserButton.disabled=false;
            last='';
          }
        });
        browserButton.title=(engine?managedHint:'Выбрать одну вкладку со звуком в браузере.')+' В комнату попадёт всё, что видно на вкладке.';
        tabToggle=smallButton('Приостановить эфир','owl-browser-pause',options.pauseBrowser);
        tabToggle.hidden=true;
        controls.append(browserButton,tabToggle);
      }
      if (options.startInline) {
        startInline=smallButton('Запустить видео','owl-start-inline',async()=>{
          if (current!==api || startInline.hidden || startInline.disabled) return;
          startInline.disabled=true;
          try {await options.startInline();} finally {startInline.disabled=false;}
        });
        startInline.hidden=true;
        controls.append(startInline);
      }
      if (options.presentTab) {
        presentTab=smallButton('Показать вкладку Mover','owl-present-tab',async()=>{
          if (current!==api || presentTab.hidden || presentTab.disabled) return;
          presentTab.disabled=true;
          try {await options.presentTab();} finally {presentTab.disabled=false;}
        });
        presentTab.hidden=true;
        controls.append(presentTab);
      }
      if (options.presentTab || browserButton) {
        monitorLevel=el('input',{type:'range',min:0,max:100,ariaLabel:'Моя громкость видео'});
        monitorLevel.oninput=()=>{paintRange(monitorLevel);options.changeTabLevel(+monitorLevel.value);};
        presentStatus=el('label',{className:'owl-present-status',hidden:true},'Вкладка в эфире · Моя громкость ',monitorLevel);
        stopTab=smallButton('Остановить показ','owl-stop-tab',()=>{
          if (current===api && !stopTab.hidden) options.stop();
        });
        stopTab.hidden=true;
        controls.append(presentStatus,stopTab);
      }
      alternative=el('a',{className:'btn owl-check-browser',hidden:true,href:publicPage.url,
        target:'_blank',rel:'noopener noreferrer',textContent:'Открыть в браузере'});
      controls.append(alternative);
      if (options.voice && options.chooseWindow) {
        chooseWindow=smallButton('Выбрать окно для показа','owl-choose-window',async()=>{
          if (current!==api || chooseWindow.hidden) return;
          if (document.fullscreenElement===slot) await document.exitFullscreen();
          if (modal.open) modal.close();
          if (current===api && !chooseWindow.hidden) return options.chooseWindow();
        });
        chooseWindow.hidden=true;
        controls.append(chooseWindow);
      }
      explanation=el('small',{className:'owl-check-note',hidden:true});
      controls.append(explanation);
    }
    const tools=parent.querySelector(':scope > .player-tools');
    const attachFull=()=>tools?.insertBefore(full,tools.querySelector('.owl-replace,.owl-close'));
    slot.onfullscreenchange=()=>{
      const active=document.fullscreenElement===slot;
      if (active) controls.append(full);
      else if (!deck && tools) attachFull();
      action(full,active?'shrink':'full',active?'Выйти из полноэкранного режима':'На весь экран');
    };
    slot.append(controls,screen,modal);
    const service=options.catalogue && window.MusicLinks?.parse?.(options.url)?.service;
    const code=service && ['ya','vk','zv'].find(key=>brands[key]===service);
    const deck=options.catalogue ? musicDeck(options,showService,()=>window.desktop.musicPageClock(id,{action:'reload'}),id,code) : null;
    let manual=false;
    function showService(visible) {
      if (visible && (options.browserAudio || options.relay)) return;
      manual=visible;
      slot.classList.toggle('owl-music',!visible);
      deck.root.classList.toggle('hidden',visible);
      controls.classList.toggle('hidden',!visible);
      screen.classList.toggle('hidden',!visible);
      if (!visible && !options.relay && !options.browserAudio) window.desktop.positionMusicPage(id,null);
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
    let floating, wasHere, pop;
    if (!deck && tools) {
      action(full,'full','На весь экран');
      attachFull();
    }
    if (options.voice && !deck && document.body.moveBefore) {
      floating=window.OwlPlaylist.popout(slot,()=>{
        if (state.room===options.voice) openRoomChat(options.voice.roomId);
      },options.stop,true,options.viewer?'Отключиться от эфира':'Завершить эфир для всех');
      pop=action(smallButton('','owl-float',()=>floating.show(true)),'float','Плавающее окно');
      full.before(pop);
    }
    let last='', frame, stamp=0;
    function layout(now) {
      if (current!==api || options.browserAudio) return;
      frame=requestAnimationFrame(layout);
      if (now-stamp<30) return;
      stamp=now;
      if (floating && !modal.open && !document.fullscreenElement) {
        const here=state.selectedRoomId===options.voice.roomId && !state.sovonOpen && !settingsOpen();
        if (wasHere!==undefined && here!==wasHere) floating.show(!here);
        pop.hidden=floating.open;
        wasHere=here;
      }
      if (preview || choosing) return;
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
      previewTab(stream) {
        if (current!==api || !browserButton) throw Error('Closed');
        preview=el('video',{className:'owl-browser-preview',muted:true,autoplay:true,playsInline:true});
        preview.muted=true;
        preview.srcObject=new MediaStream(stream.getVideoTracks());
        screen.replaceChildren(preview);
        slot.classList.remove('owl-verifying');
        browserButton.hidden=verify.hidden=back.hidden=true;
        if (startInline) startInline.hidden=true;
        api.presenting(true);
        api.tabState(true);
        preview.play().catch(()=>{});
      },
      tabState(playing){
        tabToggle.hidden=false;
        tabToggle.textContent=playing?'Приостановить эфир':'Продолжить эфир';
        preview.classList.toggle('owl-browser-paused',!playing);
      },
      get repeatedCheck(){return repeatedCheck;},
      get volume(){return deck?.volume;},
      get nearEnd(){return deck?.nearEnd;},
      get startFailed(){return deck?.startFailed;},
      get bufferingTrack(){return deck?.bufferingTrack;},
      get retryableTrack(){return deck?.retryableTrack;},
      pendingRow(value){return deck?.pendingRow(value);},
      get recovery(){return deck?.recovery;},
      resumeRecovery(){deck?.resumeRecovery();},
      retryTrack(track){return deck?.retryTrack(track) ?? false;},
      retryLoading(track){deck?.retryLoading(track);},
      get handoff(){return options.sequence?.handoff===true;},
      cancelStart(){deck?.cancelStart();},
      selectTrack(id,index){deck?.selectTrack(id,index);},
      presenting(active){
        if (!presentStatus) return;
        if (browserButton) browserButton.hidden=active;
        presentStatus.hidden=stopTab.hidden=!active;
        if (active) {
          showAlternative(false);
          retry.hidden=true;
          monitorLevel.value=window.OwlDeck.savedLevel('video');
          paintRange(monitorLevel);
        }
      },
      showVideoRetry(restricted,canPresent){
        if (repeatedCheck) return;
        retry.hidden=false;
        // A playing video on the host is not proof of a working room feed.
        // Offer the manual picker again once direct capture has stopped.
        if (browserButton && !preview) browserButton.hidden=false;
        if (restricted) showAlternative(true,true,canPresent);
      },
      update(sample) {
        if (browserButton) browserButton.hidden=!!(preview || sample?.videoReady && !sample.waiting || sample?.auth && !options.vkBrowser || sample?.loading);
        if (sample?.returned) modal.close();
        const active=sample && !sample.loading && !sample.auth && !sample.failed && !sample.returned;
        const pending=active && sample.waiting && sample.checkPending;
        if (startInline) startInline.hidden=!(active && sample.canStartInline && !sample.challenge && !pending);
        if (alternative) {
          if (active && (sample.challenge || pending)) checkingSince??=Date.now();
          else checkingSince=undefined;
          const offerNow=checkingSince!=null && sample.challengeRepeated===true;
          const repeated=offerNow && !pending;
          if (repeated!==repeatedCheck && chooseWindow) {
            // Reserve enough room for both actions and their explanation
            // without moving the verification widget in narrow voice rooms.
            verify.textContent=repeated?'Проверка':'Окно проверки';
            alternative.textContent=repeated?'В браузере':'Открыть в браузере';
            chooseWindow.textContent=repeated?'Выбрать окно':'Выбрать окно для показа';
          }
          repeatedCheck=repeated;
          showAlternative(offerNow || checkingSince!=null && Date.now()-checkingSince>=8000);
        }
        if (deck && sample?.challenge && !manual) showService(true);
        if (deck && manual && (sample?.returned || sample?.auth || sample?.failed)) {
          modal.close();
          showService(false);
        }
        if (deck?.update(sample)) return true;
        if (deck && (options.browserAudio || options.relay)) return;
        verify.hidden=modal.open || !(sample?.challenge || pending || sample?.auth || (sample?.waiting && manual));
        slot.classList.toggle('owl-verifying',!!(sample?.challenge || pending || sample?.auth));
        if (screen.textContent) screen.textContent='';
        retry.hidden=!!sample?.checkSubmitting || (repeatedCheck && !sample?.checkLoading) ||
          !sample?.waiting || !!sample?.restoring;
      },
      remove() {
        if (current!==api) return;
        if (preview) {preview.pause();preview.srcObject=null;}
        current=null;
        modal.close();
        cancelAnimationFrame(frame);
        if (!options.relay && !options.browserAudio) window.desktop.positionMusicPage(id,null);
        floating?.dispose();
        pop?.remove();
        full.remove();
        slot.onfullscreenchange=null;
        slot.remove();
      }
    };
    if (!options.relay && !options.browserAudio) frame=requestAnimationFrame(layout);
    return api;
  }
  return {mount,watchClock,refreshServices,serviceBrand,icon,action,broadcasting,sourceTools,toolbar};
})();
