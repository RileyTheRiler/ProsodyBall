// Independent review of decoded mono audio. No microphone, playback clock,
// UI state, or samples from another take enter this calculation.
import { clippedWindow } from './audio-capture.js';
import { bandPower, Spectrum, spectralPeakHz } from './audio-spectrum.js';
import { dominantMains, isolatedMains, mainsFilter } from './mains-rejection.js';
import { estimatePitchYin } from './pitch-estimator.js';
import {
  LpcEstimator, adjacentHarmonics, F3_FLOOR_HZ, ambiguousUpperAssignment, hasRhoticBand, supportedFormantBand,
} from './formant-estimator.js';
import {
  fitFormantScale, frameValidity, formantBandSnrDb, LPC_CEILING_CANDIDATES_HZ,
  LPC_DEFAULT_CEILING_HZ, resonanceAbsoluteV2,
} from './dsp-utils.js';
import { RESONANCE_POPULATION_SPAN, RESONANCE_METRIC_VERSION, resonanceControl } from './resonance-metric.js';

// Decode to a single rate in OfflineAudioContext. This preserves the LPC
// search band and bounds the mono working set to about 51 MiB for ten minutes.
export const REVIEW_SAMPLE_RATE = 22050;
const FRAME = 2048; // same duration as 4096 at 44.1 kHz
const HOP = 441;    // 20 ms, including at the very end of long recordings
const STEP = HOP / REVIEW_SAMPLE_RATE;
const BIN_HZ = REVIEW_SAMPLE_RATE / FRAME;
const MIN_PITCH_SEC = 0.16;
const MIN_FORMANT_SEC = 0.32;
const MIN_COVERAGE = 0.12;

function quantile(sorted, q) {
  const x = q * (sorted.length - 1);
  const lo = Math.floor(x);
  const hi = Math.ceil(x);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo);
}

const ascending = (a, b) => a - b;
const close = (a, b, tolerance) => a > 0 && b > 0 && Math.abs(a - b) <= tolerance * (a + b) / 2;

// A clip may include a pause, or it may be one continuous vowel. Use
// quiet, non-silent windows only when there is a clear level difference.
// A steady hold must never be treated as its own ambient noise profile.
async function quietSpectrum(samples, frames, spectrum, checkpoint) {
  const powers = [];
  for (let i = 0; i < frames; i += 3) {
    if (checkpoint && i % 384 === 0) await checkpoint(0.02 * i / frames);
    const start = i * HOP;
    // An overloaded passage must not raise the reference level and
    // reclassify the rest of the recording as room sound.
    if (clippedWindow(samples.subarray(start, start + FRAME))) continue;
    spectrum.transform(samples, start);
    let power = 0;
    for (let j = Math.ceil(150 / BIN_HZ); j <= 3500 / BIN_HZ; j++) power += spectrum.magnitude[j] ** 2;
    if (Number.isFinite(power) && power > 1e-10) powers.push({ power, start });
  }
  if (powers.length < 15) return null;
  powers.sort((a, b) => a.power - b.power);
  const floor = powers[Math.floor(0.85 * powers.length)].power * 0.04; // ~14 dB separation
  // A softer vowel or a distant second speaker may fill the quietest
  // part of a recording. Reject a pitched candidate before averaging,
  // using the same time alignment and voice floor as the track below.
  const yin = {};
  const candidates = Math.min(40, Math.ceil(0.15 * powers.length));
  const quiet = [];
  for (let i = 0; i < candidates && powers[i].power < floor; i++) {
    if (checkpoint && i % 4 === 0) await checkpoint(0.02 + 0.01 * i / candidates);
    const { start } = powers[i];
    const { hz } = framePitch(samples.subarray(start, start + FRAME), yin);
    if (!hz) quiet.push(powers[i]);
    else if (hz < 70) {
      spectrum.transform(samples, start);
      // A strong mains line can itself pass the periodicity test.
      if (dominantMains(spectrum.magnitude, BIN_HZ)) quiet.push(powers[i]);
    }
  }
  if (quiet.length < 3) return null;
  const noise = new Float64Array(FRAME / 2);
  for (const { start } of quiet) {
    spectrum.transform(samples, start);
    for (let i = 0; i < noise.length; i++) noise[i] += spectrum.magnitude[i] ** 2;
  }
  for (let i = 0; i < noise.length; i++) noise[i] = Math.sqrt(noise[i] / quiet.length);
  return noise;
}

