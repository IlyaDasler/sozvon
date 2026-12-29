'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const providers = ['ya','vk','zv'];
const engines = ['edge','chrome'];
// Pass only transfer progress to the album clock. No proxying, stored URLs or credentials.
function observeRanges(page,valid,p) {
  const ids=new WeakMap();
  let next=0;
  page.on('request',req=>{
    if (!valid() || req.method()!=='GET' || !['xhr','fetch','media'].includes(req.resourceType())) return;
    const url=req.url();
    if (!/^https:\/\/(?:[a-z0-9-]+\.)*strm\.yandex\.(?:net|ru)\//i.test(url)) return;
    const range=req.headers().range;
    if (!/^bytes=\d+-/i.test(range) || p.streamRequests.size>=32) return;
    const id=++next, now=Date.now();
    ids.set(req,id);
    const transfer=p.requestedTrack?{track:p.requestedTrack,at:now}:null;
    if (transfer) p.streamRequests.set(id,transfer);
    p.albumTransfers.sent({id,url,resourceType:req.resourceType()==='media'?'media':'xhr',method:'GET'},
      range,transfer,p.albumPick,now);
  });
  page.on('response',response=>{
    if (!valid()) return;
    const transfer=p.streamRequests.get(ids.get(response.request()));
    if (!transfer) return;
    transfer.headers=true;
    transfer.ok=[200,206].includes(response.status());
    transfer.at=Date.now();
  });
  function finish(req,error) {
    const id=ids.get(req);
    ids.delete(req);
    if (!valid() || !id) return;
    const transfer=p.streamRequests.get(id),now=Date.now();
    const completed=!!transfer?.ok && !error;
    p.albumTransfers.response({id,error},transfer,now,completed);
    if (!transfer) return;
    p.streamRequests.delete(id);
    if (transfer.track!==p.requestedTrack && transfer.track!==p.pausedAlbumTrack) return;
    if (completed) p.lastRangeResponse=now;
    if (error!=='net::ERR_ABORTED') p.streamTimeout=!completed || p.albumTransfers.hadReset;
  }
  page.on('requestfinished',req=>finish(req,null));
  page.on('requestfailed',req=>finish(req,req.failure()?.errorText || 'failed'));
}
function installed(platform=process.platform, env=process.env, exists=fs.existsSync) {
  if (platform!=='win32') return [];
  return engines.filter(key=>[env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA].some(base=>
    base && path.isAbsolute(base) && exists(path.join(base,key==='edge'?'Microsoft/Edge/Application/msedge.exe':'Google/Chrome/Application/chrome.exe'))));
}

// No connection to an already running browser or to the user's default profile.
// Keep all pages for a particular service in the same dedicated user data directory.
function createMediaBrowser({root, available=installed, driver, launchOptions={}}) {
  let profile, engine='builtin', generation=0, closing=Promise.resolve();
  const states=new Map(), slots=new Map();
  const base=()=>path.join(root(),'media-profiles',profile);
  const preference=()=>path.join(base(),'engine');
  const folder=code=>path.join(base(),engine,code);
  const active=code=>!!profile && engines.includes(engine) && providers.includes(code);
  const choices=()=>({engine,available:available()});
  function read(engineName) {
    engine=engineName;
    states.clear();
    if (engine==='builtin') return;
    for (const code of providers) if (fs.existsSync(path.join(folder(code),'sozvon-linked'))) states.set(code,'saved');
  }
  function mark(code,state) {
    if (!active(code) || states.get(code)===state) return;
    states.set(code,state);
    try {
      const file=path.join(folder(code),'sozvon-linked');
      if (state==='connected' && !fs.existsSync(file)) fs.writeFileSync(file,'1');
      if (['guest','auth','offline'].includes(state)) fs.rmSync(file,{force:true});
    } catch { /* Optional hint for the next launch. Never store credentials. */ }
  }
  function account(id) {
    if (id===profile) return;
    reset();
    if (typeof id!=='string' || !/^[a-f0-9]{64}$/.test(id)) return;
    profile=id;
    let selected;
    try {selected=fs.readFileSync(preference(),'utf8');} catch {}
    read(available().includes(selected)?selected:'builtin');
  }
  function select(key) {
    if (!profile || slots.size || (key!=='builtin' && (!engines.includes(key) || !available().includes(key)))) return false;
    try {
      fs.mkdirSync(base(),{recursive:true});
      fs.writeFileSync(preference(),key);
      generation++;
      read(key);
      return true;
    } catch {return false;}
  }
  function release(slot) {
    if (slot.done) return slot.done;
    clearInterval(slot.watch);
    if (slots.get(slot.code)===slot) slots.delete(slot.code);
    slot.done=Promise.resolve(slot.opening).then(ctx=>ctx?.close()).catch(()=>{});
    closing=Promise.all([closing,slot.done]).then(()=>{});
    return slot.done;
  }
  function reset(){
    generation++;
    for (const slot of slots.values()) void release(slot);
    profile=undefined;
    read('builtin');
    return closing;
  }
  async function forget(code) {
    if (!active(code)) return false;
    const directory=folder(code), current=generation;
    const prior=slots.get(code);
    if (prior?.kind==='clearing') return false;
    if (prior) release(prior);
    const slot={code,kind:'clearing'};
    slots.set(code,slot);
    // Invalidate a confirmed sign-in immediately, including while its browser
    // is still flushing cookies. Never send a late "connected" after logout.
    mark(code,'offline');
    const removed=closing.then(()=>fs.promises.rm(directory,{force:true,recursive:true,maxRetries:4,retryDelay:200}));
    closing=removed.catch(()=>{});
    try {
      await removed;
      if (current!==generation) return false;
      mark(code,'offline');
      return true;
    } catch {
      if (current===generation) states.set(code,'unknown');
      return false;
    }
    finally {if(slots.get(code)===slot) slots.delete(code);}
  }
  function cancelPlayer(code) {
    const slot=slots.get(code);
    if (slot?.kind==='player') release(slot);
  }

  // Reserve the same VK folder until the last window of the video presentation exits.
  async function reserveVideo(start) {
    if (!active('vk') || slots.has('vk')) return null;
    const slot={code:'vk',kind:'video'};
    slots.set('vk',slot);
    slot.opening=closing.then(()=>slots.get('vk')===slot ? start() : null);
    try {
      const server=await slot.opening;
      if (!server) {release(slot);return null;}
      server.closed.then(()=>release(slot));
      return slots.get('vk')===slot ? server : null;
    } catch {release(slot);return null;}
  }

  function begin(code,kind) {
    if (!active(code) || slots.has(code)) return;
    const slot={code,kind,valid:()=>slots.get(code)===slot};
    slots.set(code,slot);
    const dir=folder(code), channel=engine==='edge'?'msedge':'chrome';
    slot.opening=closing.then(()=>{
      if (!slot.valid()) return null;
      const chromium=driver || require('playwright-core').chromium;
      return chromium.launchPersistentContext(dir,{
        channel,headless:kind==='player',chromiumSandbox:true,acceptDownloads:false,timeout:25000,
        viewport:kind==='player'?{width:1100,height:1820}:null,
        args:['--mute-audio','--disable-notifications','--disable-background-networking'],
        ignoreDefaultArgs:['--disable-popup-blocking','--password-store=basic','--use-mock-keychain',
          '--unsafely-disable-devtools-self-xss-warnings','--enable-unsafe-swiftshader'],
        ...launchOptions
      });
    });
    return slot;
  }
  function trusted(url,origins) {
    try {
      const u=new URL(url);
      return u.protocol==='https:' && !u.username && !u.password && origins.has(u.origin);
    } catch { return false; }
  }
  async function launch(slot,bucket) {
    const ctx=await slot.opening;
    if (!ctx || !slot.valid()) throw Error('Closed');
    const page=ctx.pages()[0] || await ctx.newPage();
    if (!slot.valid()) throw Error('Closed');
    slot.page=page;
    const allowed=url=>trusted(url,bucket.origins) || trusted(url,bucket.auth);
    const revoke=()=>{
      if (!slot.valid()) return;
      if (slot.kind==='login') states.set(slot.code,slot.previous);
      void release(slot);
    };
    page.once('close',revoke);
    page.once('crash',revoke);
    ctx.on('page',popup=>{
      if (slot.kind!=='login') {void popup.close().catch(()=>{});return;}
      popup.on('framenavigated',frame=>{
        if(frame===popup.mainFrame() && !allowed(frame.url())) void popup.close().catch(()=>{});
      });
    });
    const cdp=await ctx.newCDPSession(page);
    let world;
    const invalidate=()=>{world=null;};
    cdp.on('Runtime.executionContextsCleared',invalidate);
    page.on('framenavigated',frame=>{
      if (frame!==page.mainFrame()) return;
      invalidate();
      if (!allowed(frame.url())) revoke();
    });
    await cdp.send('Page.enable');
    // Isolate all player state from provider scripts. Only our packaged catalogue
    // and transport functions are evaluated, never code supplied by the renderer.
    slot.evaluate=async(expression,userGesture=false)=>{
      if (!slot.valid() || !trusted(page.url(),bucket.origins)) return null;
      if (!world) world=(async()=>{
        const {frameTree}=await cdp.send('Page.getFrameTree');
        if(!slot.valid() || !trusted(frameTree.frame.url,bucket.origins)) throw Error('Origin');
        return (await cdp.send('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:'sozvon-player'})).executionContextId;
      })();
      const currentWorld=world;
      let id;
      try { id=await currentWorld; }
      catch (error) {
        // A navigation may replace the document between frame lookup and
        // world creation. Do not retry a rejected promise on every poll.
        if (world===currentWorld) invalidate();
        throw error;
      }
      const url=page.url();
      if (!slot.valid() || world!==currentWorld || !trusted(url,bucket.origins)) return null;
      const result=await cdp.send('Runtime.evaluate',{contextId:id,expression,userGesture,returnByValue:true,awaitPromise:true});
      if (!slot.valid() || world!==currentWorld || page.url()!==url || result.exceptionDetails) return null;
      return result.result.value;
    };
    return page;
  }
  async function connect(code,bucket,home,probe,callback) {
    if (!active(code) || !trusted(home,bucket?.origins)) return false;
    const previous=slots.get(code);
    if (previous) {
      if (previous.kind!=='login') return false;
      await previous.page?.bringToFront().catch(()=>{});
      return previous.valid();
    }
    const slot=begin(code,'login');
    if (!slot) return false;
    const old=states.get(code);
    slot.previous=old==='connected'?'saved':old||'offline';
    states.set(code,'checking');
    try {
      const page=await launch(slot,bucket);
      if (!slot.valid()) return false;
      let busy=false, pending=false;
      const poll=async()=>{
        if (!slot.valid() || busy || page.isClosed()) return;
        busy=true;
        try {
          const value=await slot.evaluate(probe);
          if (!slot.valid()) return;
          const confirmed=value==='connected' && page.context().pages().length===1;
          if (!confirmed || !pending) {
            pending=confirmed;
            states.set(code,value==='challenge'?'verifyService':'signingIn');
            return;
          }
          const current=generation;
          mark(code,'connected');
          await release(slot);
          if (current===generation && states.get(code)==='connected') callback();
        } catch { pending=false; }
        finally {busy=false;}
      };
      slot.watch=setInterval(poll,700);
      page.goto(home,{waitUntil:'domcontentloaded',timeout:30000}).catch(()=>{
        if (slot.valid()) states.set(code,'signingIn');
      });
      return true;
    } catch {
      if (slot.valid()) states.set(code,old||'offline');
      release(slot);
      return false;
    }
  }
  async function player(code,bucket,url,onClosed) {
    if (!active(code) || !trusted(url,bucket?.origins)) return null;
    const slot=begin(code,'player');
    if (!slot) return null;
    try {
      const page=await launch(slot,bucket);
      if (!slot.valid()) return null;
      const wc=new EventEmitter();
      wc.getURL=()=>page.url();
      wc.isDestroyed=()=>!slot.valid()||page.isClosed();
      wc.isLoadingMainFrame=()=>!!slot.loading;
      wc.setAudioMuted=()=>{}; // Always launched muted. Monitoring lives in the app.
      wc.close=()=>release(slot);
      wc.loadURL=async address=>{
        if (!slot.valid() || !trusted(address,bucket.origins)) throw Error('Origin');
        slot.loading=true;
        try {await page.goto(address,{waitUntil:'domcontentloaded',timeout:30000});}
        finally {slot.loading=false;}
      };
      page.once('close',onClosed);
      page.on('domcontentloaded',()=>wc.emit('dom-ready'));
      // Include new Audio() elements that live outside the document, like
      // preload-catalogue.js. Nothing is installed on login origins.
      await page.addInitScript(origins=>{
        if (window!==top || !origins.includes(location.origin)) return;
        const proto=HTMLMediaElement.prototype,play=proto.play;
        proto.play=function(...args) {
          if(this instanceof HTMLAudioElement && !this.isConnected && !this.mediaKeys)
            document.dispatchEvent(new MouseEvent('sozvon-audio-play',{relatedTarget:this}));
          return Reflect.apply(play,this,args);
        };
      },[...bucket.origins]);
      const observeAlbum=code==='ya' ? p=>observeRanges(page,slot.valid,p) : undefined;
      return slot.valid()?{webContents:wc, readCatalogue:slot.evaluate, getVisible:()=>false,observeAlbum}:null;
    } catch {release(slot);return null;}
  }
  return {active,choices,account,select,reset,player,cancelPlayer,forget,connect,reserveVideo,
    status:code=>states.get(code)||'offline',mark,busy:()=>slots.size>0};
}
module.exports={createMediaBrowser,installed};

