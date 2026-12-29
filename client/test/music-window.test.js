'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { musicPageUrl, createMusicPage } = require('../music-window');

test('Music cache is isolated by profile, clears once per session and waits on exit',async()=>{
  const stores=new Map(),clears=[];
  let release,fail=false;
  const done=new Promise(resolve=>{release=resolve;});
  const player=createMusicPage({session:{fromPartition(name,options){
    assert.match(name,/^persist:music-v1-[a-f0-9]{64}-(ya|vk|zv|sp)$/);
    assert.equal(options.cache,true);
    if (!stores.has(name)) stores.set(name,{async clearCache(){
      clears.push(name);
      if (fail) throw new Error('test failure');
      await done;
    }});
    return stores.get(name);
  }}});
  assert.equal(await player.clearCache(),false);
  player.account('https://app.example.org',1);
  const first=player.clearCache(),second=player.clearCache();
  let exited=false;
  const exit=player.shutdown().then(()=>{exited=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(exited,false);
  assert.equal(new Set(clears).size,4);
  assert.equal(clears.length,4);
  release();
  assert.deepEqual(await Promise.all([first,second]),[true,true]);
  await exit;
  assert.equal(exited,true);
  player.account('https://app.example.org',2);
  fail=true;
  assert.equal(await player.clearCache(),false);
  assert.equal(new Set(clears).size,8);
  fail=false;
  await player.shutdown();
  assert.equal(clears.length,12);
});

test('RUTUBE clips share a public canonical link and only render the embedded player',()=>{
  const links=require('../renderer/music-links');
  const id='7716bd3e665725c3c008ae7ab4ff02e2',url='https://rutube.ru/video/'+id+'/';
  for (const raw of [url,'https://rutube.ru/shorts/'+id+'/?utm_source=test','https://m.rutube.ru/play/embed/'+id]) {
    const item=links.parse(raw);
    assert.equal(item.url,url);
    assert.equal(item.playerUrl,'https://rutube.ru/play/embed/'+id);
    assert.deepEqual(links.fromResource(item.resource),item);
  }
  for(const raw of [url+'?p=private',url+'secret',url.replace('/video/','/video/private/'),url.replace(id,'bad')]) {
    assert.equal(links.parse(raw),undefined);
    assert.equal(links.publicPage(raw),undefined);
  }
});

test('Shared website links require plain public paths and reconstruct without credentials',()=>{
  const links=require('../renderer/music-links');
  const url='https://media.example.org/episodes/1/';
  const page=links.publicPage(url);
  assert.equal(page.resource,'web:'+url);
  assert.deepEqual(links.fromResource(page.resource),page);
  for (const bad of [url+'?token=a',url+'#private','https://server.internal/video','https://127.0.0.1/x',
    'https://vk.ru/music/playlist/-15_4_private','https://example.org/login','https://media.example.org/../x',
    'https://user@media.example.org/x','https://yandex.ru/account','file:///c:/']) assert.equal(links.fromResource('web:'+bad),undefined);
});

test('Mover uses its same-origin player only for validated public IDs',()=>{
  const links=require('../renderer/music-links');
  const source='https://mover.uz/watch/Mcjx7eaI';
  const page=links.publicPage(source);
  assert.equal(page.playerUrl,'https://mover.uz/video/embed/Mcjx7eaI/');
  assert.deepEqual(links.fromResource(page.resource),page);
  assert.equal(links.publicPage(source+'?token=private'),undefined);
  assert.equal(links.publicPage(source.replace('mover.uz','mover.uz.example.org')).playerUrl,undefined);
});

const publicVideos=[
  'https://mover.uz/watch/Mcjx7eaI','https://mover.uz/video/embed/Mcjx7eaI/',
  'https://vimeo.com/123456789','https://player.vimeo.com/video/123456789',
  'https://www.dailymotion.com/video/x987abc'
];
test('Room dialog opens only the canonical public video, never a tagged wire resource',async()=>{
  const links=require('../renderer/music-links');
  const read=file=>require('node:fs').readFileSync(require.resolve('../renderer/'+file),'utf8');
  const playlist=read('studio/playlist.js');
  const dialog=playlist.slice(playlist.indexOf('const youtube ='),playlist.indexOf('const personal='))+
    playlist.slice(playlist.indexOf('async function chooseLink('),playlist.indexOf('function playListItem('));
  const voice={roomVideo:true,joined:true,owlInvited:true};
  let opened;
  const choose=require('node:vm').runInNewContext(read('url-policy.js')+'\n'+dialog+'\nchooseLink',{
    URL,URLSearchParams,Api:{},state:{room:voice},current:null,watching:false,show(){},panel:{querySelector:()=>({})},
    window:{MusicLinks:links,desktop:{roomVideoSource:true,screen:true},RoomVideoCapture:{},
      ChannelOwl:{allowed:()=>true},OwlOnline:{together:(room,item)=>{opened=item;}}},
    askText:async(_,raw,options)=>{
      assert.equal(options.actionLabel(raw),'Открыть для комнаты',raw);
      assert.equal(await options.validate(raw),'');
      return raw;
    }
  });
  for(const url of publicVideos) for(const suffix of ['?t=21','?utm_source=share&utm_medium=social&t=3s']){
    const raw=url+suffix;
    opened=undefined;
    assert.equal(links.fromResource('web:'+raw),undefined);
    await choose(raw);
    assert.deepEqual(opened,links.publicPage(url));
    assert.equal(opened.resource,'web:'+url);
    assert.deepEqual(links.fromResource(opened.resource),opened);
  }
});

test('Video tag cleanup rejects unknown hosts, private paths, hidden data and ambiguous markers',()=>{
  const links=require('../renderer/music-links');
  for(const url of publicVideos) for(const suffix of [
    '?t=1&token=abc','?utm_source=share&h=private','?utm_key=private','?utm_source=a%26token=b',
    '?t=1#private','?t=1&t=2','?t=secret','?t=1&','/private?t=2'
  ]) assert.equal(links.parse(url+suffix),undefined,url+suffix);
  for(const raw of ['https://vimeo.com/123/private?t=1','https://vimeo.com/123?h=abc',
    'https://127.0.0.1/video/x987abc?t=1','https://user@vimeo.com/123?t=3','https://vimeo.com:443/123?t=3',
    'https://mover.uz/watch/кино?t=3','https://mover.uz/watch/%D0%BA?t=3',
    'https://mover.uz/watch/login?t=3','https://mover.uz.example.org/watch/abcd?t=3',
    'https://example.org/video/x987abc?utm_source=share','javascript:alert(1)?t=2'
  ]) assert.equal(links.parse(raw),undefined,raw);
});

test('Only canonical public MusicPage resources can open a player', () => {
  for (const path of ['playlists/12345678-2222-aaaa-bbbb-222222222222','playlists/lk.123','users/demo/playlists/12','album/123/track/32']) {
    const url='https://music.yandex.ru/'+path;
    assert.equal(musicPageUrl(url),url);
    assert.equal(musicPageUrl(url+'?token=private'),null);
  }
  for (const kind of ['track','release','artist','playlist']) {
    const url = 'https://zvuk.com/'+kind+'/12345';
    assert.equal(musicPageUrl(url),url);
    for (const suffix of ['?key=private','#hash','/../../','/']) assert.equal(musicPageUrl(url+suffix),null);
  }
  for (const url of [null,{},'javascript:void(0)','https://zvuk.com.example.org/track/1',
    'https://user@zvuk.com/track/1','http://zvuk.com/track/1','https://zvuk.com/track/abc']) {
    assert.equal(musicPageUrl(url),null);
  }
});

test('Prepared VK playlist checks the empty shell before handoff and never retries a gate',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const views=[],cleared=[];
  class WebContentsView {
    constructor({webPreferences:{session}}) {
      views.push(this);
      this.webContents=Object.assign(new EventEmitter(),{
        id:views.length,session,loadURL:async url=>{this.url=url;},getURL:()=>this.url,
        setAudioMuted:m=>{this.muted=m;},isDestroyed:()=>!!this.gone,close:()=>{this.gone=true;},
        isLoadingMainFrame:()=>false,setWindowOpenHandler(){},
        executeJavaScriptInIsolatedWorld:async()=>this.sample
      });
    }
    setVisible(){}
    setBounds(){}
  }
  const session={fromPartition:name=>Object.assign(new EventEmitter(),{
    setPermissionRequestHandler(){},setPermissionCheckHandler(){},webRequest:{onBeforeRequest(){}},
    flushStorageData(){},cookies:{async flushStore(){}},async clearCache(){},async clearStorageData(){cleared.push(name);}
  })};
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,contentView:{addChildView(){},removeChildView(){}}});
  const page=createMusicPage({session,WebContentsView}),config={personal:true,id:require('node:crypto').randomUUID()};
  page.account('https://app.example.org',1);
  const first='https://music.yandex.ru/album/11';
  await page.open(first,parent,config);
  const samples=[{auth:true},{challenge:true},{denied:true},{queue:[{id:'-15_7'}]},{}];
  for (const [i,sample] of samples.entries()) {
    const url='https://vk.ru/music/playlist/-15_'+(i+1);
    assert.ok((await page.clock(config.id,{action:'prepare',url})).prepared);
    const original=views.at(-1);
    original.sample={waiting:true,...sample};
    original.webContents.emit('dom-ready');
    t.mock.timers.tick(6001);
    await new Promise(resolve=>setImmediate(resolve));
    if (i<samples.length-1) {assert.equal(views.at(-1),original);continue;}
    const ready=views.at(-1);
    assert.notEqual(ready,original);
    assert.ok(original.gone && ready.muted && !views[0].gone);
    ready.webContents.emit('dom-ready');
    page.close(config.id,true);
    await page.open(url,parent,config);
    assert.equal(views.at(-1),ready);
    assert.ok(!ready.gone);
    page.close();
    assert.equal(cleared.length,1);
    assert.match(cleared[0],/^music-/);
  }
  await page.shutdown();
});