function framePitch(frame, workspace) {
  // YIN uses the newest part of its input. Center it on the vowel LPC sees.
  return estimatePitchYin(frame.subarray(0, FRAME / 2 + Math.round(0.016 * REVIEW_SAMPLE_RATE)), {
    sampleRate: REVIEW_SAMPLE_RATE, workspace, minRms: 0.0003,
  });
}

// Aperiodic airflow can obscure the waveform period even with a stable
// low harmonic series. Use this only for sustained, otherwise unvoiced
// sections. A spectral line by itself is never enough to create a reading.
function weakSource(mag) {
  for (let i = Math.ceil(85 / BIN_HZ); i <= 400 / BIN_HZ; i++) {
    if (!(mag[i] > 1e-5 && mag[i] >= mag[i-1] && mag[i] > mag[i+1])) continue;
    const f = spectralPeakHz(mag, i, BIN_HZ);
    const fundamental = power(mag, f, 18);
    if (fundamental < 5 * (power(mag, f - 48, 18) + power(mag, f + 48, 18))) continue;
    let count = 0;
    for (let k = 2; k <= 4; k++) {
      const line = power(mag, f*k, 20);
      if (line > fundamental * 0.025 &&
          line > 1.5 * (power(mag, f*k - 50, 20) + power(mag, f*k + 50, 20))) count++;
    }
    if (count >= 1) return f;
  }
  return 0;
}

// Smoothed local power compared with the two flanks, in a narrow
// search around a measured pole. Only used with independent LPC votes.
function prominent(mag, f) {
  for (let offset = -120; offset <= 120; offset += 40) {
    const peak = f + offset;
    const mid = power(mag, peak, 90);
    const left = power(mag, peak - 300, 90), right = power(mag, peak + 300, 90);
    if (mid > 1e-12 && mid > Math.max(left, right) && mid > 10 ** 0.4 * Math.sqrt(left * right)) return true;
  }
  return false;
}

function airyScale(solvers, frame, mag, pitch) {
  const votes = [];
  for (const {lpc, ceiling} of solvers) {
    const result = lpc.prepareRecording(frame, REVIEW_SAMPLE_RATE, ceiling)?.();
    if (!result?.converged || hasRhoticBand(result) || ambiguousUpperAssignment(result)) continue;
    const {valid, accepted} = frameValidity(result.measured, {
      bandwidths: result.bandwidths, residual: result.modelResidual,
    });
    if (!valid || !accepted.every((f, i) => f > 3 * result.bandwidths[i])) continue;
    if (!accepted.slice(1).every(f => supportedFormantBand(mag, f, pitch, BIN_HZ) || prominent(mag, f))) continue;
    const fit = fitFormantScale(accepted, { scaleTolerance: true });
    if (fit.fitQuality > 0) votes.push(fit.deltaF);
  }
  votes.sort(ascending);
  if (votes.length < 2) return 0;
  const mid = quantile(votes, 0.5);
  return votes.filter(v => close(v, mid, 0.02)).length >= 2 ? mid : 0;
}

// A moving F0 spreads energy between bins. A band clearly above the
// background may corroborate a pole even when the harmonics move. Without
// a usable background sample, require direct harmonic evidence instead.
function supportedBand(magnitude, noise, frequency, pitch) {
  if (noise) {
    const snr = formantBandSnrDb(magnitude, noise, frequency, BIN_HZ, 170);
    if (snr < 2) return false;
    if (Number.isFinite(snr) && snr >= 5) return true;
  }
  return supportedFormantBand(magnitude, frequency, pitch, BIN_HZ);
}

