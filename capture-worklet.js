/* Two synchronized mono inputs: source and its 2 kHz high-pass branch.
 * Only copy samples here. No FFT, pitch search or UI work on the audio thread.
 * Three transferable buffers cap outstanding work even if the page stalls.
 */
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.raw = new Float32Array(4096);
    this.high = new Float32Array(1024);
    this.free = Array.from({ length: 3 }, () => new Float32Array(5120));
    this.port.onmessage = ({ data }) => { this.free.push(data); };
    this.quantum = 128;
    this.count = 0;
    this.index = 0;
    this.next = 4096;
  }

  process(inputs) {
    const raw = inputs[0][0], high = inputs[1][0];
    // Firefox can represent a silent input with no active channels. Advancing
    // both rings is essential or the last voiced window remains current.
    this.quantum = raw?.length || high?.length || this.quantum;
    for (let i = 0; i < this.quantum; i++) {
      this.raw[this.count & 4095] = raw?.[i] ?? 0;
      this.high[this.count & 1023] = high?.[i] ?? 0;
      if (++this.count !== this.next) continue;
      const index = this.index++;
      this.next = 4096 + Math.round(this.index * sampleRate / 60);
      const samples = this.free.pop();
      if (!samples) continue;
      for (let j = 0; j < 4096; j++) samples[j] = this.raw[(this.count + j) & 4095];
      for (let j = 0; j < 1024; j++) samples[4096 + j] = this.high[(this.count + j) & 1023];
      this.port.postMessage({ samples, index, end: currentFrame + i + 1 }, [samples.buffer]);
    }
    return true;
  }
}
registerProcessor('prosody-capture', CaptureProcessor);
