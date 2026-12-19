import { YIN_THRESHOLD, PITCH_CONFIDENCE_FACTOR } from './dsp-constants.generated.js';

const silence = Object.freeze({ hz: 0, confidence: 0 });

// Four independent sums let the processor overlap work and reuse each
// sample. Each lag still sees the same subtractions and additions in
// exactly the same order as a scalar difference loop.
function squaredDifferences(samples, size, last, diff) {
  let lag = 1;
  for (; lag + 3 <= last; lag += 4) {
    let a = 0, b = 0, c = 0, d = 0;
    for (let i = 0; i < size; i++) {
      const x = samples[i], j = i + lag;
      const d0 = x - samples[j], d1 = x - samples[j + 1];
      const d2 = x - samples[j + 2], d3 = x - samples[j + 3];
      a += d0 * d0;
      b += d1 * d1;
      c += d2 * d2;
      d += d3 * d3;
    }
    diff[lag] = a;
    diff[lag + 1] = b;
    diff[lag + 2] = c;
    diff[lag + 3] = d;
  }
  for (; lag <= last; lag++) {
    let difference = 0;
    for (let i = 0; i < size; i++) {
      const delta = samples[i] - samples[i + lag];
      difference += delta * delta;
    }
    diff[lag] = difference;
  }
}

// Relative power at one frequency for the low-note / hum check. Reuse the
// same window (twice a periodic Hann) for every harmonic and rotate the
// phase once per sample. The phase restarts at zero on each short frame.
export function hannTonePower(workspace, n, hz, rate) {
  const { samples } = workspace;
  if (workspace.hann?.length !== n) {
    workspace.hann = Float64Array.from({ length: n }, (_, i) => 1 - Math.cos(2 * Math.PI * i / n));
  }
  const { hann } = workspace;
  const step = 2 * Math.PI * hz / rate;
  const cos = Math.cos(step), sin = Math.sin(step);
  let re = 0, im = 0, wr = 1, wi = 0;
  for (let i = 0; i < n; i++) {
    const value = samples[i] * hann[i];
    re += value * wr;
    im += value * wi;
    const next = wr * cos - wi * sin;
    wi = wi * cos + wr * sin;
    wr = next;
  }
  return re * re + im * im;
}