function power(magnitude, frequency, radius = 170) {
  return bandPower(magnitude, frequency, radius, BIN_HZ);
}

// At very low power a harmonic can be just the fading tail of a lower
// resonance. Look for either a rise or a shoulder in the local envelope.
function hasShoulder(magnitude, frequency, pitch) {
  const center = Math.round(frequency / pitch) * pitch;
  const before = power(magnitude, center - pitch, pitch / 2);
  const here = power(magnitude, center, pitch / 2);
  const after = power(magnitude, center + pitch, pitch / 2);
  return here >= before || after >= here || here * here >= 4 * before * after;
}

// A broad peak can split into two neighboring harmonics and shift all
// later assignments. The 25% tolerance around one harmonic step is an
// engineering guard.
function unresolved(gap, a, b, pitch) {
  return gap < 1.25 * pitch && Math.max(a, b) >= 0.75 * pitch;
}

function fitCeilings(models, pitch, magnitudes, noise, totalPower, reducedOrder, weighted = false) {
  const fits = [], full = [];
  const options = { reducedOrder, weightHz: weighted ? pitch : 0 };
  for (const model of models) {
    const r = model?.(options);
    if (!r?.converged || hasRhoticBand(r)) continue;
    // With a low alternative F3 the standard slots can be shifted by
    // one. Above that boundary allow cross-ceiling agreement to resolve
    // ambiguity, but keep the stricter absolute residual limit.
    const ambiguous = ambiguousUpperAssignment(r);
    if (ambiguous && r.measuredRhotic[2] < F3_FLOOR_HZ) continue;
    const { valid, accepted } = frameValidity(r.measured, {
      bandwidths: r.bandwidths, residual: r.modelResidual,
    });
    const [f1, f2, f3, f4] = accepted;
    if (!valid || !f1 || !f2 || !f3) continue;
    const [b1, b2, b3] = r.bandwidths;
    if (unresolved(f2 - f1, b1, b2, pitch) || unresolved(f3 - f2, b2, b3, pitch)) continue;
    if (!supportedBand(magnitudes, noise, f2, pitch)
        || !supportedBand(magnitudes, noise, f3, pitch)) continue;
    // Without a background sample, a weak second or third harmonic
    // can masquerade as F2 and push the real F2 into the F3 slot.
    // At high pitch a fixed 170 Hz band can miss both adjacent harmonics.
    // Include the nearest harmonic for the energy check. The independent
    // spectral support and model agreement requirements still apply.
    const strongF2 = power(magnitudes, f2, Math.max(170, pitch / 2)) >= totalPower * 0.01;
    if (!noise && f2 < 3.5 * pitch && !strongF2
        && !hasShoulder(magnitudes, f2, pitch)) continue;
    const p3 = power(magnitudes, f3);
    if (!noise && p3 < totalPower * 1e-7) continue;
    if (p3 < totalPower * 1e-4 && !hasShoulder(magnitudes, f3, pitch)) continue;
    // If the apparent F4 lies 30 dB below F3, do not let that weak tail
    // dominate the scale fit. Recheck the ordinary three-formant rules.
    if (f4 && (!supportedBand(magnitudes, noise, f4, pitch)
        || power(magnitudes, f4) < p3 * 1e-3)) accepted[3] = 0;
    // Very wide F1-to-F2 gaps (e.g. a close front vowel) make a
    // three-pole spacing fit particularly sensitive to a missing F4.
    if (!accepted[3] && f2 > 5 * f1) continue;
    // With neither a room spectrum nor F4 to corroborate a three-peak
    // fit, reject a diffuse F1 (Q < 2) or a broad F2 close to a neighbor.
    // Near the first few harmonics, a strong F1 tail can look like F2.
    // Require a shoulder there unless the second peak is very narrow.
    if (!noise && !accepted[3]) {
      if (2 * b1 > f1 || 2 * b2 >= Math.min(f3 - f2, f2 - f1)) continue;
      if (f2 < 3 * pitch && 4 * b2 > pitch && !hasShoulder(magnitudes, f2, pitch)) continue;
    }
    // A split low peak can create a convincing but spurious fourth
    // formant. Check both lower peaks even when a fourth was found.
    // When fewer than two harmonics reach F1 its bandwidth is less useful.
    // In that case require a supported F4 and a strong, separated F2.
    const separation = f2 - f1;
    const resolved = accepted[3] && f1 < 2 * pitch && strongF2 &&
      separation > Math.max(b1, b2, 1.25 * pitch);
    if (!resolved && separation < 2 * Math.max(b1, b2)) {
      if (3 * b1 > f1 || 3 * b2 > f2) continue;
      if (!noise && f3 - f2 > 3 * separation) continue;
    }
    const fit = fitFormantScale(accepted, { scaleTolerance: !ambiguous });
    if (!(fit.fitQuality > 0)) continue;
    // Without a room sample or F4, a weighted retry that depends on
    // a very weak F3 (below -50 dB) also needs a good spacing fit.
    if (weighted && !noise && !accepted[3] && p3 < totalPower * 1e-5 && fit.fitQuality < 0.5) continue;
    fits.push(fit.deltaF);
    if (accepted[3]) full.push(fit.deltaF);
  }
  // Prefer two corroborated four-pole estimates. Otherwise seek a
  // consensus around the median. No setting borrows a missing formant.
  if (fits.length < 2) return null;
  const values = full.length >= 2 ? full : fits;
  values.sort(ascending);
  const mid = quantile(values, 0.5);
  const agrees = values.filter(f => close(f, mid, values.length === 2 ? 0.025 : 0.05));
  return agrees.length < 2 ? null : { hz: quantile(agrees, 0.5), hasF4: values === full };
}

