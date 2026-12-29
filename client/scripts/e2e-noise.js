// Шумоподавление нейросетью: на вход — шум (как вентилятор или улица), на выходе он должен стать намного тише;
// виртуальный микрофон проходит через нейросеть и не ломается. Сервер не нужен: npx electron scripts/e2e-noise.js
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

// Keep standalone runs isolated too; the shared E2E runner supplies its own
// pre-created profile paths, while `npx electron scripts/e2e-noise.js` gets a
// disposable per-process profile beside the test; this workspace is writable
// even on hosts that deny Electron's default AppData or OS-temp cache paths.
const profile = process.env.SOZVON_E2E_USER_DATA || path.join(__dirname, '..', `.e2e-profile-noise-${process.pid}`);
const sessionData = process.env.SOZVON_E2E_SESSION_DATA || path.join(profile, 'session');
fs.mkdirSync(profile, { recursive: true });
fs.mkdirSync(sessionData, { recursive: true });
app.setPath('userData', profile);
app.setPath('sessionData', sessionData);
app.commandLine.appendSwitch('user-data-dir', profile);
app.commandLine.appendSwitch('disk-cache-dir', path.join(profile, 'cache'));

// Avoid renderer startup noise from main-process features unrelated to this
// audio-only test. Values are intentionally inert and never touch a profile.
ipcMain.handle('update:status', () => ({ state: 'idle', current: require('../package.json').version }));
ipcMain.handle('system:theme', () => ({ accent: '', dark: true }));
ipcMain.handle('games:running', () => []);
ipcMain.handle('device:key', () => 'e2e-noise-device-key');

