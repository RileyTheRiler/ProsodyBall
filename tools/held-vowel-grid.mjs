// Compare a fixed filter at different fundamental frequencies. Check every
// supported frame after warm-up, as well as each hold's median. Keep gaps
// in the coverage denominator. This measures drift, not clinical validity.
import { analyzerFor } from './frame-validity.mjs';
import { synthVowel } from './synth-vowel.mjs';
import { measuredResonance } from '../live-feedback.js';
import { fitFormantScale, resonanceAbsoluteV2 } from '../dsp-utils.js';
import { resonanceControl } from '../resonance-metric.js';
import { analyzeRecording, REVIEW_SAMPLE_RATE } from '../recording-analysis.js';

function quantile(samples, fraction) {
  if (!samples.length) return null;
  const sorted = samples.slice().sort((a,b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

const ms = [];
const recorded = process.argv.includes('--recorded');
async function hold(formants, f0) {
  if (recorded) {
    const pcm = synthVowel({ formants, f0, seconds: 1.2, sampleRate: REVIEW_SAMPLE_RATE });
    const result = await analyzeRecording(pcm);
    const first = Math.ceil((0.35 - result.startSec) / result.stepSec);
    const supported = Array.from(result.spacingTrack.slice(first));
    const readings = supported.filter(hz => hz > 0).map(hz => resonanceControl(resonanceAbsoluteV2(hz)));
    return { f0, frames: supported.length, readings, median: quantile(readings, 0.5) };
  }
  const { a, advance, sampleRate, window, hop } = await analyzerFor(null, {capture:true});
  const pcm = synthVowel({ formants, f0, seconds: 1.2, sampleRate });
  const readings = [];
  let frames = 0;
  for (let i = 0; i + window <= pcm.length; i += hop) {
    const start = performance.now();
    advance(pcm, i, hop / sampleRate);
    if (i < 0.35 * sampleRate) continue;
    ms.push(performance.now() - start);
    frames++;
    const reading = measuredResonance(a, a.lastAnalysisAt);
    if (reading != null) readings.push(reading);
  }
  a.stop();
  return { f0, frames, readings, median: quantile(readings, 0.5) };
}

const check = process.argv.includes('--check');
console.log(recorded ? 'Recorded, ' + REVIEW_SAMPLE_RATE + ' Hz' : 'Live capture replay');
const total = { holds: 0, measured: 0, frames: 0, emitted: 0, outside: 0, unscored: 0 };
const vowels = { 'ʌ': [640,1190,2390], i: [270,2290,3010], u: [300,870,2240], 'ɑ': [730,1090,2440] };
for (const k of [1,1.17]) {
  for (const [id, peaks] of Object.entries(vowels)) {
    const formants = [...peaks,3400,4500].map(hz => k * hz);
    const truth = resonanceControl(resonanceAbsoluteV2(fitFormantScale(formants.slice(0,4)).deltaF));
    const holds = [];
    for (let f0 = 90; f0 <= 400; f0 += 10) holds.push(await hold(formants, f0));
    const ref = holds.find(r => r.f0 === 130).median;
    const measured = holds.filter(r => r.median != null);
    const readings = holds.flatMap(r => r.readings);
    const frames = holds.reduce((sum, r) => sum + r.frames, 0);
    const drift = ref == null ? [] : readings.map(x => Math.abs(x - ref));
    const outside = drift.filter(x => x > 0.10).length;
    const badHolds = measured.filter(r => ref != null && Math.abs(r.median - ref) > 0.10);
    total.holds += holds.length;
    total.measured += measured.length;
    total.frames += frames;
    total.emitted += readings.length;
    total.outside += outside;
    if (ref == null) total.unscored += holds.length;
    console.log(id, k, 'holds', measured.length + '/' + holds.length, 'frames', readings.length + '/' + frames,
      'target', truth.toFixed(3), '130 Hz', ref?.toFixed(3) ?? 'absent',
      'max drift', drift.length ? Math.max(...drift).toFixed(3) : 'unscored',
      'outside ±0.10', ref == null ? 'unscored' : outside + ' frames, ' + badHolds.length + ' medians');
    if (badHolds.length) console.log('Affected medians', badHolds.map(r => r.f0 + '→' + r.median.toFixed(2)).join(' '));
  }
}
console.log('Total', total.measured + '/' + total.holds, 'holds,', total.emitted + '/' + total.frames,
  'frames,', total.outside, 'outside ±0.10,', total.unscored, 'holds without a 130 Hz reference');
if (check && (total.unscored || total.outside || total.measured !== total.holds || total.emitted !== total.frames)) {
  process.exitCode = 1;
}
if (!recorded) console.log('Timed capture steps after warm-up', ms.length, 'median', quantile(ms,0.5).toFixed(2),
  'ms, p95', quantile(ms,0.95).toFixed(2), 'ms');
