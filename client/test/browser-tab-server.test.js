'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {start}=require('../browser-tab-server');

const offer='v=0\r\nm=video 9 RTP/SAVPF 96\r\na=recvonly\r\nm=audio 9 RTP/SAVPF 111\r\na=recvonly\r\n';
const sdp=offer.replaceAll('recvonly','sendonly');

async function local(t,opener,options) {
  let url,stops=0,notify;
  const stopped=new Promise(resolve=>{notify=resolve;});
  const service=await start(offer,href=>{url=new URL(href);return opener?.();},()=>{stops++;notify();},options);
  t.after(service.close);
  assert.equal(url.hostname,'127.0.0.1');
  assert.ok(url.port && url.pathname==='/' && !url.search && /^#[A-Za-z0-9_-]{43}$/.test(url.hash));
  const request=(path,body,overrides={},method=body===undefined?'GET':'POST')=>new Promise((resolve,reject)=>{
    const raw=typeof body==='string'?body:JSON.stringify(body);
    const headers=raw==null?{}:{Origin:url.origin,Authorization:'Bearer '+url.hash.slice(1),
      'Content-Type':'application/json','Content-Length':Buffer.byteLength(raw),'Sec-Fetch-Site':'same-origin'};
    for (const [k,v] of Object.entries(overrides)) {
      if(v==null)delete headers[k];else headers[k]=v;
    }
    const req=http.request({hostname:'127.0.0.1',port:url.port,method,path,headers,agent:false},res=>{
      let text='';
      res.setEncoding('utf8');
      if (path==='/lifetime' && res.statusCode===200) {
        const ended=new Promise(done=>res.once('close',done));
        res.once('data',data=>{
          assert.equal(data,' ');
          assert.match(res.headers['content-type'],/^application\/json/);
          assert.equal(res.headers['content-length'],undefined);
          resolve({status:200,stream:res,ended});
        });
        return;
      }
      res.on('data',data=>{text+=data;});
      res.on('end',()=>{
        assert.ok(!text.includes(url.hash.slice(1)));
        assert.equal(res.headers['access-control-allow-origin'],undefined);
        assert.equal(res.headers['cache-control'],'no-store');
        resolve({status:res.statusCode,text,headers:res.headers});
      });
    });
    req.on('error',reject);req.end(raw);
  });
  return {...service,request,stopped,stops:()=>stops};
}

test('tab signalling serves only the local document and its two assets',async t=>{
  const {request}=await local(t);
  const {status,text,headers}=await request('/');
  assert.equal(status,200);
  assert.match(text,/<main id="app"><\/main>/);
  assert.match(text,/<script defer src="\/browser-tab.js"><\/script>/);
  assert.ok(!text.includes('recvonly'));
  assert.match(headers['content-security-policy'],/frame-ancestors 'none'/);
  assert.match(headers['content-security-policy'],/connect-src 'self'/);
  assert.match(headers['permissions-policy'],/display-capture=\(self\)/);
  assert.equal(headers['referrer-policy'],'no-referrer');
  for(const name of ['js','css']) {
    const file=await request('/browser-tab.'+name);
    assert.equal(file.status,200);
    assert.match(file.headers['content-type'],/^text\/(?:javascript|css);/);
    assert.ok(file.text.length>0);
  }
  for (const path of ['/browser-tab-server.js','/../main.js','/?a','/offer','/browser-tab.css?x'])
    assert.equal((await request(path)).status,404);
  assert.equal((await request('/',undefined,{Host:'example.org'})).status,403);
});

test('off-origin, unauthenticated, malformed and oversized requests never consume an offer',async t=>{
  const {request}=await local(t);
  for (const overrides of [{Origin:null},{Origin:'null'},{Origin:'https://example.org'},{Host:'localhost'},
    {'Sec-Fetch-Site':'cross-site'},{Authorization:null},{Authorization:'Bearer '+'0'.repeat(43)}])
    assert.equal((await request('/offer',{},overrides)).status,403);
  assert.equal((await request('/offer',{}, {'Content-Type':'text/plain'})).status,415);
  assert.equal((await request('/offer',{}, {},'OPTIONS')).status,404);
  assert.equal((await request('/offer',' '.repeat(129))).status,413);
  for(const data of ['{',[],null,{url:'x'}])assert.equal((await request('/offer',data)).status,400);
  assert.equal((await request('/answer',{sdp})).status,409);
  assert.deepEqual(JSON.parse((await request('/offer',{})).text),{sdp:offer});
  assert.equal((await request('/answer',{sdp})).status,409);
  assert.equal((await request('/lifetime',{}, {Origin:null})).status,403);
  assert.equal((await request('/lifetime',{}, {Authorization:null})).status,403);
  assert.equal((await request('/lifetime',{extra:true})).status,400);
  assert.equal((await request('/lifetime',{})).status,200);
  for(const bad of [{sdp:offer},{sdp:sdp+'m=application 9\r\n'},{sdp,extra:true},{sdp:sdp+'a'.repeat(65536)}])
    assert.equal((await request('/answer',bad)).status,400);
  assert.equal((await request('/answer',{sdp})).status,200);
});

test('managed picker confirms exactly its assigned UUID and keeps other tabs manual',async t=>{
  const captureHandle='574a6387-2132-47a3-b2f4-4afdb5b99976';
  for (const [body,expected] of [
    [{captureHandle},true],
    [{captureHandle:'574a6387-2132-47a3-b2f4-4afdb5b99977'},false],
    [{},false]
  ]) {
    const verdicts=[];
    const s=await local(t,null,{managed:true,captureHandle,allowOffer:v=>verdicts.push(v)});
    const html=(await s.request('/')).text;
    assert.match(html,/data-managed/);
    assert.ok(!html.includes(captureHandle));
    for (const data of [{captureHandle,extra:1},{captureHandle:null},{captureHandle:'https://example.com/'}])
      assert.equal((await s.request('/offer',data)).status,400);
    for (const path of ['/lifetime','/stop','/answer'])
      assert.notEqual((await s.request(path,{captureHandle})).status,200);
    assert.equal((await s.request('/offer',{captureHandle},{Authorization:null})).status,403);
    assert.deepEqual(verdicts,[]);
    const reply=await s.request('/offer',body);
    assert.equal(reply.status,200);
    assert.deepEqual(JSON.parse(reply.text),expected?{sdp:offer,confirmed:true}:{sdp:offer});
    assert.deepEqual(verdicts,[expected]);
    assert.equal((await s.request('/offer',{captureHandle})).status,409);
    assert.deepEqual(verdicts,[expected]);
    s.close();
  }
  const plain=await local(t);
  assert.equal((await plain.request('/offer',{captureHandle})).status,400);
  assert.equal((await plain.request('/offer',{})).status,200);
});
test('one authenticated lifetime can start at preview, before the SDP offer',async t=>{
  const s=await local(t);
  assert.equal((await s.request('/lifetime',{}, {Origin:null})).status,403);
  assert.equal((await s.request('/lifetime',{}, {Authorization:null})).status,403);
  const lease=await s.request('/lifetime',{});
  assert.equal(lease.status,200);
  assert.equal((await s.request('/lifetime',{})).status,409);
  assert.equal((await s.request('/answer',{sdp})).status,409);
  assert.equal((await s.request('/offer',{})).status,200);
  assert.equal((await s.request('/answer',{sdp})).status,200);
  assert.equal(await s.answer,sdp);
  s.close();
  await lease.ended;
});

for (const side of ['host','tab']) test(side+' cancellation during preview releases the lifetime before offer',{timeout:3000},async t=>{
  const s=await local(t);
  const lease=await s.request('/lifetime',{});
  assert.equal(lease.status,200);
  if(side==='host')s.close();
  else lease.stream.destroy();
  await lease.ended;
  assert.equal(await s.answer,null);
  assert.equal(s.stops(),side==='tab'?1:0);
  await assert.rejects(s.request('/offer',{}));
});

test('one offer and one lifetime only, host shutdown closes the tab stream silently',async t=>{
  const s=await local(t);
  for (const [path,body] of [['/offer',{}],['/lifetime',{}]]) {
    const replies=await Promise.all([s.request(path,body),s.request(path,body)]);
    assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  }
  const answers=await Promise.allSettled([s.request('/answer',{sdp}),s.request('/answer',{sdp})]);
  // The competing request may hit a port that is already closed.
  assert.equal(answers.filter(a=>a.value?.status===200).length,1);
  assert.equal(await s.answer,sdp);
  s.close();s.close();
  await assert.rejects(s.request('/'));
  assert.equal(s.stops(),0);
});

test('answer closes the port immediately, host can stop the stream long after setup',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=await local(t);
  await s.request('/offer',{});
  const lease=await s.request('/lifetime',{});
  const result=await s.request('/answer',{sdp});
  assert.equal(result.status,200);
  assert.equal(result.text,'{}');
  await assert.rejects(s.request('/'));
  t.mock.timers.tick(240000);
  assert.ok(!lease.stream.destroyed);
  assert.equal(await s.answer,sdp);
  s.close();
  await lease.ended;
  assert.equal(s.stops(),0);
});

