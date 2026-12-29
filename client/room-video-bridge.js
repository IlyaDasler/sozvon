'use strict';
const {publicPage}=require('./renderer/music-links');

// Electron's WebFrameMain.executeJavaScript runs in the untrusted page world.
// Only inspect frame metadata here. Resolve the matching same-origin documents
// through the isolated top world; never inject into arbitrary frames.
function permittedFrames(wc) {
  const top=wc.mainFrame;
  if (!top || top.detached || top.origin!==new URL(wc.getURL()).origin) return [];
  const page=publicPage(wc.getURL());
  const inline=page && !page.playerUrl && top.url===page.url;
  const children=top.frames.filter(frame=>!frame.detached && frame.origin===top.origin);
  const urls=children.filter(frame=>
    /^(?:https:\/\/rutube\.ru\/play\/embed\/[a-f0-9]{32}\/?|https:\/\/mover\.uz\/video\/embed\/[\w-]{4,64}\/?|https:\/\/vkvideo\.ru\/video_ext\.php\?oid=-?[1-9]\d{0,18}&id=[1-9]\d{0,18}(?:&hd=2)?)$/.test(frame.url))
    .slice(0,8).map(frame=>frame.url);
  // document.write can populate a blank child without a navigation. Chromium
  // reports about:blank here but the DOM document inherits the parent URL.
  if (inline && children.filter(f=>f.url==='about:blank').length===1 &&
      !children.some(f=>f.url===page.url)) urls.push('about:blank');
  return urls;
}

function permittedDocument(frame,expected,frames) {
  const doc=frame.contentDocument;
  if (!doc) return false;
  if (doc.URL!==expected || !frames.includes('about:blank'))
    return doc.URL!=='about:blank' && frames.includes(doc.URL);
  return frame.ownerDocument===document && frame.isConnected && frame.tagName==='IFRAME' &&
    Array.from(document.querySelectorAll('iframe')).filter(f=>f.contentDocument?.URL===expected).length===1 &&
    frame.hasAttribute('allowfullscreen') && !frame.hasAttribute('src') && !frame.hasAttribute('srcdoc') &&
    doc.defaultView?.frameElement===frame && doc.location.origin===location.origin &&
    doc.location.href===expected && location.href===expected &&
    frame.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true});
}

// These routines execute only in world 997 of the provider WebContents.
// No site-provided functions, postMessage, device selection or tab capture.
function eligible(video,expected,frames,presentationKey,poster=false) {
  const doc=video?.ownerDocument;
  // A backwards seek can temporarily drop to HAVE_METADATA. Keep the existing
  // peer or approved tab only for the same source, never start this way.
  const peer=globalThis.roomVideoPeer;
  const tab=globalThis.roomVideoPresentation;
  if (presentationKey && (!video || tab?.key!==presentationKey || tab.expected!==expected ||
      tab.video.deref()!==video || tab.src!==video.currentSrc)) return false;
  const continuing=presentationKey || (video && peer?.video===video && peer.doc===doc && peer.src===video.currentSrc);
  const seeking=video?.readyState===1 && video.seeking && continuing;
  if (!doc || location.href!==expected || !video.isConnected || video.tagName!=='VIDEO' ||
      video.srcObject || video.mediaKeys || globalThis.roomProtectedVideo===video || video.error || video.ended ||
      !video.currentSrc || !/^(?:blob:)?https:\/\//.test(video.currentSrc) ||
      (video.seeking && !continuing) || (!poster && ((video.readyState<2 && !seeking) || !video.videoWidth || !video.videoHeight)) ||
      typeof video.captureStream!=='function') return false;
  const visible=node=>{
    const r=node.getBoundingClientRect(), view=node.ownerDocument.defaultView;
    return !!view && Math.min(r.right,view.innerWidth)-Math.max(r.left,0)>=200 &&
      Math.min(r.bottom,view.innerHeight)-Math.max(r.top,0)>=100 &&
      node.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true});
  };
  if (!visible(video)) return false;
  if (doc!==document) {
    const frame=doc.defaultView.frameElement;
    if (!frame || frame.ownerDocument!==document || frame.contentDocument!==doc ||
        !permittedDocument(frame,expected,frames) || doc.location.origin!==location.origin || !visible(frame)) return false;
    // Clip the child rect to its own viewport, then map it to the outer
    // viewport. Two independently visible rectangles need not overlap.
    const box=frame.getBoundingClientRect(), r=video.getBoundingClientRect();
    const outer=document.defaultView, inner=doc.defaultView;
    const sx=box.width/(frame.offsetWidth || frame.clientWidth);
    const sy=box.height/(frame.offsetHeight || frame.clientHeight);
    const x=box.left+(frame.clientLeft || 0)*sx, y=box.top+(frame.clientTop || 0)*sy;
    if (!(Math.min(outer.innerWidth,x+sx*Math.min(inner.innerWidth,r.right))-
          Math.max(0,x+sx*Math.max(0,r.left))>=200 &&
          Math.min(outer.innerHeight,y+sy*Math.min(inner.innerHeight,r.bottom))-
          Math.max(0,y+sy*Math.max(0,r.top))>=100)) return false;
  }
  for (const root of new Set([document,doc,video.getRootNode()])) {
    for (const node of root.querySelectorAll('input[type="password"],input[autocomplete="one-time-code"],form[action*="login"],iframe[src*="captcha"],[id*="captcha"],[class*="captcha"],[aria-modal="true"],dialog[open]')) {
      if (node.getClientRects().length && node.offsetWidth!==0 && node.offsetHeight!==0 &&
          node.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
    }
  }
  return true;
}