function estimateScale(solvers, samples, pitch, magnitudes, noise, alreadyWindowed) {
  if (!adjacentHarmonics(magnitudes, pitch, noise, BIN_HZ)) return null;
  let totalPower = 0;
  for (let i = 1; i < magnitudes.length; i++) totalPower += magnitudes[i] ** 2;
  const models = solvers.map(({ lpc, ceiling }) => lpc.prepareRecording(samples, REVIEW_SAMPLE_RATE, ceiling, { alreadyWindowed }));
  const first = fitCeilings(models, pitch, magnitudes, noise, totalPower, false);
  if (first?.hasF4) return first;
  // Retry with one fewer pole pair. Each order must independently agree
  // across ceilings. Never pool votes or borrow poles between orders.
  const second = fitCeilings(models, pitch, magnitudes, noise, totalPower, true);
  if (second?.hasF4) return second;
  // With no corroborated fourth formant, a source harmonic can easily
  // take the place of a formant. Retry with less weight on likely
  // excitation peaks. Each new model needs its own ceiling consensus.
  const retry = fitCeilings(models, pitch, magnitudes, noise, totalPower, false, true);
  if (retry?.hasF4) return retry;
  const lower = fitCeilings(models, pitch, magnitudes, noise, totalPower, true, true);
  if (retry || lower) return lower?.hasF4 ? lower : retry ?? lower;
  // Excitation timing can be unreliable in noise. Keep an ordinary
  // three-formant result only with cross-order agreement. Without a room
  // profile require tighter agreement in addition to the harmonic checks.
  return first && second && close(first.hz, second.hz, noise ? 0.025 : 0.015) ? first : null;
}

function supportedNeighbor(series, i, tolerance) {
  return close(series[i], series[i - 1], tolerance) || close(series[i], series[i + 1], tolerance);
}

