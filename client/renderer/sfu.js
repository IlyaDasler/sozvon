// Голос большой комнаты через медиасервер LiveKit: каждый отправляет свои дорожки один раз на сервер,
// а не каждому участнику. Снаружи — та же сессия, что и каждый с каждым (MediaSession): свои устройства,
// громкости, права, «не слышу» и плитки работают одинаково; другое только — как дорожки ходят по сети.
// Звук и видео зашифрованы ключом комнаты (тем же, что её переписка) — медиасервер их не слышит и не видит.

const LK_SOURCE = { mic: 'microphone', cam: 'camera', screen: 'screen_share', screenAudio: 'screen_share_audio' };
const LK_SLOT = Object.fromEntries(Object.entries(LK_SOURCE).map(([slot, source]) => [source, slot]));
// LiveKit grants audio publication with the room's speaker permission.
LK_SOURCE.roomMusic = 'microphone';
// Older clients map every camera/screen publication to its device. UNKNOWN
// keeps the shared player separate even on receivers without this feature.
LK_SOURCE.roomVideo = 'unknown';
const publicationSlot = pub => {
  if (pub.source === 'microphone' && pub.trackName === 'roomMusic') return 'roomMusic';
  if (pub.source === 'unknown' && pub.trackName === 'roomVideo') return 'roomVideo';
  return pub.source;
};
const LK_QUALITY = { excellent: 3, good: 2, poor: 1, lost: 1 };

class SfuSession extends MediaSession {
  /** Забирает уже открытые свои устройства у сессии, с которой начинали вход, — микрофон не переоткрывается */
  constructor(options, from) {
    super(options);
    this.local.close();
    this.local = from.local;
    this.watching = new Set(from.watching);
    this.voiceParticipants = new Map();
    this.watchedPresentations = new Map();
    this.local.onChange = (slot) => this.onLocal(slot);
    from.handOver();
    this.room = null;
    this.published = {}; // слот -> опубликованная дорожка
    this.retries = new Map();
    this.publishing = Promise.resolve();
    this.quality = null;
    this.keyRequest = 0;
    this.keyEpoch = 0;
    this.keyUpdates = Promise.resolve();
  }

  async connect(grant, readKey) {
    const LK = LivekitClient;
    // adaptiveStream сам опускает качество до размера маленькой плитки (часто 640p),
    // поэтому 1440p-трансляция у зрителя выглядела размытой. Для экрана держим
    // полное разрешение; камеры по-прежнему экономят через dynacast.
    const options = { adaptiveStream: false, dynacast: true, disconnectOnPageLeave: true, stopLocalTrackOnUnpublish: false };
    this.keyProvider = new LK.ExternalE2EEKeyProvider();
    await this.setKey(await readKey());
    if (this.closed) return;
    options.e2ee = { keyProvider: this.keyProvider, worker: new Worker('vendor/livekit-client.e2ee.worker.js') };
    const room = (this.room = new LK.Room(options));
    room
      .on(LK.RoomEvent.ParticipantConnected, (p) => this.addRemote(p))
      .on(LK.RoomEvent.EncryptionError, () => {
        if (this.connected && !this.closed) this.onKeyMismatch?.();
      })
      .on(LK.RoomEvent.ParticipantDisconnected, (p) => {
        const id = Number(p.identity);
        if (this.peers.get(id)?.participant === p) this.removePeer(id, this.voiceParticipants.get(id)?.screen === true);
      })
      .on(LK.RoomEvent.TrackSubscribed, (track, pub, p) => this.setRemoteTrack(p, publicationSlot(pub), track.mediaStreamTrack, track))
      .on(LK.RoomEvent.TrackUnsubscribed, (track, pub, p) => this.setRemoteTrack(p, publicationSlot(pub), null, track))
      .on(LK.RoomEvent.ParticipantPermissionsChanged, (_, p) => {
        if (p !== room.localParticipant || !this.connected || this.closed) return;
        for (const slot of SLOTS) if (this.outbound(slot) || this.published[slot]) this.publish(slot);
      })
      .on(LK.RoomEvent.ConnectionQualityChanged, (q, p) => {
        if (p === room.localParticipant) this.quality = { sfu: true, level: LK_QUALITY[q] || 0 };
      })
      .on(LK.RoomEvent.Reconnecting, () => {
        if (this.closed) return;
        this.reconnecting = true;
        this.onChange();
      })
      .on(LK.RoomEvent.Reconnected, () => {
        if (this.closed) return;
        this.reconnecting = false;
        for (const p of room.remoteParticipants.values()) this.addRemote(p);
        this.onChange();
      })
      .on(LK.RoomEvent.Disconnected, () => {
        if (!this.closed) this.onDisconnected?.();
      });
    await room.setE2EEEnabled(true);
    if (this.closed) return;
    // Подписываемся сами: голос и камеры — сразу, трансляции — только те, что смотрим
    room.on(LK.RoomEvent.TrackPublished, (pub, p) => this.applySubscription(p, pub));
    await room.connect(grant.url, grant.token, { autoSubscribe: false });
    if (this.closed) return room.disconnect();
    this.connected = true;
    for (const p of room.remoteParticipants.values()) this.addRemote(p);
    for (const slot of SLOTS) if (this.outbound(slot)) this.onLocal(slot);
    await this.updateCode();
    if (!this.closed) this.onChange();
  }