test('MusicPage uses a separate sandbox, denies permissions and cleans up on close', async () => {
  let win, filter, check, request, response, completed, headers, networkError, cleared = false,serial=0,repairs=0;
  const connections=[];
  const isolated = Object.assign(new EventEmitter(), {
    preconnect({url}){connections.push(url);},
    setPermissionCheckHandler(cb){ check=cb; },
    setPermissionRequestHandler(cb){ request=cb; },
    webRequest:{onBeforeRequest(cb){filter=cb;},onBeforeSendHeaders(cb){headers=cb;},onResponseStarted(cb){response=cb;},onCompleted(cb){completed=cb;},onErrorOccurred(cb){networkError=cb;}},
    async closeAllConnections(){repairs++;},
    async clearStorageData(){cleared=true;}
  });
  const session={fromPartition(id){assert.match(id,/^music-/);return isolated;}};
  class WebContentsView {
    constructor(options) {
      win=this;
      this.prefs=options.webPreferences;
      this.webContents=Object.assign(new EventEmitter(),{
        id:++serial,getURL:()=>this.url,
        setAudioMuted:value=>{this.muted=value;},
        loadURL:async url=>{ this.url=url; },
        setWindowOpenHandler:cb=>{this.popups=cb;},
        isDestroyed:()=>!!this.gone,close:()=>{this.gone=true;},
      });
    }
    setVisible(v){this.visible=v;}
    getVisible(){return this.visible;}
    setBounds(rect){this.rect=rect;}
  }
  const player=createMusicPage({WebContentsView,session});
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,getContentSize:()=>[1200,860],
    webContents:{getZoomFactor:()=>1},contentView:{addChildView(){},removeChildView(){}}});
  const config={id:require('node:crypto').randomUUID(),personal:true};
  assert.equal(await player.open('https://example.org',parent),false);
  assert.equal(win,undefined);
  assert.ok(await player.open('https://music.yandex.ru/album/7320869',parent,config));
  assert.ok(win.rect.height>=1600);
  const original=win;
  const active=original.webContents;
  active.emit('dom-ready');
  active.isLoadingMainFrame=()=>false;
  const albumSample={changed:true,track:'5',playing:false,position:0,queue:[{id:'5'}]};
  active.executeJavaScriptInIsolatedWorld=async()=>({...albumSample});
  await player.clock(config.id,{action:'pick',track:'5',index:4});
  const loading=(host,id=active.id,requestId=17,method='GET')=>filter({url:'https://'+host+'/stub',id:requestId,method,resourceType:'xhr',webContentsId:id},r=>assert.equal(r.cancel,false));
  loading('strm.yandex.net.example');
  loading('media.strm.yandex.net',active.id+1);
  loading('media.strm.yandex.net',active.id,9,'OPTIONS');
  assert.ok(!(await player.clock(config.id,{})).buffering);
  loading('media.strm.yandex.net');
  assert.equal((await player.clock(config.id,{})).buffering,true);
  const streamClock=Date.now;
  try {
    Date.now=()=>streamClock()+3500;
    response({webContentsId:active.id,id:16});
    assert.ok((await player.clock(config.id,{})).buffering);
    assert.ok((await player.clock(config.id,{})).buffering);
    assert.equal(repairs,0,'a single stalled request must not interrupt other connections');
    for (const id of [19,20]) {
      loading('media.strm.yandex.net',active.id,id);
      headers({id,webContentsId:active.id,requestHeaders:id===19?{Range:'bytes=0-8'}:{}},r=>assert.equal(r.cancel,false));
    }
    Date.now=()=>streamClock()+4800;
    const parallel=await player.clock(config.id,{});
    assert.ok(parallel.receiving && !parallel.streamTimeout,'a newer range is still making a connection');
    Date.now=()=>streamClock()+7100;
    response({webContentsId:active.id,id:17,statusCode:206});
    Date.now=()=>streamClock()+8200;
    const progress=await player.clock(config.id,{});
    assert.ok(progress.receiving && !progress.streamTimeout,'fresh parallel response gives playback time to start');
    Date.now=()=>streamClock()+12000;
    albumSample.position=625;
    assert.ok(!(await player.clock(config.id,{})).streamTimeout,'nonzero position protects a paused track');
    albumSample.position=0;
    albumSample.selecting=true;
    assert.ok(!(await player.clock(config.id,{})).streamTimeout,'selection is still changing');
    albumSample.selecting=false;
    const body=await player.clock(config.id,{});
    assert.ok(body.receiving && !body.streamTimeout,'206 headers do not complete a range');
    Date.now=()=>streamClock()+19000;
    networkError({webContentsId:active.id,id:17,error:'net::ERR_CONNECTION_RESET',resourceType:'xhr'});
    const resetting=await player.clock(config.id,{});
    assert.ok(resetting.receiving && resetting.streamTimeout,'protect a parallel range during reset');
    assert.deepEqual(await player.clock(config.id,{action:'reload',ifIdle:'5'}),{superseded:true,receivingTrack:'5'});
    Date.now=()=>streamClock()+29000;
    const silent=await player.clock(config.id,{});
    assert.equal(silent.streamTimeout,true,'a silent album range must not block recovery for 45 seconds');
    assert.equal(silent.receiving,false);
    assert.ok(connections.includes('https://media.strm.yandex.net/'));
    assert.ok(!connections.includes('https://cdn-hls-slicer.zvuk.com/'));
    assert.equal(repairs,0,'no connections closed by a timeout');
    response({webContentsId:active.id,id:19,statusCode:206});
    assert.ok(!(await player.clock(config.id,{})).streamTimeout,'late successful headers allow playback to continue');
    assert.ok((await player.clock(config.id,{})).receiving);
    completed({webContentsId:active.id,id:19,statusCode:206});
    assert.ok((await player.clock(config.id,{})).receiving,'give the decoder a bounded grace period');
    loading('media.strm.yandex.net',active.id,21);
    networkError({webContentsId:active.id,id:21,error:'net::ERR_CONNECTION_RESET',resourceType:'xhr'});
    loading('media.strm.yandex.net',active.id,22);
    headers({id:22,webContentsId:active.id,requestHeaders:{}},r=>assert.equal(r.cancel,false));
    loading('media.strm.yandex.net',active.id,23);
    assert.ok((await player.clock(config.id,{})).streamTimeout,'a probe or another pending request cannot confirm recovery');
    Date.now=()=>streamClock()+43000;
    const stale=await player.clock(config.id,{});
    assert.equal(stale.streamTimeout,true);
    assert.equal(stale.receiving,false,'a stalled parallel range cannot suppress an existing timeout');
    loading('media.strm.yandex.net',active.id,24);
    networkError({webContentsId:active.id,id:24,error:'net::ERR_ABORTED',resourceType:'xhr'});
    assert.ok((await player.clock(config.id,{})).streamTimeout,'cancellation cannot confirm recovery');
    response({webContentsId:active.id,id:23,statusCode:206});
    assert.ok((await player.clock(config.id,{})).streamTimeout,'late ranges cannot extend the whole selection indefinitely');
    loading('media.strm.yandex.net',active.id,25);
    Date.now=()=>streamClock()+49000;
    albumSample.playing=true;
    albumSample.position=165;
    assert.ok(!(await player.clock(config.id,{})).streamTimeout,'a working player retires stalled ranges');
    albumSample.playing=false;
    albumSample.position=0;
    networkError({webContentsId:active.id,id:25,error:'net::ERR_CONNECTION_RESET',resourceType:'xhr'});
    assert.ok(!(await player.clock(config.id,{})).streamTimeout,'late errors cannot restart a paused track');
    await player.clock(config.id,{action:'pick',track:'5',index:4});
    loading('media.strm.yandex.net',active.id,18);
  } finally { Date.now=streamClock; }
  await player.clock(config.id,{action:'pick',track:'2',index:1});
  networkError({webContentsId:active.id,id:18,error:'net::ERR_CONNECTION_RESET',resourceType:'xhr'});
  assert.ok(!(await player.clock(config.id,{})).streamTimeout);
  assert.ok(!(await player.clock(config.id,{})).buffering);
  const nextURL='https://music.yandex.ru/album/10974683';
  const prepare=url=>player.clock(config.id,{action:'prepare',url});
  assert.equal((await prepare('https://evil.invalid/track/1')).prepared,false);
  assert.equal((await prepare(nextURL)).prepared,true);
  const prepared=win;
  assert.equal((await prepare(nextURL)).prepared,true);
  assert.equal(win,prepared);
  assert.notEqual(win,original);
  assert.ok(!original.gone && prepared.muted && !prepared.visible);
  assert.equal(prepared.popups({url:'https://passport.yandex.ru/'}).action,'deny');
  for(const [resourceType,url,cancel] of [
    ['media','https://music.yandex.ru/a',true],['xhr','https://music.yandex.ru/a.mp3',true],
    ['xhr','https://media.strm.yandex.net/stub',true],
    ['mainFrame','https://passport.yandex.ru/',true],['script','https://music.yandex.ru/a.js',false]
  ]) filter({url,resourceType,webContentsId:prepared.webContents.id},result=>assert.equal(result.cancel,cancel));
  // A standby page whose initialization was interrupted must not be used
  // as the live transport, even when it reports a ready catalogue.
  prepared.webContents.emit('dom-ready');
  player.close(config.id,true);
  assert.ok(original.gone && !prepared.gone);
  assert.ok(await player.open(nextURL,parent,config));
  assert.notEqual(win,prepared);
  assert.ok(prepared.gone);
  filter({url:'https://music.yandex.ru/a',resourceType:'media',webContentsId:win.webContents.id},r=>assert.equal(r.cancel,false));
  assert.ok((await prepare(nextURL)).prepared);
  const clean=win;
  clean.webContents.emit('dom-ready');
  player.close(config.id,true);
  assert.ok(await player.open(nextURL,parent,config));
  assert.equal(win,clean);
  assert.ok((await prepare(nextURL)).prepared);
  const cancelled=win;
  player.close(config.id);
  assert.ok(cancelled.gone && clean.gone);
  assert.ok(await player.open(nextURL,parent,{id:config.id,viewer:false,roomAudio:true,resource:'ya:album/10974683'}));
  win.webContents.emit('dom-ready');
  win.webContents.isLoadingMainFrame=()=>false;
  const image='https://avatars.yandex.net/album.jpg';
  let selected='1',pictures=0,playing=true;
  isolated.fetch=()=>{pictures++;return new Promise(()=>{});};
  win.webContents.executeJavaScriptInIsolatedWorld=async()=>({
    track:selected,playing,position:1250,thumbnail:'/9j/AAAA',
    queue:[{id:'1',cover:image,title:'First',artist:'Artist',album:'Album',current:selected==='1'},{id:'3',cover:image}]
  });
  const firstSample=await player.clock(config.id,{});
  assert.deepEqual(firstSample.queue[0],{id:'1',current:true,title:'First',artist:'Artist',album:'Album'});
  assert.ok(!('thumbnail' in firstSample));
  assert.ok(firstSample.queue.every(row=>!('cover' in row)));
  playing=false;
  const paused=await player.clock(config.id,{});
  assert.equal(paused.track,'1');
  assert.equal(paused.position,1250);
  assert.ok(!('thumbnail' in paused));
  selected='2';
  assert.equal((await player.clock(config.id,{})).track,undefined,'ignore the restored player of another album');
  selected='3';
  const switched=await player.clock(config.id,{});
  assert.equal(switched.track,'3');
  assert.ok(!('thumbnail' in switched));
  assert.equal(pictures,0,'play, pause and switching never fetch album artwork');
  player.close(config.id);
  assert.ok(await player.open('https://music.yandex.ru/album/7320869',parent,config));
  win.webContents.emit('dom-ready');
  win.webContents.executeJavaScriptInIsolatedWorld=async()=>null;
  assert.ok((await player.clock(config.id,{})).loading);
  try {
    Date.now=()=>streamClock()+4500;
    assert.ok((await player.clock(config.id,{})).loading);
    Date.now=()=>streamClock()+8100;
    assert.ok((await player.clock(config.id,{})).failed);
  } finally { Date.now=streamClock; }
  assert.ok(await player.open('https://music.yandex.ru/album/7320869',parent,config));
  const retryUrl=win.url;
  let retries=0;
  win.webContents.loadURL=async url=>{assert.equal(url,retryUrl);retries++;};
  win.webContents.emit('did-fail-load',{},-101,'',retryUrl,true);
  assert.ok((await player.clock(config.id,{})).loading);
  assert.equal(retries,1);
  win.webContents.emit('did-fail-load',{},-101,'',retryUrl,true);
  assert.ok((await player.clock(config.id,{})).failed);
  assert.equal(retries,1);
  for(const [url,cancel] of [
    ['wss://ynison.music.yandex.ru/ws',false],['wss://ws-api.music.yandex.net/ws',false],
    ['wss://music.yandex.ru.invalid/ws',true],['wss://example.org/ws',true],
    ['wss://a@ynison.music.yandex.ru/ws',true],['wss://ynison.music.yandex.ru:444/ws',true],
    ['ws://ynison.music.yandex.ru/ws',true]
  ]) filter({url,resourceType:'webSocket'},result=>assert.equal(result.cancel,cancel,url));
  player.place(config.id,{x:10,y:180,width:830,height:300});
  assert.equal(win.rect.height,300);
  player.place(config.id,null);
  assert.ok(!win.visible && win.rect.height>=1600);
  assert.ok(await player.open('https://zvuk.com/track/12',parent,config));
  // Two missing scripts after the stylesheet timeout leave the list
  // visible but inert. Reload only once, before the initial selection.
  const cold=win.webContents;
  const shell={waiting:true,queue:Array.from({length:50},(_,i)=>({id:String(i+1)}))};
  cold.isLoadingMainFrame=()=>false;
  cold.executeJavaScriptInIsolatedWorld=async()=>shell;
  let loads=0;
  cold.loadURL=async url=>{assert.equal(url,'https://zvuk.com/track/12');loads++;};
  const lost=(id,resourceType='script')=>networkError({id,webContentsId:cold.id,
    url:'https://cdn-new.zvuk.com/'+id+'.js',resourceType,error:'net::ERR_CONNECTION_TIMED_OUT'});
  const readCold=()=>player.clock(config.id,{});
  cold.emit('dom-ready');
  lost(1,'stylesheet');lost(2);
  assert.equal((await readCold()).queue.length,50);
  assert.equal(loads,0);
  lost(3);
  cold.executeJavaScriptInIsolatedWorld=async()=>({...shell,hasPlayer:true});
  assert.equal((await readCold()).queue.length,50);
  assert.equal(loads,0);
  cold.executeJavaScriptInIsolatedWorld=async()=>shell;
  assert.deepEqual(await readCold(),{waiting:true,loading:true});
  assert.equal(loads,1);
  lost(4);lost(5);
  cold.emit('dom-ready');
  assert.deepEqual(await readCold(),{waiting:true,failed:true,cdnError:true});
  assert.equal(loads,1);
  cold.executeJavaScriptInIsolatedWorld=async()=>({...shell,playing:true,position:230,track:'12',waiting:false});
  assert.equal((await readCold()).playing,true);
  assert.equal(loads,1);
  assert.ok(await player.open('https://zvuk.com/track/12',parent,config));
  assert.ok(connections.includes('https://cdn-hls-slicer.zvuk.com/'));
  assert.ok(connections.every(url=>!new URL(url).search && !url.includes('/track/')));
  assert.equal(win.visible,false);
  const now=Date.now;
  try {
    assert.ok((await player.clock(config.id,{})).loading);
    Date.now=()=>now()+19000;
    assert.ok((await player.clock(config.id,{})).loading);
    Date.now=()=>now()+31000;
    assert.ok((await player.clock(config.id,{})).loading);
    Date.now=()=>now()+35000;
    assert.ok((await player.clock(config.id,{})).failed);
    await player.clock(config.id,{action:'reload'});
    assert.ok((await player.clock(config.id,{})).loading);
    assert.equal(win.url,'https://zvuk.com/track/12');
    let recoveries=0;
    win.webContents.loadURL=async()=>{recoveries++;};
    Date.now=()=>now()+53000;
    const timeout=id=>networkError({id,webContentsId:win.webContents.id,url:'https://cdn-new.zvuk.com/'+id+'.js',
      resourceType:'script',error:'net::ERR_CONNECTION_TIMED_OUT'});
    timeout(81);
    assert.ok((await player.clock(config.id,{})).loading);
    assert.equal(recoveries,0);
    timeout(82);
    assert.ok((await player.clock(config.id,{})).loading);
    assert.equal(recoveries,1);
    Date.now=()=>now()+75000;
    timeout(88);timeout(89);
    assert.ok((await player.clock(config.id,{})).failed);
    assert.equal(recoveries,1,'never loop on an unavailable script host');
  } finally {Date.now=now;}
  // The provider may abort its own request at ten seconds, then advance
  // to a different song. Detect an unresponsive selection before that.
  const zv=win.webContents;
  zv.emit('dom-ready');
  zv.isLoadingMainFrame=()=>false;
  zv.executeJavaScriptInIsolatedWorld=async()=>({changed:true,track:'12',playing:false,position:0,queue:[{id:'12'}]});
  const select=()=>player.clock(config.id,{action:'pick',track:'12',index:0});
  const read=()=>player.clock(config.id,{});
  const abort=id=>networkError({id,webContentsId:zv.id,resourceType:'xhr',error:'net::ERR_ABORTED'});
  const normalProbe=zv.executeJavaScriptInIsolatedWorld;
  const stale={track:'99',playing:false,position:17200,duration:91000,buffering:true,queue:[{id:'12'}]};
  zv.executeJavaScriptInIsolatedWorld=async()=>stale;
  const fresh=await read();
  assert.equal(fresh.track,undefined);
  assert.equal(fresh.duration,0);
  assert.equal(fresh.position,0);
  assert.equal(fresh.buffering,undefined);
  assert.equal(fresh.queue[0].id,'12');
  zv.executeJavaScriptInIsolatedWorld=async()=>({...stale,waiting:true});
  assert.equal((await read()).buffering,undefined);
  zv.executeJavaScriptInIsolatedWorld=normalProbe;
  assert.equal((await select()).changed,true);
  zv.executeJavaScriptInIsolatedWorld=async()=>({...stale,track:'12',playing:true,position:730,buffering:false});
  const started=await read();
  assert.equal(started.track,'12');
  assert.equal(started.position,730);
  assert.equal(started.playing,true);
  assert.equal(started.cdnError,false,'working Zvuk playback retires stale script errors');
  // An optional chunk can fail after playback starts. A missed passive read
  // must not make the room stop its working audio track or show a login error.
  networkError({id:90,webContentsId:zv.id,url:'https://cdn-new.zvuk.com/optional.js',
    resourceType:'script',error:'net::ERR_CONNECTION_TIMED_OUT'});
  zv.executeJavaScriptInIsolatedWorld=async()=>null;
  assert.equal((await read()).superseded,true);
  zv.executeJavaScriptInIsolatedWorld=async()=>({...stale,track:'12',playing:true,position:1480,buffering:false});
  const resumed=await read();
  assert.equal(resumed.position,1480);
  assert.equal(resumed.cdnError,false);
  zv.executeJavaScriptInIsolatedWorld=normalProbe;
  try {
    let ms=0;
    Date.now=()=>now()+ms;
    await select();
    loading('cdn-hls-slicer.zvuk.com',zv.id,91);
    ms=3500;
    loading('cdn-hls-slicer.zvuk.com',zv.id,92);
    ms=4200;
    assert.ok((await read()).receiving);
    assert.ok(!(await read()).streamTimeout);
    abort(92);
    assert.ok((await read()).streamTimeout);
    assert.ok(!(await read()).receiving);
    response({webContentsId:zv.id,id:91,statusCode:200});
    assert.ok(!(await read()).streamTimeout);
    loading('cdn-hls-slicer.zvuk.com',zv.id,93);
    ms+=10000;
    abort(93);
    assert.ok((await read()).streamTimeout);
    await select();
    loading('cdn-hls-slicer.zvuk.com',zv.id,94);
    await player.clock(config.id,{action:'transport',track:'12',playing:false});
    ms+=10000;
    abort(94);
    assert.ok(!(await read()).streamTimeout);
  } finally {Date.now=now;}
  player.place(config.id,{x:10,y:15,width:930,height:400});
  assert.equal(win.visible,false);
  player.place(config.id,{x:10,y:190,width:930,height:400});
  win.getVisible=()=>win.visible;
  assert.equal(check(win.webContents,'fullscreen','https://zvuk.com',{isMainFrame:true}),true);
  assert.equal(check(win.webContents,'fullscreen','https://example.org',{isMainFrame:true}),false);
  assert.equal(check(win.webContents,'fullscreen','https://zvuk.com',{isMainFrame:false}),false);
  assert.equal(check(win.webContents,'automatic-fullscreen','https://zvuk.com'),false);
  assert.ok(win.visible && win.prefs.sandbox && win.prefs.contextIsolation && win.prefs.webSecurity);
  assert.equal(win.prefs.session,isolated);
  assert.equal(win.prefs.nodeIntegration,false);
  assert.equal(win.prefs.preload,require('node:path').resolve(__dirname,'../preload-catalogue.js'));
  assert.equal(win.prefs.webviewTag,false);
  assert.equal(win.popups({url:'https://example.org/'}).action,'deny');
  for(const [url,cancel] of [
    ['https://id.zvuk.com/login',false],['https://zvuk.com/',false],
    ['https://id.zvuk.com.evil.example/login',true],['http://id.zvuk.com/',true],
    ['https://id.zvuk.com:8080/',true],['https://guest@id.zvuk.com/',true]
  ]){
    filter({resourceType:'mainFrame',url},r=>assert.equal(r.cancel,cancel,url));
    assert.equal(win.popups({url}).action,url==='https://id.zvuk.com/login'?'allow':'deny',url);
  }
  assert.equal(check(),false);
  request(null,'media',ok=>assert.equal(ok,false));
  filter({resourceType:'mainFrame',url:'https://example.org/'},r=>assert.ok(r.cancel));
  player.close();
  assert.ok(win.gone && !cleared);
  player.reset();
  assert.ok(cleared);
  assert.ok(await player.open('https://vk.ru/music/playlist/-15_4_private',parent,{id:config.id,viewer:false,resource:'vk:music/playlist/-15_4'}));
  assert.equal(win.url,'https://vk.ru/music/playlist/-15_4_private');
  assert.equal(await player.open(win.url,parent,{id:config.id,viewer:true,resource:'vk:music/playlist/-15_4'}),false);
  win.getVisible=()=>win.visible;
  assert.equal(win.popups({url:'https://id.vk.ru/login'}).action,'deny');
  player.place(config.id,{x:10,y:190,width:930,height:400});
  assert.equal(win.popups({url:'https://id.vk.ru/login'}).action,'allow');
  filter({resourceType:'mainFrame',url:'https://id.zvuk.com/'},r=>assert.ok(r.cancel));
  for (const [url,cancel] of [['https://vk.ru/music',false],['https://vk.ru.attacker.example',true],['https://a@vk.ru/',true],['http://vk.com',true]]) {
    filter({resourceType:'mainFrame',url},r=>assert.equal(r.cancel,cancel));
  }
  player.close();
  assert.ok(await player.open('https://mover.uz/watch/Mcjx7eaI',parent,
    {id:config.id,viewer:false,resource:'web:https://mover.uz/watch/Mcjx7eaI'}));
  assert.equal(win.prefs.preload,undefined);
  assert.equal(win.prefs.nodeIntegration,false);
  player.close();
});

