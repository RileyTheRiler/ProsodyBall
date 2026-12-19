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
    this.reserve = null;
    this.used = 0;
    this.port.onmessage = ({ data }) => {
      if (data instanceof Float32Array) this.free.push(data);
      else {
        this.reserve = data.reserve;
        this.token = data.token;
        this.used = 0;
      }
    };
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
      const end = currentFrame + i + 1;
      // Only a WAV take lends a reserve. When all three packets are out,
      // retain the first missed window and append each new suffix until
      // the next transfer. Never bridge a break in the audio clock.
      if (this.reserve && (!samples || this.used)) {
        const n = this.used ? this.count - this.savedCount : 4096;
        if (n > 4096 || this.used + n > this.reserve.length ||
            (this.used && end - this.savedEnd !== n)) {
          this.reserve = null;
          this.used = 0;
        } else {
          for (let j = 0; j < n; j++) this.reserve[this.used + j] = this.raw[(this.count - n + j) & 4095];
          this.used += n;
          this.savedCount = this.count;
          this.savedEnd = end;
        }
      }
      if (!samples) continue;
      for (let j = 0; j < 4096; j++) samples[j] = this.raw[(this.count + j) & 4095];
      for (let j = 0; j < 1024; j++) samples[4096 + j] = this.high[(this.count + j) & 1023];
      if (this.used) {
        const { reserve, used, token } = this;
        this.reserve = null;
        this.used = 0;
        this.port.postMessage({ samples, index, end, reserve, used, token }, [samples.buffer, reserve.buffer]);
      } else {
        this.port.postMessage({ samples, index, end }, [samples.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('prosody-capture', CaptureProcessor);
