// Звуки приложения: каждый звучит, не перегружает (без хрипа) и затихает плавно, без щелчка в конце.
// E2E_SOUNDS=папка — ещё и сохранить их в .wav, чтобы послушать.
// Запуск (сервер не нужен): npx electron scripts/e2e-sounds.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const e2eUserData = process.env.SOZVON_E2E_USER_DATA;
if (e2eUserData && path.isAbsolute(e2eUserData)) app.setPath('userData', e2eUserData);

// Сравниваем самые громкие 100 мс, чтобы паузы и длина затухания не влияли на результат.
function measureStereo(samples, rate) {
  const block = Math.round(rate / 10) * 2;
  let stereo = 0, mono = 0, loudest = 0;
  for (let base = 0; base < samples.length; base += block) {
    let energy = 0;
    const end = Math.min(base + block, samples.length);
    for (let i = base; i < end; i += 2) {
      const left = samples[i], right = samples[i + 1];
      energy += (left * left + right * right) / 2;
      mono += ((left + right) / 2) ** 2;
    }
    stereo += energy;
    loudest = Math.max(loudest, energy);
  }
  return { monoLoss: 10 * Math.log10(stereo / mono), level: 10 * Math.log10(loudest / (block / 2)) };
}

function wav(samples, rate, channels) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), i * 2);
  });
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2 * channels, 28);
  head.writeUInt16LE(2 * channels, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: false } });
    await win.loadFile(path.join(__dirname, '../renderer/startup-error.html'));
    await win.webContents.executeJavaScript(
      fs.readFileSync(path.join(__dirname, '../renderer/call.js'), 'utf8') +
        '; window.Tone = Tone; true'
    );
    const events = await win.webContents.executeJavaScript(
      "Object.keys(SOUND_PACKS).flatMap(pack => BUILTIN_EVENTS.map(kind => [pack, kind]))"
    );
    const levels = new Map();
    for (const [pack, kind] of events) {
      const { rate, samples } = await win.webContents.executeJavaScript(`(async () => {
        const input = await builtInSound('${pack}', '${kind}');
        const ctx = new OfflineAudioContext(2, input.length, input.sampleRate);
        const { duration } = await new Tone().play(ctx, '${kind}', soundLevel('${kind}'), '${pack}');
        if (duration !== input.duration) throw Error('Неверная длительность сигнала');
        const buf = await ctx.startRendering();
        const left = buf.getChannelData(0);
        const right = buf.getChannelData(1);
        const samples = [];
        for (let i = 0; i < left.length; i++) samples.push(left[i], right[i]);
        return { rate: buf.sampleRate, samples };
      })()`);
      if (!samples.every(Number.isFinite)) throw new Error(`${kind}: некорректный отсчёт`);
      if (!samples.some((s, i) => i % 2 === 0 && Math.abs(s - samples[i + 1]) > .001))
        throw new Error(`${kind}: нет стереоотражений`);
      const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
      const tail = samples.slice(-4410).reduce((max, sample) => Math.max(max, Math.abs(sample)), 0); // последние 50 мс
      if (peak < 0.02) throw new Error(`${kind}: почти не слышно (${peak.toFixed(3)})`);
      if (peak > 0.6) throw new Error(`${kind}: слишком громко, будет хрипеть (${peak.toFixed(2)})`);
      if (tail > 0.002) throw new Error(`${kind}: обрывается щелчком (${tail.toFixed(4)})`);
      const { monoLoss, level } = measureStereo(samples, rate);
      if (monoLoss > 1) throw new Error(`${pack}/${kind}: потеря в моно ${monoLoss.toFixed(1)} дБ`);
      const delta = Math.abs(level - (levels.get(kind) ?? level));
      if (delta > 3) throw new Error(`${kind}: разница между наборами ${delta.toFixed(1)} дБ`);
      levels.set(kind, level);
      const file = path.join(__dirname, '../renderer/sounds', pack, kind + '.wav');
      const original = fs.readFileSync(file);
      if (original.length !== 44 + samples.length * 2 ||
          samples.some((sample, i) => Math.abs(sample * 32768 - original.readInt16LE(44 + 2 * i)) > 1))
        throw new Error(`${pack}/${kind}: выход не совпадает с исходным WAV`);
      if (process.env.E2E_SOUNDS) {
        const dir = path.join(process.env.E2E_SOUNDS, pack);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${kind}.wav`), wav(samples, rate, 2));
      }
      console.log(`✔ ${pack}/${kind}: пик ${peak.toFixed(2)}, затихает плавно`);
    }
    console.log('\nВсе проверки пройдены');
    app.exit(0);
  } catch (err) {
    console.error('✖', err.message);
    app.exit(1);
  }
});
