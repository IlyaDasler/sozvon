'use strict';

// Local, one-shot signalling only. Media travels over the peers' WebRTC
// connection. No account data, provider URL or room socket belongs here.
const http=require('node:http');
const path=require('node:path');
const {readFile}=require('node:fs/promises');
const {randomBytes,timingSafeEqual}=require('node:crypto');
const {once}=require('node:events');

const page=`<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Созвон · Показ вкладки</title>
<link rel="stylesheet" href="/browser-tab.css">
<script defer src="/browser-tab.js"></script>
</head><body><main id="app"></main></body></html>`;
const headers={
  'Cache-Control':'no-store',
  'Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Opener-Policy':'same-origin',
  'Cross-Origin-Resource-Policy':'same-origin',
  'X-Frame-Options':'DENY',
  'X-Content-Type-Options':'nosniff',
  'Permissions-Policy':'microphone=(), camera=(), geolocation=(), display-capture=(self)',
  Connection:'close',
};

function validDescription(sdp,direction) {
  if (typeof sdp!=='string' || Buffer.byteLength(sdp)>65536 || !sdp.startsWith('v=0\r\n')) return false;
  const sections=sdp.split(/^m=/m).slice(1);
  return sections.length===2 && ['audio','video'].every(kind=>sections.some(section=>{
    if (!section.startsWith(kind+' ')) return false;
    const modes=section.match(/^a=(?:recvonly|sendonly|sendrecv|inactive)\r?$/gm);
    return modes?.length===1 && modes[0].trim()==='a='+direction;
  }));
}

async function readObject(req,limit) {
  const chunks=[];
  let total=0;
  for await (const chunk of req) {
    total+=chunk.length;
    if (total>limit) return null;
    chunks.push(chunk);
  }
  const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return data && typeof data==='object' && !Array.isArray(data) ? data : null;
}

async function start(offer,openExternal,onStop,{managed=false,allowOffer,captureHandle}={}) {
  if (!validDescription(offer,'recvonly')) throw new Error('Некорректное предложение показа вкладки');
  const secret=randomBytes(32).toString('base64url');
  const expected=Buffer.from('Bearer '+secret);
  let resolveAnswer;
  const answer=new Promise(resolve=>{resolveAnswer=resolve;});
  let host,origin,timer,lifetime,closed=false,offered=false,answered=false;
  const server=http.createServer({maxHeaderSize:8192,headersTimeout:5000,requestTimeout:10000},(req,res)=>{
    for (const [key,value] of Object.entries(headers)) res.setHeader(key,value);
    handle(req,res).catch(()=>{
      if (!res.headersSent && !res.destroyed) res.writeHead(400).end();
    });
  });
  server.maxConnections=16;
  server.setTimeout(10000);
  function close() {
    if (closed) return;
    closed=true;
    clearTimeout(timer);
    resolveAnswer(null);
    if (server.listening) server.close();
    if (lifetime && !lifetime.destroyed) lifetime.end('{}');
    server.closeAllConnections();
  }
  function stop(reason) {
    if (closed) return;
    close();
    // Socket and launch failures may carry private data. Forward only expiry.
    onStop?.(reason==='video-timeout'?reason:undefined);
  }
  async function handle(req,res) {
    const deny=(status=403)=>res.writeHead(status).end();
    const json=data=>res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
    const h=req.headers;
    if (closed || !host || h.host!==host || req.headersDistinct.host?.length!==1 ||
        req.socket.remoteAddress!=='127.0.0.1' || (h.origin!=null && h.origin!==origin)) return deny();
    if (req.method==='GET') {
      if (req.url==='/') return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
        .end(managed?page.replace('<body>','<body data-managed>'):page);
      if (req.url!=='/browser-tab.js' && req.url!=='/browser-tab.css') return deny(404);
      if (h['sec-fetch-site'] && h['sec-fetch-site']!=='same-origin') return deny();
      const js=req.url==='/browser-tab.js';
      const asset=await readFile(path.join(__dirname,js?'browser-tab.js':'browser-tab.css'));
      return res.writeHead(200,{'Content-Type':js?'text/javascript; charset=utf-8':'text/css; charset=utf-8'}).end(asset);
    }
    if (req.method!=='POST' || !['/offer','/lifetime','/answer','/stop'].includes(req.url)) return deny(404);
    if (h.origin!==origin || (h['sec-fetch-site'] && h['sec-fetch-site']!=='same-origin') ||
        req.headersDistinct.authorization?.length!==1) return deny();
    const auth=Buffer.from(h.authorization);
    if (auth.length!==expected.length || !timingSafeEqual(auth,expected)) return deny();
    if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(h['content-type']) || h['content-encoding']) return deny(415);
    const limit=req.url==='/answer'?98304:128;
    if (!h['content-length'] || Number(h['content-length'])>limit) return deny(413);
    const body=await readObject(req,limit);
    if (closed || !body) return deny(400);
    // Test and consume after the await. Concurrent requests cannot both win.
    if (answered) return deny(409);
    if (req.url==='/answer') {
      if (!offered || !lifetime || lifetime.destroyed) return deny(409);
      if (Object.keys(body).length!==1 || !validDescription(body.sdp,'sendonly')) return deny(400);
      answered=true;
      clearTimeout(timer);
      // Stop accepting requests, but keep the one authenticated response alive.
      server.close();
      json({});
      resolveAnswer(body.sdp);
      return;
    }
    const keys=Object.keys(body);
    if (keys.length && !(managed && req.url==='/offer' && keys.length===1 && keys[0]==='captureHandle' &&
        typeof body.captureHandle==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.captureHandle))) return deny(400);
    if (req.url==='/lifetime') {
      // Arm revocation before the picker opens, while SDP still stays private.
      if (lifetime) return deny(409);
      if (res.destroyed) return stop();
      // The request body is already complete. Watch the response socket, not
      // req.close: cancelling the fetch must revoke the feed immediately.
      lifetime=res;
      res.once('close',stop);
      res.once('error',stop);
      res.setTimeout(0);
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
      res.flushHeaders();
      res.write(' ');
      return;
    }
    if (req.url==='/stop') {
      res.once('finish',stop);
      return json({});
    }
    if (offered) return deny(409);
    const confirmed=keys.length===1 && body.captureHandle===captureHandle;
    if (allowOffer && !allowOffer(confirmed)) {
      res.once('finish',stop);
      return deny();
    }
    offered=true;
    return json(confirmed?{sdp:offer,confirmed:true}:{sdp:offer});
  }
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  server.on('error',stop);
  host='127.0.0.1:'+server.address().port;
  origin='http://'+host;
  timer=setTimeout(()=>stop('video-timeout'),120000);
  try {
    // Return close() as soon as the port is live. The OS may never acknowledge
    // opening the browser. A late failure cannot revoke an accepted answer.
    void Promise.race([openExternal(origin+'/#'+secret),answer]).then(
      opened=>{if (opened===false) stop();},stop
    );
  } catch {stop();}
  return {answer,close};
}

module.exports={start};
