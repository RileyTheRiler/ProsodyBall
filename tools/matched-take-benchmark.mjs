#!/usr/bin/env node
// How well does a comparison of two recorded takes of the same words follow
// a known change in resonance, and how much does it move between plain
// repeats? Compares the whole-take median (the reading each take shows)
// with the matched-moment comparison in take-alignment.js.
//
// Input is a manifest made by tools/prepare-matched-takes.py: pairs of
// 16-bit WAV files with the change that was applied between them (ln of the
// formant scale factor; 0 for repeats and pitch-only changes). The audio is
// not part of the repository. See docs/RECORDING_REVIEW.md.
//
//   node tools/matched-take-benchmark.mjs .cache/matched-takes/manifest.json [--json] [--jobs=4]
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { parseArgs } from 'node:util';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

if (!isMainThread) {
  const { analyzeRecording, REVIEW_SAMPLE_RATE } = await import('../recording-analysis.js');
  const { readPcm16, resample } = await import('./real-audio-benchmark.mjs');
  const { alignedSpacing } = await import('../take-alignment.js');
  const { referenceFor, compareTakes } = await import('../recording-review.js');
  const load = async file => {
    const { sampleRate, data } = readPcm16(readFileSync(file));
    return analyzeRecording(resample(data, sampleRate, REVIEW_SAMPLE_RATE));
  };
  for (const pair of workerData) {
    const [a, b] = [await load(pair.a), await load(pair.b)];
    const row = { group: pair.group, truth: pair.truth };
    if (a.resonance && b.resonance) {
      row.whole = Math.log(b.resonance.spacingHz / a.resonance.spacingHz);
      row.semitones = 12 * Math.log2(b.resonance.pairedPitchHz / a.resonance.pairedPitchHz);
    }
    const aligned = alignedSpacing(a, b);
    if (aligned) { row.aligned = Math.log(aligned.ratio); row.cost = aligned.cost; }
    const message = compareTakes(referenceFor(a, 'a', null), b, null);
    row.shown = /Formant spacing [+-−]?\d+%|about the same/.test(message) ? 'matched'
      : /Formant spacing [+-−]?\d+ Hz/.test(message) ? 'whole' : 'withheld';
    parentPort.postMessage(row);
  }
  process.exit(0);
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  json: { type: 'boolean', default: false },
  jobs: { type: 'string', default: String(Math.max(1, Math.min(4, cpus().length))) },
} });
if (!positionals[0]) throw new Error('Usage: node tools/matched-take-benchmark.mjs manifest.json');
const manifest = JSON.parse(readFileSync(positionals[0]));
const jobs = Math.max(1, Number(values.jobs) || 1);
const rows = [];
await Promise.all(Array.from({ length: jobs }, (_, k) => new Promise((resolve, reject) => {
  const worker = new Worker(fileURLToPath(import.meta.url), { workerData: manifest.filter((_, i) => i % jobs === k) });
  worker.on('message', row => rows.push(row));
  worker.on('error', reject);
  worker.on('exit', resolve);
})));

const pct = x => 100 * x;
function describe(list, truth) {
  const v = list.filter(Number.isFinite);
  if (!v.length) return null;
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length);
  const err = v.map(x => Math.abs(x - truth)).sort((p, q) => p - q);
  return { n: v.length, meanPct: pct(mean), sdPct: pct(sd), p90ErrPct: pct(err[Math.floor(0.9 * (err.length - 1))]),
    gain: truth ? mean / truth : null };
}
const groups = [...new Set(rows.map(r => r.group))].sort();
const report = groups.map(group => {
  const rs = rows.filter(r => r.group === group), truth = rs[0].truth;
  const count = kind => rs.filter(r => r.shown === kind).length;
  return { group, pairs: rs.length, truthPct: pct(truth), whole: describe(rs.map(r => r.whole), truth),
    aligned: describe(rs.map(r => r.aligned), truth),
    shown: { matched: count('matched'), whole: count('whole'), withheld: count('withheld') } };
});
if (values.json) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
const cell = d => d ? `${d.meanPct >= 0 ? '+' : ''}${d.meanPct.toFixed(1)}% sd ${d.sdPct.toFixed(1)} p90 ${d.p90ErrPct.toFixed(1)}` : '—';
console.log('Change in ln spacing between takes, in percent. p90 = 90th percentile |error| from the applied change.');
console.log(['group', 'pairs', 'applied', 'whole-take median', 'matched moments', 'shown: matched/whole/withheld'].join(' | '));
for (const r of report) {
  console.log([r.group, r.pairs, `${r.truthPct >= 0 ? '+' : ''}${r.truthPct.toFixed(1)}%`, cell(r.whole), cell(r.aligned),
    `${r.shown.matched}/${r.shown.whole}/${r.shown.withheld}`].join(' | '));
}
