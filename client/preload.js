const { contextBridge, ipcRenderer, sharedTexture } = require('electron');

// Sandboxed preloads can only require Electron modules. The main process passes
// the version as an additional argument instead of blocking on synchronous IPC.
const appVersion = process.argv.find((arg) => arg.startsWith('--sozvon-app-version='))?.slice('--sozvon-app-version='.length) || '';
const macClose = process.argv.find(arg => /^--sozvon-close-center=\d+,\d+$/.test(arg))?.split('=')[1].split(',').map(Number);

// Свой захват монитора (screen-native.js): кадр приходит общей текстурой видеокарты, отдаём его странице
// как VideoFrame — там из кадров собирается дорожка трансляции
// The first texture arrives before nativeStart resolves. Hold only the most
// recent frame until the renderer has installed that session's listener.
let readyCapture = 0;
let endedCapture = 0;
let pendingFrame = null;

function postFrame(id, frame) {
  try {
    window.postMessage({ sozvonScreenFrame: frame, captureId: id }, '*', [frame]);
  } catch (error) {
    frame.close();
    throw error;
  }
}

if (sharedTexture) {
  ipcRenderer.on('screen:native-ended', (_, id) => {
    endedCapture = Math.max(endedCapture, id);
    if (pendingFrame?.id === id) {
      pendingFrame.frame.close();
      pendingFrame = null;
    }
    if (readyCapture === id) {
      readyCapture = 0;
      window.postMessage({ sozvonScreenEnded: id }, '*');
    }
  });
  sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }, id) => {
    try {
      if (!Number.isSafeInteger(id) || id <= endedCapture || id < readyCapture || (pendingFrame && id < pendingFrame.id)) return;
      const frame = importedSharedTexture.getVideoFrame();
      if (readyCapture === id) return postFrame(id, frame);
      pendingFrame?.frame.close();
      pendingFrame = { id, frame };
    } finally {
      importedSharedTexture.release();
    }
  });
}

