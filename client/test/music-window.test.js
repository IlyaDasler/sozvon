'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { musicPageUrl, createMusicPage } = require('../music-window');

test('Shared website links require plain public paths and reconstruct without credentials',()=>{
  const links=require('../renderer/music-links');
  const url='https://media.example.org/episodes/1/';
  const page=links.publicPage(url);
  assert.equal(page.resource,'web:'+url);
  assert.deepEqual(links.fromResource(page.resource),page);
  for (const bad of [url+'?token=a',url+'#private','https://server.internal/video','https://127.0.0.1/x',
    'https://vk.com/music/playlist/-15_4_private','https://example.org/login','https://media.example.org/../x',
    'https://user@media.example.org/x','https://yandex.ru/account','file:///c:/']) assert.equal(links.fromResource('web:'+bad),undefined);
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
  let win, filter, check, request, cleared = false;
  const isolated = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler(cb){ check=cb; },
    setPermissionRequestHandler(cb){ request=cb; },
    webRequest:{onBeforeRequest(cb){filter=cb;}},
    async clearStorageData(){cleared=true;}
  });
  const session={fromPartition(id){assert.match(id,/^music-/);return isolated;}};
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      win=this;
      this.prefs=options.webPreferences;
      this.webContents=Object.assign(new EventEmitter(),{
        getURL:()=>this.url,
        setWindowOpenHandler:cb=>{this.popups=cb;}
      });
    }
    setMenu(){}
    show(){ this.visible=true; }
    isDestroyed(){ return !!this.gone; }
    destroy(){ this.gone=true; this.emit('closed'); }
    async loadURL(url){this.url=url;}
  }
  const player=createMusicPage({BrowserWindow,session});
  const parent={isDestroyed:()=>false};
  assert.equal(await player.open('https://example.org',parent),false);
  assert.equal(win,undefined);
  assert.ok(await player.open('https://zvuk.com/track/12',parent));
  assert.ok(win.visible && win.prefs.sandbox && win.prefs.contextIsolation && win.prefs.webSecurity);
  assert.equal(win.prefs.session,isolated);
  assert.ok(!win.prefs.nodeIntegration && !win.prefs.preload);
  assert.equal(win.popups().action,'deny');
  assert.equal(check(),false);
  request(null,'media',ok=>assert.equal(ok,false));
  filter({resourceType:'mainFrame',url:'https://example.org/'},r=>assert.ok(r.cancel));
  player.close();
  assert.ok(win.isDestroyed() && cleared);
  assert.ok(await player.open('https://vk.com/music/playlist/-15_4_private',parent));
  for (const [url,cancel] of [['https://vk.ru/music',false],['https://vk.ru.attacker.example',true],['https://a@vk.ru/',true],['http://vk.com',true]]) {
    filter({resourceType:'mainFrame',url},r=>assert.equal(r.cancel,cancel));
  }
  player.close();
});

test('Public music links round trip without keys or tracking data', () => {
  const links=require('../renderer/music-links');
  for (const [url,resource] of [
    ['vk.ru/audio_playlist-15_4','vk:music/playlist/-15_4'],
    ['vk.com/music?z=audio_playlist-15_4%2Fowner','vk:music/playlist/-15_4'],
    ['vk.com/music?z=audio-15_4','vk:audio-15_4'],
    ['music.yandex.ru/artist/431935','ya:artist/431935'],
    ['zvuk.com/artist/1975841/tracks?utm_source=abc','zv:artist/1975841/tracks'],
  ]) {
    const item=links.parse('https://'+url);
    assert.equal(item?.resource,resource,url);
    assert.equal(links.fromResource(resource).url,item.url);
    assert.ok(!item.url.includes('?'));
  }
  const keyed=links.parse('https://vk.com/music/playlist/-15_4_personal');
  assert.ok(!keyed.resource);
  assert.equal(links.fromResource(keyed.publicCopy).url,'https://vk.com/music/playlist/-15_4');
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
