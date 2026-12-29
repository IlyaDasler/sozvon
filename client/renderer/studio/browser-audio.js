'use strict';

// SDP stays in local IPC. Only the single received track may enter roomMusic.
window.BrowserMusicAudio=(()=>{
  function start(id,onLost) {
    const pc=new RTCPeerConnection({iceServers:[],bundlePolicy:'max-bundle'});
    const stream=new MediaStream();
    const probe=new Audio();
    let closed=false,started=false,timer,watch,finishIce,rejectStart,receiver;
    let active=false,seen=0,lastEnergy=0,lastDuration=0,reading=false;
    const lost=new Promise((_,reject)=>{rejectStart=reject;});
    function close(){
      if (closed) return;
      closed=true;
      clearTimeout(timer);
      clearInterval(watch);
      finishIce?.();
      window.removeEventListener('pagehide',close);
      pc.onconnectionstatechange=null;
      pc.ontrack=({track})=>track.stop();
      pc.close();
      probe.pause();
      probe.srcObject?.getTracks().forEach(t=>t.stop());
      probe.srcObject=null;
      stream.getTracks().forEach(t=>t.stop());
      if (!started) rejectStart(Error('Нет звука из браузера'));
    }
    function fail(){
      if (closed) return;
      close();
      if (started) onLost();
    }
    function playing(value) {
      if (value && !active) seen=performance.now();
      active=value;
    }
    async function negotiate(){
      pc.addTransceiver('audio',{direction:'recvonly'});
      pc.onconnectionstatechange=()=>{
        if (['closed','disconnected','failed'].includes(pc.connectionState)) fail();
      };
      pc.ontrack=({track,receiver:r})=>{
        if (closed || receiver || track.kind!=='audio' || track.readyState!=='live') {
          track.stop();
          return fail();
        }
        receiver=r;
        stream.addTrack(track);
        // Chromium can receive packets without decoding audio until a sink
        // consumes this source. Drive it with a disabled clone so checking a
        // new track never plays it at the system's default volume.
        const silent=track.clone();
        silent.enabled=false;
        probe.srcObject=new MediaStream([silent]);
        probe.play().catch(fail);
        track.addEventListener('ended',fail,{once:true});
      };
      await pc.setLocalDescription(await pc.createOffer());
      if (closed) return;
      if (pc.iceGatheringState!=='complete') await new Promise(resolve=>{
        finishIce=()=>{
          clearTimeout(iceTimer);
          pc.onicegatheringstatechange=null;
          finishIce=null;
          resolve();
        };
        const iceTimer=setTimeout(finishIce,1000);
        pc.onicegatheringstatechange=()=>{if (pc.iceGatheringState==='complete') finishIce?.();};
      });
      if (closed) return;
      const answer=await window.desktop.browserMusicSource(id,pc.localDescription.sdp);
      if (closed) return;
      const sections=typeof answer==='string' && answer.split(/^m=/m).slice(1);
      if (!sections || sections.length!==1 || !sections[0].startsWith('audio ') ||
          !/^a=sendonly\r?$/m.test(sections[0])) throw Error('Нет аудиодорожки');
      await pc.setRemoteDescription({type:'answer',sdp:answer});
      if (closed) return;
      // A connected, unmuted track can still contain only Opus silence (CORS,
      // missing player, stalled decode). Wait for decoded energy before ack.
      return new Promise(resolve=>{
        watch=setInterval(async()=>{
          if (reading || closed || !receiver) return;
          reading=true;
          try {
            const stats=await receiver.getStats();
            if (closed) return;
            const inbound=[...stats.values()].find(s=>s.type==='inbound-rtp' && s.kind==='audio');
            if (!inbound) return;
            const {totalAudioEnergy:energy,totalSamplesDuration:duration}=inbound;
            // Ignore the Opus noise floor (roughly two 16-bit steps).
            if (duration>lastDuration && energy-lastEnergy>(duration-lastDuration)*1e-8) {
              seen=performance.now();
              if (!started && pc.connectionState==='connected') {
                started=true;
                clearTimeout(timer);
                resolve(stream);
              }
            } else if (active && performance.now()-seen>10000) fail();
            lastEnergy=energy;
            lastDuration=duration;
          } catch {fail();}
          finally {reading=false;}
        },180);
      });
    }
    timer=setTimeout(fail,6000);
    window.addEventListener('pagehide',close,{once:true});
    const ready=Promise.race([lost,negotiate()]).catch(e=>{close();throw e;});
    return {ready,close,playing};
  }
  return {start};
})();
