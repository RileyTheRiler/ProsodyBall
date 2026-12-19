import {
  LPC_DEFAULT_CEILING_HZ, RESONANCE_V2_REFERENCE_DELTA_F_HZ, formantBandSnrDb,
} from './dsp-utils.js';
import { PulseWeighting } from './pulse-weighting.js';

// F4 admission bounds for the downsampled-LPC path (RESONANCE_REDESIGN.md §1.6). See the
// assignment loop in measure() for why they are tighter than the F1-F3 bounds.
const F4_CEILING_HZ = 4800;
// F3 admission floor. 2000 Hz is v1's, unchanged; the canonical path uses the lower one so a
// rhotic F3 is reachable at all (P&B adult-male /ɝ/ F3 = 1690 Hz). 1500 Hz sits below every
// published adult F3 including the rhotic and above every published adult F2 except /i/ and
// /ɪ/, whose F2 is assigned before F3 is considered — so it widens the window for a rhotic
// without opening one for an F2.
export const F3_FLOOR_HZ = 2000;
const F3_RHOTIC_FLOOR_HZ = 1500;
const F4_MAX_BW_HZ = 500;
// Below this bandwidth an LPC pole is a harmonic-locked line rather than a resonance. Only the F1
// slot may take one: at a high F0 a low F1 sits on a harmonic and the fit returns it this narrow.
// It is the old blanket admission floor (`bw > 30`), now applied to the slots above F1 only.
const F1_LOCK_MAX_BW_HZ = 30;
// THE RHOTIC BAND RULE. A frame is read as /ɝ/ when the rhotic-capable
// assignment puts F3 in [F3_RHOTIC_FLOOR_HZ, F3_FLOOR_HZ) and close above F2. Both numbers are
// read off Hillenbrand et al. (1995), all 139 speakers:
//   - 0 of 1,493 non-rhotic tokens with F1–F3 measured has F3 in [1500, 2000) Hz; the lowest
//     is 2013 Hz (/u/).
//   - /ɝ/'s F3/F2 never exceeds 1.48. The ratio bound sits above that. A back vowel whose F3
//     LPC places just under 2000 Hz is far outside it: /u/ at tract scale 0.9 (F3 2016 Hz,
//     F2 783 Hz) has F3/F2 ≈ 2.5.
const RHOTIC_MAX_F3_F2_RATIO = 1.6;
// And the standard assignment must not have found a non-rhotic F3. On a real /ɝ/ the standard
// pass skips the sub-2000 pole and takes F4 (≥ 3000 Hz, the F4 slot's own floor) as its F3, or
// finds nothing. A standard F3 between 2000 and 3000 Hz is an ordinary vowel's F3, and the
// sub-2000 pole beside it is spurious (measured: clean /ɛ/ at tract scale 0.9, F0 260, a
// 1969 Hz pole 579 Hz wide, which would otherwise be named /ɝ/ on 18 frames).
const RHOTIC_STANDARD_F3_MIN_HZ = 3000;

export function hasRhoticBand(canonical, refDeltaF = 1078) {
  const ceiling = Math.max(F3_FLOOR_HZ, 1.95 * refDeltaF);
  const standardMin = Math.max(RHOTIC_STANDARD_F3_MIN_HZ, 2.75 * refDeltaF);
  const rr = (canonical && canonical.measuredRhotic) || [0, 0, 0, 0];
  const std = (canonical && canonical.measured) || [0, 0, 0, 0];
  return rr[0] > 0 && rr[1] > 0
    && rr[2] >= F3_RHOTIC_FLOOR_HZ && rr[2] < ceiling
    && rr[2] / rr[1] <= RHOTIC_MAX_F3_F2_RATIO
    && !(std[2] > 0 && std[2] < standardMin);
}

