// Exercise both user-facing paired-vowel comparisons from audio. The same
// filters at a different F0 are negative controls. Preserve all failures in
// the denominators. No identity labels or recorded speech are used here.
import { analyzerFor } from './frame-validity.mjs';
import { synthVowel } from './synth-vowel.mjs';
import { VowelDrill } from '../vowel-drill.js';
import { analyzeRecording, REVIEW_SAMPLE_RATE } from '../recording-analysis.js';
import { compareHeldVowels, referenceFor } from '../recording-review.js';

const recorded = process.argv.includes('--recorded');
const check = process.argv.includes('--check');
const vowels = { i: [270,2290,3010], ɛ: [530,1840,2480], ɑ: [730,1090,2440], o: [450,850,2410], u: [300,870,2240] };
const trials = [
  { name: 'unchanged', scale: 1, semitones: 0 },
  { name: 'pitch +1 st', scale: 1, semitones: 1 },
  { name: 'pitch -1 st', scale: 1, semitones: -1 },
  { name: 'filters +6%', scale: 1.06, semitones: 0 },
  { name: 'filters -6%', scale: 0.94, semitones: 0 },
];
const rows = [];

async function livePair() {
  const { a, advance, sampleRate, window, hop } = await analyzerFor(null, { capture: true });
  const drill = new VowelDrill();
  a.onMeasurement = dt => drill.sample(a, dt);
  function play(pcm) {
    for (let i = 0; i + window <= pcm.length; i += hop) advance(pcm, i, hop / sampleRate);
  }
  return {
    sampleRate,
    baseline(pcm) {
      drill.start(a);
      play(pcm);
    },
    compare(pcm) {
      if (!drill.reference) return { issue: 'baseline' };
      play(new Float32Array(Math.round(sampleRate * 0.75)));
      const previous = drill.result;
      drill.compare(a);
      play(pcm);
      const r = drill.result;
      // A previous result remains visible on a failed repeat in the UI.
      // Never count it as a new observation.
      const issue = drill.message || drill.hint || 'incomplete repeat';
      drill.cancel();
      if (!r || r === previous) return { issue };
      return { direction: r.direction, ratio: r.to / r.from, cents: r.cents };
    },
    close() { a.stop(); },
  };
}

function recordedPair() {
  let reference;
  return {
    sampleRate: REVIEW_SAMPLE_RATE,
    async baseline(pcm) {
      reference = referenceFor(await analyzeRecording(pcm), 'base', '');
    },
    async compare(pcm) {
      const take = await analyzeRecording(pcm);
      const result = compareHeldVowels(reference, take, '');
      if (!result.direction) return { issue: result.message };
      return { direction: result.direction, ratio: take.hold.spacingHz / reference.holdSpacing };
    },
    close() {},
  };
}

for (const [id, peaks] of Object.entries(vowels)) {
  for (const f0 of [120, 200, 260]) {
    const pair = recorded ? recordedPair() : await livePair();
    const vowel = ({ scale, semitones }) => synthVowel({
      f0: f0 * 2 ** (semitones / 12), formants: [...peaks,3400,4500].map(f => f * scale),
      sampleRate: pair.sampleRate, seconds: 2.65,
    });
    try {
      await pair.baseline(vowel(trials[0]));
      for (const trial of trials) {
        const reading = await pair.compare(vowel(trial));
        rows.push({ id, f0, ...trial, ...reading });
      }
    } finally {
      pair.close();
    }
  }
}

function agrees({ direction, scale }) {
  if (scale === 1) return direction === 'overlap' || direction === 'close';
  return direction === (scale > 1 ? 'higher' : 'lower');
}

if (process.argv.includes('--json')) console.log(JSON.stringify(rows));
else console.log(recorded ? 'Recorded centers' : 'Live holds', '· clean synthetic vowels');
for (const { name } of trials) {
  const eligible = rows.filter(row => row.name === name);
  const valid = eligible.filter(row => !row.issue && Number.isFinite(row.ratio) && row.ratio > 0);
  const correct = valid.filter(agrees);
  const errors = valid.map(row => 100 * Math.abs(row.ratio - row.scale));
  const cents = valid.filter(row => Math.abs(row.cents - 1200 * Math.log2(row.scale)) <= 15);
  if (!process.argv.includes('--json')) {
    console.log(name, valid.length + '/' + eligible.length, 'issued,', correct.length, 'expected descriptions,',
      valid.length ? Math.max(...errors).toFixed(2) : '—', 'max percentage-point error',
      recorded ? '' : '· ' + cents.length + '/' + valid.length + ' shifts within 15 cents');
    for (const row of eligible.filter(row => !agrees(row))) console.log(' ', row.id, row.f0, row.issue || row.direction);
  }
  // Gate the displayed direction and coverage. The weighted cents estimate
  // has its own error report and can diverge from the change in spacing.
  if (check && (eligible.length !== 15 || valid.length !== eligible.length || correct.length !== valid.length)) process.exitCode = 1;
}