// Небольшой мост между страницей и Windows: горячие клавиши и привлечение внимания к окну
contextBridge.exposeInMainWorld('desktop', {
  // Версия приложения: сервер по ней решает, поддерживается ли клиент
  version: appVersion,
  sovonTap: () => ipcRenderer.invoke('sovon:tap'),
  sovonPunch: () => ipcRenderer.invoke('sovon:punch'),
  importStickers: slug => ipcRenderer.invoke('stickers:import', slug),
  onStickerLink: callback => { ipcRenderer.on('stickers:link', (_, slug) => callback(slug)); },
  requestStickerLink: () => ipcRenderer.send('stickers:ready'),
  onHotkey: (callback) => ipcRenderer.on('hotkey', (_event, name) => callback(name)),
  attention: () => ipcRenderer.send('attention'),
  focus: () => ipcRenderer.send('focus'),
  // Платформа нужна странице: на macOS у окна свои кнопки, и полоса заголовка сдвигается
  platform: process.platform,
  ...(process.platform === 'darwin' && macClose ? {
    closeButtonCenter: () => {
      const zoom = require('electron').webFrame.getZoomFactor();
      return { x: macClose[0] / zoom, y: macClose[1] / zoom };
    },
  } : {}),
  // Давно не трогали мышь и клавиатуру (true) или вернулись (false) — для статуса «Неактивен»
  onIdle: (callback) => ipcRenderer.on('idle', (_event, idle) => callback(idle)),
  oauth: (authUrl) => ipcRenderer.invoke('oauth', authUrl),
  // Открыть ссылку Telegram во внешнем приложении (https://t.me/ или tg://)
  lastMusicPlaylist: () => ipcRenderer.invoke('music-page:last'),
  musicLibrary: change => ipcRenderer.invoke('music-page:library', change),
  musicServiceStatus: () => ipcRenderer.invoke('music-page:status'),
  mediaBrowsers: () => ipcRenderer.invoke('music-page:browsers'),
  selectMediaBrowser: key => ipcRenderer.invoke('music-page:select-browser',key),
  browserMusicSource: (id,offer) => ipcRenderer.invoke('music-page:browser-audio',id,offer),
  clearMusicCache: () => ipcRenderer.invoke('music-page:clear-cache'),
  connectMusicService: code => ipcRenderer.invoke('music-page:connect', code),
  onMusicConnected: callback => {
    const changed=()=>callback();
    ipcRenderer.on('music-page:connected',changed);
    return ()=>ipcRenderer.removeListener('music-page:connected',changed);
  },
  forgetMusicService: code => ipcRenderer.invoke('music-page:forget', code),
  openMusicPage: (url,sync) => ipcRenderer.invoke('music-page:open', url,sync),
  positionMusicPage: (id,rect) => ipcRenderer.send('music-page:bounds',id,rect),
  closeMusicPage: (id,handoff) => ipcRenderer.send('music-page:close',id,handoff),
  musicPageClock: (id,state) => ipcRenderer.invoke('music-page:clock',id,state),
  onMusicClockWake: (id,callback) => {
    const wake=(_event,active)=>{if (active===id) callback();};
    ipcRenderer.on('music-page:wake',wake);
    return ()=>ipcRenderer.removeListener('music-page:wake',wake);
  },
  roomMusicSource: id => ipcRenderer.invoke('music-page:audio',id),
  roomVideoSource: (id,session,offer) => ipcRenderer.invoke('music-page:video',id,session,offer),
  presentRoomVideo: (id,key) => ipcRenderer.invoke('music-page:present',id,key),
  browserTabSource: (id,key,offer) => ipcRenderer.invoke('music-page:browser',id,key,offer),
  browserTabPlaying: (id,key,playing) => ipcRenderer.invoke('music-page:browser-playing',id,key,playing),
  stopBrowserTab: (id,key) => ipcRenderer.send('music-page:stop-browser',id,key),
  onBrowserTabEnded: (id,key,callback) => {
    const ended=(_event,source,session,reason)=>{if (source===id && key===session) callback(reason);};
    ipcRenderer.on('music-page:browser-ended',ended);
    return ()=>ipcRenderer.removeListener('music-page:browser-ended',ended);
  },
  stopRoomVideo: (id,session) => ipcRenderer.send('music-page:stop-video',id,session),
  onRoomVideoEnded: (id,session,callback) => {
    const ended=(_event,source,key)=>{if (source===id && key===session) callback();};
    ipcRenderer.on('music-page:video-ended',ended);
    return ()=>ipcRenderer.removeListener('music-page:video-ended',ended);
  },
  linkedMusicService: code => ipcRenderer.invoke('music-page:linked',code),
  openExternal: (url) => ipcRenderer.invoke('open-external', String(url)),
  // Открыть Telegram: установленное приложение, иначе веб-версия
  openTelegram: (url) => ipcRenderer.invoke('open-telegram', String(url)),
  // Буфер обмена и правка текста (вырезать, вставить…) — средствами Electron, они надёжнее браузерных
  copy: (text) => ipcRenderer.invoke('clipboard:write', String(text)),
  copyImage: (dataUrl) => ipcRenderer.invoke('clipboard:image', String(dataUrl)),
  // Цвета из системы: акцент и тёмная/светлая тема (приложение подстраивается под ОС)
  system: {
    theme: () => ipcRenderer.invoke('system:theme'),
    onTheme: (callback) => ipcRenderer.on('system:theme', (_event, info) => callback(info)),
  },  vault: {
    seal: (text) => ipcRenderer.invoke('vault:seal', String(text)),
    open: (sealed) => ipcRenderer.invoke('vault:open', String(sealed)),
    loadIdentity: () => ipcRenderer.invoke('identity:load'),

  },
  device: {
    key: () => ipcRenderer.invoke('device:key'),
  },
  identity: {
    load: (context) => ipcRenderer.invoke('identity-vault:load', context),
    import: (context, identity) => ipcRenderer.invoke('identity-vault:import', context, identity),
    generate: (context) => ipcRenderer.invoke('identity-vault:generate', context),
    ensurePrekey: (context) => ipcRenderer.invoke('identity-vault:prekey', context),
    x3dhInitiator: (context, bundle) => ipcRenderer.invoke('identity-vault:x3dh-init', context, bundle),
    x3dhResponder: (context, identity, ephemeral) => ipcRenderer.invoke('identity-vault:x3dh-respond', context, String(identity), String(ephemeral)),
    x3dhVerify: (bundle, serverPublicKey) => ipcRenderer.invoke('identity-vault:x3dh-verify', bundle, String(serverPublicKey)),
    ratchetInit: (context, conv, root, role) => ipcRenderer.invoke('identity-vault:ratchet-init', context, String(conv), String(root), String(role)),
    ratchetHandshake: (context, conv, remotePublic) => ipcRenderer.invoke('identity-vault:ratchet-handshake', context, String(conv), String(remotePublic)),
    ratchetRotate: (context, conv) => ipcRenderer.invoke('identity-vault:ratchet-rotate', context, String(conv)),
    ratchetEnsureStatic: (context, conv, root, role, remotePublic) => ipcRenderer.invoke('identity-vault:ratchet-ensure-static', context, String(conv), String(root), String(role), String(remotePublic)),
    ratchetEncrypt: (context, conv, payload, aad) => ipcRenderer.invoke('identity-vault:ratchet-encrypt', context, String(conv), payload, String(aad)),
    ratchetDecrypt: (context, conv, envelope, aad) => ipcRenderer.invoke('identity-vault:ratchet-decrypt', context, String(conv), envelope, String(aad)),
    ratchetEncryptWithKey: (context, conv, payload, aad) => ipcRenderer.invoke('identity-vault:ratchet-encrypt-with-key', context, String(conv), payload, String(aad)),
    ratchetDecryptWithKey: (context, conv, envelope, aad) => ipcRenderer.invoke('identity-vault:ratchet-decrypt-with-key', context, String(conv), envelope, String(aad)),
    ratchetDecryptWithMessageKey: (envelope, aad, messageKey) => ipcRenderer.invoke('identity-vault:ratchet-decrypt-with-message-key', envelope, String(aad), String(messageKey)),
    open: (context, sealed) => ipcRenderer.invoke('identity-vault:open', context, String(sealed)),
    wrapBackup: (context, password, userId) => ipcRenderer.invoke('identity-vault:wrap-backup', context, String(password), Number(userId)),
    unwrapBackup: (context, backup, password, userId) => ipcRenderer.invoke('identity-vault:unwrap-backup', context, backup, String(password), Number(userId)),
    acceptBackup: (context, candidateToken) => ipcRenderer.invoke('identity-vault:accept-backup', context, String(candidateToken)),
    discardBackup: (candidateToken) => ipcRenderer.invoke('identity-vault:discard-backup', String(candidateToken)),
    cacheSeal: (context, text) => ipcRenderer.invoke('identity-vault:cache-seal', context, String(text)),
    cacheOpen: (context, blob) => ipcRenderer.invoke('identity-vault:cache-open', context, String(blob)),
    clear: () => ipcRenderer.invoke('identity-vault:clear'),
  },  // Превью ссылки: { url, title, description, image, siteName } или null
  preview: (url) => ipcRenderer.invoke('preview:fetch', String(url)),
  // Запущенные игры: список названий, определённых по процессам Windows
  games: { running: () => ipcRenderer.invoke('games:running') },
  // Кнопки окна: свои, в стиле приложения
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
    close: () => ipcRenderer.send('window:close'),
    started: () => ipcRenderer.send('window:started'),
    authMode: (on,server,uid) => ipcRenderer.send('window:auth-mode', Boolean(on),server,uid),
    onState: (callback) => ipcRenderer.on('window:state', (_event, state) => callback(state)),
  },
  edit: (command) => ipcRenderer.send('edit', command),
  screen: {
    sources: () => ipcRenderer.invoke('screen:sources'),
    choose: (id, audio) => ipcRenderer.invoke('screen:choose', id, audio),
    // Свой захват выбранного монитора: { width, height } или null — тогда снимаем через Chromium
    nativeStart: (mode) => ipcRenderer.invoke('screen:native-start', mode),
    nativeReady: (id) => {
      if (pendingFrame?.id !== id) return false;
      const { frame } = pendingFrame;
      pendingFrame = null;
      readyCapture = id;
      postFrame(id, frame);
      return true;
    },
    nativeStop: (id) => ipcRenderer.invoke('screen:native-stop', id),
  },
  // Рация: включить на клавише (или выключить — null), назначить клавишу, имена клавиш, нажата/отпущена
  ptt: {
    set: (binding) => ipcRenderer.invoke('ptt:set', binding),
    capture: () => ipcRenderer.invoke('ptt:capture'),
    names: () => ipcRenderer.invoke('ptt:names'),
    onChange: (callback) => ipcRenderer.on('ptt', (_event, down) => callback(down)),
  },
  update: {
    status: () => ipcRenderer.invoke('update:status'),
    onStatus: (callback) => ipcRenderer.on('update', (_event, status) => callback(status)),
    check: () => ipcRenderer.send('update:check'),
    download: (base) => ipcRenderer.send('update:download', base),
    install: () => ipcRenderer.send('update:install'),
    verifyKeyHistory: (entryHash, signature) => ipcRenderer.invoke('update:verify-key-history', String(entryHash), String(signature)),
    publicKey: () => ipcRenderer.invoke('update:public-key'),
  },
  // Плавающее окно трансляции: отдельное окно Windows, его можно унести на другой монитор
  pip: {
    open: (opts) => ipcRenderer.invoke('pip:open', opts || {}),
    frame: (dataUrl) => ipcRenderer.send('pip:frame', String(dataUrl)),
    close: () => ipcRenderer.send('pip:close'),
    onClosed: (callback) => ipcRenderer.on('pip:closed', (_event, bounds) => callback(bounds)),
    onFrame: (callback) => ipcRenderer.on('pip:frame', (_event, data) => callback(data)),
    onTitle: (callback) => ipcRenderer.on('pip:title', (_event, title) => callback(title)),
  },
});
