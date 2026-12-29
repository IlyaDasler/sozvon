'use strict';

// Runs in a single frame of the tab already approved by the host. A handle
// keeps the element and its source inside that document. Neither URLs, media
// data nor page text are returned to Electron.
function controller(frameElement) {
  function visible(v) {
    if (!v.isConnected || v.closest('[hidden],[aria-hidden="true"],[data-ad],[data-ad-slot],[data-ad-id],.ad,.ads,.advert,.advertisement,.ad-container,.video-ads,.ad-showing,.vjs-ad-playing,.ima-ad-container,[id^="google_ads_"],[id^="ad-"],[class~="video-ad"]')) return false;
    const r = v.getBoundingClientRect();
    return Math.min(innerWidth, r.right) - Math.max(0, r.left) >= 160 &&
      Math.min(innerHeight, r.bottom) - Math.max(0, r.top) >= 90 &&
      v.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true});
  }
  if (frameElement) return visible(frameElement);
  const activeVideos = () => [...document.querySelectorAll('video')].filter(v => !v.paused && visible(v));
  const video = activeVideos()[0];
  const src = video?.currentSrc;
  const usable = () => video instanceof HTMLVideoElement && !video.mediaKeys && !video.srcObject &&
    !video.error && !video.ended && video.readyState >= 2 && video.videoWidth && video.videoHeight &&
    !!src && video.currentSrc === src && visible(video);
  return {
    count() {
      const active = activeVideos();
      if (!active.length) return 0;
      return active.length === 1 && active[0] === video && usable() ? 1 : 2;
    },
    apply({play, deadline}) {
      if (Date.now() >= deadline || !usable() || this.count() > 1) return false;
      if (play && video.paused) return video.play().then(() => true, () => false);
      if (!play && !video.paused) video.pause();
      return true;
    },
    matches(play) {
      return usable() && video.paused !== play && this.count() === (play ? 1 : 0);
    }
  };
}

function createPlayback(page, valid) {
  let pinned, busy = false;
  return async function setPlaying(playing) {
    if (typeof playing !== 'boolean' || busy) return false;
    busy = true;
    const deadline = Date.now() + 1650;
    let timer, cancelled = false;
    const handles = new Set();
    const check = () => {
      if (cancelled || Date.now() >= deadline || !valid() || page.isClosed()) throw Error('Playback expired');
    };
    const call = async (fn, keepHandle = false) => {
      check();
      const result = await fn();
      if (keepHandle) {
        if (cancelled) void result.dispose().catch(() => {});
        else handles.add(result);
      }
      check();
      return result;
    };
    async function inspect(frame) {
      const same = pinned?.frame === frame;
      const handle = same ? pinned.handle : await call(() => frame.evaluateHandle(controller), true);
      const count = await call(() => handle.evaluate(c => c.count()));
      if (!count && !same) return null;
      // The video may be visible inside its document but not in the host tab.
      for (let f = frame; f.parentFrame(); f = f.parentFrame()) {
        const element = await call(() => f.frameElement(), true);
        if (!await call(() => element.evaluate(controller))) return null;
      }
      return { frame, handle, count };
    }
    async function run() {
      check();
      const frames = page.frames();
      if (frames.length > 32) return false;
      const choices = (await call(() => Promise.all(frames.map(inspect)))).filter(Boolean);
      check();
      if (choices.length !== 1 || choices[0].count > 1) return false;
      const candidate = choices[0];
      if (pinned && candidate.handle !== pinned.handle) return false;
      // Only a playing element can become the target. An initial Play
      // must never start an arbitrary paused video on the page.
      if (!pinned && !candidate.count) return false;
      pinned = candidate;
      const handle = candidate.handle;
      if (!await call(() => handle.evaluate((c, input) => c.apply(input), {play: playing, deadline}))) return false;
      // A site's event handler may undo pause or reject play. Let those
      // handlers settle, then confirm the same element without retrying.
      await call(() => new Promise(resolve => setTimeout(resolve, 120)));
      return await call(() => handle.evaluate((c, play) => c.matches(play), playing));
    }
    try {
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(false), 1700); });
      const result = await Promise.race([run(), timeout]);
      return result === true && valid() && !page.isClosed();
    } catch { return false; }
    finally {
      clearTimeout(timer);
      cancelled = true;
      busy = false;
      for (const handle of handles) if (handle !== pinned?.handle) void handle.dispose().catch(() => {});
    }
  };
}

module.exports = { createPlayback };
