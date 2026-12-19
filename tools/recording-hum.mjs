// An independent pitch target in the middle second, mains and pink noise
// throughout. The outer seconds have no voice. Keep both collars unscored.
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { analyzeRecording, REVIEW_SAMPLE_RATE as rate } from '../recording-analysis.js';
import { fitFormantScale } from '../dsp-utils.js';
import { mainsNoise } from './mains-fixture.mjs';
import { synthVowel } from './synth-vowel.mjs';

const { values } = parseArgs({ options: {
  check: { type: 'boolean' }, secondary: { type: 'boolean' },
} });
const other = values.secondary;
const pitches = other ? [51, 54, 58, 62, 66, 72, 96, 110, 119, 130, 145, 174, 220, 289, 350, 395]
  : [50, 57, 60, 85, 125, 190, 240, 318];
const formants = other ? [365, 930, 2540, 3400] : [570, 1710, 2850, 3990];
const target = fitFormantScale(formants).deltaF;
const settings = [
  [0.1, false, false], [0.3, false, true], [other ? 0.4 : 0.5, false, false],
  [other ? 0.2 : 0.15, true, true], [0.3, true, true],
];
const stats = group => ({ group, clips: 0, medians: 0, correctMedians: 0,
  quiet: 0, falsePitch: 0, falseSpacing: 0, voiced: 0, pitch: 0, correctPitch: 0, grossPitch: 0,
  spacing: 0, correctSpacing: 0, grossSpacing: 0 });
const low = stats('≤70 Hz'), high = stats('>70 Hz'), all = stats('All');
for (const [level, harmonics, drift] of settings) {
  for (const line of other ? [50.1, 59.85] : [50, 60]) {
    for (const f0 of pitches) {
      const seed = (other ? 112826 : 47351) + f0 + line;
      const samples = mainsNoise(3 * rate, rate, line, seed, {
        gain: 0.004, level, second: harmonics ? (other ? 0.18 : 0.12) : 0,
        third: harmonics ? 0.08 : 0, drift: drift ? (other ? 0.004 : 0.002) : 0,
      });
      const v = synthVowel({ f0, formants, sampleRate: rate, seconds: 1 });
      const gain = other ? (f0 < 115 ? 0.085 : 0.14) : (f0 < 65 ? 0.048 : 0.1);
      for (let j = 0; j < v.length; j++) samples[rate + j] += gain * v[j];
      const result = await analyzeRecording(samples);
      const row = f0 <= 70 ? low : high;
      row.clips++;
      if (result.pitch) {
        row.medians++;
        if (Math.abs(result.pitch.medianHz / f0 - 1) <= 0.05) row.correctMedians++;
      }
      for (const [i, hz] of result.pitchTrack.entries()) {
        const t = result.startSec + i * result.stepSec;
        const spacing = result.spacingTrack[i];
        if (t < 0.95 || t > 2.05) {
          row.quiet++;
          if (hz) row.falsePitch++;
          if (spacing) row.falseSpacing++;
        } else if (t > 1.05 && t < 1.95) {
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
      }
    }
  }
}
for (const k of Object.keys(all)) if (k !== 'group') all[k] = low[k] + high[k];
console.log('Correct within 5%. Gross pitch error above 20%, gross spacing error above 10%.');
console.table([low, high, all]);
if (values.check) {
  assert.equal(all.clips, other ? 160 : 80);
  assert.ok(all.correctMedians >= 0.9 * all.clips);
  assert.ok(all.falsePitch < 0.04 * all.quiet && all.falseSpacing === 0);
  assert.ok(low.correctPitch >= 0.7 * low.voiced && high.correctPitch >= 0.91 * high.voiced);
  assert.ok(all.grossPitch < 0.05 * all.voiced);
  assert.ok(all.correctSpacing >= (other ? 800 : 2000) && all.grossSpacing <= 8);
}
