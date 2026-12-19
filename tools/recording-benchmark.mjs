#!/usr/bin/env node
// Run the recording analyzer or --live capture replay on whole hVd words. Published
// formants and timing labels are used only after estimating the tracks.
// See docs/RECORDING_REVIEW.md for protocol, acquisition and limitations.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { analyzeRecording, REVIEW_SAMPLE_RATE as RATE } from '../recording-analysis.js';
import { fitFormantScale, resonanceAbsoluteV2 } from '../dsp-utils.js';
import { resonanceControl } from '../resonance-metric.js';
import { measuredPitch, measuredResonance } from '../live-feedback.js';
import { readPcm16, resample } from './real-audio-benchmark.mjs';
import { addNoise, analyzerFor } from './frame-validity.mjs';

const { values } = parseArgs({ options: {
  root: { type: 'string', default: '.cache/h95-recordings' },
  split: { type: 'string', default: 'dev' },
  snr: { type: 'string', default: 'clean' },
  color: { type: 'string', default: 'white' },
  gap: { type: 'string', default: '0.2' },
  rotation: { type: 'string', default: '0' },
  json: { type: 'boolean', default: false },
  live: { type: 'boolean', default: false },
} });
const { root, split, color, json, live } = values;
const snr = values.snr === 'clean' ? Infinity : Number(values.snr);
const gapSec = Number(values.gap);
const rotation = Number(values.rotation);
if (!(gapSec >= 0 && gapSec <= 2)) throw new Error('Use --gap=seconds between 0 and 2');
if (!Number.isInteger(rotation) || rotation < 0 || rotation >= 12) throw new Error('Use --rotation=0 through 11');
if ((gapSec !== 0.2 || rotation) && split !== 'dev') throw new Error('Order and pause experiments use the development speakers');
if (!['dev', 'holdout', 'all'].includes(split)) throw new Error('Use --split=dev, holdout or all');
if (values.snr !== 'clean' && !Number.isFinite(snr)) throw new Error('Use --snr=clean or a number in dB');
if (!['white', 'pink'].includes(color)) throw new Error('Use --color=white or pink');
const corpus = JSON.parse(readFileSync(new URL('../fixtures/hillenbrand-1995.json', import.meta.url)));
const labels = JSON.parse(readFileSync(join(root, 'timing.json')));
const tokens = [], summaries = [];
// Keep the historical non-rhotic score intact. This separate diagnostic
// compares the meter against the same formula applied to labeled peaks.
// Neither value establishes the speaker's anatomy or perceived resonance.
const rhotic = { tokens: 0, eligible: 0, emitted: 0, outside: 0 };
const control = hz => resonanceControl(resonanceAbsoluteV2(hz));
const groupOf = id => Number(id.slice(1)) % 4 === 1 ? 'dev' : 'holdout';

function quantile(values, q = 0.5) {
  const numbers = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!numbers.length) return null;
  const x = q * (numbers.length - 1), lo = Math.floor(x);
  return numbers[lo] + (numbers[Math.ceil(x)] - numbers[lo]) * (x - lo);
}

function error(estimate, reference) {
  return estimate > 0 && reference > 0 ? Math.abs(estimate / reference - 1) * 100 : null;
}

function stats(errors) {
  const values = errors.filter(Number.isFinite);
  const within5 = values.filter(e => e <= 5).length;
  return {
    targets: errors.length, emitted: values.length, within5,
    medianErrorPct: quantile(values), p90ErrorPct: quantile(values, 0.9),
    within5OfEmittedPct: values.length ? 100 * within5 / values.length : null,
    within5OfAllPct: errors.length ? 100 * within5 / errors.length : null,
  };
}

