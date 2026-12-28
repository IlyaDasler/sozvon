'use strict';
// A provider can play a detached new Audio() that is invisible to querySelectorAll.
// Hand only the DOM media element to the local transport on play. No host API,
// IPC or account data is exposed to the page. Never touch authentication pages.
if (process.isMainFrame && location.protocol==='https:' &&
    /^(?:(?:www\.|m\.)?vk\.(?:ru|com)|music\.yandex\.(?:ru|com|by|kz|uz)|zvuk\.com)$/.test(location.hostname)) {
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
