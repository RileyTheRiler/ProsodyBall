// Exercise recorded spacing on intentionally varied signals, including
// underdetermined cases where a confident periodic pitch is still possible.
import { parseArgs } from 'node:util';
import { analyzeRecording, REVIEW_SAMPLE_RATE as rate } from '../recording-analysis.js';
import { fitFormantScale } from '../dsp-utils.js';
import { klattResonator } from './synth-vowel.mjs';
import { gaussianNoise } from './frame-validity.mjs';

const tau = 2 * Math.PI;
const templates = [
  [324, 2370, 3080, 4010, 5140], [420, 2150, 2780, 3810, 4980],
  [774, 1850, 2655, 3760, 5200], [507, 1510, 2490, 3650, 4870],
  [698, 1290, 2610, 3780, 4900], [812, 1140, 2660, 3800, 5100],
  [553, 971, 2540, 3690, 5030], [359, 920, 2290, 3460, 4740],
  [462, 1410, 2520, 3590, 4840], [608, 1920, 2790, 4320, 5550],
];
const pitches = [89, 133, 185, 228, 257, 289, 331, 367, 409];
const random = seed => () => ((seed = (1664525 * seed + 1013904223) >>> 0) + 1) / 4294967297;

// Two different periodic sources, with or without pitch movement.
function excitation(f0, style, rnd, glide) {
  const n = Math.round(1.04 * rate);
  let phase = rnd();
  const vibrato = 3 + rnd() * 3;
  const fall = 0.32 + 0.10 * rnd(), open = fall + 0.11 + 0.095 * rnd();
  const tilt = 0.75 + 0.62 * rnd(), count = Math.floor(7500 / (f0 * 1.14));
  const amps = Array.from({ length: count }, (_, k) => (k + 1) ** -tilt);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const f = f0 * (1 + glide * (i / n - 0.5) + Math.abs(glide) * 0.095 * Math.sin(tau * vibrato * i / rate));
    phase += f / rate;
    phase -= Math.floor(phase);
    let v = 0;
    if (style === 'pulse') {
      if (phase < fall) v = Math.sin(Math.PI * phase / fall);
      else if (phase < open) v = -(fall / (open - fall)) * Math.sin(Math.PI * (phase - fall) / (open - fall));
      v += (rnd() - 0.5) * 0.025;
    } else {
      const c = Math.cos(tau * phase), s = Math.sin(tau * phase);
      let a = 1, b = 0;
      for (let k = 0; k < count; k++) {
        const real = a * c - b * s;
        b = b * c + a * s;
        a = real;
        v += a * amps[k];
      }
    }
    x[i] = v * (0.94 + 0.06 * Math.sin(tau * 2.8 * i / rate));
  }
  return x;
}

function scale(x, level, pad, snr, color, seed) {
  const n = x.length, y = new Float32Array(n + pad * 2);
  const peak = x.reduce((v, t) => Math.max(v, Math.abs(t)), 0);
  let power = 0;
  for (let i = 0; i < n; i++) {
    const v = level * x[i] / peak * Math.min(1, i / 420, (n - 1 - i) / 420);
    power += v * v;
    y[i + pad] = v;
  }
  if (Number.isFinite(snr)) {
    const z = gaussianNoise(y.length, Math.sqrt(power / n) * 10 ** (-snr / 20), seed, color);
    for (let i = 0; i < y.length; i++) y[i] += z[i];
  }
  return y;
}

function* challenge(mode, snr, seed) {
  let j = 0;
  const rnd = random(seed + (mode === 3 ? 10987 : mode === 2 ? 90311 : 0));
  for (const base of templates) for (const f0 of pitches) for (const style of ['pulse', 'add']) {
    const color = (Math.floor(j / 2) + Math.floor(j / 18)) % 2 ? 'white' : 'pink';
    const scaleHz = 0.92 + 0.27 * rnd();
    const formants = base.map(f => f * scaleHz * (0.975 + 0.05 * rnd()));
    const widths = [70, 104, 141, 186, 270].map(x => x * (0.71 + 0.63 * rnd()));
    const glide = Math.floor(j / 2) % 3 === 0 ? 0 : (rnd() > 0.5 ? 1 : -1) * (0.07 + 0.13 * rnd());
    let x = excitation(f0, style, rnd, glide);
    const poles = mode === 4 && j % 4 >= 2 ? 5 : mode;
    for (let k = 0; k < poles; k++) x = klattResonator(x, formants[k], widths[k], rate);
    const pad = (j + Math.floor(j / 2)) % 2 ? Math.round(rate * 0.31) : 0;
    const level = [0.009, 0.042, 0.15, 0.38][(Math.floor(j / 4) + j) % 4];
    x = scale(x, level, pad, snr, color, seed + 83047 * (j + 1));
    const target = mode === 2 ? null : fitFormantScale(formants.slice(0, Math.min(4, poles))).deltaF;
    yield { x, f0, target, style };
    j++;
  }
}

