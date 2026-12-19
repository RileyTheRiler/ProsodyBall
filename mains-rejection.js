// A strong 50 or 60 Hz line can win the period search, especially when
// the speaker is near a multiple of that frequency. Never raise the pitch
// floor. Check the line independently and retain supporting harmonics.
import { bandPower, blackmanWindow, spectralPeakHz } from './audio-spectrum.js';
import { adjacentHarmonics } from './formant-estimator.js';

function mainsFrequency(mag, binHz) {
  if (!mag || !(binHz > 0 && binHz <= 12)) return 0;
  for (const line of [50, 60]) {
    const k = Math.floor(line / binHz);
    const i = mag[k] > mag[k + 1] ? k : k + 1;
    if (!(mag[i] > 0 && mag[i] >= mag[i-1] && mag[i] > mag[i+1])) continue;
    const f = spectralPeakHz(mag, i, binHz);
    if (Math.abs(f - line) <= 1) return f;
  }
  return 0;
}

function upperBand(mag, f, binHz) {
  // Leave the peak skirt out while including the second harmonic.
  const lo = 1.6 * f;
  return bandPower(mag, (3500 + lo) / 2, (3500 - lo) / 2, binHz);
}

export function dominantMains(mag, binHz) {
  const f = mainsFrequency(mag, binHz);
  return f && bandPower(mag, f, 18, binHz) > 4 * upperBand(mag, f, binHz) ? f : 0;
}

export function isolatedMains(mag, noise, binHz) {
  const f = mainsFrequency(mag, binHz);
  if (!f) return false;
  const line = bandPower(mag, f, 18, binHz);
  const above = upperBand(mag, f, binHz);
  if (above * 30 < line) return true;
  // Otherwise require the same line in the room, within 3 dB of
  // its level there, with less than 6 dB of additional upper energy.
  if (Math.abs(mainsFrequency(noise, binHz) - f) > 1.5) return false;
  const prior = bandPower(noise, f, 18, binHz);
  return line < 2 * prior && line > prior / 2 && above < 4 * upperBand(noise, f, binHz);
}

// Build once per successful room check. No sample history or new
// per-frame arrays are required. The input and evidence spectrum stay raw.
export function mainsFilter(noise, sampleRate) {
  if (!noise?.length) return null;
  const size = 2 * noise.length;
  const binHz = sampleRate / size;
  const f = dominantMains(noise, binHz);
  if (!f) return null;
  const line = bandPower(noise, f, 18, binHz);
  const above = upperBand(noise, f, binHz);
  const angle = 2 * Math.PI * f / sampleRate;
  const cos = Float64Array.from({ length: size }, (_, i) => Math.cos(angle * i));
  const sin = Float64Array.from({ length: size }, (_, i) => Math.sin(angle * i));
  const window = blackmanWindow(size);
  const clean = new Float32Array(size);
  return function retryPitch(original, samples, magnitude, estimate) {
    // The common period can land *above* the interfering line. For
    // example, 60 Hz mixed with a 150 Hz vowel can produce 75 Hz.
    if (original.hz >= 1.5 * f || samples.length !== size || magnitude?.length !== noise.length) return original;
    if (upperBand(magnitude, f, binHz) < 4 * above) return original;
    const relative = bandPower(magnitude, f, 18, binHz) / line;
    if (!(relative > 0.25 && relative < 4)) return original;

    // Project onto both phases of the measured room line. Estimate its
    // amplitude on this frame, so clock drift cannot accumulate.
    let a = 0, b = 0, sum = 0;
    for (let i = 0; i < size; i++) {
      const w = window[i];
      sum += w;
      a += w * samples[i] * cos[i];
      b += w * samples[i] * sin[i];
    }
    for (let i = 0; i < size; i++) clean[i] = samples[i] - 2 * (a * cos[i] + b * sin[i]) / sum;
    const next = estimate(clean);
    if (next.confidence < 0.6 || !adjacentHarmonics(magnitude, next.hz, noise, binHz)) return original;
    // For another low candidate insist on improved periodicity too.
    return next.hz > 1.5 * f || next.confidence > original.confidence ? next : original;
  };
}
