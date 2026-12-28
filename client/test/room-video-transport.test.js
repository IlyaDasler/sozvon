'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const source = ['call', 'sfu'].map(name =>
  readFileSync(require.resolve('../renderer/' + name), 'utf8')).join('\n');
const track = (kind = 'video') => ({kind, readyState: 'live', stop() { this.readyState = 'ended'; }});

function fixture() {
  class PC {
    slots = [];
    getTransceivers() { return this.slots; }
    addTransceiver(t) {
      const tr = {
        receiver: {track: track(t.kind || t)},
        sender: {
          track: t.kind ? t : null, async replaceTrack(next) { this.track = next; },
          getParameters() { return {encodings: [{}]}; }, async setParameters(params) { this.params = params; },
        },
      };
      this.slots.push(tr);
      return tr;
    }
  }
  return vm.runInNewContext(source + '\n;({ LocalMedia, PeerLink, MediaSession, SfuSession, publicationSlot })', {
    window: {}, navigator: {}, MediaStream: class {}, RTCPeerConnection: PC, RTCRtpReceiver: {getCapabilities:()=>({codecs:[]})},
    LivekitClient: { Track: { sourceToProto: source => ({unknown:0, camera:1, microphone:2, screen_share:3})[source] } },
    setInterval() {}, clearInterval() {}, setTimeout, clearTimeout,
  });
}

test('P2P room video is appended and unaffected by camera, screen consent or an older offer', async () => {
  const { LocalMedia, PeerLink } = fixture();
  const local = new LocalMedia(() => {});
  const camera = track(), screen = track(), shared = track(), audio = track('audio');
  for (const [slot, t] of Object.entries({cam:camera, screen, roomVideo:shared, roomMusic:audio})) local.replace(slot,t);
  const remote = {};
  const link = new PeerLink({local,initiator:true,onTrack:(slot,t) => {remote[slot]=t;}});
  const slots = link.pc.slots;
  assert.deepEqual(slots.map(t => t.sender.track), [null,camera,null,null,audio,shared]);
  link.setScreenWanted(true);
  assert.equal(slots[2].sender.track,screen);
  link.setScreenWanted(false);
  await link.tune('roomVideo');
  assert.equal(slots[5].sender.params.encodings[0].maxFramerate,30);
  for (const t of slots) link.pc.ontrack({transceiver:t,track:t.receiver.track});
  assert.equal(remote.roomVideo,slots[5].receiver.track);
  assert.notEqual(remote.roomVideo,remote.cam);
  assert.notEqual(remote.roomVideo,remote.screen);
  local.replace('roomVideo',null);
  await link.updateTrack('roomVideo');
  assert.deepEqual(slots.map(t => t.sender.track), [null,camera,null,null,audio,null]);
  slots.pop();
  link.bind();
  assert.equal(link.transceiver('roomVideo'),null);
  assert.equal(link.transceiver('roomMusic').sender.track,audio);
  local.close();
});

test('SFU video subscribes only to the selected host, without viewer camera or screen consent', () => {
  const { MediaSession, SfuSession, publicationSlot } = fixture();
  let allowed = true;
  const options = { settings:{}, selfId:2, allowed:id=>({speak:id===1,video:id===1 && allowed}), onChange(){} };
  const s = new SfuSession(options,new MediaSession(options));
  const pub = (source,trackName) => ({source,trackName,isSubscribed:false,setSubscribed(v){this.isSubscribed=v;}});
  const room = pub('unknown','roomVideo'), cam = pub('camera','cam'), screen = pub('screen_share','screen:42');
  const p = {identity:'1',trackPublications:new Map([['a',room],['b',cam],['c',screen]])};
  s.room = {remoteParticipants:new Map([['1',p]]),async disconnect(){}};
  s.addRemote(p);
  assert.deepEqual([room.isSubscribed,cam.isSubscribed,screen.isSubscribed],[false,true,false]);
  s.listenMusic(1,.2);
  assert.deepEqual([room.isSubscribed,cam.isSubscribed,screen.isSubscribed],[true,true,false]);
  assert.equal(publicationSlot(pub('camera','roomVideo')),'camera');
  const a = track(), b = track(), camera = track();
  s.setRemoteTrack(p,publicationSlot(cam),camera,camera);
  s.setRemoteTrack(p,publicationSlot(room),a,a);
  s.setRemoteTrack(p,publicationSlot(room),b,b);
  s.setRemoteTrack(p,publicationSlot(room),null,a);
  assert.equal(s.roomVideoTrack(1),b);
  assert.equal(s.peers.get(1).tracks.cam,camera);
  s.setWatching(1,true);
  s.setWatching(1,false);
  assert.ok(room.isSubscribed && !screen.isSubscribed);
  allowed = false;
  s.applyAllowed();
  assert.equal(s.roomVideoTrack(1),null);
  assert.ok(!room.isSubscribed);
  allowed = true;
  s.applyAllowed();
  assert.ok(room.isSubscribed);
  s.listenMusic(null,0);
  assert.ok(!room.isSubscribed);
  assert.equal(s.roomVideoTrack(1),null);
  assert.equal(s.peers.get(1).tracks.cam,camera);
  s.close();
});

test('SFU publishes shared player with separate audio/video retries while camera stays live',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {MediaSession,SfuSession} = fixture();
  const opts = {settings:{},onChange(){}};
  const session = new SfuSession(opts,new MediaSession(opts));
  const camera=track(), video=track(), audio=track('audio');
  const failed = new Set();
  const lp = {
    permissions:{canPublish:true,canPublishSources:[1,2,3]},
    async publishTrack(mediaStreamTrack,options) {
      if (options.name!=='cam' && !failed.has(options.name)) {
        failed.add(options.name);
        throw Error('temporary synthetic failure');
      }
      return {track:{mediaStreamTrack,options}};
    },
    async unpublishTrack(){},
  };
  session.connected=true;
  session.room={localParticipant:lp,async disconnect(){}};
  assert.equal(session.canPublish('roomVideo'),false);
  lp.permissions.canPublishSources.push(0);
  session.local.replace('roomVideo',video);
  session.local.replace('roomMusic',audio);
  session.local.replace('cam',camera);
  await session.publishing;
  assert.equal(session.retries.size,2);
  t.mock.timers.tick(500);
  await session.publishing;
  assert.equal(session.retries.size,0);
  assert.equal(session.published.roomVideo.options.source,'unknown');
  assert.equal(session.published.roomVideo.options.name,'roomVideo');
  assert.equal(session.published.roomMusic.mediaStreamTrack,audio);
  session.local.replace('roomVideo',null);
  await session.publishing;
  assert.equal(session.published.roomVideo,undefined);
  assert.equal(session.published.cam.mediaStreamTrack,camera);
  assert.equal(camera.readyState,'live');
  session.close();
});
