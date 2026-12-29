'use strict';

const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const links = require('./renderer/music-links');
const signalling = require('./browser-tab-server');

// Use the original public watch page. Never launch an embed, a redirected
// sign-in URL, or a URL supplied by the local pairing page.
function profileFor({ url, root, engine, owner }) {
  if (!['chrome', 'edge'].includes(engine) || typeof owner !== 'string' || !/^[a-f0-9]{64}$/.test(owner) ||
      typeof root !== 'string' || !path.isAbsolute(root)) throw Error('Недоступен профиль браузера');
  const clip = links.parse(url);
  const vk = clip?.vkVideo && clip.url === url;
  if (!vk && !links.publicPage(url)) throw Error('Требуется открытая ссылка на видео');
  // Only a canonical VK Video link may reuse this user's linked VK profile.
  // Keep the profile base short enough for Chromium's nested Windows paths.
  const site = vk ? 'vk' : 'v-' + createHash('sha256').update(new URL(url).origin).digest('hex').slice(0, 32);
  return path.join(root, 'media-profiles', owner, engine, site);
}

async function start({ offer, stop, url, owner, engine, root }, driver) {
  if (process.platform !== 'win32' && !driver) throw Error('Недоступный браузер');
  const directory = profileFor({ url, root, engine, owner });
  const captureHandle = randomUUID();
  let server, opening, revoked = false, finish, source, picker, sharing, control;
  const closed = new Promise(resolve => { finish = resolve; });

  function close() {
    if (!revoked) {
      revoked = true;
      server?.close();
      // close() may race the browser launch, before a BrowserContext exists.
      // Keep VK reserved until this browser has released the profile.
      Promise.resolve(opening).then(context => context?.close()).catch(() => {}).finally(finish);
    }
    return closed;
  }
  function ended(reason) {
    if (revoked) return;
    close();
    stop?.(reason==='video-timeout'?reason:undefined);
  }

  // Never authorize while the source is on an identity provider, or while
  // there is a second, possibly private, tab beside the original and picker.
  // Authorization is checked after the preview, before any SDP is returned.
  function allowOffer(confirmed) {
    if (!source || revoked || source.isClosed() || picker.isClosed() ||
        source.context().pages().length !== 2) return false;
    try {
      const current = new URL(source.url());
      const path = current.origin + current.pathname;
      if (current.origin !== new URL(url).origin || current.username || current.password ||
          !(links.publicPage(path) || (path === url && links.parse(path)?.vkVideo))) return false;
      sharing = path;
      if (confirmed === true) {
        const valid = () => !revoked && !source.isClosed() && !picker.isClosed() &&
          source.context().pages().length === 2 && source.url() === current.href;
        control = require('./browser-playback').createPlayback(source, valid);
      }
      return true;
    } catch { return false; }
  }

  async function launch(pairingUrl) {
    const chromium = driver || require('playwright-core').chromium;
    opening = chromium.launchPersistentContext(directory, {
      channel: engine === 'edge' ? 'msedge' : 'chrome',
      headless: false, chromiumSandbox: true, viewport: null,
      acceptDownloads: false, timeout: 25000,
      // Retain browser protections and the native password store.
      ignoreDefaultArgs: ['--disable-popup-blocking', '--password-store=basic', '--use-mock-keychain',
        '--unsafely-disable-devtools-self-xss-warnings', '--enable-unsafe-swiftshader']
    });
    const context = await opening;
    if (revoked) return false;
    context.once('close', ended);
    // Keep the pairing page and provider in unrelated top-level tabs. No
    // window.opener, provider access to the bearer, or URL on browser argv.
    const previous = context.pages();
    picker = await context.newPage();
    picker.once('close', ended);
    picker.once('crash', ended);
    await Promise.all(previous.map(tab => tab.close()));
    if (revoked) return false;
    await picker.goto(pairingUrl, { waitUntil: 'domcontentloaded' });
    if (revoked) return false;
    source = await context.newPage();
    // The local picker alone can compare the selected tab with this source.
    // A login, popup or unrelated tab never receives a playback command.
    await source.addInitScript?.(({ origin, handle, pickerOrigin }) => {
      if (window !== top || location.origin !== origin) return;
      try {
        navigator.mediaDevices?.setCaptureHandleConfig?.({ handle, permittedOrigins: [pickerOrigin] });
      } catch { /* Sharing without transport controls is still available. */ }
    }, { origin: new URL(url).origin, handle: captureHandle, pickerOrigin: new URL(pairingUrl).origin });
    source.once('close', ended);
    source.once('crash', ended);
    source.on('framenavigated', frame => {
      if (!sharing || frame !== source.mainFrame()) return;
      try {
        const current = new URL(frame.url());
        if (current.origin + current.pathname === sharing) return;
      } catch { /* Revoke on an unrecognized destination. */ }
      ended();
    });
    if (revoked) return false;
    // A verification document may have a non-2xx response. Leave it visible
    // for the human and do not reload it or attempt to interact with it.
    await source.goto(url, { waitUntil: 'commit' });
    if (revoked) return false;
    await picker.bringToFront();
    return true;
  }

  server = await signalling.start(offer, launch, ended, { managed: true, allowOffer, captureHandle });
  if (revoked) server.close();
  return { answer: server.answer, close, closed, setPlaying: async playing =>
    !revoked && typeof playing === 'boolean' && !!control && await control(playing) };
}

module.exports = { start };