async function bridge(key,offer,expected,frames,eligible) {
  if (!offer) {
    if (globalThis.roomVideoPresentation?.key===key) globalThis.roomVideoPresentation=null;
    if (globalThis.roomVideoPeer?.key===key) globalThis.roomVideoPeer.close();
    return null;
  }
  const video=globalThis.roomVideoElement;
  const sample=globalThis.roomVideoSample;
  if (!video || sample?.video!==video || sample.doc!==video.ownerDocument || sample.src!==video.currentSrc) return null;
  if (!eligible(video,expected,frames) || video.readyState<2 || video.seeking || video.paused) return null;
  globalThis.roomVideoPeer?.close();
  const {src,doc}=sample;
  // The browser enforces CORS and protected media checks. Refuse sources
  // without both captured tracks, with no screen or speaker fallback.
  let stream;
  try {stream=video.captureStream();}
  catch (error) {
    return {error:['SecurityError','NotAllowedError'].includes(error?.name)?'video-restricted':'video-source'};
  }
  let pc,watch,expiry,context,input,output;
  const events=new AbortController();
  const close=()=>{
    if (events.signal.aborted) return;
    events.abort();
    clearInterval(watch);
    clearTimeout(expiry);
    pc?.close();
    input?.disconnect();
    output?.stream.getTracks().forEach(t=>t.stop());
    if (context && context.state!=='closed') context.close().catch(()=>{});
    stream.getTracks().forEach(t=>t.stop());
    if (globalThis.roomVideoPeer?.key===key) globalThis.roomVideoPeer=null;
  };
  const live=()=>{
    try {
      return globalThis.roomVideoPeer?.key===key && video.ownerDocument===doc && video.currentSrc===src &&
        globalThis.roomVideoElement===video && eligible(video,expected,frames) &&
        stream.getTracks().every(t=>t.readyState==='live');
    } catch {return false;}
  };
  let failure='video-negotiation';
  try {
    globalThis.roomVideoPeer={key,close,video,doc,src};
    video.addEventListener('encrypted',()=>{globalThis.roomProtectedVideo=video;close();},{signal:events.signal});
    for (const type of ['emptied','error','ended','abort'])
      video.addEventListener(type,close,{signal:events.signal});
    window.addEventListener('pagehide',close,{signal:events.signal});
    watch=setInterval(()=>{if (!live()) close();},250);
    // The browser can attach picture and sound in separate tasks. Wait on
    // this stream only, without retrying capture or opening a peer early.
    const incomplete=()=>{
      const pictures=stream.getVideoTracks().length,sounds=stream.getAudioTracks().length;
      return pictures<=1 && sounds<=1 && (!pictures || !sounds);
    };
    if (incomplete() && stream.addEventListener) {
      await new Promise(resolve=>{
        const done=()=>{
          clearTimeout(timer);
          stream.removeEventListener('addtrack',check);
          events.signal.removeEventListener('abort',done);
          resolve();
        };
        const check=()=>{if (!incomplete() || !live()) done();};
        const timer=setTimeout(done,1200);
        events.signal.addEventListener('abort',done,{once:true});
        stream.addEventListener('addtrack',check);
      });
    }
    if (!live() || video.paused || video.seeking || video.readyState<2) {
      close();
      return {error:'video-source'};
    }
    const pictures=stream.getVideoTracks().length,sounds=stream.getAudioTracks().length;
    if (pictures!==1 || sounds!==1) {
      close();
      return {error:!pictures?'video-missing-picture':!sounds?'video-missing-audio':'video-tracks'};
    }
    pc=new RTCPeerConnection({iceServers:[],bundlePolicy:'max-bundle'});
    const pair=stream.getTracks();
    for (const t of pair) t.addEventListener('ended',close,{signal:events.signal});
    const changed=()=>{
      const current=stream.getTracks();
      if (current.length!==2 || !pair.every(t=>current.includes(t))) close();
    };
    for (const type of ['removetrack','addtrack'])
      stream.addEventListener?.(type,changed,{signal:events.signal});
    expiry=setTimeout(close,10000);
    pc.onconnectionstatechange=()=>{
      if (pc.connectionState==='connected') clearTimeout(expiry);
      if (['failed','closed','disconnected'].includes(pc.connectionState)) close();
    };
    await pc.setRemoteDescription({type:'offer',sdp:offer});
    if (!live()) {close();return {error:'video-source'};}
    // A muted page can push audio faster than real time. Clock a fresh
    // audio track silently, including pauses, to keep the local WebRTC
    // receiver from buffering seconds of sound and holding back video.
    failure='video-clock';
    context=new AudioContext({sampleRate:48000,sinkId:{type:'none'}});
    await context.resume();
    if (!live()) {close();return {error:'video-source'};}
    input=context.createMediaStreamSource(stream);
    output=context.createMediaStreamDestination();
    input.connect(output);
    failure='video-negotiation';
    pc.addTrack(stream.getVideoTracks()[0]);
    pc.addTrack(output.stream.getAudioTracks()[0]);
    await pc.setLocalDescription(await pc.createAnswer());
    if (pc.iceGatheringState!=='complete') await new Promise(resolve=>{
      const timer=setTimeout(resolve,1200);
      pc.onicegatheringstatechange=()=>{
        if (pc.iceGatheringState==='complete') {clearTimeout(timer);resolve();}
      };
    });
    if (!live()) {close();return {error:'video-source'};}
    return pc.localDescription.sdp;
  } catch {close();return {error:failure};}
}

