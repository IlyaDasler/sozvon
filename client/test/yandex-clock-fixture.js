'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {EventEmitter}=require('node:events');
const {createMusicPage}=require('../music-window');
const url='https://music.yandex.ru/album/42';
// Real main-process clock, isolated from the network and provider DOM.
module.exports=async function yandexClock(t,sample){
  let now=10000,wc,before,send,headers,complete,fail;
  t.mock.method(Date,'now',()=>now);
  class View {
    constructor(){
      wc=this.webContents=Object.assign(new EventEmitter(),{id:1,getURL:()=>url,async loadURL(){},
        isDestroyed:()=>false,isLoadingMainFrame:()=>false,setAudioMuted(){},setWindowOpenHandler(){},close(){},
        async executeJavaScriptInIsolatedWorld(_,__,gesture){return gesture?{changed:true}:{...sample};}
      });
    }
    setVisible(){} setBounds(){}
  }
  const storage=Object.assign(new EventEmitter(),{
    setPermissionCheckHandler(){},setPermissionRequestHandler(){},async clearStorageData(){},
    webRequest:{onBeforeRequest(fn){before=fn;},onBeforeSendHeaders(fn){send=fn;},onResponseStarted(fn){headers=fn;},
      onCompleted(fn){complete=fn;},onErrorOccurred(fn){fail=fn;}}
  });
  const api=createMusicPage({session:{fromPartition:()=>storage},WebContentsView:View});
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false,getContentSize:()=>[1200,860],
    webContents:{getZoomFactor:()=>1},contentView:{addChildView(){},removeChildView(){}}});
  const id=randomUUID();
  t.after(()=>api.shutdown());
  assert.ok(await api.open(url,parent,{id,viewer:false,resource:'ya:album/42',roomAudio:true}));
  wc.emit('dom-ready');
  const clock=(cmd={})=>api.clock(id,cmd);
  const tick=(ms,position,playing,duration=181000)=>{now=10000+ms;Object.assign(sample,{position,playing,duration});return clock();};
  const range=id=>before({url:'https://media.strm.yandex.net/example',resourceType:'xhr',method:'GET',id,webContentsId:1},()=>{});
  const begin=(id,path,offset=0)=>{
    const url='https://media.strm.yandex.net/'+path;
    const r={url,resourceType:'xhr',method:'GET',id,webContentsId:1};
    before(r,()=>{});
    return ()=>send({...r,requestHeaders:{Range:'bytes='+offset+'-'}},reply=>assert.equal(reply.cancel,false));
  };
  const sent=(...args)=>begin(...args)();
  return {sample,clock,tick,range,begin,sent,headers,complete,fail,wc};
};
