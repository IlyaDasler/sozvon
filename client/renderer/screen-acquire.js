// Keep native monitor capture alive only after the complete video/audio setup succeeds.
(function exposeScreenAcquire(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ScreenAcquire = api;
})(globalThis, () => ({
  async nativeTracks({ start, stop, createVideoTrack, audio, requestAudio, signal }) {
    const native = await Promise.resolve().then(() => !signal?.aborted && start()).catch(() => null);
    if (!native) return null;
    if (signal?.aborted) {
      await stop(native.id);
      return null;
    }

    let video = null;
    let stream = null;
    // The OS audio picker can outlive the room. Stop the monitor immediately.
    const cancel = () => video.stop();
    try {
      video = createVideoTrack(native.id);
      signal?.addEventListener('abort', cancel, { once: true });
      stream = audio ? await requestAudio() : null;
      stream?.getVideoTracks().forEach((track) => track.stop());
      const audioTracks = stream?.getAudioTracks() || [];
      const audioTrack = audioTracks[0] || null;
      audioTracks.slice(1).forEach((track) => track.stop());
      return { video, audioTrack };
    } catch (error) {
      try { video?.stop?.(); } catch {}
      try { stream?.getTracks().forEach((track) => track.stop()); } catch {}
      try { await stop(native.id); } catch {}
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  },
}));
