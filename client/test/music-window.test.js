'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { musicPageUrl, createMusicPage } = require('../music-window');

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
  assert.ok(!links.parse('https://vk.com/music/playlist/-15_4_personal')?.resource);
  for (const url of ['vk.com/music/playlist/-1_2?access_key=x','music.yandex.ru.invalid/artist/1','user@zvuk.com/track/1','zvuk.com/artist/12/../1']) {
    assert.ok(!links.parse('https://'+url));
  }
});