function captureCode(key,offer,url,frames) {
  return '('+bridge.toString()+')('+[key,offer,url,frames].map(v=>JSON.stringify(v)).join(',')+
    ','+eligibleCode()+')';
}
function presentationSafe(video,expected,eligible) {
  return eligible(video,expected,[]) && video.ownerDocument===document &&
    document.querySelectorAll('video').length===1 &&
    !document.querySelector('audio,input[type="password"],input[autocomplete="one-time-code"],[contenteditable="true"]') &&
    Array.from(document.querySelectorAll('iframe')).every(frame=>{
      // The public Mover embed keeps a blank sizing frame after the advert.
      const doc=frame.contentDocument;
      return !frame.hasAttribute?.('src') && !frame.hasAttribute?.('srcdoc') &&
        doc?.URL==='about:blank' && doc.body?.childElementCount===0 &&
        !doc.body.textContent.trim() && !doc.head?.childElementCount;
    });
}
// Only the main process supplies an active key to the clock. An inspection
// before or after consent must always pass the stricter initial checks.
function eligibleCode(key) {
  const check='((permittedDocument)=>Object.assign(('+eligible.toString()+'),{permittedDocument}))(('+permittedDocument.toString()+'))';
  return key?'((v,url,frames)=>'+check+'(v,url,frames,'+JSON.stringify(key)+'))':check;
}
function inspectPresentation(key,expected,eligible,safe) {
  const video=globalThis.roomVideoElement;
  const sample=globalThis.roomVideoSample;
  if (!video || sample?.video!==video || sample.doc!==video.ownerDocument || sample.src!==video.currentSrc) return false;
  if (video.paused || video.seeking || video.readyState<2 || !safe(video,expected,eligible))
    return false;
  const tab=globalThis.roomVideoPresentation;
  if (tab?.key===key)
    return tab.expected===expected && tab.video.deref()===video && tab.src===video.currentSrc;
  globalThis.roomVideoPresentation={key,expected,video:new WeakRef(video),src:video.currentSrc};
  return true;
}
function presentationCode(key,url) {
  return '('+inspectPresentation.toString()+')('+JSON.stringify(key)+','+JSON.stringify(url)+','+
    eligibleCode()+',('+presentationSafe.toString()+'))';
}
module.exports={permittedFrames,eligible,captureCode,presentationSafe,eligibleCode,presentationCode};
