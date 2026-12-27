// The native view is above the DOM. Only expose the slot while completely
// inside its scroller, unobstructed and on the selected panel.
window.OwlSurface=(()=>{
  let current;
  function musicDeck(options,showService) {
    const viewer=options.viewer;
    let sample={},signature='',dragging=false;
    const time=ms=>Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
    const status=el('b',{textContent:'Загружаю очередь…'});
    const subtitle=el('span');
    const disc=el('div',{className:'owl-disc'});
    const queue=el('div',{className:'owl-tracks',role:'list',ariaLabel:'Очередь'});
    const clock=el('span',{className:'owl-time'});
    const slider=el('input',{type:'range',min:0,max:1,step:1,value:0,ariaLabel:'Позиция',disabled:true});
    const volume=el('input',{type:'range',min:0,max:100,value:100,ariaLabel:'Громкость'});
    async function send(action,details={}) {
      if (viewer) return;
      const result=await options.control(action,details).catch(()=>null);
      if (!result || result.changed===false) toast('Сервис не смог выполнить команду. Проверь доступ к записи.');
    }
    const pick=id=>id===sample.track && !sample.waiting ? send('toggle') : send('pick',{track:id});
    slider.oninput=()=>{dragging=true;clock.textContent=time(+slider.value)+' / '+time(+slider.max);};
    slider.onchange=()=>{dragging=false;send('seek',{position:+slider.value});};
    slider.onpointercancel=slider.onblur=()=>{dragging=false;};
    const toggle=smallButton('▶','owl-toggle',()=>sample.track || sample.playing ? send('toggle') : pick(sample.queue[0].id));
    const previous=smallButton('◀','owl-previous',()=>send('previous'));
    const next=smallButton('▶','owl-next',()=>send('next'));
    previous.ariaLabel='Предыдущий трек';
    next.ariaLabel='Следующий трек';
    previous.disabled=next.disabled=toggle.disabled=true;
    const transport=el('div',{className:'owl-transport'},viewer?null:previous,viewer?null:toggle,viewer?null:next,
      el('label',{},'Громкость',volume));
    const access=smallButton('Вход и проверка','owl-access',()=>showService(true));
    const root=el('div',{className:'owl-deck'},
      el('div',{className:'owl-playing'},
        el('div',{className:'owl-record'},disc,el('div',{},status,subtitle)),
        el('div',{className:'owl-progress'},slider,clock),transport,access),queue);
    return {root,get volume(){return +volume.value/100;},update(value) {
      sample=value || {};
      const rows=sample.queue || [];
      const active=rows.find(r=>r.id===sample.track);
      const key=JSON.stringify([!!sample.auth,!!sample.challenge,rows]);
      if (signature!==key) {
        signature=key;
        queue.replaceChildren(...rows.map((r,i)=>{
          const item=el(viewer?'div':'button',viewer?{}:{type:'button',onclick:()=>pick(r.id)},
            el('span',{textContent:String(i+1).padStart(2,'0')}),
            el('b',{textContent:r.title || 'Трек '+(i+1)}),el('span',{textContent:r.artist}));
          item.dataset.track=r.id;
          return el('div',{role:'listitem'},item);
        }));
        if (!rows.length) queue.append(el('span',{textContent:sample.challenge?'Нужна проверка сервиса':
          sample.auth?'Нужен вход в сервис':'Здесь появятся доступные треки. Если список пуст, проверь доступ у сервиса.'}));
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
      status.textContent=active?.title || (active?'Трек '+(index+1):sample.playing?'Идёт воспроизведение':viewer?'Жду ведущего':'Выбери трек');
      subtitle.textContent=active?.artist || (rows.length?'В очереди · '+rows.length:'Онлайн-плеер');
      root.classList.toggle('is-playing',!!sample.playing);
      toggle.textContent=sample.playing?'❚❚':'▶';
      toggle.ariaLabel=sample.playing?'Пауза':'Воспроизвести';
      previous.disabled=next.disabled=!sample.track;
      toggle.disabled=!sample.playing && !sample.track && !rows.length;
      slider.disabled=!!viewer || !sample.duration || !sample.track;
      if (!dragging) {
        slider.max=sample.duration || 1;
        slider.value=sample.position || 0;
        clock.textContent=time(sample.position || 0)+' / '+time(sample.duration || 0);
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
    retry.hidden=true;
    if (options.website) full.before(retry);
    slot.onfullscreenchange=()=>{full.textContent=document.fullscreenElement===slot?'Выйти из полноэкранного режима':'На весь экран';};
    slot.append(controls,screen);
    const deck=options.catalogue ? musicDeck(options,showService) : null;
    function showService(visible) {
      slot.classList.toggle('owl-music',!visible);
      deck.root.classList.toggle('hidden',visible);
      controls.classList.toggle('hidden',!visible);
      screen.classList.toggle('hidden',!visible);
      if (!visible) window.desktop.positionMusicPage(id,null);
    }
    if (deck) {
      controls.replaceChildren(el('b',{textContent:new URL(options.url).hostname}),
        smallButton('Вернуться в плеер','owl-return',()=>showService(false)));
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
          !document.querySelector('dialog[open],#dialog:not(.hidden),#room-create:not(.hidden),.ask-backdrop:not(.hidden)') &&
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
        deck?.update(sample);
        if (screen.textContent) screen.textContent='';
        retry.hidden=!sample?.waiting;
        toggle.disabled=!sample || !!sample.waiting;
        toggle.textContent=sample?.playing?'Пауза':'Продолжить';
        toggle.hidden=!!sample?.waiting;
      },
      remove() {
        if (current!==api) return;
        current=null;
        cancelAnimationFrame(frame);
        window.desktop.positionMusicPage(id,null);
        slot.remove();
      }
    };
    frame=requestAnimationFrame(layout);
    return api;
  }
  return {mount};
})();
