'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { musicPageUrl, createMusicPage } = require('../music-window');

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

test('MusicPage uses a separate sandbox, denies permissions and cleans up on close', async () => {
  let win, filter, check, request, cleared = false,serial=0;
  const isolated = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler(cb){ check=cb; },
    setPermissionRequestHandler(cb){ request=cb; },
    webRequest:{onBeforeRequest(cb){filter=cb;}},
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
    ['mainFrame','https://passport.yandex.ru/',true],['script','https://music.yandex.ru/a.js',false]
  ]) filter({url,resourceType,webContentsId:prepared.webContents.id},result=>assert.equal(result.cancel,cancel));
  prepared.webContents.emit('dom-ready');
  player.close(config.id,true);
  assert.ok(original.gone && !prepared.gone);
  assert.ok(await player.open(nextURL,parent,config));
  assert.equal(win,prepared);
  filter({url:'https://music.yandex.ru/a',resourceType:'media',webContentsId:prepared.webContents.id},r=>assert.equal(r.cancel,false));
  assert.ok((await prepare(nextURL)).prepared);
  const cancelled=win;
  player.close(config.id);
  assert.ok(cancelled.gone && prepared.gone);
  assert.ok(await player.open('https://music.yandex.ru/album/7320869',parent,config));
  win.webContents.emit('dom-ready');
  win.webContents.executeJavaScriptInIsolatedWorld=async()=>null;
  assert.ok((await player.clock(config.id,{})).loading);
  assert.ok((await player.clock(config.id,{})).failed);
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
  assert.equal(win.visible,false);
  const now=Date.now;
  try {
    assert.ok((await player.clock(config.id,{})).loading);
    Date.now=()=>now()+19000;
    assert.ok((await player.clock(config.id,{})).loading);
    Date.now=()=>now()+31000;
    assert.ok((await player.clock(config.id,{})).failed);
    await player.clock(config.id,{action:'reload'});
    assert.ok((await player.clock(config.id,{})).loading);
    assert.equal(win.url,'https://zvuk.com/track/12');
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