// An optional comparison of user-selected single vowels. Use only the
// middle of the voiced interval and one type of support on both sides.
// These practice thresholds cannot establish that two vowels match.
export function steadyHoldSummary(pitchTrack, spacingTrack, hasF4, clipped) {
  if (clipped) return { reason: 'clipped' };
  const start = pitchTrack.findIndex(hz => hz > 0);
  let end = pitchTrack.length;
  while (end > 0 && !pitchTrack[end - 1]) end--;
  if (start < 0 || (end - start) * STEP < 0.5) return { reason: 'short' };
  const trim = Math.floor(Math.min(0.15 / STEP, (end - start) * 0.1));
  const lower = start + trim, upper = end - trim;
  let fourth = 0;
  for (let i = lower; i < upper; i++) {
    if (spacingTrack[i] > 0 && hasF4[i]) fourth++;
  }
  const useFourth = fourth >= 0.5 * (upper - lower);
  const pitches = [], spacing = [];
  let gap = 0;
  for (let i = lower; i < upper; i++) {
    if (!(pitchTrack[i] > 0 && spacingTrack[i] > 0) || !!hasF4[i] !== useFourth) {
      if (++gap * STEP > 0.15) return { reason: 'gap' };
      continue;
    }
    gap = 0;
    pitches.push(pitchTrack[i]);
    spacing.push(spacingTrack[i]);
  }
  if (spacing.length * STEP < 0.4 || spacing.length < 0.70 * (upper - lower)) return { reason: 'coverage' };
  pitches.sort(ascending);
  spacing.sort(ascending);
  if (12 * Math.log2(quantile(pitches, 0.9) / quantile(pitches, 0.1)) > 2) return { reason: 'pitch' };
  const lowHz = quantile(spacing, 0.25), highHz = quantile(spacing, 0.75);
  if (highHz / lowHz > 1.05) return { reason: 'spacing' };
  return {
    reason: 'ok', pitchHz: quantile(pitches, 0.5), spacingHz: quantile(spacing, 0.5),
    lowHz, highHz, useFourth, supportedSec: spacing.length * STEP,
  };
}

function summarize({ pitches, scales, hasF4, overloaded }, duration, ceilingHz, span) {
  let withF4 = 0, clipped = 0;
  const hz = [], delta = [], pairedPitch = [];
  const pitchTrack = new Float32Array(pitches.length);
  const spacingTrack = new Float32Array(pitches.length);
  for (let i = 0; i < pitches.length; i++) {
    clipped += overloaded[i];
    // Suppress isolated octave slips and single-frame peaks without drawing
    // across missing audio. Zero only denotes a gap in a positive-Hz track.
    if (!supportedNeighbor(pitches, i, 0.14)) continue;
    pitchTrack[i] = pitches[i];
    hz.push(pitches[i]);
    if (!supportedNeighbor(scales, i, 0.06)) continue;
    spacingTrack[i] = scales[i];
    delta.push(scales[i]);
    withF4 += hasF4[i];
    pairedPitch.push(pitches[i]);
  }
  hz.sort(ascending);
  delta.sort(ascending);
  pairedPitch.sort(ascending);
  const voicedSec = hz.length * STEP;
  const supportedSec = delta.length * STEP;
  const coverage = hz.length ? delta.length / hz.length : 0;
  const pitch = voicedSec >= MIN_PITCH_SEC ? {
    medianHz: quantile(hz, 0.5), lowHz: quantile(hz, 0.1), highHz: quantile(hz, 0.9),
  } : null;
  const enough = pitch && supportedSec >= MIN_FORMANT_SEC && coverage >= MIN_COVERAGE;
  const spacingHz = enough ? quantile(delta, 0.5) : null;
  const resonance = enough ? {
    spacingHz, lowHz: quantile(delta, 0.25), highHz: quantile(delta, 0.75),
    pairedPitchHz: quantile(pairedPitch, 0.5), fourFormantSec: withF4 * STEP,
    control: resonanceControl(resonanceAbsoluteV2(spacingHz), span),
  } : null;
  if (!resonance) spacingTrack.fill(0);
  if (!pitch) pitchTrack.fill(0);
  const hold = steadyHoldSummary(pitchTrack, spacingTrack, hasF4, clipped);
  return {
    duration, pitch, resonance, hold, voicedSec, supportedSec, coverage,
    clippedSec: clipped * STEP,
    metricVersion: RESONANCE_METRIC_VERSION, span, ceilingHz,
    reason: resonance ? 'ok' : clipped * STEP > duration * 0.1 ? 'clipped'
      : !pitch ? 'no-voice' : voicedSec < MIN_FORMANT_SEC ? 'short' : 'uncertain',
    stepSec: STEP, startSec: FRAME / (2 * REVIEW_SAMPLE_RATE), pitchTrack, spacingTrack,
  };
}