// A cluster near F2 may represent either a lowered F3 or an extra LPC
// pole. In both cases a scale based on a shifted slot can move very far.
// Use these shapes to withhold feedback or require stronger corroboration.
// They cannot identify a vowel. The bounds are heuristics checked on development
// speech, distinct from the published frequencies behind hasRhoticBand.
export function ambiguousUpperAssignment(canonical) {
  const [f1, f2, f3, f4] = canonical?.measuredRhotic ?? [];
  const standard = canonical?.measured?.[2];
  if (!(f1 > 0 && f2 > f1 && f3 > f2 && standard > 0)) return false;
  const reference = RESONANCE_V2_REFERENCE_DELTA_F_HZ;
  if (f3 < F3_FLOOR_HZ) {
    // The standard pass can take a low fourth peak as its third.
    return f3 >= F3_RHOTIC_FLOOR_HZ && standard >= 2.5 * reference &&
      f3 < 0.70 * standard && f3 < 1.5 * f2 && f2 > 0.40 * standard && f2 < 0.55 * standard;
  }
  if (f3 !== standard) return false;
  if (!f4) {
    // Without F4 restrict this to a particularly close pair near the floor.
    return f3 < 1.95 * reference && f3 - f2 < 0.5 * reference && f3 < 1.35 * f2;
  }
  // A higher-frequency pattern can put F3 above the absolute 2 kHz
  // boundary. Require both a small gap and a low position relative to F4.
  return f3 < 2.25 * reference && f3 < 0.65 * f4 && f2 < 0.52 * f4 &&
    f3 - f2 < 0.19 * f4 && f3 < 1.5 * f2;
}

// The microphone frame starts part way through a waveform. Initializing
// the filters with silence introduces a broadband step that can obscure
// weak upper peaks on low-frequency sounds. Estimate the concentration
// using RMS slope / RMS signal (approximately 2πf for a low sinusoid).
// Fade in a constant extension below 600 Hz, reaching full weight at
// 450 Hz. This proxy is independent of level and does not require an F0.
export function filterStartWeight(samples, sampleRate) {
  let power = 0, slope = 0;
  for (let i = 1; i < samples.length; i++) {
    const sample = samples[i];
    const difference = sample - samples[i - 1];
    power += sample * sample;
    slope += difference * difference;
  }
  if (!(power > 0)) return 0;
  const frequency = Math.sqrt(slope / power) * sampleRate / (2 * Math.PI);
  return Math.min(1, Math.max(0, (600 - frequency) / 150));
}

// A periodic signal can have a clear pitch but no measurable upper vocal
// tract resonance. Look for concentrated harmonic energy near the actual
// measured pole, even on clips without a separate room-noise calibration.
export function supportedFormantBand(magnitude, hz, pitch, binHz) {
  if (!magnitude || !(hz > 0 && pitch > 0 && binHz > 0)) return false;
  let sum = 0, harmonic = 0;
  const lo = Math.max(0, Math.round((hz - 170) / binHz));
  const hi = Math.min(magnitude.length - 1, Math.round((hz + 170) / binHz));
  const tolerance = Math.min(0.22 * pitch, 25);
  for (let i = lo; i <= hi; i++) {
    const value = magnitude[i] ** 2;
    const f = i * binHz;
    sum += value;
    if (Math.abs(f - Math.round(f / pitch) * pitch) <= tolerance) harmonic += value;
  }
  // White noise puts roughly (2 * tolerance / pitch) of its power here.
  const chance = 2 * tolerance / pitch;
  return sum > 1e-13 && harmonic > sum * (chance + 0.35 * (1 - chance));
}

// Only for a measured, centered pitch in a calibrated noisy window.
// Compare the original, unmodified upper-band spectrum with the same
// room profile used by the per-pole noise gate. Never promote a filtered
// spectrum to evidence that a formant exists.
export function periodicEvidence(spectrum, noiseProfile, binHz, { hz, confidence }) {
  if (!noiseProfile || !spectrum || !(hz > 0 && confidence >= 0.65)) return 0;
  // Signal-plus-noise power relative to the calibrated room in the upper-formant region (2 to 4.8 kHz).
  const snr = formantBandSnrDb(spectrum, noiseProfile, 3400, binHz, 1400);
  return snr < 10 ? hz : 0;
}

