'use strict';

// Local bridge only. Nothing from this negotiation belongs on the room
// socket. The caller publishes the received tracks after the server ack.
window.RoomVideoCapture=(()=>{
  const failure=code=>Object.assign(new Error(code),{code});
  function start(id,onEnded=()=>{}) {return receive(id,onEnded,false);}
  // Only the explicit browser-tab command can request this source. It is
  // never tried automatically when the embedded player fails.
  function browser(id,onEnded=()=>{}) {return receive(id,onEnded,true);}
  async function receive(id,onEnded,browserTab) {
    if (browserTab && !['browserTabSource','stopBrowserTab','onBrowserTabEnded']
      .every(name=>typeof window.desktop?.[name]==='function')) throw failure('video-source');
    const key=crypto.randomUUID();
    const stream=new MediaStream();
    const pc=new RTCPeerConnection({iceServers:[],bundlePolicy:'max-bundle'});
    let closed=false,started=false,timer,finishIce,rejectStartup,unsubscribe,releaseWait;
    function stopSource() {
      if (!browserTab) return window.desktop.stopRoomVideo(id,key);
      // The IPC endpoint can already be gone during page teardown.
      try {window.desktop.stopBrowserTab(id,key)?.catch?.(()=>{});} catch {}
    }
    function close() {
      if (closed) return;
      closed=true;
      clearTimeout(timer);
      finishIce?.();
      releaseWait?.();
      if (browserTab) window.removeEventListener?.('pagehide',cancel);
      pc.onconnectionstatechange=null;
      pc.ontrack=({track})=>track.stop();
      pc.close();
      for (const track of stream.getTracks()) {
        track.removeEventListener('ended',ended);
        track.stop();
      }
      unsubscribe?.();
      stopSource();
    }
    function cancel(reason) {end(reason==='video-timeout'?reason:'video-cancelled');}
    function ended() {end('video-source');}
    function end(code) {
      if (closed) return;
      close();
      if (started) onEnded();
      else rejectStartup(failure(code));
    }
    async function negotiate() {
      if (closed) return;
      pc.addTransceiver('video',{direction:'recvonly'});
      pc.addTransceiver('audio',{direction:'recvonly'});
      const connected=new Promise(resolve=>{
        releaseWait=resolve;
        const check=()=>{
          if (pc.connectionState==='connected' && stream.getVideoTracks().length===1 &&
              stream.getAudioTracks().length===1) resolve();
        };
        pc.onconnectionstatechange=()=>{
          if (['failed','closed','disconnected'].includes(pc.connectionState)) ended();
          else check();
        };
        pc.ontrack=({track})=>{
          if (closed) return track.stop();
          if (!['audio','video'].includes(track.kind) || track.readyState!=='live' ||
              stream.getTracks().some(t=>t.kind===track.kind)) {
            if (!stream.getTracks().includes(track)) track.stop();
            return end('video-tracks');
          }
          track.addEventListener('ended',ended,{once:true});
          stream.addTrack(track);
          check();
        };
      });
      const offer=await pc.createOffer();
      if (closed) return;
      await pc.setLocalDescription(offer);
      if (closed) return;
      if (pc.iceGatheringState!=='complete') await new Promise(resolve=>{
        finishIce=()=>{
          clearTimeout(iceTimer);
          pc.onicegatheringstatechange=null;
          finishIce=null;
          resolve();
        };
        const iceTimer=setTimeout(finishIce,1200);
        pc.onicegatheringstatechange=()=>{
          if (pc.iceGatheringState==='complete') finishIce?.();
        };
      });
      if (closed) return;
      let answer;
      if (browserTab) {
        try {answer=await window.desktop.browserTabSource(id,key,pc.localDescription.sdp);}
        catch {throw failure('video-negotiation');}
      } else answer=await window.desktop.roomVideoSource(id,key,pc.localDescription.sdp);
      if (closed) {
        if (browserTab && typeof answer==='string' && answer.trim()) stopSource();
        return;
      }
      if (browserTab && (typeof answer!=='string' || !answer.trim())) throw failure('video-cancelled');
      if (typeof answer!=='string') throw failure(answer?.error || 'video-source');
      if (!answer) throw failure('video-source');
      await pc.setRemoteDescription({type:'answer',sdp:answer});
      await connected;
    }
    try {
      const deadline=new Promise((_,reject)=>{
        rejectStartup=reject;
        timer=setTimeout(()=>end('video-timeout'),browserTab?130000:8000);
      });
      if (browserTab) {
        window.addEventListener?.('pagehide',cancel,{once:true});
        unsubscribe=window.desktop.onBrowserTabEnded(id,key,cancel);
      } else unsubscribe=window.desktop.onRoomVideoEnded(id,key,ended);
      if (closed) {
        unsubscribe?.();
        await deadline;
      }
      await Promise.race([negotiate(),deadline]);
      clearTimeout(timer);
      if (closed || stream.getTracks().length!==2 || stream.getVideoTracks().length!==1 ||
          stream.getAudioTracks().length!==1 || stream.getTracks().some(t=>t.readyState!=='live'))
        throw failure('video-source');
      started=true;
      const capture={stream,close};
      if (browserTab && window.desktop.browserTabPlaying)
        capture.setPlaying=playing=>!closed && window.desktop.browserTabPlaying(id,key,playing);
      return capture;
    } catch (error) {
      close();
      throw typeof error?.code==='string' && error.code.startsWith('video-') ? error : failure('video-negotiation');
    }
  }
  // Only from the host's explicit presentation action. This is never a
  // fallback in start(): the main process must confirm this specific tab.
  async function present(id,onEnded=()=>{}) {
    const key=crypto.randomUUID();
    let stream,unsubscribe,timer,rejectStartup,closed=false,started=false;
    function close() {
      if (closed) return;
      closed=true;
      clearTimeout(timer);
      unsubscribe?.();
      stream?.getTracks().forEach(t=>t.stop());
      window.desktop.stopRoomVideo(id,key);
    }
    function ended() {
      if (closed) return;
      close();
      if (started) onEnded();
      else rejectStartup(failure('video-cancelled'));
    }
    async function acquire() {
      let token;
      try {token=await window.desktop.presentRoomVideo(id,key);}
      catch {throw failure('video-cancelled');}
      if (closed) {
        // A grant can arrive after the host has left the room.
        if (token) window.desktop.stopRoomVideo(id,key);
        return;
      }
      if (typeof token!=='string' || !token.trim()) throw failure('video-cancelled');
      // The confirmation dialog belongs to the user, not the media timeout.
      timer=setTimeout(()=>{
        close();
        rejectStartup(failure('video-timeout'));
      },8000);
      const tab=()=>({mandatory:{chromeMediaSource:'tab',chromeMediaSourceId:token}});
      const picture=tab();
      // Do not request the desktop resolution for a small player surface.
      Object.assign(picture.mandatory,{maxWidth:1280,maxHeight:720,maxFrameRate:30});
      const granted=await navigator.mediaDevices.getUserMedia({video:picture,audio:tab()});
      if (closed) return granted.getTracks().forEach(t=>t.stop());
      stream=granted;
      if (!stream.getVideoTracks().length) throw failure('video-missing-picture');
      if (!stream.getAudioTracks().length) throw failure('video-missing-audio');
      if (stream.getTracks().length!==2) throw failure('video-tracks');
      for (const track of stream.getTracks()) track.addEventListener('ended',ended,{once:true});
    }
    try {
      const cancelled=new Promise((_,reject)=>{rejectStartup=reject;});
      unsubscribe=window.desktop.onRoomVideoEnded(id,key,ended);
      await Promise.race([acquire(),cancelled]);
      clearTimeout(timer);
      if (closed || stream.getTracks().some(t=>t.readyState!=='live')) throw failure('video-cancelled');
      started=true;
      return {stream,close};
    } catch (error) {
      close();
      if (typeof error?.code==='string' && error.code.startsWith('video-')) throw error;
      if (['NotAllowedError','PermissionDeniedError','AbortError','SecurityError'].includes(error?.name))
        throw failure('video-cancelled');
      throw failure('video-source');
    }
  }
  return {start,present,browser};
})();