for(const answered of [false,true]) test('aborted tab fetch revokes once '+(answered?'after':'before')+' answer',{timeout:3000},async t=>{
  const s=await local(t);
  await s.request('/offer',{});
  const lease=await s.request('/lifetime',{});
  if(answered) await s.request('/answer',{sdp});
  lease.stream.destroy();
  await s.stopped;
  assert.equal(await s.answer,answered?sdp:null);
  assert.equal(s.stops(),1);
  await assert.rejects(s.request('/'));
});

for (const timing of ['before offer','before answer']) test('explicit tab cancellation '+timing,async t=>{
  const s=await local(t);
  if(timing!=='before offer')await s.request('/offer',{});
  assert.equal((await s.request('/stop',{}, {Origin:null})).status,403);
  const response=await s.request('/stop',{});
  assert.equal(response.status,200);
  assert.equal(response.text,'{}');
  assert.equal(await s.answer,null);
  assert.equal(s.stops(),1);
  s.close();s.close();
  assert.equal(s.stops(),1);
  await assert.rejects(s.request('/'));
});

test('host cancellation, browser refusal and timeout settle without a connection',async t=>{
  for(const open of [()=>false,async()=>{throw Error('declined');}]) {
    let stops=0;
    const s=await start(offer,open,()=>stops++);
    assert.equal(await s.answer,null);
    s.close();
    assert.equal(stops,1);
  }
  const early=await local(t);
  early.close();
  assert.equal(await early.answer,null);
  assert.equal(early.stops(),0);
  t.mock.timers.enable({apis:['setTimeout']});
  const s=await local(t);
  await s.request('/offer',{});
  const lease=await s.request('/lifetime',{});
  t.mock.timers.tick(119999);
  assert.equal(s.stops(),0);
  t.mock.timers.tick(1);
  await lease.ended;
  assert.equal(await s.answer,null);
  assert.equal(s.stops(),1);
});

