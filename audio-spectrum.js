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

export function blackmanWindow(size) {
  return Float64Array.from({ length: size }, (_, i) => {
    const x = 2 * Math.PI * i / size;
    return 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
  });
}

// Reuse the transform for both views of the same frame. Web Audio applies a
// periodic Blackman window, then smooths linear magnitudes before taking dB.
export class Spectrum {
  constructor(size) {
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.window = blackmanWindow(size);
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

  // Use only immediately after transform(). Recover a windowed signal
  // for a recording's LPC fit, keeping the measured magnitudes intact
  // for all evidence checks. The next transform reuses this workspace.
  attenuateBackground(noise) {
    const { re, im, magnitude } = this;
    const mid = re.length / 2;
    for (let i = 0; i < mid; i++) {
      const power = magnitude[i] ** 2;
      // The estimated signal share of bin power is an amplitude gain.
      // Limit attenuation to 20 dB to avoid carving hard spectral holes.
      const gain = power > 0 ? Math.max(0.1, 1 - noise[i] ** 2 / power) : 0;
      re[i] *= gain;
      im[i] *= -gain;
      if (i > 0) {
        re[re.length - i] = re[i];
        im[re.length - i] = -im[i];
      }
    }
    // The Nyquist bin is outside this analysis band and has no room
    // estimate. A forward transform of the conjugate implements the
    // inverse for our real signal after dividing by the transform size.
    re[mid] = im[mid] = 0;
    fft(re, im);
    for (let i = 0; i < re.length; i++) re[i] /= re.length;
    return re;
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

// Real inverse transform of the even log-magnitude spectrum. Mirror the
// measured bins and extend the last bin to Nyquist (omitted by Web Audio).
export function realCepstrum(magnitude, workspace = {}) {
  const n = magnitude.length * 2;
  if (!n || (n & (n - 1))) throw new RangeError('Expected power-of-two spectrum');
  if (workspace.re?.length !== n) {
    workspace.re = new Float64Array(n);
    workspace.im = new Float64Array(n);
  }
  const { re, im } = workspace;
  for (let i = 0; i < n / 2; i++) {
    re[i] = 20 * Math.log10(Math.max(1e-10, magnitude[i]));
    if (i) re[n-i] = re[i];
  }
  re[n/2] = re[n/2 - 1];
  im.fill(0);
  fft(re, im);
  for (let i = 0; i < n / 2; i++) re[i] /= n;
  return re.subarray(0, n / 2);
}

export function bandPower(magnitude, frequency, radius, binHz) {
  const lo = Math.max(1, Math.round((frequency - radius) / binHz));
  const hi = Math.min(magnitude.length - 1, Math.round((frequency + radius) / binHz));
  let sum = 0;
  for (let i = lo; i <= hi; i++) sum += magnitude[i] ** 2;
  return sum;
}

// Log-parabolic interpolation at a nonzero local maximum.
export function spectralPeakHz(mag, i, binHz) {
  const a = Math.log(mag[i-1]), b = Math.log(mag[i]), c = Math.log(mag[i+1]);
  return binHz * (i + 0.5 * (a - c) / (a - 2*b + c));
}
