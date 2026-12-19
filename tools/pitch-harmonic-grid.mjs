// Synthetic stress cases for the pitch candidate search. These do not
// include the speech gate, smoothing, or an estimate of human voicing.
import { estimatePitchYin } from '../pitch-estimator.js';
import { synthVowel } from './synth-vowel.mjs';

const check = process.argv.includes('--check');
const rates = [16000, 22050, 44100, 48000, 96000];

// A strong third or fifth harmonic can put the first plausible recurrence
// at a fraction of a period. The extra low tone really doubles the period.
// Count both an abstention and an error against the total.
function harmonicGrid(sampleRate) {
  const workspace = {};
  let targets = 0, measured = 0, within = 0;
  for (const f0 of [205, 220, 230, 245, 260, 275, 285, 290, 310, 335, 355, 375]) {
    for (const harmonic of [3, 5]) {
      for (const level of [.1, .13, .15, .18, .20, .22, .25]) {
        for (const lower of [false, true]) {
          const samples = Float32Array.from({ length: 4096 }, (_, i) => {
            const t = 2 * Math.PI * f0 * i / sampleRate;
            return .48 * (Math.sin(harmonic * t) + level * (Math.sin(t) + Math.cos((harmonic + 1) * t))
              + (lower ? .15 * Math.sin(t / 2) : 0));
          });
          const target = lower ? f0 / 2 : f0;
          const { hz } = estimatePitchYin(samples, { sampleRate, workspace });
          targets++;
          if (hz > 0) measured++;
          if (Math.abs(hz / target - 1) <= .03) within++;
        }
      }
    }
  }
  return { sampleRate, targets, measured, within };
}

// A second source, with a much wider F0 range. The glottal pulse is
// intentionally sampled without band limiting and can introduce aliasing.
const vowels = [[270,2290,3010], [530,1840,2480], [730,1090,2440], [450,850,2410],
  [300,870,2240], [640,1190,2390], [660,1720,2410]];
function pulseGrid(sampleRate) {
  const workspace = {};
  let targets = 0, measured = 0, within = 0;
  for (const peaks of vowels) {
    for (const scale of [.85, .94, 1, 1.06, 1.17]) {
      const formants = [...peaks,3400,4500].map(hz => hz * scale);
      for (let f0 = 65; f0 <= 465; f0 += 5) {
        const pcm = synthVowel({ formants, sampleRate, f0, seconds: .23 });
        for (const offset of [0, .018, .039]) {
          const i = Math.round(offset * sampleRate);
          const { hz } = estimatePitchYin(pcm.subarray(i, i + 4096), {
            sampleRate, workspace, live: offset === .018,
          });
          targets++;
          if (hz > 0) measured++;
          if (Math.abs(1200 * Math.log2(hz / f0)) <= 50) within++;
        }
      }
    }
  }
  return { sampleRate, targets, measured, within };
}

const harmonics = rates.map(harmonicGrid);
const pulses = [22050, 44100, 48000].map(pulseGrid);
console.log('Strong harmonics with or without a low tone, within 3%');
console.table(harmonics);
console.log('Seven vowels, within 50 cents, three windows per synthetic vowel');
console.table(pulses);
if (check) {
  const meets = (rows, n, baseline) => rows.every(({ targets, measured, within }, i) =>
    targets === n && measured >= baseline[i][0] && within >= baseline[i][1]);
  if (!meets(harmonics, 336, [[332,331],[334,334],[333,333],[336,336],[336,336]]) ||
      !meets(pulses, 8505, [[8505,8374],[8505,8499],[8505,8481]])) process.exitCode = 1;
}
