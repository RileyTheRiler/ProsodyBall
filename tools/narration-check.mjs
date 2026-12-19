// Short check against two Praat pitch methods on three independent narrators.
// Run bash tools/prepare-narration.sh once. No files or results leave this machine.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { analyzeRecording, REVIEW_SAMPLE_RATE as RATE } from '../recording-analysis.js';
import { readPcm16, resample } from './real-audio-benchmark.mjs';
import { replayLive } from './replay-live.mjs';

const { values } = parseArgs({ options: {
  root: { type: 'string', default: '.cache/narration' }, json: { type: 'boolean' },
  floor: { type: 'string', default: '60' },
} });
if (!['50', '60'].includes(values.floor)) throw new Error('Use --floor=50 or --floor=60');
const suffix = values.floor === '60' ? '-pitch.json' : '-pitch-50.json';
const ids = ['198-209-0000', '3436-172162-0000', '5703-47212-0000'];
const rows = [];
function compare(id, mode, track, reference) {
  const row = { id, mode, ambiguous: 0, unvoiced: 0, falseVoiced: 0,
    voiced: 0, issued: 0, within50c: 0, above300c: 0, totalPitch: 0, totalSpacing: 0 };
  // Same centers as in the word benchmark. No search for a favorable delay.
  const start = track.pitchStartSec ?? track.startSec;
  for (const [i, hz] of track.pitchTrack.entries()) {
    if (hz > 0) row.totalPitch++;
    if (track.spacingTrack[i] > 0) row.totalSpacing++;
    const ref = reference[Math.round((start + i * track.stepSec) * 200)];
    if (ref == null) { row.ambiguous++; continue; }
    if (!ref) {
      row.unvoiced++;
      if (hz > 0) row.falseVoiced++;
      continue;
    }
    row.voiced++;
    if (!(hz > 0)) continue;
    row.issued++;
    const error = Math.abs(1200 * Math.log2(hz / ref));
    if (error <= 50) row.within50c++;
    if (error > 300) row.above300c++;
  }
  return row;
}

for (const id of ids) {
  const path = join(values.root, id);
  const { sampleRate, data } = readPcm16(readFileSync(path + '.wav'));
  const reference = JSON.parse(readFileSync(path + suffix, 'utf8'));
  if (sampleRate !== 16000 || Math.abs(reference.length - 200 * data.length / sampleRate) > 1
      || !reference.every(hz => hz == null || (Number.isFinite(hz) && hz >= 0))
      || !reference.some(hz => hz > 0)) throw new Error('Check files for ' + id);
  const signal = resample(data, sampleRate, RATE);
  rows.push(compare(id, 'live', await replayLive({ signal }), reference));
  rows.push(compare(id, 'recorded', await analyzeRecording(signal), reference));
}
for (const mode of ['live', 'recorded']) {
  const group = rows.filter(r => r.mode === mode);
  const total = { id: 'All', mode };
  for (const key of Object.keys(group[0])) {
    if (typeof group[0][key] === 'number') total[key] = group.reduce((n, row) => n + row[key], 0);
  }
  rows.push(total);
}
if (values.json) console.log(JSON.stringify(rows, null, 2));
else {
  console.log('Praat reference floor in Hz', values.floor);
  console.log('50 and 300 cent counts use voiced consensus frames. Unissued frames count as misses.');
  console.log('Total pitch and spacing counts include all frames. There is no spacing reference.');
  console.table(rows);
}
