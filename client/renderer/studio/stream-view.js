// The native view is above the DOM. Only expose the slot while completely
// inside its scroller, unobstructed and on the selected panel.
window.OwlSurface=(()=>{
  let current;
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
    if (options.move) {
      const skip=(label,action)=>{
        const button=smallButton(label,'owl-'+action,async()=>{
          button.disabled=true;
          try {await options.move(action);} finally {button.disabled=false;}
        });
        return button;
      };
      toggle.before(skip('Назад','previous'));
      toggle.after(skip('Далее','next'));
    }
    slot.onfullscreenchange=()=>{full.textContent=document.fullscreenElement===slot?'Выйти из полноэкранного режима':'На весь экран';};
    slot.append(controls,screen);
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
      update(sample) {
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