  async refreshKey(readKey) {
    const request = ++this.keyRequest;
    for (let attempt = 0; !this.closed && request === this.keyRequest; attempt++) {
      let next;
      try {
        next = await readKey();
      } catch (error) {
        if (this.closed || request !== this.keyRequest) return;
        if (attempt >= 2 || !(error?.network || error?.status >= 500)) throw error;
        await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
        continue;
      }
      return this.setKey(next);
    }
  }

  // Смена состава и рассылка ключей приходят разными событиями. Сравниваем
  // версии внутри очереди, чтобы поздний ответ не заменил более новый ключ.
  setKey({ epoch, key }) {
    const apply = async () => {
      if (this.closed) return;
      if (!Number.isSafeInteger(epoch) || epoch < 1 || !key) throw new Error('Не получен ключ голосовой комнаты');
      if (epoch <= this.keyEpoch) return;
      const bytes = E2EE.fromB64(key);
      if (bytes.byteLength !== 32) throw new Error('Неверный формат ключа голосовой комнаты');
      await this.keyProvider.setKey(bytes.buffer);
      if (this.closed) return;
      this.keyEpoch = epoch;
      this.keyHash = await crypto.subtle.digest('SHA-256', bytes);
      if (this.connected && !this.closed) await this.updateCode();
    };
    this.keyUpdates = this.keyUpdates.then(apply);
    return this.keyUpdates;
  }

  // ---------- Свои дорожки ----------

  onLocal(slot) {
    if (this.closed) return;
    this.cancelRetry(slot);
    if (slot === 'mic') {
      this.meter?.stop();
      const track = this.local.tracks.mic;
      this.meter = track && new LevelMeter(new MediaStream([track]), (s) => this.onSpeaking('me', s));
    }
    if (this.connected) this.publish(slot);
    this.onChange();
  }

  outbound(slot) {
    return this.local.outbound ? this.local.outbound(slot) : this.local.tracks[slot];
  }

  canPublish(slot) {
    const permissions = this.room?.localParticipant.permissions;
    const sources = permissions?.canPublishSources;
    return permissions?.canPublish &&
      (!sources?.length || sources.includes(LivekitClient.Track.sourceToProto(LK_SOURCE[slot])));
  }

  cancelRetry(slot) {
    const retry = this.retries.get(slot);
    if (!retry) return;
    clearTimeout(retry.timer);
    this.retries.delete(slot);
  }

  // Back off outside the serial publication queue so voice and camera stay responsive.
  retryPublication(slot, track) {
    const previous = this.retries.get(slot);
    const attempt = previous?.track === track ? previous.attempt + 1 : 0;
    this.cancelRetry(slot);
    const delay = [300, 900, 2000][attempt];
    if (!delay || track.readyState !== 'live') return false;
    const retry = { track, attempt };
    this.retries.set(slot, retry);
    retry.timer = setTimeout(() => {
      if (this.retries.get(slot) !== retry || this.closed || !this.connected || this.outbound(slot) !== track ||
          track.readyState !== 'live' || !this.canPublish(slot)) return;
      this.publish(slot);
    }, delay);
    return true;
  }

