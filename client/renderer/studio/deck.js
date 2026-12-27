window.OwlDeck = (() => {

  const fallback = 'studio/covers/vinyl.webp';
  const time = seconds => Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');

  // Read only a bounded ID3v2.3/4 APIC tag. Never follow artwork URLs.
  async function artwork(file) {
    if (!/\.mp3$/i.test(file.name)) return null;
    const bytes = new Uint8Array(await file.slice(0, 2*1024*1024).arrayBuffer());
    if (String.fromCharCode(...bytes.slice(0,3)) !== 'ID3' || ![3,4].includes(bytes[3]) || bytes[5]) return null;
    const size = i => bytes.slice(i,i+4).reduce((a,b)=>a*128+b,0);
    const dv = new DataView(bytes.buffer);
    const end = Math.min(10+size(6),bytes.length);
    for (let i=10;i+10<=end;) {
      const length = bytes[3]===4 ? size(i+4) : dv.getUint32(i+4);
      const start = i+10, limit = start+length;
      if (!length || limit>end) break;
      if (dv.getUint32(i)===0x41504943 && !dv.getUint16(i+8)) {
        const mimeEnd = bytes.indexOf(0,start+1);
        if (mimeEnd<0 || mimeEnd>start+16) return null;
        const wide = [1,2].includes(bytes[start]);
        for (let j=mimeEnd+2;j<limit;j+=wide?2:1) {
          if (bytes[j] || (wide && bytes[j+1])) continue;
          const data = bytes.slice(j+(wide?2:1),limit);
          if (data[0]===255 && data[1]===216) return new Blob([data],{type:'image/jpeg'});
          if (data[0]===137 && data[1]===80) return new Blob([data],{type:'image/png'});
          return null;
        }
      }
      i = limit;
    }
    return null;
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
      artwork(file).then(image=>{
        if (current===file && image) cover.src=objectURL=URL.createObjectURL(image);
      }).catch(()=>{});
      seek.value=0;
      seek.disabled=true;
      part('time').textContent='0:00';
    }
    function bind(p) {
      const {gain,audio,ctx}=p;
      volume.oninput=()=>{
        const v = Number(volume.value)/100;
        if (gain) gain.gain.setTargetAtTime(v,ctx.currentTime,.025);
        else audio.volume=v;
      };
      volume.oninput();
      seek.oninput=()=>{if (Number.isFinite(audio.duration)) audio.currentTime=Number(seek.value);};
      audio.ontimeupdate=audio.onloadedmetadata=()=>{
        if (!Number.isFinite(audio.duration)) return;
        seek.disabled=false;
        seek.max=audio.duration;
        seek.value=audio.currentTime;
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
  return {...create('owl'),create,queue};
})();
