// Independent of tuning. H95 audio is a known regression set. Never label
// this a new independent validation or use the returned scores to fit DSP.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { values } = parseArgs({ options: {
  root: {type: 'string', default: '.cache/h95-recordings'},
  live: {type: 'boolean'}, check: {type: 'boolean'},
}});
const manifest = JSON.parse(readFileSync(new URL('../fixtures/holdout/manifest.json', import.meta.url)));
const flags = ['--root=' + values.root, '--split=holdout', '--json'];
if (values.live) flags.push('--live');
const result = spawnSync(process.execPath,
  [fileURLToPath(new URL('./recording-benchmark.mjs', import.meta.url)), ...flags], {encoding: 'utf8'});
if (result.status !== 0) throw result.error ?? new Error(result.stderr || 'Replay did not complete');
const summary = JSON.parse(result.stdout);
const data = manifest.regression;
const prior = data[summary.mode];
if (summary.speakers !== data.speakers || summary.pitch.targets !== data.pitchTargets ||
    summary.spacing.targets !== data.spacingTargets) throw new Error('Incomplete speaker or target set');
console.log(summary.mode, 'clean replay vs', data.priorCommit);
for (const [name, stats] of [['pitch',summary.pitch], ['spacing',summary.spacing], ['vowel median',summary.during]]) {
  console.log(name, stats.emitted + '/' + stats.targets, 'emitted,', stats.within5, 'within 5%');
}
const { rhotic } = summary;
console.log('Whole takes', summary.takes.within5 + '/' + summary.takes.targets, 'within 5%');
console.log('R-colored vowel centers', rhotic.emitted + '/' + rhotic.eligible, 'emitted,',
  rhotic.outside, 'outside ±0.10 of labeled control,', rhotic.tokens - rhotic.eligible, 'incomplete labels');
const counts = { pitchWithin5: summary.pitch.within5, spacingEmitted: summary.spacing.emitted,
  spacingWithin5: summary.spacing.within5 };
for (const [key, minimum] of Object.entries(prior)) {
  if (counts[key] >= minimum) continue;
  console.warn(key, counts[key], 'below previous', minimum);
  if (values.check) process.exitCode = 1;
}