  /** Дорожку слота заменили или убрали — публикуем новую вместо старой. По одной, чтобы не перепутать порядок */
  publish(slot) {
    this.publishing = this.publishing.then(async () => {
      const lp = this.room?.localParticipant;
      if (!lp || this.closed) return;
      const track = this.canPublish(slot) ? this.outbound(slot) : null;
      const retry = this.retries.get(slot);
      if (retry) {
        if (track !== retry.track) this.cancelRetry(slot);
        else clearTimeout(retry.timer);
      }
      const old = this.published[slot];
      if (old?.mediaStreamTrack === track) return;
      if (old) await lp.unpublishTrack(old, false).catch(() => {});
      delete this.published[slot];
      if (this.closed || !track || this.outbound(slot) !== track || !this.canPublish(slot)) return;
      const storedMode = this.local.screenMode || DEFAULT_SCREEN_MODE;
      const m = SCREEN_MODES[storedMode] || SCREEN_MODES[DEFAULT_SCREEN_MODE];
      const options = {
        source: LK_SOURCE[slot],
        name: slot === 'screen' || slot === 'screenAudio' ? slot + ':' + this.local.presentationId : slot,
        ...(slot === 'mic' && { dtx: true, red: true }),
        ...(slot === 'roomMusic' && { dtx: false, audioPreset: { maxBitrate: 128000 } }),
        ...(slot === 'roomVideo' && {
          simulcast: false, videoCodec: 'vp8', videoEncoding: { ...ROOM_VIDEO_ENCODING },
          degradationPreference: 'maintain-framerate',
        }),
        ...(slot === 'cam' && { simulcast: true }),
        // Для экрана LiveKit берёт screenShareEncoding, а не videoEncoding.
        // VP8 без SVC/SVC-слоёв не даёт серверу незаметно выбрать 640p;
        // целевую скорость и FPS задаём обоими полями на случай версии SDK.
        ...(slot === 'screen' && {
          simulcast: false,
          videoCodec: 'vp8',
          videoEncoding: { maxBitrate: m.bitrate, maxFramerate: m.frameRate, priority: 'high' },
          screenShareEncoding: { maxBitrate: m.bitrate, maxFramerate: m.frameRate, priority: 'high' },
          screenShareSimulcastLayers: [],
          degradationPreference: this.local.screenText ? 'maintain-resolution' : 'maintain-framerate',
        }),
      };
      try {
        const pub = await lp.publishTrack(track, options);
        if (this.closed) return;
        this.cancelRetry(slot);
        this.published[slot] = pub.track;
        this.prevVideo = {};
      } catch (err) {
        // A delayed rejection belongs to the old source, not its replacement.
        if (this.closed || this.outbound(slot) !== track || !this.canPublish(slot)) return;
        console.warn('LiveKit: не удалось отправить', slot, err.message);
        if ((slot === 'roomMusic' || slot === 'roomVideo') && this.retryPublication(slot, track)) return;
        if (slot === 'mic') {
          this.local.loseMic(new Error('Не удалось передать голос в комнату.'));
          return;
        }
        if (slot === 'cam') this.local.replace('cam', null);
        if (slot === 'screen') this.local.releaseScreen();
        if (slot === 'screenAudio') {
          this.local.stopScreenAudio();
          this.local.replace('screenAudio', null);
        }
        this.onPublishError?.(slot);
      }
    });
    return this.publishing;
  }

  // ---------- Собеседники ----------

  listenMusic(host, level) {
    const previous = this.musicHost;
    super.listenMusic(host, level);
    if (previous !== host) {
      this.updateRoomVideo(previous);
      this.updateRoomVideo(host);
    }
  }

  applyAllowed() {
    this.updateRoomVideo(this.musicHost);
    super.applyAllowed();
  }

  updateRoomVideo(id) {
    if (!id) return;
    const p = this.room?.remoteParticipants?.get(String(id));
    if (p) for (const pub of p.trackPublications.values()) {
      if (publicationSlot(pub) === 'roomVideo') this.applySubscription(p, pub);
    }
  }

  /** Экран — по запросу зрителя, видео плеера — только от текущего ведущего. */
  applySubscription(p, pub) {
    if (this.closed || (this.room && this.room.remoteParticipants.get(p.identity) !== p)) return;
    const screen = pub.source === 'screen_share' || pub.source === 'screen_share_audio';
    const id = Number(p.identity);
    if (screen && this.watching.has(id)) {
      // The stop event can be missed while chat is offline. A new broadcast
      // must not inherit consent for the previous one, even if audio arrives first.
      const current = pub.trackName?.split(':')[1];
      const watched = this.watchedPresentations.get(id);
      if (watched && watched !== current) {
        this.setWatching(id, false);
        return;
      }
      if (current) this.watchedPresentations.set(id, current);
    }
    const want = pub.source === 'unknown' ? publicationSlot(pub) === 'roomVideo' && this.canReceiveRoomVideo(id)
      : !screen || this.watching.has(id);
    if (pub.isSubscribed !== want) pub.setSubscribed(want);
  }

  setWatching(id, on) {
    if (on) this.watching.add(id);
    else {
      this.watching.delete(id);
      this.watchedPresentations.delete(id);
    }
    const peer = this.peers.get(id);
    if (peer) this.applyPeerAudio(peer);
    const p = this.room?.remoteParticipants.get(String(id));
    if (p) for (const pub of p.trackPublications.values()) this.applySubscription(p, pub);
    this.onChange();
  }

  addRemote(p) {
    if (this.closed) return;
    const id = Number(p.identity);
    if (!id || (this.room && this.room.remoteParticipants.get(p.identity) !== p)) return;
    for (const pub of p.trackPublications.values()) this.applySubscription(p, pub);
    const peer = this.peers.get(id);
    if (peer?.participant === p) return;
    if (peer) this.removePeer(id, this.voiceParticipants.get(id)?.screen === true);
    this.peers.set(id, {
      id,
      participant: p,
      tracks: {},
      media: this.voiceParticipants.get(id) || { muted: false, deafened: false, video: false, screen: false },
      audio: {},
      meter: null,
      speaking: false,
      state: 'connected',
      quality: null,
    });
    this.onPeerState?.(id, 'connected');
    this.onChange();
  }

