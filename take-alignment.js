// Compare two takes of the same words moment by moment.
//
// A whole-take median depends on which vowels happened to give a reading.
// When one take is brighter, a different set of frames qualifies, and the
// median moves for that reason alone. On 128 LibriSpeech sentences with
// every formant raised 16% (Praat "Change gender", ln 1.16 = +14.8%), the
// whole-take median moved +8.9% on average and one bright voice read 0.8%
// DARKER. Pairing each supported frame with the matching moment of the
// reference take moved +13.2%, and that voice +13.1%. On 144 natural
// repeats of the same RAVDESS sentence, the take-to-take spread fell from
// 4.0% to 2.6% (SD). See docs/RECORDING_REVIEW.md.
//
// The match uses dynamic time warping on a coarse spectral envelope (mel
// cepstrum). It needs the same words in the same order. It cannot tell
// whether the words were the same, so the prompt check stays in front.

export const ALIGN_DIM = 12;          // cepstral coefficients c1..c12 per frame
export const ALIGN_MAX_FRAMES = 1500; // 30 s at the 20 ms review step
const ALIGN_WINDOW = 512;             // 23 ms at 22.05 kHz
const MEL_BANDS = 24;
const MEL_LOW_HZ = 100;
const MEL_HIGH_HZ = 8000;
const MIN_PAIRS = 16;                 // 0.32 s, the same as a take's own minimum

const mel = hz => 2595 * Math.log10(1 + hz / 700);
const hzOfMel = m => 700 * (10 ** (m / 2595) - 1);

let tables = null;
function setup(sampleRate) {
  if (tables?.sampleRate === sampleRate) return tables;
  const n = ALIGN_WINDOW, bins = n / 2 + 1;
  const window = Float64Array.from({ length: n }, (_, i) => 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (n - 1)));
  const edges = Array.from({ length: MEL_BANDS + 2 }, (_, k) =>
    hzOfMel(mel(MEL_LOW_HZ) + k * (mel(MEL_HIGH_HZ) - mel(MEL_LOW_HZ)) / (MEL_BANDS + 1)) * n / sampleRate);
  const filters = [];
  for (let b = 0; b < MEL_BANDS; b++) {
    const [lo, mid, hi] = [edges[b], edges[b + 1], edges[b + 2]];
    const weights = new Float64Array(bins);
    for (let i = Math.floor(lo); i <= Math.min(bins - 1, Math.ceil(hi)); i++) {
      weights[i] = Math.max(0, i < mid ? (i - lo) / (mid - lo) : (hi - i) / (hi - mid));
    }
    filters.push(weights);
  }
  const cosines = Array.from({ length: ALIGN_DIM }, (_, k) =>
    Float64Array.from({ length: MEL_BANDS }, (_, b) => Math.cos(Math.PI * (k + 1) * (b + 0.5) / MEL_BANDS)));
  tables = { sampleRate, window, filters, cosines, re: new Float64Array(n), im: new Float64Array(n) };
  return tables;
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = -2 * Math.PI / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(angle * k), wi = Math.sin(angle * k);
        const a = i + k, b = a + len / 2;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

// One row of ALIGN_DIM values per analysis frame, centred where that
// frame's formant window is centred. Silence and consonants are included:
// they are what lets the match find the same moment in the other take.
export function alignmentFeatures(samples, sampleRate, frames, hop, frameLength) {
  const { window, filters, cosines, re, im } = setup(sampleRate);
  const out = new Float32Array(frames * ALIGN_DIM);
  const band = new Float64Array(MEL_BANDS);
  for (let f = 0; f < frames; f++) {
    const start = f * hop + (frameLength >> 1) - (ALIGN_WINDOW >> 1);
    for (let i = 0; i < ALIGN_WINDOW; i++) {
      const at = start + i;
      const x = samples[at] || 0, previous = samples[at - 1] || 0;
      re[i] = Number.isFinite(x - previous) ? (x - 0.97 * previous) * window[i] : 0;
    }
    im.fill(0);
    fft(re, im);
    for (let b = 0; b < MEL_BANDS; b++) {
      let sum = 0;
      const w = filters[b];
      for (let i = 0; i < w.length; i++) if (w[i]) sum += w[i] * (re[i] * re[i] + im[i] * im[i]);
      band[b] = Math.log(sum + 1e-12);
    }
    for (let k = 0; k < ALIGN_DIM; k++) {
      let c = 0;
      for (let b = 0; b < MEL_BANDS; b++) c += cosines[k][b] * band[b];
      out[f * ALIGN_DIM + k] = c * Math.sqrt(2 / MEL_BANDS);
    }
  }
  return out;
}

