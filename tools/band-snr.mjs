// Local SNR of a formant band, from the clean signal and the noise that was added to it.
//
// Used by the noise checks to decide which test frames are ELIGIBLE for coverage: a frame whose
// F3 band holds less speech than noise has no measurable F3, so no estimator can be asked to read
// it, while every reading the app does show on it still counts toward precision and wrong output.
// This is a property of the stimulus, computed from ground truth, never from the estimator.
//
// Averaged periodogram (Hann, 8192 points, 50% overlap): the vowels and the noise are stationary,
// so one number per stimulus describes every frame of it.
const N = 8192;

function fftPower(x, start) {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) re[i] = x[start + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)));
  for (let i = 1, j = 0; i < N; i++) {
    let b = N >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const ang = -2 * Math.PI / len;
    for (let i = 0; i < N; i += len) {
      for (let j = 0; j < len / 2; j++) {
        const c = Math.cos(ang * j), s = Math.sin(ang * j);
        const k = i + j + len / 2;
        const vr = re[k] * c - im[k] * s, vi = re[k] * s + im[k] * c;
        re[k] = re[i + j] - vr; im[k] = im[i + j] - vi;
        re[i + j] += vr; im[i + j] += vi;
      }
    }
  }
  const p = new Float64Array(N / 2);
  for (let k = 0; k < N / 2; k++) p[k] = re[k] * re[k] + im[k] * im[k];
  return p;
}

function averagedPower(x) {
  const acc = new Float64Array(N / 2);
  let n = 0;
  for (let s = 0; s + N <= x.length; s += N / 2) {
    const p = fftPower(x, s);
    for (let k = 0; k < acc.length; k++) acc[k] += p[k];
    n++;
  }
  if (n) for (let k = 0; k < acc.length; k++) acc[k] /= n;
  return acc;
}

// A priori SNR (dB) in [freqHz − halfBandHz, freqHz + halfBandHz]: speech power over noise power.
// Infinity when there is no noise.
export function bandSnrDb(signal, noise, freqHz, sampleRate, halfBandHz = 150) {
  if (!noise) return Infinity;
  const ps = averagedPower(signal), pn = averagedPower(noise);
  const lo = Math.max(0, Math.floor((freqHz - halfBandHz) * N / sampleRate));
  const hi = Math.min(ps.length - 1, Math.ceil((freqHz + halfBandHz) * N / sampleRate));
  let s = 0, n = 0;
  for (let k = lo; k <= hi; k++) { s += ps[k]; n += pn[k]; }
  if (!(n > 0)) return Infinity;
  return 10 * Math.log10(s / n);
}
