// Shared capture replay for the word and continuous speech comparisons.
import { REVIEW_SAMPLE_RATE as RATE } from '../recording-analysis.js';
import { measuredPitch, measuredResonance } from '../live-feedback.js';
import { resample } from './real-audio-benchmark.mjs';
import { analyzerFor } from './frame-validity.mjs';

export function quantile(values, q = 0.5) {
  const numbers = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!numbers.length) return null;
  const x = q * (numbers.length - 1), lo = Math.floor(x);
  return numbers[lo] + (numbers[Math.ceil(x)] - numbers[lo]) * (x - lo);
}

// Keep word boundaries invisible to the analyzer. Feed the exact same
// signals as in recorded mode, upsampled to the live capture rate.
export async function replayLive({ signal, calibrationNoise }) {
  const rate = 44100;
  const room = calibrationNoise && resample(calibrationNoise, RATE, rate);
  const { a, advance, sampleRate, window, hop } = await analyzerFor(room, { capture: true });
  if (sampleRate !== rate) throw new Error('Unexpected capture replay rate');
  const audio = resample(signal, RATE, rate);
  const pitchTrack = [], spacingTrack = [];
  const stepSec = hop / rate;
  for (let i = 0; i + window <= audio.length; i += hop) {
    advance(audio, i, stepSec);
    // Read the indicators at the instant this frame was delivered. A
    // held position on screen does not supply a new measurement.
    pitchTrack.push(measuredPitch(a, a.lastAnalysisAt));
    spacingTrack.push(measuredResonance(a, a.lastAnalysisAt) == null ? null : a.formantScaleHz);
  }
  const voiced = pitchTrack.filter(hz => hz > 0).length;
  const spacing = spacingTrack.filter(hz => hz > 0);
  return {
    pitchTrack, spacingTrack, stepSec,
    // Nominal centers of the two input windows. Do not subtract any
    // additional time for tracking or pooling once a fit is made.
    startSec: window / (2 * rate), pitchStartSec: window / rate - 0.014,
    coverage: voiced ? spacing.length / voiced : 0,
    resonance: { spacingHz: quantile(spacing) },
  };
}
