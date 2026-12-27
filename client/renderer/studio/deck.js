window.OwlDeck = (() => {
  const cover = $('owl-art'), seek = $('owl-seek'), volume = $('owl-volume');
  const fallback = 'studio/covers/vinyl.webp';
  const time = seconds => Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
  let current, objectURL;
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
    $('owl-time').textContent='0:00';
  }
  function bind(p) {
    const {gain,audio,ctx}=p;
    gain.gain.value=Number(volume.value)/100;
    volume.oninput=()=>gain.gain.setTargetAtTime(Number(volume.value)/100,ctx.currentTime,.025);
    seek.oninput=()=>{if (Number.isFinite(audio.duration)) audio.currentTime=Number(seek.value);};
    audio.ontimeupdate=audio.onloadedmetadata=()=>{
      if (!Number.isFinite(audio.duration)) return;
      seek.disabled=false;
      seek.max=audio.duration;
      seek.value=audio.currentTime;
      $('owl-time').textContent=time(audio.currentTime)+' / '+time(audio.duration);
    };
  }
  return {update,bind,clear};
})();
