'use strict';

// Serialized into the isolated world that owns the approved service element.
// No DOM discovery, default input device, desktop capture or local speaker tap.
async function send(offer) {
  const sections=typeof offer==='string' && offer.split(/^m=/m).slice(1);
  if (!sections || sections.length!==1 || !sections[0].startsWith('audio ') ||
      !/^a=recvonly\r?$/m.test(sections[0])) return null;
  globalThis.sozvonStopMusic?.();
  const pc=new RTCPeerConnection({iceServers:[],bundlePolicy:'max-bundle'});
  const lifetime=new AbortController();
  let context,output,active,watch,expiry,finishIce,closed=false;
  function detach(){
    if (!active) return;
    active.events.abort();
    active.input.disconnect();
    for (const track of active.stream.getTracks()) track.stop();
    active=null;
  }
  function close(){
    if (closed) return;
    closed=true;
    if (globalThis.sozvonStopMusic===close) delete globalThis.sozvonStopMusic;
    clearInterval(watch);
    clearTimeout(expiry);
    finishIce?.();
    lifetime.abort();
    detach();
    pc.close();
    output?.stream.getTracks().forEach(t=>t.stop());
    context?.close().catch(()=>{});
  }
  globalThis.sozvonStopMusic=close;
  window.addEventListener('pagehide',close,{signal:lifetime.signal});
  pc.addEventListener('connectionstatechange',()=>{
    if (pc.connectionState==='connected') clearTimeout(expiry);
    if (['failed','closed','disconnected'].includes(pc.connectionState)) close();
  },{signal:lifetime.signal});
  // Keep the RTP sender and its clock stable when the service replaces an
  // element, swaps its src, or removes a track during a playlist transition.
  function follow(){
    if (closed) return;
    try {
      const el=globalThis.sozvonMusicElement;
      if (el==null) return detach();
      if (!(el instanceof HTMLAudioElement) || el.ownerDocument!==document ||
          el.srcObject || el.mediaKeys || el.error) return close();
      const src=el.currentSrc;
      if (active && (el!==active.el || src!==active.src ||
          active.track.readyState!=='live' || !active.stream.getTracks().includes(active.track))) detach();
      if (active || !src || el.readyState<2 || el.paused || el.ended) return;
      if (!/^(https:|blob:)/.test(src)) return close();
      const stream=HTMLMediaElement.prototype.captureStream.call(el);
      const [track]=stream.getAudioTracks();
      if (!track || stream.getTracks().length!==1 || track.readyState!=='live') {
        stream.getTracks().forEach(t=>t.stop());
        return;
      }
      const events=new AbortController();
      const input=context.createMediaStreamSource(stream);
      active={el,src,stream,input,track,events};
      el.addEventListener('encrypted',close,{signal:events.signal});
      el.addEventListener('emptied',detach,{signal:events.signal});
      track.addEventListener('ended',detach,{signal:events.signal});
      input.connect(output);
    } catch {close();}
  }
  try {
    expiry=setTimeout(close,8000);
    await pc.setRemoteDescription({type:'offer',sdp:offer});
    if (closed) return null;
    context=new AudioContext({sampleRate:48000,sinkId:{type:'none'}});
    output=context.createMediaStreamDestination();
    const [track]=output.stream.getAudioTracks();
    track.contentHint='music';
    pc.addTrack(track);
    await context.resume();
    if (closed) return null;
    watch=setInterval(follow,150);
    follow();
    if (closed) return null;
    await pc.setLocalDescription(await pc.createAnswer());
    if (!closed && pc.iceGatheringState!=='complete') await new Promise(resolve=>{
      finishIce=()=>{
        clearTimeout(timer);
        pc.onicegatheringstatechange=null;
        finishIce=null;
        resolve();
      };
      const timer=setTimeout(finishIce,1000);
      pc.onicegatheringstatechange=()=>{if (pc.iceGatheringState==='complete') finishIce?.();};
    });
    return closed?null:pc.localDescription.sdp;
  } catch {close();return null;}
}
module.exports={send};
