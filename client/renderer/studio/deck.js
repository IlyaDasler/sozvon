window.OwlDeck = (() => {

  const volumeKey=()=>state.me?.id!=null ? 'player-level:'+Api.base+':'+state.me.id : null;
  function savedLevel(kind='music') {
    const key=volumeKey();
    // Older versions used one slider. Preserve the previous level, including
    // mute, until this profile explicitly changes the video level.
    const previous=key && store.get(key,28);
    const value=key && kind==='video' ? store.get('video-'+key,previous) : previous;
    return Number.isFinite(value) ? Math.min(100,Math.max(0,value)) : 28;
  }
  function rememberLevel(value,profile=volumeKey(),kind='music') {
    // A queued input from an old player must not update a newly signed-in account.
    if (!profile || profile!==volumeKey() || !Number.isFinite(value)) return false;
    store.set(kind==='video'?'video-'+profile:profile,Math.round(Math.min(100,Math.max(0,value))));
    return true;
  }
  const fallback = 'studio/covers/vinyl.webp';
  const time = seconds => Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');

  // Parse a bounded ID3v2.3/4 header locally. Never follow artwork URLs.
  async function metadata(file) {
    if (!/\.mp3$/i.test(file.name)) return null;
    const bytes = new Uint8Array(await file.slice(0, 2*1024*1024).arrayBuffer());
    if (String.fromCharCode(...bytes.slice(0,3)) !== 'ID3' || ![3,4].includes(bytes[3]) || bytes[5]) return null;
    const info={};
    const size = i => bytes.slice(i,i+4).reduce((a,b)=>a*128+b,0);
    const dv = new DataView(bytes.buffer);
    const end = Math.min(10+size(6),bytes.length);
    for (let i=10;i+10<=end;) {
      const length = bytes[3]===4 ? size(i+4) : dv.getUint32(i+4);
      const start = i+10, limit = start+length;
      if (!length || limit>end) break;
      const key=String.fromCharCode(...bytes.slice(i,i+4));
      if (!dv.getUint16(i+8) && ['TIT2','TPE1','TALB'].includes(key) && length<=4096) {
        const encoding=['iso-8859-1','utf-16le','utf-16be','utf-8'][bytes[start]];
        if (encoding) {
          const big=bytes[start]===1 && bytes[start+1]===254 && bytes[start+2]===255;
          const text=new TextDecoder(big?'utf-16be':encoding).decode(bytes.subarray(start+1,limit));
          info[key]=text.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,120);
        }
      }
      if (key==='APIC' && !info.image && !dv.getUint16(i+8)) {
        const mimeEnd = bytes.indexOf(0,start+1);
        if (mimeEnd<0 || mimeEnd>start+16 || mimeEnd+2>=limit) {i=limit;continue;}
        const wide = [1,2].includes(bytes[start]);
        for (let j=mimeEnd+2;j<limit;j+=wide?2:1) {
          if (bytes[j] || (wide && bytes[j+1])) continue;
          const data = bytes.slice(j+(wide?2:1),limit);
          if (data[0]===255 && data[1]===216) info.image=new Blob([data],{type:'image/jpeg'});
          if (data[0]===137 && data[1]===80) info.image=new Blob([data],{type:'image/png'});
          break;
        }
      }
      i = limit;
    }
    return info;
  }
  function create(prefix) {
    const part = name => $(prefix+'-'+name);
    const cover = part('art'), seek = part('seek'), volume = part('volume');
    let current, objectURL;
    function clear() {
      current=null;
      cover.onerror=null;
      cover.src=fallback;
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL=null;
      seek.oninput=volume.oninput=null;
    }
    function update(p) {
      if (current === p.file) return;
      const file = current = p.file;
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL=null;
      cover.src=fallback;
      cover.onerror=()=>{cover.onerror=null;cover.src=fallback;};
      part('now').textContent=part('now').title=file.name;
      part('tags').textContent=part('tags').title='';
      metadata(file).then(info=>{
        if (current!==file || !info) return;
        if (info.image) cover.src=objectURL=URL.createObjectURL(info.image);
        if (info.TIT2) part('now').textContent=part('now').title=info.TIT2;
        part('tags').textContent=part('tags').title=[info.TPE1,info.TALB].filter(Boolean).join(' · ');
      }).catch(()=>{});
      seek.value=0;
      paintRange(seek);
      seek.disabled=true;
      part('time').textContent='0:00';
    }
    function bind(p) {
      const {gain,audio,ctx}=p;
      const profile=volumeKey();
      volume.value=savedLevel();
      paintRange(volume);
      volume.oninput=event=>{
        if (event && !rememberLevel(+volume.value,profile)) return;
        const v = Number(volume.value)/100;
        if (gain && !event) gain.gain.value=v;
        else if (gain) gain.gain.setTargetAtTime(v,ctx.currentTime,.025);
        else audio.volume=v;
      };
      volume.oninput();
      seek.oninput=()=>{if (Number.isFinite(audio.duration)) audio.currentTime=Number(seek.value);};
      audio.ontimeupdate=audio.onloadedmetadata=()=>{
        if (!Number.isFinite(audio.duration)) return;
        seek.disabled=false;
        seek.max=audio.duration;
        seek.value=audio.currentTime;
        paintRange(seek);
        part('time').textContent=time(audio.currentTime)+' / '+time(audio.duration);
      };
    }
    return {update,bind,clear};
  }
  function queue(prefix,files,index,select) {
    const button = $(prefix+'-tracks'), list = $(prefix+'-queue');
    button.classList.toggle('hidden',!files.length);
    if (!files.length) button.setAttribute('aria-expanded','false');
    list.classList.toggle('hidden',button.getAttribute('aria-expanded')!=='true');
    button.onclick=()=>{
      button.setAttribute('aria-expanded',String(list.classList.contains('hidden')));
      list.classList.toggle('hidden');
    };
    if (list.children.length===files.length && files.every((file,i)=>list.children[i].track===file && (i===index)===list.children[i].classList.contains('current'))) return;
    list.replaceChildren(...files.map((file,i)=>{
      const row = smallButton((i===index?'▶  ':String(i+1).padStart(2,'0')+'   ')+file.name,i===index?'current':'',()=>select(i));
      row.track=file;
      row.title=file.name;
      return row;
    }));
  }
  return {...create('owl'),create,queue,savedLevel,rememberLevel,get volumeProfile(){return volumeKey();}};
})();