test('offer refuses active or extra media sections before opening the browser',async()=>{
  for (const value of [sdp,offer+'m=application 9\r\n',offer+'a=sendrecv\r\n',null])
    await assert.rejects(start(value,assert.fail,assert.fail),/Некорректное/);
});

for (const action of ['close','deadline','answer']) test('stuck OS opener does not block '+action,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let release,opened;
  const attempted=new Promise(resolve=>{opened=resolve;});
  const launch=new Promise((_,reject)=>{release=()=>reject(Error('late launcher failure'));});
  const pending=local(t,()=>{opened();return launch;});
  await attempted;
  // Give start() one event loop turn to hand back close(), even if the OS
  // never acknowledges the launch. Clean up the listener on a regression.
  const s=await Promise.race([pending,new Promise(resolve=>setImmediate(resolve))]);
  if (!s) { release(); (await pending).close(); assert.fail('start waited on the OS opener'); }
  assert.equal((await s.request('/')).status,200);
  if (action==='close') s.close();
  if (action==='deadline') {
    t.mock.timers.tick(119999);
    assert.equal((await s.request('/')).status,200);
    t.mock.timers.tick(1);
  }
  if (action==='answer') {
    await s.request('/offer',{});
    await s.request('/lifetime',{});
    assert.equal((await s.request('/answer',{sdp})).status,200);
  }
  assert.equal(await s.answer,action==='answer'?sdp:null);
  await assert.rejects(s.request('/'));
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(s.stops(),action==='deadline'?1:0);
});