// Keep the original frame grid. A section gets only full analysis windows
// contained inside its bounds. Recheck local neighbors and coverage, even
// if the full recording had too little evidence to show a spacing track.
// Room noise is still estimated from quiet portions of the original clip.
export function analyzeSection(whole, from, to) {
  const start = Math.round(from * REVIEW_SAMPLE_RATE);
  const end = Math.round(to * REVIEW_SAMPLE_RATE);
  if (!whole?.evidence || !Number.isFinite(from) || !Number.isFinite(to) ||
      start < 0 || end > Math.round(whole.duration * REVIEW_SAMPLE_RATE) || start >= end) {
    throw new RangeError('Choose a start and end within the recording.');
  }
  const first = Math.ceil(start / HOP);
  const last = Math.max(first, Math.floor((end - FRAME) / HOP) + 1);
  const evidence = {};
  for (const [key, series] of Object.entries(whole.evidence)) evidence[key] = series.subarray(first, last);
  const result = summarize(evidence, (end - start) / REVIEW_SAMPLE_RATE, whole.ceilingHz, whole.span);
  return {
    ...result, channel: whole.channel, channels: whole.channels, channelChoice: whole.channelChoice,
    lowTone: whole.lowTone,
    fromSec: start / REVIEW_SAMPLE_RATE, toSec: end / REVIEW_SAMPLE_RATE,
    startSec: (first * HOP + FRAME / 2 - start) / REVIEW_SAMPLE_RATE,
  };
}