// Use a recent, constant-duration integration window. For every candidate
// lag the right-hand window ends at the newest sample, including at 22.05 kHz.
export function estimatePitchYin(input, {
  sampleRate, minHz = 50, maxHz = 600, minRms = 1e-5,
  threshold = YIN_THRESHOLD, confidenceFactor = PITCH_CONFIDENCE_FACTOR,
  workspace = {}, live = false, filterHum = false,
} = {}) {
  if (!input?.length || !Number.isFinite(sampleRate) || sampleRate <= 0 ||
      !(minHz > 0 && maxHz > minHz && maxHz < sampleRate / 2)) return silence;
  const stride = Math.max(1, Math.floor(sampleRate / 20000));
  const rate = sampleRate / stride;
  const length = Math.floor(input.length / stride);
  const low = Math.max(2, Math.floor(rate / maxHz));
  const high = Math.min(Math.ceil(rate / minHz), Math.floor(length / 2) - 1);
  if (high <= low) return silence;
  const size = Math.min(Math.round(.020 * rate), length - high - 1);
  const n = Math.min(length, size + high + 1 + Math.ceil(.003 * rate));
  if (!workspace.samples || workspace.samples.length < n) workspace.samples = new Float32Array(n);
  if (!workspace.cmnd || workspace.cmnd.length < high + 2) workspace.cmnd = new Float32Array(high + 2);
  if (!workspace.diff || workspace.diff.length < high + 2) workspace.diff = new Float64Array(high + 2);
  const { samples, cmnd, diff } = workspace;
  // Butterworth high-pass in chronological order, before downsampling.
  // Seed at the first sample to avoid turning a DC offset into an onset.
  const t = Math.tan(Math.PI * (minHz < 65 ? 55 : 65) / sampleRate);
  const b = 1 / (1 + Math.SQRT2*t + t*t);
  const a1 = 2*(t*t - 1)*b, a2 = (1 - Math.SQRT2*t + t*t)*b;
  const warmup = Math.max(0, input.length - n * stride - Math.ceil(0.03 * sampleRate));
  let x1 = input[warmup], x2 = x1, y1 = 0, y2 = 0;
  for (let i = warmup; filterHum && i < input.length - n*stride; i++) {
    const x = input[i];
    const y = b * (x - 2*x1 + x2) - a1*y1 - a2*y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
  }
  let sourcePower = 0, sourceMean = 0;
  for (let i = n - 1; i >= 0; i--) {
    let sum = 0;
    const start = input.length - stride * (i + 1);
    for (let j = 0; j < stride; j++) {
      const v = input[start + j];
      if (i < size) { sourcePower += v * v; sourceMean += v; }
      if (!filterHum) { sum += v; continue; }
      const y = b * (v - 2*x1 + x2) - a1*y1 - a2*y2;
      x2 = x1; x1 = v; y2 = y1; y1 = y;
      sum += y;
    }
    samples[i] = sum / stride;
  }

  // Smooth the pitch channel only. The formant branch keeps the full bandwidth.
  const alpha = 1 - Math.exp(-2 * Math.PI * 1400 / rate);
  for (let pass = 0; pass < 2; pass++) {
    let y = samples[n - 1];
    for (let i = n - 2; i >= 0; i--) {
      y += alpha * (samples[i] - y);
      samples[i] = y;
    }
  }
  let sum = 0, power = 0;
  for (let i = 0; i < size; i++) {
    sum += samples[i];
    power += samples[i] * samples[i];
  }
  // Reject near-DC input and high-frequency signals whose small alias after
  // decimation might otherwise look perfectly periodic.
  const count = size * stride;
  const inputVariance = sourcePower / count - (sourceMean / count) ** 2;
  const variance = power / size - (sum / size) ** 2;
  if (!(inputVariance > 1e-12) || !(variance > Math.max(1e-12, minRms ** 2, 0.005 * inputVariance))) return silence;
  squaredDifferences(samples, size, high + 1, diff);
  cmnd[0] = 1;
  let cumulative = 0;
  for (let lag = 1; lag <= high + 1; lag++) {
    const difference = diff[lag];
    cumulative += difference;
    cmnd[lag] = cumulative > 0 ? difference * lag / cumulative : 1;
  }

  // A pure out-of-band tone also has a deep dip at every multiple of
  // its period. Reject it before looking for an in-band subharmonic.
  for (let lag = 2; lag < low; lag++) {
    if (cmnd[lag] < 0.02 && cmnd[lag] <= cmnd[lag - 1] && cmnd[lag] < cmnd[lag + 1]) return silence;
  }
  let best = 0;
  for (let lag = low; lag <= high; lag++) {
    const v = cmnd[lag];
    if (!(v <= cmnd[lag - 1] && v < cmnd[lag + 1])) continue;
    if (!best || v < cmnd[best]) best = lag;
    if (v < threshold) break;
  }
  if (!best || cmnd[best] >= 0.3) return silence;

  // Compare interpolated troughs. Comparing only integer lags favors an
  // octave-down result whenever the true period falls between two samples.
  function trough(lag) {
    const shift = refinePeriod(diff, lag, high + 1) - lag;
    const reduction = 0.25 * shift * (diff[lag - 1] - diff[lag + 1]);
    return diff[lag] > 0 ? cmnd[lag] * Math.max(0, 1 - reduction / diff[lag]) : 0;
  }
  // Require coherent energy at a weak fundamental before accepting a
  // marginal improvement. A periodic Hann window limits leakage from H2.
  function fundamentalPresent(lag) {
    const period = refinePeriod(diff, lag, high + 1);
    const cycles = Math.floor(n / period);
    if (cycles < 2) return false;
    const length = Math.round(cycles * period);
    let re = 0, im = 0;
    for (let i = 0; i < length; i++) {
      const x = 2 * Math.PI * i / length;
      const y = samples[i] * (1 - Math.cos(x));
      re += y * Math.cos(cycles * x);
      im += y * Math.sin(cycles * x);
    }
    return 2 * (re * re + im * im) > 0.004 * length * length * variance;
  }
  // A low vowel resonance can make H3 or H4 dominate a lower-pitched
  // voice. Check up to H5 as well as the octave. Predict each lag from
  // the fractional period to avoid compounding sample-rounding errors.
  // Require substantially stronger evidence and take the first match.
  // A pure tone has near-ties at every integer multiple of its period.
  const initial = best;
  const original = trough(best);
  const period = refinePeriod(diff, best, high + 1);
  check: for (let multiple = 2; multiple <= 5 && original > 0.012; multiple++) {
    const target = Math.round(multiple * period);
    const margin = Math.max(2, Math.round(0.02 * target));
    for (let lag = target - margin; lag <= Math.min(high, target + margin); lag++) {
      if (cmnd[lag] > cmnd[lag - 1] || cmnd[lag] >= cmnd[lag + 1]) continue;
      const next = trough(lag);
      if (next < original * 0.5 && original - next > 0.012 &&
          (original - next > 0.05 || fundamentalPresent(lag))) {
        best = lag;
        break check;
      }
    }
  }
  // If a strong upper harmonic places the first accepted trough at 2/3
  // of a period, the integer-multiple check above can jump directly
  // to two periods. Check for a much deeper intervening minimum.
  if (original > 0.012) {
    const nearExact = Math.min(0.012, original / 4);
    const end = best !== initial && trough(best) < nearExact
      ? best - 1 : Math.min(high, Math.round(5 * period));
    for (let lag = initial + 1; lag <= end; lag++) {
      if (cmnd[lag] > cmnd[lag - 1] || cmnd[lag] >= cmnd[lag + 1]) continue;
      // Leave true integer multiples to the existing octave checks.
      if (Math.abs(lag - Math.round(lag / period) * period) <= Math.max(2, 0.02 * lag)) continue;
      const next = trough(lag);
      if (next < nearExact &&
          (original - next > 0.05 || fundamentalPresent(lag))) {
        best = lag;
        break;
      }
    }
  }
  // Mains plus a vowel close to its third harmonic can make the common
  // period win. Require a shorter trough AND several strong overtones at
  // that spacing. H2 alone is insufficient (genuine weak fundamentals).
  if (rate / best <= 65 && rate / best >= 48) {
    // Keep the original broadband result for ordinary speech. Filtering
    // every frame shifted low-register pitch and harmonic formant tracks.
    if (!filterHum) {
      const filtered = estimatePitchYin(input, {sampleRate, minHz, maxHz, minRms,
        threshold, confidenceFactor, live, filterHum: true, workspace: workspace.hum ??= {}});
      if (filtered.hz > 1.8 * rate / best) return filtered;
    }
    const line = hz => hannTonePower(workspace, n, hz, rate);
    const base = rate / best;
    let fundamental;
    for (const divisor of [3, 2]) {
      let k = Math.round(best / divisor);
      if (k < low) continue;
      for (let i = Math.max(low, k - 2), end = k + 2; i <= end; i++) if (cmnd[i] < cmnd[k]) k = i;
      if (cmnd[k] >= 0.18 || cmnd[k] >= cmnd[k-1] || cmnd[k] > cmnd[k+1]) continue;
      const f = rate / k;
      fundamental ??= line(base);
      const second = line(2*f), third = line(3*f);
      if (Math.min(second, third) > fundamental && line(f) + second + third > 10*fundamental
          && line(f + base) + line(2*f + base) < 0.1 * (second + third)) {
        best = k;
        break;
      }
    }
  }
  let lag = refinePeriod(diff, best, high + 1);
  const confidence = Math.max(0, Math.min(1, 1 - cmnd[best] * confidenceFactor));
  if (rate / lag < minHz * .999 || rate / lag > maxHz * 1.001 || !(confidence > 0.35)) return silence;
  if (live && 2 * lag <= 0.014 * rate) {
    // Only refine the fractional offset of an already accepted trough
    // with at least two periods in 14 ms.
    // Index 0 is the newest sample. Give the newest 14 ms twice the
    // weight of the preceding 6 ms to follow glides a little more closely.
    // Keep the original lag on disagreement. This cannot change voicing,
    // confidence, the selected harmonic, or the centered LPC/clip analysis.
    const recent = Math.round(0.014 * rate);
    for (let k = best - 1; k <= best + 1; k++) {
      let older = 0;
      for (let i = recent; i < size; ++i) {
        const delta = samples[i] - samples[i + k];
        older += delta * delta;
      }
      diff[k] -= 0.5 * older;
    }
    const refined = refinePeriod(diff, best, high + 1);
    if (Math.abs(refined - lag) < 0.003 * lag) lag = refined;
  }
  return { hz: Math.max(minHz, Math.min(maxHz, rate / lag)), confidence };
}

// Vertex of the parabola through the left, center and right CMND samples.
// The curvature at a minimum is positive. Reversing it moves away from the dip.
export function refinePeriod(cmnd, tau, maxPeriod) {
  if (tau <= 0 || tau >= maxPeriod) return tau;
  const a = cmnd[tau - 1], b = cmnd[tau], c = cmnd[tau + 1];
  const curvature = a - 2 * b + c;
  if (curvature <= 1e-16) return tau;
  return tau + Math.max(-1, Math.min(1, (a - c) / (2 * curvature)));
}
