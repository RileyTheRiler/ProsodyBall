// Compare a fixed filter at different fundamental frequencies. Do not
// substitute an unvoiced gap or an eased display value for a reading.
import { analyzerFor } from './frame-validity.mjs';
import { synthVowel } from './synth-vowel.mjs';
import { measuredResonance } from '../live-feedback.js';
import { fitFormantScale, resonanceAbsoluteV2 } from '../dsp-utils.js';
import { resonanceControl } from '../resonance-metric.js';

function quantile(samples, fraction) {
  if (!samples.length) return null;
  const sorted = samples.slice().sort((a,b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

const ms = [];
async function hold(formants, f0) {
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
  return { f0, frames, emitted: readings.length, median: quantile(readings, 0.5) };
}

const vowels = { 'ʌ': [640,1190,2390], i: [270,2290,3010], u: [300,870,2240], 'ɑ': [730,1090,2440] };
for (const k of [1,1.17]) {
  for (const [id, peaks] of Object.entries(vowels)) {
    const formants = [...peaks,3400,4500].map(hz => k * hz);
    const truth = resonanceControl(resonanceAbsoluteV2(fitFormantScale(formants.slice(0,4)).deltaF));
    const holds = [];
    for (let f0 = 90; f0 <= 400; f0 += 10) holds.push(await hold(formants, f0));
    const ref = holds.find(r => r.f0 === 130).median;
    const measured = holds.filter(r => r.median != null);
    const failures = ref == null ? null : measured.filter(r => Math.abs(r.median - ref) > 0.10);
    const range = key => holds.reduce((s,r) => s + r[key],0);
    console.log(id, k, 'holds', measured.length + '/' + holds.length, 'frames', range('emitted') + '/' + range('frames'),
      'target', truth.toFixed(3), '130 Hz', ref?.toFixed(3) ?? 'absent', 'outside ±0.10',
      failures?.map(r => r.f0 + '→' + r.median.toFixed(2)).join(' ') ?? 'unscored');
  }
}
console.log('Timed capture steps after warm-up', ms.length, 'median', quantile(ms,0.5).toFixed(2),
  'ms, p95', quantile(ms,0.95).toFixed(2), 'ms');
