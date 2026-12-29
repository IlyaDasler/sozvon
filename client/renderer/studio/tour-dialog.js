(() => {
  const {pages} = sovonTour;
  const dialog = el('dialog',{id:'owl-tour',ariaLabel:'Знакомство с Созвоном'});
  const owl = el('div',{className:'tour-guide',ariaHidden:'true'});
  owl.innerHTML = SOVON_SVG;
  const title = el('h2'), copy = el('p'), count = el('b');
  const controls = el('div',{className:'tour-controls'});
  const back = smallButton('Назад','',()=>show(index-1));
  const next = smallButton('Далее','primary',()=>show(index+1));
  controls.append(smallButton('Пропустить','',()=>dialog.close()),back,next);
  const focus = el('div',{className:'tour-focus'});
  const card = el('div',{className:'tour-card'},
    el('div',{className:'tour-body'},owl,el('div',{ariaLive:'polite'},count,title,copy)),controls);
  dialog.append(focus,card);
  document.body.append(dialog);

  let index, saved, target;
  function place() {
    if (!dialog.open || !target) return;
    // A tall list can extend under the sticky settings footer. Reveal it
    // within its own scroller and never frame the footer as part of the list.
    const pane=target.closest('.set-body,#sovon-form');
    const clip=pane?.getBoundingClientRect();
    let rect=target.getBoundingClientRect();
    const cw=card.offsetWidth, ch=card.offsetHeight;
    if (pane) {
      // Use the pane's bounds rather than the previous scroll offset. Otherwise
      // successive ResizeObserver frames can alternate between two positions.
      const start=clip.bottom>ch+100 ? Math.max(clip.top,ch+33) : clip.top;
      const available=clip.bottom-start-rect.height;
      pane.scrollTop+=rect.top-start-Math.max(0,available/2);
      rect=target.getBoundingClientRect();
    }
    const x=Math.max(5,rect.left-5), y=Math.max(5,rect.top-5,clip?.top ?? 0);
    const w=Math.min(innerWidth-5,rect.right+5)-x;
    const h=Math.min(innerHeight-5,rect.bottom+5,clip?.bottom ?? innerHeight)-y;
    Object.assign(focus.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
    const clamp=(n,max)=>Math.max(10,Math.min(n,max-10));
    let left=x+(w-cw)/2, top=y+h+16;
    if (top+ch>innerHeight-10) {
      if (y>ch+26) top=y-ch-16;
      else if (x>cw+26) left=x-cw-16;
      else if (x+w+cw+26<innerWidth) left=x+w+16;
      else top=y>innerHeight-y-h ? 10 : innerHeight-ch-10;
    }
    card.style.left=clamp(left,innerWidth-cw)+'px';
    card.style.top=clamp(top,innerHeight-ch)+'px';
  }
  const observer=new ResizeObserver(place);
  function show(n) {
    if (n<0) return;
    if (n>=pages.length) return dialog.close();
    index=n;
    count.textContent='СОВОН   ·   '+(n+1)+' из '+pages.length;
    const [selector,name,text,tab]=pages[n];
    title.textContent=name;
    copy.textContent=text;
    next.textContent=n===pages.length-1?'Готово':'Далее';
    back.disabled=n===0;
    // Preview the real panels without joining a call or changing the active chat.
    for(const [node,hidden] of saved.panels) node.classList.toggle('hidden',hidden);
    $('settings').classList.toggle('hidden',!tab);
    if (tab) {
      const web=tab==='services' && $('music-services-tab').classList.contains('hidden');
      showSettingsTab(web?'training':tab);
      target=web?$('tour-topics').children[3]:document.querySelector(selector);
      if (web) copy.textContent='Подключить музыкальный сервис можно в настройках приложения для компьютера. Здесь можно повторить шаг про плеер.';
    } else {
      if (n>0) {
        $('chat').classList.add('hidden');
        $('room-view').classList.add('hidden');
        $('empty-state').classList.remove('hidden');
        $('sovon-dialog').classList.toggle('hidden',n===1);
        if(n===3) $('personal-player').classList.remove('hidden');
      }
      target=document.querySelector(selector);
    }
    observer.disconnect();
    observer.observe(card);
    observer.observe(target);
    const pane=target.closest('.set-body,#sovon-form');
    if (pane) observer.observe(pane);
    // The browser selector may appear above the services after IPC returns.
    const section=target.closest('.set-pane');
    if (section) observer.observe(section);
    card.scrollTop=0;
    place();
    requestAnimationFrame(place);
  }
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.key==='ArrowRight') show(index+1);
    if(e.key==='ArrowLeft') show(index-1);
  };
  // In background windows Chromium may dispatch "close" after the next view opens.
  const close=dialog.close.bind(dialog);
  dialog.close=()=>{close();restore();};
  dialog.oncancel=e=>{e.preventDefault();dialog.close();};
  dialog.onclose=restore;
  function restore(){
    if (!saved || dialog.open) return;
    observer.disconnect();
    window.removeEventListener('resize',place);
    const previous=saved;
    saved=target=null;
    if (!state.me || previous.user!==state.me.id) return;
    for(const [node,hidden] of previous.panels) node.classList.toggle('hidden',hidden);
    $('sovon-form').scrollTop=previous.formScroll;
    $('settings').classList.toggle('hidden',!previous.settings);
    if (previous.settings) {
      showSettingsTab(previous.tab);
      $('settings').querySelector('.set-body').scrollTop=previous.scroll;
    }
    previous.trigger?.focus({preventScroll:true});
  };
  function open(n) {
    if (saved || !state.me) return;
    saved={user:state.me.id,trigger:document.activeElement,settings:settingsOpen(),
      tab:document.querySelector('#set-nav [data-tab].active')?.dataset.tab,
      scroll:$('settings').querySelector('.set-body').scrollTop,formScroll:$('sovon-form').scrollTop,
      panels:['empty-state','sovon-dialog','chat','room-view','personal-player'].map(id=>[$(id),$(id).classList.contains('hidden')])};
    dialog.showModal();
    window.addEventListener('resize',place);
    show(n);
    next.focus();
  }
  $('owl-tour-open').onclick=$('tour-replay').onclick=()=>open(0);
  pages.forEach(([,name],n)=>{
    const button=smallButton(name,'tour-topic',()=>open(n));
    button.dataset.step=String(n+1).padStart(2,'0');
    $('tour-topics').append(button);
  });
  async function start(user) {
    if (!user || user!==state.me?.id) return;
    const check=Api.sessionGuard();
    const prefix='training:'+Api.base+':'+user+':';
    const {first}=await Api.post('/sovon/tour',{});
    check();
    if (!first || Object.keys(localStorage).some(k=>k.startsWith(prefix) && store.get(k,false))) return;
    function attempt() {
      try { check(); } catch { return; }
      if (saved || user!==state.me?.id) return;
      if (settingsOpen() || document.querySelector('dialog[open],#dialog:not(.hidden),.ask-backdrop:not(.hidden)') || state.room?.session)
        return setTimeout(attempt,1500);
      open(0);
    }
    attempt();
  }
  window.SovonGuide={start};
})();
