// Whole capture replay, including a separate sample of the room for
// calibration. Only score fresh displays after settling and in the pauses.
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { fitFormantScale } from '../dsp-utils.js';
import { measuredPitch, measuredResonance } from '../live-feedback.js';
import { analyzerFor } from './frame-validity.mjs';
import { mainsNoise } from './mains-fixture.mjs';
import { quantile } from './replay-live.mjs';
import { synthVowel } from './synth-vowel.mjs';

const { values } = parseArgs({ options: {
  check: { type: 'boolean' }, rate: { type: 'string', default: '44100' },
} });
const rate = Number(values.rate);
if (![44100, 48000].includes(rate)) throw new Error('Use --rate=44100 or --rate=48000');
const pitches = [50, 54, 57, 60, 85, 92, 120, 125, 150, 182, 240, 318, 385];
const formants = [570, 1710, 2850, 3990];
const target = fitFormantScale(formants).deltaF;
const stats = group => ({ group, quiet: 0, falsePitch: 0, falseSpacing: 0, voiced: 0,
  pitch: 0, correctPitch: 0, grossPitch: 0, spacing: 0, correctSpacing: 0, grossSpacing: 0 });
const low = stats('≤60 Hz'), high = stats('>60 Hz'), all = stats('All');
const timing = [], perClip = [];
for (const line of [50, 60]) for (const f0 of pitches) for (const level of [0.1, 0.3]) {
  const settings = { gain: 0.0075, level };
  const room = mainsNoise(rate, rate, line, 2501 + f0, settings);
  const { a, advance, window, hop, sampleRate } = await analyzerFor(room, { capture: true });
  assert.equal(sampleRate, rate);
  const samples = mainsNoise(3 * rate, rate, line, 137 + f0, settings);
  const vowel = synthVowel({ f0, sampleRate, seconds: 1, formants });
  for (let i = 0; i < rate; i++) samples[rate + i] += 0.18 * vowel[i];
  const row = f0 <= 60 ? low : high;
  const ms = [];
  for (let i = 0; i + window <= samples.length; i += hop) {
    const start = performance.now();
    advance(samples, i, hop / rate);
    const t = (i + window / 2) / rate;
    const hz = measuredPitch(a, a.lastAnalysisAt);
    const spacing = measuredResonance(a, a.lastAnalysisAt) == null ? null : a.formantScaleHz;
    if (t < 0.85 || t > 2.15) {
      row.quiet++;
      if (hz) row.falsePitch++;
      if (spacing) row.falseSpacing++;
    }
    if (t < 1.15 || t > 1.95) continue;
    ms.push(performance.now() - start);
    row.voiced++;
    if (hz) {
      row.pitch++;
      const error = Math.abs(hz / f0 - 1);
      if (error <= 0.05) row.correctPitch++;
      if (error > 0.2) row.grossPitch++;
    }
    if (spacing) {
      row.spacing++;
      const error = Math.abs(spacing / target - 1);
      if (error <= 0.05) row.correctSpacing++;
      if (error > 0.1) row.grossSpacing++;
    }
  }
  a.stop();
  timing.push(...ms);
  perClip.push(quantile(ms, 0.95));
}
for (const k of Object.keys(all)) if (k !== 'group') all[k] = low[k] + high[k];
console.log('Live capture replay at', rate, 'Hz. Correct within 5%. Gross pitch error above 20%, gross spacing error above 10%.');
console.table([low, high, all]);
console.log('Milliseconds per scored vowel frame', { median: quantile(timing), p95: quantile(timing, 0.95),
  medianOfClipP95s: quantile(perClip) });
if (values.check) {
  assert.equal(perClip.length, 52);
  assert.ok(all.quiet > 5000 && all.falsePitch === 0 && all.falseSpacing === 0);
  assert.ok(low.correctPitch >= 0.98 * low.voiced && high.correctPitch >= 0.94 * high.voiced);
  assert.ok(all.correctPitch >= 2400 && all.grossPitch <= 8);
  assert.ok(all.correctSpacing >= 2100 && all.grossSpacing <= 8);
}
