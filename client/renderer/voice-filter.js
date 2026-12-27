// RNNoise processes 10 ms of mono PCM per frame. Keep the speech probability
// returned by the bundled model so quiet words don't need a fixed volume threshold.
class VoiceFilter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'strength', defaultValue: 3, minValue: 1, maxValue: 3, automationRate: 'k-rate' }];
  }

  constructor({ processorOptions: { wasmBinary } }) {
    super();
    this.gain = 1;
    this.hold = 0;
    this.cursor = 0;
    this.hissFrames = 0;
    this.hissEnergy = 0;
    this.disposed = false;
    this.port.onmessage = () => { this.disposed = true; };
    this.load(wasmBinary).catch(() => this.port.postMessage('failed'));
  }

  async load(wasmBinary) {
    // Both bundled Emscripten builds expose the same fixed-memory C API.
    const { instance } = await WebAssembly.instantiate(wasmBinary, {
      env: {
        emscripten_memcpy_big: (dest, src, count) => {
          new Uint8Array(this.wasm.memory.buffer).copyWithin(dest, src, src + count);
          return dest;
        },
        emscripten_resize_heap: () => 0,
        __assert_fail: () => { throw Error('RNNoise assertion'); },
      },
    });
    const wasm = this.wasm = instance.exports;
    wasm.__wasm_call_ctors();
    const length = wasm.rnnoise_get_frame_size();
    if (sampleRate !== 48000 || length !== 480) throw Error('Unsupported RNNoise frame');
    this.state = wasm.rnnoise_create(0);
    this.src = wasm.malloc(length * 4);
    this.dst = wasm.malloc(length * 4);
    if (!this.state || !this.src || !this.dst) throw Error('RNNoise allocation failed');
    this.input = new Float32Array(wasm.memory.buffer, this.src, length);
    this.output = new Float32Array(wasm.memory.buffer, this.dst, length);
    this.output.fill(0);
    this.port.postMessage('ready');
  }

  // RNNoise can classify steady broadband hiss as speech. Require 300 ms of
  // stable energy and weak correlation between adjacent samples. Any change
  // opens the gate immediately, regardless of how quietly the speaker talks.
  steadyHiss() {
    let energy = 0, correlation = 0, previous = 0;
    for (let i = 0; i < this.input.length; i++) {
      const sample = this.input[i];
      energy += sample * sample;
      correlation += sample * previous;
      previous = sample;
    }
    if (energy === 0 || Math.abs(correlation) > energy * 0.21) {
      this.hissFrames = 0;
      return false;
    }
    if (!this.hissFrames || Math.abs(energy - this.hissEnergy) > this.hissEnergy * 0.30) {
      this.hissEnergy = energy;
      this.hissFrames = 1;
      return false;
    }
    this.hissEnergy += (energy - this.hissEnergy) * 0.1;
    this.hissFrames = Math.min(30, this.hissFrames + 1);
    return this.hissFrames === 30;
  }

  process(inputs, outputs, parameters) {
    if (this.disposed) return false;
    const input = inputs[0][0];
    const output = outputs[0][0];
    if (!this.input || !input) return true;
    const level = parameters.strength[0];
    for (let i = 0; i < input.length; i++) {
      const cursor = this.cursor;
      this.input[cursor] = Math.max(-1, Math.min(1, input[i])) * 32767;
      output[i] = this.output[cursor];
      if (++this.cursor < this.input.length) continue;
      this.cursor = 0;
      const hiss = this.steadyHiss();
      const voice = this.wasm.rnnoise_process_frame(this.state, this.dst, this.src);
      // Open quickly, hold consonants between syllables, then fade into the pause.
      if (hiss) this.hold = 0;
      else if (voice >= (level === 3 ? 0.43 : 0.22)) this.hold = 21;
      else if (this.hold) this.hold--;
      const target = level === 1 || this.hold ? 1 : level === 2 ? 0.45 : 0.075;
      const speed = target > this.gain ? 0.016 : 0.00028;
      for (let n = 0; n < this.output.length; n++) {
        this.gain += (target - this.gain) * speed;
        const value = this.output[n] * this.gain / 32767;
        const peak = Math.abs(value);
        this.output[n] = peak < 0.9 ? value : Math.sign(value) * (0.9 + 0.1 * Math.tanh((peak - 0.9) * 10));
      }
    }
    return true;
  }
}
registerProcessor('sozvon-voice-filter', VoiceFilter);