// A correct pitch can still change within the analysis window. Check
// repetition of the unmodified waveform before conditioning a noisy frame.
function repeatsAtLag(samples, length, delay, limit) {
  const lag = Math.floor(delay);
  const mix = delay - lag;
  let error = 0, power = 0;
  for (let i = 0; i + lag + 1 < length; i++) {
    const j = i + lag;
    const y = samples[j] + mix * (samples[j + 1] - samples[j]);
    const x = samples[i];
    error += (x - y) ** 2;
    power += x * x + y * y;
  }
  return power > 0 && error < limit * power;
}

// Keep the original input unmodified until coherence has been checked.
// Adjacent voiced cycles reinforce each other and reduce uncorrelated
// noise. A changing vowel or pitch should not be smeared across cycles.
export function averageVoicedCycles(filtered, length, rate, pitchHz, scratch) {
  if (!(pitchHz > 0 && pitchHz <= rate / 4)) return false;
  const period = rate / pitchHz;
  if (4 * period > length) return false;
  if (!repeatsAtLag(filtered, length, 2 * period, 0.15)) return false;

  // Fractional lags matter. Rounding can cancel upper harmonics at 11 kHz.
  const count = scratch._getBuffer('periodCount', Uint8Array, length);
  const sum = scratch._getBuffer('periodSum', Float32Array, length);
  count.fill(0, 0, length);
  sum.fill(0, 0, length);
  for (let cycle = -2; cycle <= 2; cycle++) {
    const shift = cycle * period;
    const offset = Math.floor(shift), frac = shift - offset;
    const from = Math.max(0, -offset);
    const to = Math.min(length, length - Math.ceil(shift));
    for (let i = from; i < to; i++) {
      const j = i + offset;
      // Cubic interpolation reduces attenuation of the upper harmonics.
      // Only the two boundary samples need linear interpolation.
      if (frac && j > 0 && j + 2 < length) {
        const a = filtered[j - 1], b = filtered[j], c = filtered[j + 1], d = filtered[j + 2];
        sum[i] += b + 0.5 * frac * (c - a + frac * (2 * a - 5 * b + 4 * c - d
          + frac * (3 * b - 3 * c + d - a)));
      } else {
        sum[i] += frac ? filtered[j] + frac * (filtered[j + 1] - filtered[j]) : filtered[j];
      }
      count[i]++;
    }
  }
  for (let i = 0; i < length; i++) filtered[i] = sum[i] / count[i];
  return true;
}

// The live analyzer and the recording worker use the same autocorrelation
// LPC solver. One workspace per stream. The measured arrays have zeros for
// missing poles and remain independent of display defaults and prior frames.
export class LpcEstimator {
  constructor({ multiCeiling = false, reducedOrder = false } = {}) {
    this._buffers = {};
    this.multiCeiling = multiCeiling;
    this.reducedOrder = multiCeiling && reducedOrder;
  }

  _getBuffer(name, ArrayType, size) {
    if (!this._buffers[name] || this._buffers[name].length < size) {
      this._buffers[name] = new ArrayType(size);
    }
    return this._buffers[name];
  }

  measure(td, sampleRate, ceilingHz = LPC_DEFAULT_CEILING_HZ, periodicHz = 0, sourceHz = 0) {
    this._recording = null;
    // As harmonics spread apart, reduce their influence gradually. Require
    // enough audio to verify the fundamental itself and its stability over
    // four periods. A double-frequency hint can pass the longer lag alone.
    // A weighted fit still needs only one polynomial root search per frame.
    const period = sampleRate / sourceHz;
    const steadyPitch = sourceHz > 160 && sourceHz <= 600 && td.length >= 6 * period
      && repeatsAtLag(td, td.length, 4 * period, 0.04)
      && repeatsAtLag(td, td.length, period, 0.04) ? sourceHz : 0;
    const blend = steadyPitch ? Math.min(1, (steadyPitch - 160) / 65) : 0;
    const frame = this._prepare(td, sampleRate, ceilingHz, periodicHz, steadyPitch, blend);
    return frame && this._fit(frame, this.reducedOrder, steadyPitch, blend * 0.75);
  }

