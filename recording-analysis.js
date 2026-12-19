// Independent review of decoded mono audio. No microphone, playback clock,
// UI state, or samples from another take enter this calculation.
import { clippedWindow } from './audio-capture.js';
import { Spectrum } from './audio-spectrum.js';
import { estimatePitchYin } from './pitch-estimator.js';
import { LpcEstimator, hasRhoticBand, supportedFormantBand } from './formant-estimator.js';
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
function quietSpectrum(samples, frames, spectrum) {
  const powers = [];
  for (let i = 0; i < frames; i += 3) {
    const start = i * HOP;
    let power = 0;
    for (let j = start; j < start + FRAME; j++) power += samples[j] ** 2;
    if (Number.isFinite(power) && power > 1e-10) powers.push({ power, start });
  }
  if (powers.length < 15) return null;
  powers.sort((a, b) => a.power - b.power);
  const floor = powers[Math.floor(0.85 * powers.length)].power * 0.04; // ~14 dB separation
  const quiet = powers.slice(0, Math.min(40, Math.ceil(0.15 * powers.length)))
    .filter(frame => frame.power < floor);
  if (quiet.length < 3) return null;
  const noise = new Float64Array(FRAME / 2);
  for (const { start } of quiet) {
    spectrum.transform(samples, start);
    for (let i = 0; i < noise.length; i++) noise[i] += spectrum.magnitude[i] ** 2;
  }
  for (let i = 0; i < noise.length; i++) noise[i] = Math.sqrt(noise[i] / quiet.length);
  return noise;
}

// A moving F0 spreads energy between bins. A band clearly above the
// background may corroborate a pole even when the harmonics move. Without
// a usable background sample, require direct harmonic evidence instead.
function supportedBand(magnitude, noise, frequency, pitch) {
  if (noise) {
    const snr = formantBandSnrDb(magnitude, noise, frequency, BIN_HZ, 170);
    if (snr < 2) return false;
    if (Number.isFinite(snr) && snr >= 8) return true;
  }
  return supportedFormantBand(magnitude, frequency, pitch, BIN_HZ);
}

function estimateScale(solver, samples, pitch, magnitudes, ceilings, noise) {
  const fits = [], full = [];
  for (const ceiling of ceilings) {
    const r = solver.measure(samples, REVIEW_SAMPLE_RATE, ceiling);
    if (!r?.converged || hasRhoticBand(r)) continue;
    const { valid, accepted } = frameValidity(r.measured, {
      bandwidths: r.bandwidths, residual: r.modelResidual,
    });
    const [f1, f2, f3, f4] = accepted;
    if (!valid || !f1 || !f2 || !f3 || !supportedBand(magnitudes, noise, f3, pitch)) continue;
    if (f4 && !supportedBand(magnitudes, noise, f4, pitch)) accepted[3] = 0;
    // Very wide F1-to-F2 gaps (e.g. a close front vowel) make a
    // three-pole spacing fit particularly sensitive to a missing F4.
    if (!accepted[3] && f2 > 5 * f1) continue;
    const fit = fitFormantScale(accepted);
    if (!(fit.fitQuality > 0)) continue;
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

function supportedNeighbor(series, i, tolerance) {
  return close(series[i], series[i - 1], tolerance) || close(series[i], series[i + 1], tolerance);
}

function summarize(pitches, scales, hasF4, clipped, duration, ceilingHz, span) {
  let withF4 = 0;
  const hz = [], delta = [], pairedPitch = [];
  const pitchTrack = new Float32Array(pitches.length);
  const spacingTrack = new Float32Array(pitches.length);
  for (let i = 0; i < pitches.length; i++) {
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
  return {
    duration, pitch, resonance, voicedSec, supportedSec, coverage,
    clippedSec: clipped * STEP,
    metricVersion: RESONANCE_METRIC_VERSION, span, ceilingHz,
    reason: resonance ? 'ok' : clipped * STEP > duration * 0.1 ? 'clipped'
      : !pitch ? 'no-voice' : voicedSec < MIN_FORMANT_SEC ? 'short' : 'uncertain',
    stepSec: STEP, startSec: FRAME / (2 * REVIEW_SAMPLE_RATE), pitchTrack, spacingTrack,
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
  const lpc = new LpcEstimator({ multiCeiling: true });
  const yin = {};
  const ceilings = [...LPC_CEILING_CANDIDATES_HZ]
    .sort((a, b) => Math.abs(a - ceilingHz) - Math.abs(b - ceilingHz)).slice(0, 3);
  const noise = quietSpectrum(samples, frames, spectrum);
  let clipped = 0;
  for (let i = 0; i < frames; i++) {
    if (checkpoint && i % 32 === 0) await checkpoint(i / frames);
    const pos = i * HOP;
    const frame = samples.subarray(pos, pos + FRAME);
    if (clippedWindow(frame)) { clipped++; continue; }
    // YIN uses the newest part of its input. Center it on the vowel LPC sees.
    const { hz, confidence } = estimatePitchYin(frame.subarray(0, FRAME / 2 + Math.round(0.016 * REVIEW_SAMPLE_RATE)), {
      sampleRate: REVIEW_SAMPLE_RATE, workspace: yin, minRms: 0.0003,
    });
    if (!hz) continue;
    pitches[i] = hz;
    if (confidence < 0.5) continue;
    spectrum.transform(frame);
    const estimate = estimateScale(lpc, frame, hz, spectrum.magnitude, ceilings, noise);
    if (estimate) {
      scales[i] = estimate.hz;
      hasF4[i] = Number(estimate.hasF4);
    }
  }
  return summarize(pitches, scales, hasF4, clipped, duration, ceilingHz, span);
}