// Keep word boundaries invisible to the analyzer. Feed the exact same
// signals as in recorded mode, upsampled to the live capture rate.
async function replayLive({ signal, calibrationNoise }) {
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

for (const speaker of corpus.speakers) {
  const { id } = speaker;
  if (split !== 'all' && groupOf(id) !== split) continue;
  if (labels[id]?.length !== 12) throw new Error('Incomplete preparation for ' + id);
  const gap = Math.round(RATE * gapSec);
  let length = gap;
  const ordered = labels[id].slice();
  if (rotation) {
    const offset = (rotation + Number(id.slice(1)) + id.charCodeAt(0)) % ordered.length;
    ordered.reverse();
    ordered.push(...ordered.splice(0, offset));
  }
  const words = ordered.map(({ file, timing }) => {
    if (!/^[mwgb]\d{2}[a-z]{2}$/.test(file) || !file.startsWith(id)) throw new Error('Invalid token name');
    const { sampleRate, data } = readPcm16(readFileSync(join(root, file + '.wav')));
    if (sampleRate !== RATE) throw new Error('Stage the audio at ' + RATE + ' Hz');
    const offset = length;
    length += data.length + gap;
    return { file, offset, data, timing };
  });
  const signal = new Float32Array(length);
  for (const word of words) signal.set(word.data, word.offset);
  const seed = 53 + id.charCodeAt(0) + Number(id.slice(1));
  const noisy = addNoise(signal, snr, seed, color);
  const result = live ? await replayLive(noisy) : await analyzeRecording(noisy.signal);
  const reference = [];
  for (const { file, offset, timing } of words) {
    const vowel = corpus.vowelMap[file.slice(3)].ipa;
    const { f0, f1, f2, f3, f4 } = speaker.tokens[vowel];
    const center = offset / RATE + (timing[2] + timing[3]) / 2000;
    // Five track positions centered on the mean of the two judges'
    // steady-state times. Missing neighbors remain gaps.
    const atCenter = (track, start = result.startSec) => {
      const i = Math.round((center - start) / result.stepSec);
      return quantile(track.slice(Math.max(0, i - 2), i + 3).filter(hz => hz > 0));
    };
    const pitch = atCenter(result.pitchTrack, result.pitchStartSec);
    const spacing = atCenter(result.spacingTrack);
    const labeled = [f1, f2, f3, f4].every(hz => hz > 0);
    if (vowel === 'ɝ') {
      rhotic.tokens++;
      if (labeled) {
        rhotic.eligible++;
        if (spacing > 0) {
          rhotic.emitted++;
          const referenceHz = fitFormantScale([f1, f2, f3, f4]).deltaF;
          if (Math.abs(control(spacing) - control(referenceHz)) > 0.10) rhotic.outside++;
        }
      }
    }
    const complete = vowel !== 'ɝ' && labeled;
    const target = complete ? fitFormantScale([f1, f2, f3, f4]).deltaF : null;
    if (complete) reference.push(target);
    const first = Math.ceil((offset / RATE + timing[0] / 1000 - result.startSec) / result.stepSec);
    const last = Math.ceil((offset / RATE + timing[1] / 1000 - result.startSec) / result.stepSec);
    const during = quantile(result.spacingTrack.slice(Math.max(0, first), last).filter(hz => hz > 0));
    tokens.push({ vowel, f0, complete, pitch: error(pitch, f0), spacing: error(spacing, target),
      during: error(during, target) });
  }
  // Whole-take summary weights supported time. The reference gives each
  // non-rhotic, fully labeled vowel one vote. It is a comparison, not an
  // independent perceptual rating or a ground-truth speaker attribute.
  summaries.push({
    spacing: error(result.resonance?.spacingHz, quantile(reference)),
    coverage: result.coverage,
  });
}

function tokenStats(group) {
  return {
    pitch: stats(group.filter(t => t.f0 > 0).map(t => t.pitch)),
    spacing: stats(group.filter(t => t.complete).map(t => t.spacing)),
    during: stats(group.filter(t => t.complete).map(t => t.during)),
  };
}
const summary = {
  mode: live ? 'live' : 'recording',
  gapSec, rotation, rhotic,
  split, condition: Number.isFinite(snr) ? values.snr + ' dB ' + color : 'clean',
  speakers: summaries.length, ...tokenStats(tokens),
  takes: stats(summaries.map(s => s.spacing)),
  medianTimeCoveragePct: quantile(summaries.map(s => s.coverage)) * 100,
  byF0: Object.fromEntries([0, 140, 200, 260].map((lo, i, edges) => {
    const hi = edges[i + 1] ?? Infinity;
    return [lo + '–' + hi, tokenStats(tokens.filter(t => t.f0 >= lo && t.f0 < hi))];
  })),
  byVowel: Object.fromEntries(Object.values(corpus.vowelMap).map(({ ipa }) =>
    [ipa, tokenStats(tokens.filter(t => t.vowel === ipa))])),
};
if (json) console.log(JSON.stringify(summary, null, 2));
else {
  const pct = n => n == null ? '—' : n.toFixed(2) + '%';
  const line = s => [
    s.emitted + '/' + s.targets + ' emitted', pct(s.within5OfEmittedPct) + ' within 5% of reference',
    pct(s.within5OfAllPct) + ' including gaps', 'median error ' + pct(s.medianErrorPct),
    '90th percentile ' + pct(s.p90ErrorPct),
  ].join(' · ');
  console.log(summary.mode, split, summary.speakers, 'speakers ·', summary.condition);
  if (rotation || gapSec !== 0.2) console.log('Development variant, gap', gapSec, 's, rotation', rotation);
  console.log('Pitch at center       ', line(summary.pitch));
  console.log('Spacing at center     ', line(summary.spacing));
  console.log('Spacing across vowel  ', line(summary.during));
  console.log('Spacing per recording ', line(summary.takes));
  console.log('R-colored vowel centers', rhotic.emitted + '/' + rhotic.eligible, 'emitted,',
    rhotic.outside, 'outside ±0.10 of labeled control,', rhotic.tokens - rhotic.eligible, 'incomplete labels');
  console.log('Median supported share of voiced time', pct(summary.medianTimeCoveragePct));
  for (const [range, data] of Object.entries(summary.byF0)) {
    console.log('Spacing at F0', range + ' Hz', line(data.spacing));
  }
}