function centred(features, frames) {
  const mean = new Float64Array(ALIGN_DIM);
  for (let f = 0; f < frames; f++) for (let k = 0; k < ALIGN_DIM; k++) mean[k] += features[f * ALIGN_DIM + k];
  for (let k = 0; k < ALIGN_DIM; k++) mean[k] /= frames || 1;
  const out = new Float32Array(frames * ALIGN_DIM);
  for (let f = 0; f < frames; f++) for (let k = 0; k < ALIGN_DIM; k++) out[f * ALIGN_DIM + k] = features[f * ALIGN_DIM + k] - mean[k];
  return out;
}

// Dynamic time warping from the first frames to the last frames of both
// takes. Rows follow the longer take one frame at a time; the shorter one
// may stay or move by one or two frames, so in any stretch it may be up to
// twice as slow, or any amount faster. Returns, for each frame of `b`, the frames of `a`
// it was matched with as [first, last], or null if a take is too long.
export function alignTakes(a, framesA, b, framesB) {
  if (!framesA || !framesB || framesA > ALIGN_MAX_FRAMES || framesB > ALIGN_MAX_FRAMES) return null;
  const swap = framesB > framesA;
  const [rows, n, cols, m] = swap ? [centred(b, framesB), framesB, centred(a, framesA), framesA]
    : [centred(a, framesA), framesA, centred(b, framesB), framesB];
  const back = new Uint8Array(n * m);
  let previous = new Float64Array(m).fill(Infinity), current = new Float64Array(m);
  const distance = (i, j) => {
    let s = 0;
    for (let k = 0; k < ALIGN_DIM; k++) { const d = rows[i * ALIGN_DIM + k] - cols[j * ALIGN_DIM + k]; s += d * d; }
    return Math.sqrt(s);
  };
  previous[0] = distance(0, 0);
  for (let i = 1; i < n; i++) {
    for (let j = 0; j < m; j++) {
      let best = previous[j], step = 0;
      if (j >= 1 && previous[j - 1] < best) { best = previous[j - 1]; step = 1; }
      if (j >= 2 && previous[j - 2] < best) { best = previous[j - 2]; step = 2; }
      current[j] = best + distance(i, j);
      back[i * m + j] = step;
    }
    [previous, current] = [current, previous];
  }
  if (!Number.isFinite(previous[m - 1])) return null;
  const cost = previous[m - 1] / n;
  const matchFirst = new Int32Array(framesB).fill(-1);
  const matchLast = new Int32Array(framesB).fill(-1);
  const note = (i, j) => {
    const [fa, fb] = swap ? [j, i] : [i, j];
    if (matchFirst[fb] < 0 || fa < matchFirst[fb]) matchFirst[fb] = fa;
    if (fa > matchLast[fb]) matchLast[fb] = fa;
  };
  for (let i = n - 1, j = m - 1; i >= 0; i--) {
    note(i, j);
    if (i) j -= back[i * m + j];
  }
  // A frame of the shorter take that the path skipped borrows its neighbours' match.
  for (let f = 0; f < framesB; f++) {
    if (matchFirst[f] >= 0) continue;
    const before = f > 0 ? matchLast[f - 1] : -1;
    matchFirst[f] = matchLast[f] = Math.max(0, before);
  }
  return { matchFirst, matchLast, cost };
}

// The spacing ratio of `current` to `reference` at matched moments: for
// each supported frame of `current`, the supported reference frames the
// match assigned to it (one frame either side allowed). Median of the log
// ratios, so a stray wrong pairing cannot pull it far.
export function alignedSpacing(reference, current) {
  const fa = reference?.spacingTrack?.length, fb = current?.spacingTrack?.length;
  if (!fa || !fb || !reference.features || !current.features) return null;
  const match = alignTakes(reference.features, fa, current.features, fb);
  if (!match) return null;
  const logs = [];
  const ref = reference.spacingTrack, cur = current.spacingTrack;
  for (let j = 0; j < fb; j++) {
    if (!(cur[j] > 0)) continue;
    const values = [];
    for (let i = Math.max(0, match.matchFirst[j] - 1); i <= Math.min(fa - 1, match.matchLast[j] + 1); i++) {
      if (ref[i] > 0) values.push(ref[i]);
    }
    if (!values.length) continue;
    values.sort((x, y) => x - y);
    logs.push(Math.log(cur[j] / values[values.length >> 1]));
  }
  if (logs.length < MIN_PAIRS) return null;
  logs.sort((x, y) => x - y);
  const q = p => logs[Math.min(logs.length - 1, Math.round(p * (logs.length - 1)))];
  return {
    ratio: Math.exp(q(0.5)), lowRatio: Math.exp(q(0.25)), highRatio: Math.exp(q(0.75)),
    pairs: logs.length, cost: match.cost,
  };
}