const { values } = parseArgs({ options: {
  seed: { type: 'string', default: '1963441' }, check: { type: 'boolean' },
} });
const seed = Number(values.seed);
if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Expected a 32-bit unsigned integer seed');
if (values.check && seed !== 1963441) throw new Error('Use the default seed for regression checks');
console.log('Synthetic recording challenge, seed', seed);
console.log('Two resonators have no valid spacing target. Each emitted reading in this group is a false positive.');
const rows = [];
for (const snr of [Infinity, 20, 12]) for (const mode of [4, 3, 2]) {
  const cases = [];
  for (const { x, f0, target } of challenge(mode, snr, seed)) {
    const r = await analyzeRecording(x);
    const hz = r.resonance?.spacingHz;
    const error = hz && target ? Math.abs(hz / target - 1) : null;
    cases.push({ f0, emitted: !!hz, error });
  }
  for (const min of mode === 2 ? [0] : [0, 250]) {
    const subset = cases.filter(c => c.f0 > min);
    const errors = subset.map(c => c.error).filter(Number.isFinite);
    rows.push({
      snr: Number.isFinite(snr) ? snr : 'clean', resonators: mode === 4 ? '4–5' : mode,
      pitch: min ? '>250' : 'all', targets: subset.length, emitted: subset.filter(c => c.emitted).length,
      coverage: subset.filter(c => c.emitted).length + '/' + subset.length,
      within5pct: mode === 2 ? '—' : errors.filter(e => e <= 0.05).length,
      above10pct: mode === 2 ? '—' : errors.filter(e => e > 0.1).length,
    });
  }
}
console.table(rows);
if (values.check) {
  // Engineering bounds for this fixed challenge. Check useful yield
  // and gross error counts together, so withholding everything fails.
  const failures = [];
  for (const r of rows) {
    const label = [r.snr, r.resonators, r.pitch].join(' / ');
    if (r.resonators === 2) {
      if (r.emitted > 0) failures.push(label + ' unexpected spacing for two resonators');
      continue;
    }
    const group = r.resonators === 3 ? 1 : 0;
    const limits = r.pitch === 'all'
      ? { clean: [[135, 8], [100, 10]], 20: [[65, 4], [30, 2]], 12: [[24, 2], [5, 1]] }
      : { clean: [[80, 5], [58, 5]], 20: [[40, 3], [20, 2]], 12: [[15, 2], [3, 1]] };
    const [minAccurate, maxGross] = limits[r.snr][group];
    // Fixed minimum useful coverage as well as accuracy. These are
    // guardrails for the original seed, not thresholds for new populations.
    const coverageFloor = r.pitch === 'all'
      ? { clean: [150,110], 20: [75,35], 12: [30,6] }
      : { clean: [90,64], 20: [45,23], 12: [20,4] };
    if (r.emitted < coverageFloor[r.snr][group]) failures.push(label + ' insufficient coverage');
    if (r.within5pct < minAccurate) failures.push(label + ' accurate readings < ' + minAccurate);
    if (r.above10pct > maxGross) failures.push(label + ' gross errors > ' + maxGross);
  }
  // A strong harmonic near a broad peak occasionally splits into two
  // estimated formants. Exercise every pulse source and pitch in three
  // additional clean runs, with and without surrounding silence.
  let tested = 0, readings = 0, pitched = 0;
  for (const extraSeed of [5142, 623003, 318833]) {
    for (const { x, style } of challenge(2, Infinity, extraSeed)) {
      if (style !== 'pulse') continue;
      const result = await analyzeRecording(x);
      tested++;
      if (result.pitch) pitched++;
      if (result.resonance) readings++;
    }
  }
  console.log('Additional two-resonator pulses', { tested, pitched, readings });
  if (tested !== 270 || pitched < 250 || readings) failures.push('Check two-resonator pulse separation');
  if (failures.length) throw new Error('Recording challenge failed\n' + failures.join('\n'));
}
