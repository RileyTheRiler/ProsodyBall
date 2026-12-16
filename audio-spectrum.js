// In-place iterative radix-2 Cooley–Tukey FFT (N a power of two).
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const tr = re[i]; re[i] = re[j]; re[j] = tr; const ti = im[i]; im[i] = im[j]; im[j] = ti; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wlr = Math.cos(ang), wli = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wr = 1, wi = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = i + k + half;
        const vr = re[b] * wr - im[b] * wi;
        const vi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - vr; im[b] = im[a] - vi;
        re[a] += vr; im[a] += vi;
        const nwr = wr * wlr - wi * wli; wi = wr * wli + wi * wlr; wr = nwr;
      }
    }
  }
}

// Reuse the transform for both views of the same frame. Web Audio applies a
// periodic Blackman window, then smooths linear magnitudes before taking dB.
export class Spectrum {
  constructor(size) {
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.window = Float64Array.from(this.re, (_, i) => {
      const x = 2 * Math.PI * i / size;
      return 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
    });
    this.magnitude = new Float64Array(size / 2);
  }

  transform(samples, offset = 0) {
    const { re, im, window, magnitude } = this;
    for (let i = 0; i < re.length; i++) re[i] = samples[offset + i] * window[i];
    im.fill(0);
    fft(re, im);
    for (let i = 0; i < magnitude.length; i++) {
      magnitude[i] = Math.sqrt(re[i] ** 2 + im[i] ** 2) / re.length;
    }
  }

  view(smoothing, output) {
    const history = new Float64Array(this.magnitude.length);
    const bytes = output instanceof Uint8Array;
    return () => {
      for (let i = 0; i < history.length; i++) {
        history[i] = smoothing * history[i] + (1 - smoothing) * this.magnitude[i];
        const db = 20 * Math.log10(Math.max(history[i], 1e-10));
        output[i] = bytes ? Math.max(0, Math.min(255, (db + 100) * 255 / 70)) : db;
      }
    };
  }
}