test('A completed manual site check is scoped to the origin and current account', async () => {
  let wc;
  const cleared=new Set();
  const session={fromPartition(id){
    if (id.startsWith('persist:')) return {async clearCache(){}};
    assert.match(id,/^music-/);
    return Object.assign(new EventEmitter(),{
      id,webRequest:{onBeforeRequest(){},onBeforeSendHeaders(){},onResponseStarted(){},onErrorOccurred(){}},
      setPermissionCheckHandler(){},setPermissionRequestHandler(){},async clearStorageData(){cleared.add(id);}
    });
  }};
  class View {
    constructor({webPreferences:p}) {
      this.webContents=wc=Object.assign(new EventEmitter(),{
        partition:p.session.id,getURL:()=>this.url,loadURL:async url=>{this.url=url;},
        isDestroyed:()=>false,isLoadingMainFrame:()=>false,setAudioMuted(){},setWindowOpenHandler(){},close(){}
      });
    }
    setVisible(){}
    setBounds(){}
  }
  const api=createMusicPage({session,WebContentsView:View});
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,contentView:{addChildView(){},removeChildView(){}}});
  const id=require('node:crypto').randomUUID();
  const open=async url=>{
    assert.ok(await api.open(url,parent,{id,viewer:false,resource:'web:'+url}));
    return wc.partition;
  };
  const url='https://media.example.org/one';
  api.account('https://example.org',1);
  const first=await open(url);
  wc.executeJavaScriptInIsolatedWorld=async()=>({challenge:true,waiting:true});
  assert.ok((await api.clock(id,{})).challenge);
  assert.notEqual(await open(url),first);
  const verified=wc.partition;
  wc.executeJavaScriptInIsolatedWorld=async()=>({challenge:true,waiting:true});
  await api.clock(id,{});
  wc.executeJavaScriptInIsolatedWorld=async()=>({playing:false,position:0});
  assert.ok((await api.clock(id,{})).returned);
  api.close();
  assert.equal(cleared.has(verified),false);
  assert.notEqual(await open('https://video.example.org/two'),verified);
  assert.equal(await open(url+'-two'),verified);
  api.account('https://example.org',2);
  assert.ok(cleared.has(verified));
  assert.notEqual(await open(url),verified);
  await api.shutdown();
});

