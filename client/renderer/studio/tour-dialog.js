(() => {
  const {pages,draw} = sovonTour;
  const dialog = el('dialog',{id:'owl-tour',ariaLabel:'Знакомство с Созвоном 4.0'});
  const owl = el('div',{className:'tour-guide'});
  owl.innerHTML = SOVON_SVG;
  const title = el('h2'), copy = el('p'), demo = el('div',{className:'tour-demo'}), count = el('b');
  const controls = el('div',{className:'tour-controls'});
  const back = smallButton('Назад','',()=>show(index-1));
  const next = smallButton('Далее','primary',()=>show(index+1));
  controls.append(smallButton('Пропустить','',()=>dialog.close()),back,next);
  dialog.append(el('div',{className:'tour-body'},owl,el('div',{className:'tour-text',ariaLive:'polite'},count,title,copy),demo),controls);
  document.body.append(dialog);
  let index;
  function show(n) {
    if (n < 0) return;
    if (n >= pages.length) return dialog.close();
    index = n;
    count.textContent = 'СОЗВОН 4.0   ·   '+(index+1)+' из '+pages.length;
    title.textContent = pages[index][1];
    copy.textContent = pages[index][2];
    next.textContent = n === pages.length-1 ? 'Готово' : 'Далее';
    back.disabled = n === 0;
    draw(demo,index,n=>'studio/sovon/'+n+'.webp');
    const icons=[...demo.querySelectorAll('img[alt="Стикер Совона"]')];
    if (icons.length) window.stickerPacks.sovon(null).then(({items})=>{
      for (const img of icons) {
        if (!img.isConnected) continue;
        const n=Number(img.src.split('/').pop().split('.')[0]);
        const url=URL.createObjectURL(items[n-1]);
        img.onload=img.onerror=()=>URL.revokeObjectURL(url);
        img.src=url;
      }
    }).catch(()=>{});
    dialog.scrollTop = 0;
  }
  dialog.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'ArrowRight') show(index+1);
    if (e.key === 'ArrowLeft') show(index-1);
  };
  function open(n) {
    show(n);
    if (!dialog.open) dialog.showModal();
    next.focus();
  }
  $('owl-tour-open').onclick = $('tour-replay').onclick = () => open(0);
  pages.forEach(([,name],n)=>{
    const button=smallButton(name,'tour-topic',()=>open(n));
    button.dataset.step=String(n+1).padStart(2,'0');
    $('tour-topics').append(button);
  });
  let timer;
  async function start(user,release) {
    const base=Api.base;
    const version=release || (await window.desktop?.update?.status?.())?.current || window.desktop?.version || '4.0.0';
    if (!/^\d+\.\d+\.\d+/.test(version) || !user || user!==state.me?.id || base!==Api.base) return;
    const key='training:'+base+':'+user+':'+version;
    clearTimeout(timer);
    function attempt() {
      if (user!==state.me?.id || base!==Api.base || store.get(key,false)) return;
      if (!dialog.open && (settingsOpen() || document.querySelector('dialog[open],#dialog:not(.hidden),.ask-backdrop:not(.hidden)') || state.room?.session)) {
        timer=setTimeout(attempt,1500);
        return;
      }
      if (!dialog.open) open(0);
      store.set(key,true);
    }
    attempt();
  }
  window.SovonGuide={start};
})();
