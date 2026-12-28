'use strict';
// A provider can play a detached new Audio() that is invisible to querySelectorAll.
// Hand only the DOM media element to the local transport on play. No host API,
// IPC or account data is exposed to the page. Never touch authentication pages.
if (process.isMainFrame && location.protocol==='https:' &&
    /^(?:(?:www\.|m\.)?vk\.(?:ru|com)|music\.yandex\.(?:ru|com|by|kz|uz)|zvuk\.com)$/.test(location.hostname)) {
  // Only the main process can transfer this port. Keep it in the preload
  // closure, never forward it to window or install a page message handler.
  const {ipcRenderer,webFrame}=require('electron');
  ipcRenderer.once('catalogue:clock',event=>{
    const [port]=event.ports;
    if (!port) return;
    port.onmessage=async({data:{id,code,gesture}})=>{
      let value=null;
      try {value=await webFrame.executeJavaScriptInIsolatedWorld(997,[{code}],gesture===true);}
      catch { /* Navigation can destroy the isolated world during a read. */ }
      port.postMessage({id,value});
    };
  });
  // A page may start a detached element before the first transport poll.
  // Keep only a weak reference, scoped to this document and discarded on navigation.
  let earlyAudio;
  const remember=event=>{
    const audio=event.relatedTarget;
    if(audio instanceof HTMLAudioElement && audio.ownerDocument===document && !audio.mediaKeys)
      earlyAudio=new WeakRef(audio);
  };
  document.addEventListener('sozvon-audio-play',remember);
  document.addEventListener('sozvon-audio-ready',()=>{
    document.removeEventListener('sozvon-audio-play',remember);
    const audio=earlyAudio?.deref();
    earlyAudio=null;
    if(audio && !audio.isConnected && !audio.ended && !audio.mediaKeys && !audio.error)
      document.dispatchEvent(new MouseEvent('sozvon-audio-play',{relatedTarget:audio}));
  },{once:true});
  require('electron').contextBridge.executeInMainWorld({func:()=>{
    const proto=HTMLMediaElement.prototype;
    const play=proto.play;
    proto.play=function(...args) {
      if (this instanceof HTMLAudioElement && !this.isConnected && !this.mediaKeys) {
        document.dispatchEvent(new MouseEvent('sozvon-audio-play',{relatedTarget:this}));
      }
      return Reflect.apply(play,this,args);
    };
  }});
}
