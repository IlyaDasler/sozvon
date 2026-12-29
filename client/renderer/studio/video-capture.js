'use strict';

// Local bridge only. Nothing from this negotiation belongs on the room
// socket. The caller publishes the received tracks after the server ack.
window.RoomVideoCapture=(()=>{
  const failure=code=>Object.assign(new Error(code),{code});
  async function start(id,onEnded=()=>{}) {
    const key=crypto.randomUUID();
    const stream=new MediaStream();
    const pc=new RTCPeerConnection({iceServers:[],bundlePolicy:'max-bundle'});
    let closed=false,started=false,timer,iceTimer,rejectStartup,unsubscribe;
    function close() {
      if (closed) return;
      closed=true;
      unsubscribe?.();
      clearTimeout(timer);
      clearTimeout(iceTimer);
      pc.close();
      stream.getTracks().forEach(t=>t.stop());
      window.desktop.stopRoomVideo(id,key);
    }
    function ended() {
      if (closed) return;
      close();
      if (started) onEnded();
      else rejectStartup(failure('video-source'));
    }
    async function negotiate() {
      pc.addTransceiver('video',{direction:'recvonly'});
      pc.addTransceiver('audio',{direction:'recvonly'});
      const connected=new Promise(resolve=>{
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
          track.addEventListener('ended',ended,{once:true});
          stream.addTrack(track);
          check();
        };
      });
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.iceGatheringState!=='complete') await new Promise(resolve=>{
        iceTimer=setTimeout(resolve,1200);
        pc.onicegatheringstatechange=()=>{
          if (pc.iceGatheringState==='complete') {clearTimeout(iceTimer);resolve();}
        };
      });
      if (closed) throw failure('video-source');
      const answer=await window.desktop.roomVideoSource(id,key,pc.localDescription.sdp);
      if (closed || !answer) throw failure('video-source');
      if (typeof answer!=='string') throw failure(answer.error || 'video-source');
      await pc.setRemoteDescription({type:'answer',sdp:answer});
      await connected;
    }
    try {
      const deadline=new Promise((_,reject)=>{
        rejectStartup=reject;
        timer=setTimeout(()=>reject(failure('video-timeout')),8000);
      });
      unsubscribe=window.desktop.onRoomVideoEnded(id,key,ended);
      await Promise.race([negotiate(),deadline]);
      clearTimeout(timer);
      if (closed || stream.getTracks().some(t=>t.readyState!=='live')) throw failure('video-source');
      started=true;
      return {stream,close};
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
  return {start,present};
})();