  // One recording workspace per ceiling. Both orders and both weighting
  // methods can reuse the windowed signal and autocorrelations. A new
  // frame invalidates the old function before overwriting its buffers.
  prepareRecording(td, sampleRate, ceilingHz, options) {
    if (!this.multiCeiling) return null;
    const frame = this._recording = this._prepare(td, sampleRate, ceilingHz, 0, 0, 0, options);
    if (!frame) return null;
    return ({ reducedOrder = false, weightHz = 0 } = {}) => {
      if (frame !== this._recording || !Number.isFinite(weightHz) || weightHz < 0) return null;
      return this._fit(frame, reducedOrder, weightHz);
    };
  }

  _prepare(td, sampleRate, ceilingHz, periodicHz, steadyPitch = 0, blend = 0, { alreadyWindowed = false } = {}) {
    const N = td.length;
    // --- Resample to 2·ceiling for proper formant resolution ---
    // The model is asked to describe exactly the band up to the ceiling and nothing above it.
    const dsRate = 2 * ceilingHz;
    const dsFactor = sampleRate / dsRate;
    // A ceiling above the input's own Nyquist cannot be analysed — there is no band there.
    if (!(dsFactor >= 1)) return null;
    const dsN = Math.floor(N / dsFactor);
    if (dsN < 50) return null;

    // Anti-aliasing filter before decimation: 2nd-order Butterworth low-pass
    // Cutoff below the Nyquist of the target rate (which is the ceiling itself) to prevent
    // spectral aliasing. This is critical — without it, energy above the ceiling folds back
    // into the formant region and corrupts F1/F2/F3 estimates.
    // Compare cycles across the entire span of the five-cycle average.
    // Keep at least half the window available when the period is long.
    // Changing speech stays on ordinary LPC, even in a calibrated noisy room.
    const period = periodicHz > 0 ? sampleRate / periodicHz : 0;
    const cycles = period > 0 ? Math.min(4, Math.floor(N / (2 * period))) : 0;
    const steady = cycles >= 2 && repeatsAtLag(td, N, cycles * period, 0.10);
    // A two-pole filter rolls off gradually. In steady, noisy windows,
    // attenuate more noise before downsampling to avoid spurious upper poles.
    const cutoffHz = ceilingHz * (steady ? 2 / 3 : 0.9);
    const wc = Math.tan(Math.PI * cutoffHz / sampleRate);
    const wc2 = wc * wc;
    const sqrt2 = Math.SQRT2;
    const k = 1 / (1 + sqrt2 * wc + wc2);
    const b0 = wc2 * k, b1 = 2 * b0, b2 = b0;
    const a1 = 2 * (wc2 - 1) * k;
    const a2 = (1 - sqrt2 * wc + wc2) * k;

    // Apply filter + resample in one pass. Output sample j is taken at input position
    // (j+1)·dsFactor − 1, linearly interpolated when that position is not an integer. The
    // offset is the decimation loop's own (it emitted on the dsFactor-th sample, i.e. index
    // dsFactor−1), kept so that an integer dsFactor reproduces the old output exactly rather
    // than shifting the window by three samples. Linear interpolation is adequate here
    // precisely because the anti-alias filter above has already removed everything near the
    // new Nyquist — there is nothing left for it to distort.
    // The recorded noise-reduction path already tapers its block.
    const initialWeight = alreadyWindowed ? 0 : filterStartWeight(td, sampleRate);
    const first = td[0] * initialWeight;
    let x1 = first, x2 = first, y1 = first, y2 = first;
    const filtered = this._getBuffer('filtered', Float32Array, dsN);
    let dsIdx = 0;
    let target = dsFactor - 1;
    let yPrev = 0;
    for (let i = 0; i < N && dsIdx < dsN; i++) {
      const x0 = td[i];
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0;
      while (dsIdx < dsN && target <= i) {
        const frac = i - target;                 // 0 at an exact hit, (0,1) between samples
        filtered[dsIdx++] = frac > 0 ? y0 + (yPrev - y0) * frac : y0;
        target = (dsIdx + 1) * dsFactor - 1;
      }
      yPrev = y0;
    }

    // Keep ordinary LPC unchanged. In a calibrated noisy band, average only
    // when the waveform repeats, then temper pre-emphasis so the residual
    // high-frequency noise does not dominate the fit.
    const averaged = steady && averageVoicedCycles(filtered, dsN, dsRate, periodicHz, this);
    const preEmphasis = averaged ? 0.90 : 0.97;
    const preEmph = this._getBuffer('preEmph', Float32Array, dsN);
    preEmph[0] = filtered[0] - first * preEmphasis;
    for (let i = 1; i < dsN; i++) {
      preEmph[i] = filtered[i] - preEmphasis * filtered[i - 1];
    }

    // Hamming window
    const windowed = this._getBuffer('windowed', Float32Array, dsN);
    for (let i = 0; i < dsN; i++) {
      windowed[i] = alreadyWindowed ? preEmph[i] : preEmph[i] * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (dsN - 1)));
    }

    // Adaptive LPC order: 2 + dsRate/1000 ≈ 13 for 11kHz
    // The optional recorded retry allows one fewer conjugate pole pair.
    const order = Math.min(20, Math.max(8, Math.round(2 + dsRate / 1000)));

    // Autocorrelation
    // A 60 Hz Gaussian lag window discourages narrow noise peaks after
    // averaging. Adapt ITU-T G.729 §3.2.1, Eq. 6 to this LPC sample rate.
    // At the highest pitches keep the lag window narrow compared to
    // the harmonic spacing to avoid merging neighboring formants.
    const lagHz = (1 - blend) * (averaged ? 60 : 0) + blend * Math.min(60, steadyPitch / 16);
    const lagFactor = 0.5 * (2 * Math.PI * lagHz / dsRate) ** 2;
    const raw = this._getBuffer('raw', Float64Array, order + 1);
    const R = this._getBuffer('R', Float64Array, order + 1);
    for (let k = 0; k <= order; k++) {
      let sum = 0;
      for (let i = 0; i < dsN - k; i++) sum += windowed[i] * windowed[i + k];
      // Removing the step can make the prediction problem ill-conditioned
      // on very regular holds. Add up to one part per million of the
      // signal power to the diagonal, including the weighted retry.
      if (k === 0) sum *= 1 + initialWeight * 1e-6;
      raw[k] = sum;
      R[k] = lagFactor ? sum * Math.exp(-lagFactor * k * k) : sum;
    }
    if (R[0] < 1e-10) return null;
    return { windowed, dsN, dsRate, cutoffHz, ceilingHz, R, averaged, order, raw, lagFactor };
  }

  _fit(frame, reducedOrder, weightHz, strength = 1) {
    const { windowed, dsN, dsRate, cutoffHz, ceilingHz, R, averaged } = frame;
    const order = reducedOrder ? Math.min(20, Math.max(8, Math.round(dsRate / 1000))) : frame.order;
    // Levinson-Durbin
    const a = this._getBuffer('a', Float64Array, order + 1);
    const aTemp = this._getBuffer('aTemp', Float64Array, order + 1);
    let E = R[0];
    for (let i = 1; i <= order; i++) {
      let lambda = 0;
      for (let j = 1; j < i; j++) lambda += a[j] * R[i - j];
      lambda = (R[i] - lambda) / E;
      for (let j = 1; j < i; j++) aTemp[j] = a[j] - lambda * a[i - j];
      aTemp[i] = lambda;
      for (let j = 1; j <= i; j++) a[j] = aTemp[j];
      E *= (1 - lambda * lambda);
      if (!(E >= 1e-20)) return null;
    }
    if (weightHz) {
      this.weighting ??= new PulseWeighting();
      E = this.weighting.refit(windowed, dsN, order, dsRate / weightHz, R, a, strength, frame.raw, frame.lagFactor);
      if (E === null) return null;
    }
    // Normalised LPC residual: the fraction of the frame's energy the all-pole model failed to
    // predict. Phase 3's model-fit validity gate reads it. Near 0 on a clean voiced vowel at
    // this order; toward 1 on a fricative, a click or noise, where an all-pole source-filter
    // model is not describing the signal at all and its "formants" are an artefact of asking.
    const modelResidual = R[0] > 0 ? Math.max(0, E) / R[0] : 1;

    // --- Root-solving via Durand-Kerner ---
    // Find roots of A(z) = 1 - a[1]z^-1 - a[2]z^-2 - ...
    // Equivalent polynomial: z^order - a[1]z^(order-1) - ... - a[order] = 0
    const { rootsRe, rootsIm, converged } = this._findLPCRoots(a, order);
    // Unlike ordinary autocorrelation LPC, weighted prediction need
    // not be stable. Reject the whole model if a pole is on or outside
    // the unit circle. Removing one could shift the formant slots.
    if (weightHz) {
      for (let i = 0; i < order; i++) {
        if (!(rootsRe[i] ** 2 + rootsIm[i] ** 2 < 1)) return null;
      }
    }

    // Extract formants from roots: each complex conjugate pair with positive
    // imaginary part gives a formant frequency and bandwidth
    const formants = [];
    // Only a recording pass can corroborate a candidate across several
    // independent ceiling settings. Let that pass search up to the
    // anti-alias corner for higher F4s and keep a narrow F2 candidate.
    // Dropping that candidate can shift F3 and F4 into the F2 and F3 slots.
    const maxF4 = this.multiCeiling ? cutoffHz : F4_CEILING_HZ;
    for (let i = 0; i < order; i++) {
      const re = rootsRe[i];
      const im = rootsIm[i];
      if (im <= 0) continue;
      const freq = Math.atan2(im, re) * dsRate / (2 * Math.PI);
      const mag = Math.sqrt(re * re + im * im);
      const bw = -dsRate * Math.log(Math.max(mag, 1e-12)) / Math.PI;
      // A pole narrower than F1_LOCK_MAX_BW_HZ is admitted, but flagged, and only the F1 slot may
      // take it (see `assign`). At a high F0 a low formant sits close to one harmonic and the
      // all-pole fit locks onto that harmonic: the pole lands on the formant's frequency with a
      // bandwidth of 20–30 Hz. A blanket `bw > 30` dropped it, and the loop then took the next
      // pole up as F1. /ɑ/ at F0 180 reached the F1 slot as 1079 Hz on every frame and read as
      // /æ/; /ɛ/ lost its 536 Hz F1 entirely and abstained. Above F1 a pole that narrow is
      // still treated as a line, not a resonance, so nothing else changes.
      if (freq >= 90 && freq <= Math.max(5000, maxF4) && bw > 0 && bw < 600) {
        formants.push({ freq, bw, narrow: bw <= F1_LOCK_MAX_BW_HZ });
      }
    }

    formants.sort((lhs, rhs) => lhs.freq - rhs.freq);

    // Slot assignment over the admitted poles. Factored into a function only so it can be run
    // TWICE over the SAME pole list — see `assignRhotic` below. The expensive work (the LPC
    // solve and the root find) has already happened; a second pass over at most a dozen poles
    // costs nothing measurable, which is why this is not a second solve.
    const assign = (f3FloorHz) => {
      let f1 = 0, f2 = 0, f3 = 0, f4 = 0;
      let f1Bw = 999, f2Bw = 999, f3Bw = 0, f4Bw = 0;
      // The admission bands stay in Hz and are NOT scaled with the ceiling. They are physical
      // bounds on where an adult formant can be, and the ceiling already truncates from above by
      // construction — a root cannot sit past the resampled Nyquist, which is the ceiling itself.
      // Scaling them would make the same voice admissible at one ceiling and not at another,
      // which would corrupt the multi-ceiling comparison the search depends on.
      const minSep = 200;
      for (const fm of formants) {
        const narrowF2 = this.multiCeiling && f1 && !f2 && fm.freq >= 600
          && fm.freq <= 3500 && fm.freq > f1 + minSep;
        if (fm.narrow && !narrowF2 && !(f1 === 0 && fm.freq >= 150 && fm.freq <= 1200)) continue;
        if (f1 === 0 && fm.freq >= 150 && fm.freq <= 1200) {
          f1 = fm.freq; f1Bw = fm.bw;
        } else if (f2 === 0 && fm.freq >= 600 && fm.freq <= 3500 && fm.freq > f1 + minSep) {
          f2 = fm.freq; f2Bw = fm.bw;
        } else if (f3 === 0 && fm.freq >= f3FloorHz && fm.freq <= 4500 && fm.freq > f2 + minSep) {
          f3 = fm.freq; f3Bw = fm.bw;
        } else if (f3 > 0 && f4 === 0 && fm.freq >= 3000 && fm.freq <= maxF4
                 && fm.freq > f3 + minSep && fm.bw < F4_MAX_BW_HZ) {
        // --- F4 (docs/RESONANCE_REDESIGN.md §1.6, §5) ---
        // F4 sits inside the band this path already analyses -- after 4x decimation the
        // anti-alias cutoff is 0.45*11025 ~= 4961 Hz and the order-13 model carries 6 pole
        // pairs -- but nothing was reading it out. This branch is purely additive: it runs
        // only after F3 has been assigned, over poles the loop above had already discarded,
        // so F1/F2/F3 and the confidence built from them are what they were.
        //
        // Two conditions beyond the F1-F3 pattern, because a wrong F4 is worse than no F4:
        // F3 and F4 carry the scale regression between them. The ceiling stays
        // below the anti-alias corner so a pole parked on the filter skirt cannot be read as
        // a formant, and the bandwidth bound is tighter than the generic 600 Hz admission
        // limit because broad spurious poles collect in exactly this band.
          f4 = fm.freq; f4Bw = fm.bw;
        }
      }
      return { f1, f2, f3, f4, f1Bw, f2Bw, f3Bw, f4Bw };
    };

    // v1's assignment, with the F3 floor it has always had.
    const slots = assign(F3_FLOOR_HZ);
    const { f1, f2, f3, f4 } = slots;
    const { f1Bw, f2Bw, f3Bw, f4Bw } = slots;

    // --- RHOTIC-CAPABLE ASSIGNMENT, for the canonical path only ---------------------------
    // A 2000 Hz floor on F3 cannot see a rhotic. Peterson & Barney's adult-male /ɝ/ has
    // F3 = 1690 Hz — a rhotic constriction lowers F3 by ~800 Hz, which is the entire reason
    // /ɝ/ is the most isolated vowel in the residual space (§5's Phase 2 entry) — so the one
    // vowel Phase 3 inherited the job of reaching is the one the extractor structurally cannot
    // resolve an F3 for. Measured on the Rainbow Passage before this existed: the lowest F3 the
    // canonical path ever reported was 2091 Hz, and ρ never came within 6% of the rhotic
    // threshold, so the rhotic rule fired on 0 frames of connected speech while working
    // perfectly on the P&B norms it was derived from.
    //
    // The lower floor is NOT applied to v1: v1's displayed output may not move, and this would
    // move it. It is a second assignment over the pole list the solve already produced, so the
    // real-time cost is a loop over a dozen numbers rather than another LPC.
    const rhoticSlots = assign(F3_RHOTIC_FLOOR_HZ);

    const nFound = (f1 > 0 ? 1 : 0) + (f2 > 0 ? 1 : 0) + (f3 > 0 ? 1 : 0);
    let bwScore = 0;
    if (f1 > 0) bwScore += Math.max(0, 1 - f1Bw / 400);
    if (f2 > 0) bwScore += Math.max(0, 1 - f2Bw / 400);
    bwScore = nFound > 0 ? bwScore / Math.min(2, nFound) : 0;

    return {
      coefficients: a.slice(0, order + 1), modelRate: dsRate,
      structure: (nFound / 3) * bwScore * (converged ? 1 : 0.5),
      measured: [f1, f2, f3, f4],
      measuredRhotic: [rhoticSlots.f1, rhoticSlots.f2, rhoticSlots.f3, rhoticSlots.f4],
      bandwidths: [f1Bw < 999 ? f1Bw : 0, f2Bw < 999 ? f2Bw : 0, f3Bw, f4Bw],
      // The rhotic-capable assignment and its bandwidths, for the canonical path.
      bandwidthsRhotic: [rhoticSlots.f1Bw < 999 ? rhoticSlots.f1Bw : 0,
        rhoticSlots.f2Bw < 999 ? rhoticSlots.f2Bw : 0, rhoticSlots.f3Bw, rhoticSlots.f4Bw],
      modelResidual,
      averaged,
      converged,
      ceilingHz,
    };
  }

  // Durand-Kerner root finding for LPC polynomial
  // Finds all roots of z^n - a[1]z^(n-1) - a[2]z^(n-2) - ... - a[n] = 0
  _findLPCRoots(a, order) {
    const rootsRe = this._getBuffer('lpcRootsRe', Float64Array, order);
    const rootsIm = this._getBuffer('lpcRootsIm', Float64Array, order);

    // Deterministic seeding. This used to jitter the start radius with Math.random(), which
    // made the app's most precise formant estimator non-reproducible: the same audio frame
    // could yield different F1/F2/F3 from one run to the next, and neither the golden harness
    // nor a user comparing two takes could tell a real change from re-seeding noise. Durand-
    // Kerner only needs the initial points to be distinct and off the real axis, so a fixed
    // irrational-angle spiral serves the same purpose reproducibly.
    const PHI = 0.6180339887498949; // golden ratio conjugate — spreads radii without repeating
    for (let k = 0; k < order; k++) {
      const angle = 2 * Math.PI * (k + 0.5) / order;
      const radius = 0.9 + 0.05 * (((k + 1) * PHI) % 1);
      rootsRe[k] = radius * Math.cos(angle);
      rootsIm[k] = radius * Math.sin(angle);
    }

    let converged = false;
    for (let iter = 0; iter < 50; iter++) {
      let maxDelta = 0;
      for (let k = 0; k < order; k++) {
        const zRe = rootsRe[k];
        const zIm = rootsIm[k];

        let pRe = 1;
        let pIm = 0;
        for (let j = 1; j <= order; j++) {
          const nextRe = pRe * zRe - pIm * zIm;
          const nextIm = pRe * zIm + pIm * zRe;
          pRe = nextRe - a[j];
          pIm = nextIm;
        }

        let prodRe = 1;
        let prodIm = 0;
        for (let j = 0; j < order; j++) {
          if (j === k) continue;
          const dRe = zRe - rootsRe[j];
          const dIm = zIm - rootsIm[j];
          const nextProdRe = prodRe * dRe - prodIm * dIm;
          const nextProdIm = prodRe * dIm + prodIm * dRe;
          prodRe = nextProdRe;
          prodIm = nextProdIm;
        }

        const denom = prodRe * prodRe + prodIm * prodIm + 1e-30;
        const deltaRe = (pRe * prodRe + pIm * prodIm) / denom;
        const deltaIm = (pIm * prodRe - pRe * prodIm) / denom;
        rootsRe[k] = zRe - deltaRe;
        rootsIm[k] = zIm - deltaIm;
        maxDelta = Math.max(maxDelta, Math.hypot(deltaRe, deltaIm));
      }
      if (maxDelta < 1e-8) { converged = true; break; }
    }

    // Report convergence instead of silently returning half-solved roots. A polynomial the
    // solver did not finish gives formant frequencies and bandwidths that are not the LPC
    // model's — treating them as equal to a converged solve is how a confident-looking
    // number gets built on nothing.
    return { rootsRe, rootsIm, converged };
  }
}

// A few widely spaced lines can have an excellent F0 and generate several
// convincing poles. Ask for a neighboring pair of lower harmonics too.
export function adjacentHarmonics(magnitude, pitch, noise, binHz) {
  let previous = false;
  for (let k = 1; k <= 6; k++) {
    // With a background profile, check the actual line. A strong
    // harmonic one pitch away can spill into a wide formant band.
    const snr = noise
      ? formantBandSnrDb(magnitude, noise, k * pitch, binHz, Math.min(0.22 * pitch, 25))
      : Infinity;
    const current = snr === Infinity
      ? supportedFormantBand(magnitude, k * pitch, pitch, binHz) : snr >= 6;
    if (current && previous) return true;
    previous = current;
  }
  return false;
}
