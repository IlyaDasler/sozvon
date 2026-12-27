const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const renderer = path.resolve(__dirname, '../renderer');
const source = fs.readFileSync(path.join(renderer, 'voice-filter.js'), 'utf8');
const speech = fs.readFileSync(path.resolve(__dirname, '../scripts/speech-sample.wav'));
const pcm = speech.subarray(speech.indexOf('data') + 8);

async function createFilter(binary) {
  let Filter, ready;
  const loaded = new Promise(resolve => { ready = resolve; });
  vm.runInNewContext(source, {
    sampleRate: 48000,
    AudioWorkletProcessor: class { port = { postMessage: ready }; },
    registerProcessor(name, Processor) {
      assert.equal(name, 'sozvon-voice-filter');
      Filter = Processor;
    },
  });
  const wasmBinary = fs.readFileSync(path.join(renderer, 'vendor/noise', binary));
  const filter = new Filter({ processorOptions: { wasmBinary } });
  assert.equal(await loaded, 'ready');
  return filter;
}

// Deterministic approximations of a varying fan hum and short key impacts.
function roomSignal(kind) {
  let seed = 115, motor = 0, air = 0;
  return i => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const random = seed / 2147483648 - 1;
    const t = i / 48000;
    if (kind === 'fan') {
      air += 0.21 * (random - air);
      motor += (142 + 4 * Math.sin(2 * t)) * 2 * Math.PI / 48000;
      return air * 0.09 + 0.012 * Math.sin(motor) + 0.009 * Math.sin(2 * motor);
    }
    const age = (i % 8611) / 48000;
    return 0.005 * random + (0.25 * random + 0.08 * Math.cos(7600 * t)) * Math.exp(-age * 155);
  };
}
async function checkRoomNoise(binary, kind) {
  const filter = await createFilter(binary);
  const noise = roomSignal(kind);
  const start = 48000 * 2, end = start + 48000 * 4;
  const delay = 960; // 10 ms input buffer and 10 ms model lookahead.
  const samples = new Float32Array(end + delay);
  const output = new Float32Array(samples.length);
  const speech = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    if (i >= start && i < end) speech[i] = pcm.readInt16LE(2 * Math.floor((i - start) / 3)) / 32768;
    samples[i] = noise(i) + speech[i];
  }
  for (let i = 0; i < samples.length; i += 128) {
    filter.process([[samples.subarray(i, i + 128)]], [[output.subarray(i, i + 128)]], { strength: [3] });
  }
  let before = 0, after = 0;
  let ref = 0, mixed = 0, filtered = 0, inputDot = 0, outputDot = 0;
  for (let i = 48000; i < end; i++) {
    const x = samples[i], y = output[i + delay], s = speech[i];
    if (i < start) {
      before += x * x;
      after += y * y;
    } else {
      ref += s * s;
      mixed += x * x;
      filtered += y * y;
      inputDot += s * x;
      outputDot += s * y;
    }
  }
  return {
    noiseDb: 10 * Math.log10(after / before),
    mixedSimilarity: inputDot / Math.sqrt(ref * mixed),
    filteredSimilarity: outputDot / Math.sqrt(ref * filtered),
    levelDb: 10 * Math.log10(filtered / ref),
  };
}

for (const binary of ['rnnoise.wasm', 'rnnoise_simd.wasm']) {
  for (const [kind, limit] of [['fan', -15], ['typing', -6]]) {
    test(`${binary} reduces ${kind} in pauses while preserving speech`, async () => {
      const result = await checkRoomNoise(binary, kind);
      assert.ok(result.noiseDb < limit, `pause attenuation: ${result.noiseDb}`);
      assert.ok(result.filteredSimilarity > result.mixedSimilarity, `voice similarity: ${result.filteredSimilarity}`);
      assert.ok(Math.abs(result.levelDb) < 3, `filtered level relative to speech: ${result.levelDb}`);
    });
  }

  test(`${binary} attenuates continuous broadband noise independent of frame alignment`, async () => {
    for (const delay of [0, 128, 224, 320, 448]) {
      const filter = await createFilter(binary);
      let seed = 1207, before = 0, after = 0;
      const samples = new Float32Array(128);
      const output = new Float32Array(128);
      for (let start = 0; start < 48000 * 3; start += 128) {
        for (let n = 0; n < samples.length; n++) {
          if (start + n < delay) continue;
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          samples[n] = (seed / 2147483648 - 1) * 0.06;
        }
        filter.process([[samples]], [[output]], { strength: [3] });
        if (start < 72000) continue;
        for (let n = 0; n < samples.length; n++) {
          before += samples[n] ** 2;
          after += output[n] ** 2;
        }
      }
      const reduction = 10 * Math.log10(after / before);
      assert.ok(reduction < -15, `delay ${delay}, dB ${reduction}`);
      // Start at the first syllable, without leading silence. Compare 200 ms
      // of soft speech, allowing for the worklet and model's two 10 ms frames.
      let inputEnergy = 0, outputEnergy = 0;
      for (let frame = 0; frame < 22; frame++) {
        const input = Float32Array.from({ length: 480 }, (_, i) =>
          pcm.readInt16LE(2 * (4160 + frame * 160 + Math.floor(i / 3))) / 32768 * 0.06);
        const block = new Float32Array(480);
        filter.process([[input]], [[block]], { strength: [3] });
        if (frame < 20) for (const v of input) inputEnergy += v * v;
        if (frame >= 2) for (const v of block) outputEnergy += v * v;
      }
      const ratio = outputEnergy / inputEnergy;
      assert.ok(ratio > 0.4 && ratio < 1.5, `first syllable after noise: ${ratio}`);
    }
  });

  test(`${binary} keeps soft speech, attenuates pauses in order and handles non-128 blocks`, async () => {
    const filter = await createFilter(binary);
    const gains = [];
    let seed = 41;
    for (const level of [1, 2, 3]) {
      const samples = new Float32Array(96);
      const output = new Float32Array(samples.length);
      const parameters = { strength: [level] };
      for (let frame = 0; frame < 1100; frame++) {
        for (let n = 0; n < samples.length; n++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          samples[n] = (seed / 2147483648 - 1) * 0.045;
        }
        assert.equal(filter.process([[samples]], [[output]], parameters), true);
      }
      gains.push(filter.gain);
    }
    assert.ok(gains[0] > 0.99 && gains[1] < 0.6 && gains[1] > 0.3 && gains[2] < 0.15, gains);
    // Resample the 16 kHz fixture to 48 kHz at low volume. Compare energy after the model settles.
    let before = 0, after = 0;
    for (let i = 0; i < 48000 * 4; i += 128) {
      const samples = Float32Array.from({ length: 128 }, (_, n) =>
        pcm.readInt16LE(2 * Math.floor((i + n) / 3)) / 32768 * 0.06);
      const output = new Float32Array(samples.length);
      filter.process([[samples]], [[output]], { strength: [3] });
      for (let n = 0; n < output.length; n++) {
        before += samples[n] ** 2;
        after += output[n] ** 2;
      }
    }
    assert.ok(after > before * 0.4 && after < before * 1.5, `quiet speech energy ${after / before}`);
    filter.port.onmessage({ data: 'stop' });
    assert.equal(filter.process([], [], {}), false);
  });
}