  setRemoteTrack(p, source, track, lkTrack = null) {
    const slot = source === 'roomMusic' || source === 'roomVideo' ? source : LK_SLOT[source];
    if (this.closed || !slot) return;
    // Отписка может прийти уже после отключения участника.
    if (track) this.addRemote(p);
    const peer = this.peers.get(Number(p.identity));
    if (peer?.participant !== p) return;
    if (track && slot === 'roomVideo' && (track.kind !== 'video' || !this.canReceiveRoomVideo(peer.id))) return;
    if (track && (slot === 'screen' || slot === 'screenAudio') && !this.watching.has(peer.id)) return;
    peer.lk ??= {};
    // Дорожку заменили (выкл/вкл шумоподавления): новую уже подписали, а отписка от старой пришла позже —
    // убираем только ту, что сейчас играет, иначе человек замолкает
    if (!track && lkTrack && peer.lk[slot] && peer.lk[slot] !== lkTrack) return;
    peer.lk[slot] = track ? lkTrack : null;
    if (track) return this.onRemoteTrack(peer, slot, track);
    delete peer.tracks[slot];
    if (slot === 'screenAudio') {
      peer.screenGain?.disconnect();
      peer.screenGain = null;
    }
    const el = peer.audio[slot];
    if (el) {
      el.pause();
      el.srcObject = null;
      delete peer.audio[slot];
    }
    if (slot === 'mic') {
      peer.meter?.stop();
      peer.meter = null;
      if (peer.speaking) this.onSpeaking(peer.id, (peer.speaking = false));
    }
    this.onChange();
  }

  removePeer(id, keepWatching = false) {
    if (!keepWatching || !this.watchedPresentations.has(id)) {
      this.watching.delete(id);
      this.watchedPresentations.delete(id);
    }
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    peer.screenGain?.disconnect();
    peer.meter?.stop();
    for (const el of Object.values(peer.audio)) {
      el.pause();
      el.srcObject = null;
    }
    if (peer.speaking) this.onSpeaking(id, false);
    this.onChange();
  }

  /** Значки микрофона, камеры и экрана у людей — из того, что знает наш сервер (room:voice) */
  applyVoiceState(participants) {
    if (this.closed) return;
    // LiveKit can replace every participant on reconnect without another room:voice.
    // Keep the viewer's choice only for the same, still active presentation.
    const previous = this.voiceParticipants;
    this.voiceParticipants = new Map(participants.map(p => [p.userId, p]));
    for (const id of this.watching) {
      const current = this.voiceParticipants.get(id);
      const old = previous.get(id);
      if (!current?.screen || (old && old.joinedAt !== current.joinedAt)) this.setWatching(id, false);
    }
    for (const peer of this.peers.values()) {
      const current = this.voiceParticipants.get(peer.id);
      if (current) peer.media = current;
    }
  }

  // Сигналы WebRTC через наш сервер не нужны — всё идёт через LiveKit; своё состояние уходит в room:state
  addPeer() {}
  handleSignal() {}
  broadcastMedia() {}

  /** Код шифрования: одинаковый у всех, у кого тот же ключ комнаты */
  async updateCode() {
    const hash = this.keyHash;
    const code = hash ? await securityCode([E2EE.toB64(hash), 'sozvon-sfu']) : null;
    if (this.closed || hash !== this.keyHash || JSON.stringify(code) === JSON.stringify(this.code)) return;
    this.code = code;
    this.onChange();
  }

  async collectStats() {
    // Качество связи с медиасервером — одно на всех
    this.prevVideo ??= {};
    const stats = async (track, key, dir) => {
      const report = await track?.getRTCStatsReport?.().catch(() => null);
      return report ? readVideoStats(report, dir, (this.prevVideo[key] ??= {})) : null;
    };
    for (const peer of this.peers.values()) {
      peer.quality = this.quality;
      peer.screenStats = this.watching.has(peer.id) ? await stats(peer.lk?.screen, `in${peer.id}`, 'in') : null;
    }
    this.screenStats = this.local.tracks.screen ? await stats(this.published.screen, 'out', 'out') : null;
    if (!this.closed) this.onStats?.();
  }

  close() {
    if (this.closed) return;
    for (const slot of this.retries.keys()) this.cancelRetry(slot);
    this.connected = false;
    super.close();
    this.watching.clear();
    this.voiceParticipants.clear();
    this.watchedPresentations.clear();
    this.published = {};
    this.room?.disconnect().catch(() => {});
  }
}
