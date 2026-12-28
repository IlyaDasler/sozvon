'use strict';

// Local bridge only. Nothing from this negotiation belongs on the room
// socket. The caller publishes the received tracks after the server ack.
window.RoomVideoCapture=(()=>{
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
      else rejectStartup(Error('Video source stopped'));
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
      if (closed) throw Error('Video capture cancelled');
      const answer=await window.desktop.roomVideoSource(id,key,pc.localDescription.sdp);
      if (!answer || closed) throw Error('Video element unavailable');
      await pc.setRemoteDescription({type:'answer',sdp:answer});
      await connected;
    }
    try {
      const deadline=new Promise((_,reject)=>{
        rejectStartup=reject;
        timer=setTimeout(()=>reject(Error('Video capture timeout')),8000);
      });
      unsubscribe=window.desktop.onRoomVideoEnded(id,key,ended);
      await Promise.race([negotiate(),deadline]);
      clearTimeout(timer);
      if (closed || stream.getTracks().some(t=>t.readyState!=='live')) throw Error('Video source ended');
      started=true;
      return {stream,close};
    } catch (error) {
      close();
      throw error;
    }
  }
  return {start};
})();
