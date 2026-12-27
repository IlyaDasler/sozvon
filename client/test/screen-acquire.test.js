const assert = require('node:assert/strict');
const { test } = require('node:test');
const { nativeTracks } = require('../renderer/screen-acquire');

test('native monitor capture stops when the system audio picker is cancelled', async () => {
  const stopped = [];
  const videoTrack = { stop: () => stopped.push('video-track') };
  await assert.rejects(nativeTracks({
    start: async () => ({ id: 14 }),
    stop: async (id) => stopped.push(`native-${id}`),
    createVideoTrack: () => videoTrack,
    audio: true,
    requestAudio: async () => { throw new DOMException('cancelled', 'NotAllowedError'); },
  }), { name: 'NotAllowedError' });
  assert.deepEqual(stopped, ['video-track', 'native-14']);
});

test('native monitor capture stops if the video track cannot be created', async () => {
  const stopped = [];
  await assert.rejects(nativeTracks({
    start: async () => ({ id: 22 }),
    stop: async (id) => stopped.push(id),
    createVideoTrack: () => { throw new Error('generator unavailable'); },
    audio: false,
  }), /generator unavailable/);
  assert.deepEqual(stopped, [22]);
});

test('successful native capture releases the picker video and keeps its audio track', async () => {
  const stopped = [];
  const video = { stop: () => stopped.push('native-video') };
  const pickedVideo = { stop: () => stopped.push('picker-video') };
  const audio = { stop: () => stopped.push('audio') };
  const extraAudio = { stop: () => stopped.push('extra-audio') };
  const result = await nativeTracks({
    start: async () => ({ id: 3 }),
    stop: async (id) => stopped.push(`native-${id}`),
    createVideoTrack: () => video,
    audio: true,
    requestAudio: async () => ({ getVideoTracks: () => [pickedVideo], getAudioTracks: () => [audio, extraAudio] }),
  });
  assert.equal(result.video, video);
  assert.equal(result.audioTrack, audio);
  assert.deepEqual(stopped, ['picker-video', 'extra-audio']);
});