test('Public music links round trip without keys or tracking data', () => {
  const links=require('../renderer/music-links');
  for (const [url,resource] of [
    ['vk.ru/audio_playlist-15_4','vk:music/playlist/-15_4'],
    ['vk.com/music?z=audio_playlist-15_4%2Fowner','vk:music/playlist/-15_4'],
    ['vk.com/music?z=audio-15_4','vk:audio-15_4'],
    ['music.yandex.ru/artist/431935','ya:artist/431935'],
    ['music.yandex.ru/album/7320869','ya:album/7320869'],
    ['zvuk.com/artist/1975841/tracks?utm_source=abc','zv:artist/1975841/tracks'],
  ]) {
    const item=links.parse('https://'+url);
    assert.equal(item?.resource,resource,url);
    assert.equal(links.fromResource(resource).url,item.url);
    assert.ok(!item.url.includes('?'));
  }
  const keyed=links.parse('https://vk.ru/music/playlist/-15_4_personal');
  assert.ok(!keyed.resource);
  assert.equal(links.fromResource(keyed.publicCopy).url,'https://vk.ru/music/playlist/-15_4');
  for(const [url,key] of [
    ['vkvideo.ru/live-219125124_456240269','live-219125124_456240269'],
    ['vk.com/video-1_2','video-1_2'],['vk.ru/clip12_5','clip12_5'],
    ['vkvideo.ru/video_ext.php?oid=-2&id=4','video-2_4'],
    ['vk.com/feed?z=video-5_8%2Fabc','video-5_8']
  ]) {
    const item=links.parse('https://'+url);
    assert.ok(item.vkVideo);
    assert.equal(item.resource,'vkv:'+key);
    assert.deepEqual(links.fromResource(item.resource),item);
  }
  for(const ref of ['vkv:video-1_2?hash=key','vkv:video-1_2#bad','vkv:video-1_2/abc','vkv:live-1_2_private']) assert.ok(!links.fromResource(ref));
  for (const url of ['vk.com/music/playlist/-1_2?access_key=x','music.yandex.ru.invalid/artist/1','user@zvuk.com/track/1','zvuk.com/artist/12/../1']) {
    assert.ok(!links.parse('https://'+url));
  }
});
