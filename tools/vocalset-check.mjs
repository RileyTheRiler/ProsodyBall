// Within-note consistency, using public VocalSet long straight vowels.
// There is no known formant target or perceptual label. Both sections
// come from a single sound and can have real differences in production.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { analyzeRecording, analyzeSection, REVIEW_SAMPLE_RATE } from '../recording-analysis.js';
import { compareHeldVowels, referenceFor } from '../recording-review.js';
import { readPcm16, resample } from './real-audio-benchmark.mjs';
import { quantile, replayLive } from './replay-live.mjs';

const { values } = parseArgs({ options: {
  root: { type: 'string', default: '.cache/vocalset' }, live: { type: 'boolean' },
  split: { type: 'string', default: 'dev' }, json: { type: 'boolean' },
} });
const { root, split, live } = values;
if (!['dev', 'check', 'all'].includes(split)) throw new Error('Use --split=dev, check or all');
const semitones = (a, b) => Math.abs(12 * Math.log2(a / b));
const protocol = { files: 0, runs: 0, unsettled: 0, missing: 0, outside: 0, eligible: 0 };

// This function only sees the Praat agreement track. Bridge ≤50 ms of
// missing labels. A step above two semitones starts a separate note.
function selectPairs(labels) {
  const pairs = [];
  let first = -1, last = -1;
  function finish() {
    if (first < 0 || last - first + 1 < 340) return;
    protocol.runs++;
    const middle = Math.floor((first + last + 1) / 2);
    const a = labels.slice(middle - 150, middle - 10).filter(hz => hz > 0);
    const b = labels.slice(middle + 10, middle + 150).filter(hz => hz > 0);
    if (a.length < 126 || b.length < 126) { protocol.missing++; return; }
    const both = a.concat(b);
    const center = quantile(both);
    if (semitones(quantile(both, 0.1), quantile(both, 0.9)) > 2 ||
        semitones(quantile(a), quantile(b)) > 1) { protocol.unsettled++; return; }
    const outside = center < 50 || center > 600;
    protocol[outside ? 'outside' : 'eligible']++;
    pairs.push({ center, outside, sections: [
      { start: (middle - 150) / 200, end: (middle - 10) / 200, hz: quantile(a) },
      { start: (middle + 10) / 200, end: (middle + 150) / 200, hz: quantile(b) },
    ] });
  }
  for (let i = 0; i < labels.length; i++) {
    if (!(labels[i] > 0)) continue;
    if (last < 0 || i - last > 11 || semitones(labels[last], labels[i]) > 2) {
      finish();
      first = i;
    }
    last = i;
  }
  finish();
  return pairs;
}

function sectionLive(result, start, end) {
  const slice = (track, t) => track.slice(Math.ceil((start - t) / result.stepSec),
    Math.ceil((end - t) / result.stepSec));
  const pitch = slice(result.pitchTrack, result.pitchStartSec);
  const spacing = slice(result.spacingTrack, result.startSec);
  // For this diagnostic only, require a median to have at least as
  // much support as the minimum durations in recorded review.
  const median = (track, seconds) => {
    const measured = track.filter(hz => hz > 0);
    return measured.length * result.stepSec >= seconds ? quantile(measured) : null;
  };
  return { pitch: { medianHz: median(pitch, 0.16) }, resonance: { spacingHz: median(spacing, 0.32) } };
}

const groups = new Map();
const difference = (a, b) => 100 * (Math.max(a / b, b / a) - 1);
function add(name, pair, takes, whole) {
  if (!groups.has(name)) groups.set(name, { pairs: 0, pitch: 0, pitchWithin5: 0, pitchGross: 0,
    spacing: 0, both: 0, comparable: 0, neutral: 0, lower: 0, higher: 0, differences: [],
    holdDifferences: [], reasons: {} });
  const row = groups.get(name);
  row.pairs++;
  for (const [i, take] of takes.entries()) {
    const hz = take.pitch?.medianHz;
    if (hz > 0) {
      row.pitch++;
      const e = Math.abs(hz / pair.sections[i].hz - 1);
      if (e <= 0.05) row.pitchWithin5++;
      if (e > 0.2) row.pitchGross++;
    }
    if (take.resonance?.spacingHz > 0) row.spacing++;
  }
  const [one, two] = takes;
  if (one.resonance?.spacingHz && two.resonance?.spacingHz) {
    row.both++;
    row.differences.push(difference(one.resonance.spacingHz, two.resonance.spacingHz));
  }
  if (live) return;
  const compared = compareHeldVowels(referenceFor(one, 'same', '', whole), two, '');
  if (!compared.direction) {
    const reason = [one.hold?.reason, two.hold?.reason].find(r => r && r !== 'ok') || 'match';
    row.reasons[reason] = (row.reasons[reason] || 0) + 1;
    return;
  }
  row.comparable++;
  row.holdDifferences.push(difference(one.hold.spacingHz, two.hold.spacingHz));
  if (['lower', 'higher'].includes(compared.direction)) row[compared.direction]++;
  else row.neutral++;
}

for (const [prefix, count] of [['f', 9], ['m', 11]]) for (let i = 1; i <= count; i++) {
  // Never use the filename prefix as an acoustic target or estimator setting.
  if (split !== 'all' && (i % 2 === 0 ? 'dev' : 'check') !== split) continue;
  for (const vowel of 'aeiou') {
    const file = join(root, prefix + i + '_long_straight_' + vowel);
    const labels = JSON.parse(readFileSync(file + '-pitch-50-800.json', 'utf8'));
    const { data, sampleRate } = readPcm16(readFileSync(file + '.wav'));
    if (sampleRate !== 44100 || Math.abs(data.length * 200 / sampleRate - labels.length) > 1)
      throw new Error('Check files for ' + file);
    protocol.files++;
    const pairs = selectPairs(labels);
    if (!pairs.length) continue;
    const whole = live ? await replayLive({ signal: data, inputRate: sampleRate })
      : await analyzeRecording(resample(data, sampleRate, REVIEW_SAMPLE_RATE));
    for (const pair of pairs) {
      const section = live ? sectionLive : analyzeSection;
      const takes = pair.sections.map(({ start, end }) => section(whole, start, end));
      // Out-of-range notes are a separate diagnostic for subharmonic errors.
      const names = pair.outside ? ['outside'] : ['all', pair.center > 260 ? 'above260' : 'through260', vowel];
      for (const name of names) add(name, pair, takes, whole);
    }
  }
}
const report = {};
for (const [key, row] of groups) {
  const { pairs, pitch, pitchWithin5, pitchGross, spacing, both, differences,
    comparable, neutral, lower, higher, holdDifferences, reasons } = row;
  const round = n => n == null ? null : Number(n.toFixed(2));
  report[key] = { sections: 2 * pairs, pitch, pitchWithin5, pitchGross, spacing, pairs, both,
    medianDiffPct: round(quantile(differences)), p90DiffPct: round(quantile(differences, 0.9)),
    ...(!live && { comparable, neutral, lower, higher, medianHoldDiffPct: round(quantile(holdDifferences)),
      p90HoldDiffPct: round(quantile(holdDifferences, 0.9)), reasons }) };
}
const mode = live ? 'live' : 'recorded';
if (values.json) console.log(JSON.stringify({ mode, split, protocol, report }, null, 2));
else {
  console.log('Within-note check', mode, split, protocol);
  console.table(report);
  console.log('Differences describe repeatability of issued spacing. There is no reference spacing.');
}