app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.whenReady().then(async () => {
  try {
    const root = process.env.E2E_PACKAGED_ROOT || path.join(__dirname, '..');
    const win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(root, 'preload.js'), additionalArguments: [`--sozvon-app-version=${require('../package.json').version}`], backgroundThrottling: false } });
    await win.loadFile(path.join(root, 'renderer', 'index.html'));
    const js = (code) => win.webContents.executeJavaScript(code, true);
    win.webContents.on('console-message', (e) => e.level !== 'info' && e.level !== 'debug' && console.log('  [страница]', e.message.slice(0, 300)));

    // Сравниваем одинаковые фрагменты с общей шкалой времени. Отдельные потоки
    // микрофона и выхода добавляют переменную задержку при живом захвате.
    // Шум в паузе должен уйти, а голос — остаться (иначе «шумоподавление» просто глушит всё)
    const speech = fs.readFileSync(path.join(__dirname, 'speech-sample.wav')).toString('base64');
    const result = await js(`(async () => {
      const rate = 48000;
      const clean = (await new OfflineAudioContext(1, 1, rate).decodeAudioData(Uint8Array.from(atob('${speech}'), (c) => c.charCodeAt(0)).buffer)).getChannelData(0);
      const lead = rate * 3, quiet = lead + clean.length + rate, total = quiet + clean.length + rate / 4;
      const ctx = new OfflineAudioContext(1, total, rate);
      const buf = ctx.createBuffer(1, total, rate);
      const mix = buf.getChannelData(0);
      let seed = 1207;
      const noise = (i) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return (Math.sin(i * 0.37) * 0.3 + seed / 2147483648 - 1) * 0.06;
      };
      for (let i = 0; i < total; i++) {
        mix[i] = i < quiet - rate / 2 ? noise(i) + (clean[i - lead] || 0) : (clean[i - quiet] || 0) * 0.08;
      }
      const node = await noiseSuppressorNode(ctx);
      node.parameters.get('strength').value = 3;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 75;
      hp.Q.value = 0.7;
      src.connect(hp).connect(node).connect(ctx.destination);
      src.start(0);
      const out = (await ctx.startRendering()).getChannelData(0);
      // 10 ms input frame + 10 ms RNNoise lookahead. Measure equal-length windows.
      const offset = rate / 50;
      const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
      const similarity = (a, b) => {
        let signal = 0, reference = 0, product = 0;
        for (let i = 0; i < a.length; i++) {
          signal += a[i] ** 2;
          reference += b[i] ** 2;
          product += a[i] * b[i];
        }
        return product / Math.sqrt(signal * reference);
      };
      // The reference follows the same high-pass filter as the microphone.
      const reference = new OfflineAudioContext(1, total, rate);
      const ref = reference.createBufferSource();
      ref.buffer = reference.createBuffer(1, total, rate);
      ref.buffer.copyToChannel(clean, 0, lead);
      const high = reference.createBiquadFilter();
      high.type = hp.type;
      high.frequency.value = hp.frequency.value;
      high.Q.value = hp.Q.value;
      ref.connect(high).connect(reference.destination);
      ref.start(0);
      const expected = (await reference.startRendering()).getChannelData(0).subarray(lead, lead + clean.length);
      const within = start => out.subarray(start + offset, start + offset + clean.length);
      return {
        mixed: similarity(expected, mix.subarray(lead, lead + clean.length)),
        filtered: similarity(expected, within(lead)), quietFiltered: similarity(expected, within(quiet)),
        noiseIn: rms(mix.subarray(rate * 2, lead)), noiseOut: rms(out.subarray(rate * 2 + offset, lead + offset)),
        speechClean: rms(clean), speechOut: rms(within(lead)), quietOut: rms(within(quiet)),
      };
    })()`);
    const dB = (a, b) => 20 * Math.log10(a / b);
    const noiseDb = dB(result.noiseOut + 1e-9, result.noiseIn);
    const speechDb = dB(result.speechOut, result.speechClean);
    console.log(`  шум в паузе: ${noiseDb.toFixed(1)} дБ; голос: ${speechDb.toFixed(1)} дБ от чистого`);
    const quietDb = dB(result.quietOut + 1e-9, result.speechClean * 0.08);
    console.log(`  тихая речь: ${quietDb.toFixed(1)} дБ от исходной`);
    console.log(`  сходство с исходной речью: до ${result.mixed.toFixed(3)}, после ${result.filtered.toFixed(3)}, тихая ${result.quietFiltered.toFixed(3)}`);
    if (!(result.filtered > result.mixed && result.quietFiltered > 0.8)) throw Error('Искажение тестовой речи');
    if (!(quietDb > -9)) throw Error('Пропадает тихая речь');
    if (!(noiseDb < -15)) throw new Error(`Нейросеть почти не подавила шум: ${noiseDb.toFixed(1)} дБ`);
    if (!(speechDb > -6)) throw new Error(`Нейросеть глушит и голос: ${speechDb.toFixed(1)} дБ`);
    console.log('✔ нейросеть убирает шум (тише больше чем на 15 дБ), а голос оставляет');

    // Микрофон часто отдаёт два канала: после нейросети голос слышен в обоих ушах, а не только в левом
    const ears = await js(`(async () => {
      const rate = 48000;
      const clean = (await new OfflineAudioContext(1, 1, rate).decodeAudioData(Uint8Array.from(atob('${speech}'), (c) => c.charCodeAt(0)).buffer)).getChannelData(0);
      const ctx = new AudioContext({ sampleRate: rate });
      const buf = ctx.createBuffer(2, rate * 3, rate);
      const speechBuffer = ctx.createBuffer(2, clean.length, rate);
      for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        let seed = 1207;
        for (let i = 0; i < rate * 3; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          data[i] = (seed / 2147483648 - 1) * 0.06;
        }
        speechBuffer.copyToChannel(clean, ch);
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const stereo = ctx.createMediaStreamDestination();
      stereo.channelCount = 2;
      src.connect(stereo);
      const chain = await denoiseTrack(stereo.stream.getAudioTracks()[0], 3);
      // Measure complete PCM frames on the tracks, before another AudioContext
      // resamples them. Polling two AnalyserNodes every 50 ms samples only
      // 42.7 ms at a time and may duplicate or miss blocks on a busy runner.
      async function energy(track) {
        const reader = new MediaStreamTrackProcessor({track, maxBufferSize: 64}).readable.getReader();
        const timeout = setTimeout(() => reader.cancel(), 15000);
        const warmup = rate * 2;
        const end = warmup + rate * 3;
        let frames = 0, sum = 0;
        try {
          while (frames < end) {
            const { value: block } = await reader.read();
            if (!block) throw Error('Нет непрерывной записи тестового шума');
            try {
              if (block.sampleRate !== rate) throw Error('Неверная частота тестового потока: ' + block.sampleRate);
              if (frames + block.numberOfFrames > warmup) {
                const pcm = new Float32Array(block.numberOfFrames);
                block.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' });
                for (let i = Math.max(0, warmup - frames); i < pcm.length && frames + i < end; i++)
                  sum += pcm[i] * pcm[i];
              }
              frames += block.numberOfFrames;
            } finally { block.close(); }
          }
          return sum;
        } finally {
          clearTimeout(timeout);
          await reader.cancel();
        }
      }
      // Как собеседник: дорожку играют в стерео
      const out = new AudioContext({ sampleRate: rate });
      const split = out.createChannelSplitter(2);
      out.createMediaStreamSource(new MediaStream([chain.track])).connect(split);
      const meters = [0, 1].map((ch) => { const a = out.createAnalyser(); split.connect(a, ch); return a; });
      await Promise.all([ctx.resume(), out.resume()]);
      src.start();
      const [unfiltered, noise] = await Promise.all([energy(chain.sourceTrack), energy(chain.track)]);
      const sum = [0, 0];
      const data = new Float32Array(2048);
      src.stop();
      const talk = ctx.createBufferSource();
      talk.buffer = speechBuffer;
      talk.connect(stereo);
      talk.start();
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 50));
        meters.forEach((a, ch) => { a.getFloatTimeDomainData(data); sum[ch] += data.reduce((s, v) => s + v * v, 0); });
      }
      chain.stop();
      out.close();
      ctx.close();
      if (unfiltered < 1) throw Error('Нет контрольного шума');
      return [...sum, Math.sqrt(noise / unfiltered)];
    })()`);
    const reduction = dB(ears[2] + 1e-9, 1);
    console.log(`  потоковая обработка, шум в паузе: ${reduction.toFixed(1)} дБ`);
    if (!(reduction < -15)) throw Error('Фоновый шум в потоке не подавлен');
    console.log(`  громкость: левое ${ears[0].toFixed(2)}, правое ${ears[1].toFixed(2)}`);
    if (!(ears[0] > 0.01) || !(ears[1] > ears[0] * 0.5)) throw new Error(`Голос только в одном ухе: левое ${ears[0].toFixed(3)}, правое ${ears[1].toFixed(3)}`);
    console.log('✔ после нейросети голос слышен в обоих ушах');

    // Виртуальный микрофон: с шумоподавлением дорожка идёт через нейросеть, звук не пропадает
    const live = await js(`(async () => {
      const local = new LocalMedia(() => {});
      await local.openMic({ micId: '', noiseLevel: 2 });
      const track = local.tracks.mic;
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      ctx.createMediaStreamSource(new MediaStream([track])).connect(an);
      const buf = new Float32Array(an.fftSize);
      let peak = 0;
      for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 50)); an.getFloatTimeDomainData(buf); for (const v of buf) peak = Math.max(peak, Math.abs(v)); }
      const viaNet = Boolean(local.micChain);
      const live = track.readyState;
      await ctx.close();
      local.close();
      return { viaNet, live, peak };
    })()`);
    if (!live.viaNet || live.live !== 'live' || !(live.peak > 0.01)) throw new Error('Микрофон идёт мимо нейросети или дорожка не живая');
    console.log(`  микрофон через нейросеть: дорожка ${live.live}, пик ${live.peak.toFixed(3)}`);
    console.log('✔ виртуальный микрофон проходит через нейросеть');

    // Выключили и снова включили шумоподавление в разговоре — собеседник по-прежнему слышит
    const again = await js(`(async () => {
      const local = new LocalMedia(() => {});
      const peakOf = async () => {
        const ctx = new AudioContext();
        const an = ctx.createAnalyser();
        ctx.createMediaStreamSource(new MediaStream([local.tracks.mic])).connect(an);
        const buf = new Float32Array(an.fftSize);
        let peak = 0;
        for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 50)); an.getFloatTimeDomainData(buf); for (const v of buf) peak = Math.max(peak, Math.abs(v)); }
        ctx.close();
        return peak;
      };
      await local.openMic({ micId: '', noiseLevel: 2 });
      const first = await peakOf();
      await local.openMic({ micId: '', noiseLevel: 0 });
      const off = await peakOf();
      await local.openMic({ micId: '', noiseLevel: 2 });
      const second = await peakOf();
      const state = local.tracks.mic.readyState;
      local.close();
      return { first, off, second, state };
    })()`);
    console.log(`  пик: включено ${again.first.toFixed(3)}, выключено ${again.off.toFixed(3)}, снова включено ${again.second.toFixed(3)} (${again.state})`);
    // Fake input amplitude varies between separate getUserMedia tracks, so
    // compare each run to an absolute audible floor instead of the first peak.
    if (!(again.off > 0.01) || again.state !== 'live' || !(again.second > 0.01)) throw new Error('После выключения и включения шумоподавления микрофон молчит');
    console.log('✔ шумоподавление выключили и включили — голос идёт');
    console.log('\nВсе проверки пройдены');
    app.exit(0);
  } catch (err) {
    console.error('✖', err.message);
    app.exit(1);
  }
});