// The caller supplies an optional checkpoint for cooperative main-thread
// fallback on browsers without module workers. All results use sample time.
export async function analyzeRecording(samples, {
  ceilingHz = LPC_DEFAULT_CEILING_HZ, span = RESONANCE_POPULATION_SPAN,
} = {}, checkpoint) {
  if (!LPC_CEILING_CANDIDATES_HZ.includes(ceilingHz)) ceilingHz = LPC_DEFAULT_CEILING_HZ;
  if (!span || !Number.isFinite(span.min) || !Number.isFinite(span.max) || span.min >= span.max) {
    span = RESONANCE_POPULATION_SPAN;
  }
  const duration = samples.length / REVIEW_SAMPLE_RATE;
  const frames = Math.max(0, 1 + Math.floor((samples.length - FRAME) / HOP));
  const pitches = new Float32Array(frames);
  const scales = new Float32Array(frames);
  const spectrum = new Spectrum(FRAME);
  const hasF4 = new Uint8Array(frames);
  const yin = {};
  const solvers = [...LPC_CEILING_CANDIDATES_HZ]
    .sort((a, b) => Math.abs(a - ceilingHz) - Math.abs(b - ceilingHz)).slice(0, 3)
    .map(ceiling => ({ ceiling, lpc: new LpcEstimator({ multiCeiling: true }) }));
  const noise = await quietSpectrum(samples, frames, spectrum, checkpoint);
  const retry = mainsFilter(noise, REVIEW_SAMPLE_RATE);
  const estimatePitch = frame => framePitch(frame, yin);
  const recovered = [];
  let isolated = 0;
  const overloaded = new Uint8Array(frames);
  for (let i = 0; i < frames; i++) {
    if (checkpoint && i % 4 === 0) await checkpoint(0.03 + 0.97 * i / frames);
    const pos = i * HOP;
    const frame = samples.subarray(pos, pos + FRAME);
    if (clippedWindow(frame)) { overloaded[i] = 1; continue; }
    const raw = estimatePitch(frame);
    if (!raw.hz && !retry) continue;
    if (retry || raw.confidence >= 0.5 || raw.hz < 70) spectrum.transform(frame);
    if (raw.hz < 70 && isolatedMains(spectrum.magnitude, noise, BIN_HZ)) {
      isolated++;
      continue;
    }
    const { hz, confidence } = retry ? retry(raw, frame, spectrum.magnitude, estimatePitch) : raw;
    if (!hz) continue;
    if (!raw.hz) recovered.push(i);
    pitches[i] = hz;
    if (confidence < 0.5) continue;
    // Only condition the model input when background energy could
    // influence the upper formants. Keep using the
    // original spectrum for every band and harmonic check.
    const noisy = noise && formantBandSnrDb(spectrum.magnitude, noise, 3400, BIN_HZ, 1400) < 15;
    const input = noisy ? spectrum.attenuateBackground(noise) : frame;
    const estimate = estimateScale(solvers, input, hz, spectrum.magnitude, noise, !!noisy);
    if (estimate) {
      scales[i] = estimate.hz;
      hasF4[i] = Number(estimate.hasF4);
    }
  }
  // A retry that found pitch where the original search found none
  // needs at least 100 ms of local agreement. Make decisions against
  // the same unpruned track so the ends of a run cannot cascade.
  const rejected = recovered.filter(i => {
    let count = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(frames - 1, i + 3); j++) {
      if (close(pitches[i], pitches[j], 0.05)) count++;
    }
    return count < 5;
  });
  for (const i of rejected) pitches[i] = scales[i] = hasF4[i] = 0;
  // Retain only sustained agreement across overlapping windows. This
  // second pass requires four independent bands before accepting a hold.
  if (!noise && frames >= 20 && !scales.some(Boolean) && pitches.filter(Boolean).length < frames * 0.5) {
    const candidates = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      if (overloaded[i]) continue;
      if (checkpoint && i % 16 === 0) await checkpoint(0.99);
      spectrum.transform(samples, i*HOP);
      candidates[i] = weakSource(spectrum.magnitude);
    }
    const votes = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      if (checkpoint && i % 8 === 0) await checkpoint(0.995);
      const hz = candidates[i];
      if (!hz) continue;
      const group = candidates.subarray(Math.max(0, i - 10), i + 11);
      if (group.filter(f => f && close(f, hz, 0.02)).length < 0.6 * group.length) continue;
      const frame = samples.subarray(i*HOP, i*HOP + FRAME);
      spectrum.transform(frame);
      const spacing = airyScale(solvers, frame, spectrum.magnitude, hz);
      if (spacing) votes[i] = spacing;
    }
    // Confirm the pitch independently of which frames resolved a spacing.
    // Require sustained four-pole agreement nearby before enabling this route.
    for (let i = 0; i < frames; i++) {
      const hz = candidates[i];
      if (!hz || (pitches[i] && !close(hz, pitches[i], .05))) continue;
      const lo = Math.max(0, i-10), hi = Math.min(frames, i+11);
      let support = 0;
      for (let j = lo; j < hi; j++) if (votes[j] && close(candidates[j], hz, .02)) support++;
      if (support >= 7) {
        pitches[i] = hz;
        scales[i] = votes[i];
        hasF4[i] = Number(!!votes[i]);
      }
    }
  }
  const evidence = { pitches, scales, hasF4, overloaded };
  return { ...summarize(evidence, duration, ceilingHz, span), evidence,
    lowTone: !!retry || isolated * STEP >= 0.3 };
}
