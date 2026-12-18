#!/usr/bin/env node
// PER-USER /æ/ — derives the constants adaptVowelTemplates (dsp-utils.js) ships, and measures
// what the adaptation does, held out wherever the corpora allow it.
//
// THE EVALUATION PROBLEM. Hillenbrand recorded each vowel ONCE per speaker. Calibrating on a
// speaker's /æ/ and then scoring that same /æ/ tests the recording against itself, so its /æ/
// row is an upper bound, not a result. Three ways round it, all reported:
//
//   1. PETERSON & BARNEY RETEST. P&B recorded every vowel TWICE. Calibrate on one repetition's
//      /æ/, score the OTHER repetition's ten vowels, both ways round. Fully held out — but P&B's
//      speakers do not raise /æ/, so this is mostly the "does it hurt the speakers it was not
//      for" test.
//   2. HILLENBRAND + RETEST NOISE. Calibrate on the speaker's own /æ/ plus one draw of P&B's
//      measured test-retest difference (÷√2: one production's deviation), 20 draws per speaker.
//      Models "the next /æ/ this speaker says is not the one they calibrated on", at the size
//      P&B measured. The /æ/ row is still partly in-sample; every other vowel is fully held out.
//   3. WRONG HOLD. Calibrate on a DIFFERENT vowel of the speaker's (what a user who says "ay",
//      "eh" or "ahh" for "aaa" stores), and score the nine. The cost of the failure mode.
//
// --live runs the same on the live path (tools/real-audio-benchmark.mjs, 'calibrated'
// condition): adaptation off, on (in-sample /æ/), and on with retest noise.
//
// Data: fixtures/hillenbrand-1995.json (committed), P&B tokens from tools/pb52-tokens.mjs
// (cached, not committed), and for --live the Hillenbrand audio (cached, NEVER committed).
//
// Usage:
//   node tools/pb52-tokens.mjs --fetch                # once
//   node tools/vowel-adaptation.mjs                   # derivation + static evaluation (seconds)
//   node tools/vowel-adaptation.mjs --check           # fail if the shipped constants drift
//   node tools/vowel-adaptation.mjs --live            # + live path (~8 min; needs --fetch'd audio)
import { loadPb52Tokens } from './pb52-tokens.mjs';
import { realSpeakers, HB_SET, HB_FULL } from './resonance-benchmark.mjs';
import {
  VOWEL_TEMPLATES, VOWEL_RESIDUAL_SD, classifyVowel, formantPatternResiduals, normalizeResidualScale,
  adaptVowelTemplates, vowelAdaptDistance2, VOWEL_ADAPT_VOWEL, VOWEL_ADAPT_WEIGHT,
  VOWEL_ADAPT_POPULATION_COV, VOWEL_ADAPT_MAX_D2,
} from '../dsp-utils.js';

const A = VOWEL_ADAPT_VOWEL;
const T = VOWEL_TEMPLATES;
const NINE = HB_SET.filter((v) => v !== 'ɝ');
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) : '·').padStart(5);
const rprime = (f) => normalizeResidualScale(formantPatternResiduals(f, 1000), undefined, 3).residuals;

// --- data -----------------------------------------------------------------------------------
function pbBySpeaker() {
  const out = new Map();
  for (const t of loadPb52Tokens()) {
    if (!(t.f1 > 0 && t.f2 > 0 && t.f3 > 0)) continue;
    const s = out.get(t.speaker) || out.set(t.speaker, { id: t.speaker, type: t.type, 1: {}, 2: {} }).get(t.speaker);
    s[t.repetition][t.vowel] = rprime([t.f1, t.f2, t.f3]);
  }
  return [...out.values()];
}

// --- derivation -----------------------------------------------------------------------------
// Everything in r′ units about the SHIPPED /æ/ template (not each corpus's own mean): the
// adaptation starts from the template, so spread about the template is the prior it needs.
export function derive(pb, hb) {
  const t = T[A];
  const retest = [0, 0];
  const pairs = pb.filter((s) => s[1][A] && s[2][A]);
  for (const s of pairs) for (let k = 0; k < 2; k++) retest[k] += (s[1][A][k] - s[2][A][k]) ** 2 / 2;
  for (let k = 0; k < 2; k++) retest[k] /= pairs.length;
  const about = (xs) => {
    const c = [[0, 0], [0, 0]];
    for (const x of xs) for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) c[i][j] += (x[i] - t[i]) * (x[j] - t[j]) / xs.length;
    return c;
  };
  const hbTok = hb.filter((s) => s.index[A] != null).map((s) => s.residuals[s.index[A]]);
  const pbTok = pairs.flatMap((s) => [s[1][A], s[2][A]]);
  const cH = about(hbTok), cP = about(pbTok);
  // Equal weight per CORPUS, as the templates themselves are built: neither dialect owns it.
  const cov = [0, 1].map((i) => [0, 1].map((j) => (cH[i][j] + cP[i][j]) / 2));
  // Every token is ONE production, so its spread about the template is speaker spread plus
  // retest spread; the speaker part is what is left after taking the retest part out.
  const speaker = [0, 1].map((k) => cov[k][k] - retest[k]);
  const weight = [0, 1].map((k) => speaker[k] / (speaker[k] + retest[k]));
  const all = [...hbTok, ...pbTok];
  const kept = all.filter((x) => vowelAdaptDistance2(x, t, cov) <= VOWEL_ADAPT_MAX_D2).length;
  return { retest, speaker, weight, cov, kept, total: all.length, nPairs: pairs.length, nHb: hbTok.length };
}

// --- static scoring --------------------------------------------------------------------------
const tally = () => ({ n: 0, c: 0, ab: 0, per: {}, applied: 0, cal: 0, conf: {} });
function score(o, v, r, templates) {
  const k = classifyVowel(r, { templates, preNormalized: true });
  const p = (o.per[v] ||= { n: 0, c: 0 });
  o.n++; p.n++;
  if (k.vowel === v) { o.c++; p.c++; } else if (!k.vowel) o.ab++;
  else o.conf[`${v}→${k.vowel}`] = (o.conf[`${v}→${k.vowel}`] || 0) + 1;
}
const calibrate = (o, measured) => {
  const ad = measured ? adaptVowelTemplates(measured) : { templates: T, applied: false };
  o.cal++; if (ad.applied) o.applied++;
  return ad.templates;
};
function line(label, o, vowels) {
  return `  ${label.padEnd(40)} ${pct(o.c, o.n)} ${pct(o.ab, o.n)}  ` +
    vowels.map((v) => pct(o.per[v]?.c || 0, o.per[v]?.n || 0)).join(' ') +
    `   ${String(o.conf['ɛ→æ'] || 0).padStart(4)} ${String(o.conf['æ→ɛ'] || 0).padStart(4)}   ${pct(o.applied, o.cal)}`;
}
const header = (vowels) => `  ${''.padEnd(40)} right abst  ` + vowels.map((v) => `/${v}/`.padStart(5)).join(' ') + '   ɛ→æ  æ→ɛ  adapted';

// A deterministic generator, so every run prints the same numbers.
function lcg(seed) { let s = seed; return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648); }

export function staticEval(pb, hb) {
  const TEN = HB_SET;
  console.log('\n1. PETERSON & BARNEY RETEST — calibrate on one repetition, score the other (fully held out), 10 vowels');
  console.log(header(TEN));
  for (const on of [false, true]) {
    const o = tally();
    for (const s of pb) for (const [a, b] of [[1, 2], [2, 1]]) {
      const t = calibrate(o, on ? s[a][A] : null);
      for (const v of TEN) if (s[b][v]) score(o, v, s[b][v], t);
    }
    console.log(line(on ? 'adapted' : 'shipped templates', o, TEN));
  }

  const noise = pb.filter((s) => s[1][A] && s[2][A]).map((s) => [0, 1].map((k) => (s[1][A][k] - s[2][A][k]) / Math.SQRT2));
  console.log('\n2. HILLENBRAND — calibrate on the speaker\'s own /æ/, score the nine non-rhotic vowels');
  console.log('   (/æ/ in-sample in the second row; with retest noise in the third, 20 draws per speaker)');
  console.log(header(NINE));
  const rnd = lcg(7);
  const rows = [['shipped templates', 0, 1], ['adapted, own /æ/ (in-sample /æ/)', 1, 1], ['adapted, own /æ/ + P&B retest noise', 2, 20]];
  for (const [label, mode, reps] of rows) {
    const o = tally();
    for (let rep = 0; rep < reps; rep++) for (const s of hb) {
      let m = s.index[A] != null ? s.residuals[s.index[A]].slice(0, 2) : null;
      if (mode === 2 && m) {
        const n = noise[Math.floor(rnd() * noise.length)], sg = rnd() < 0.5 ? -1 : 1;
        m = m.map((x, k) => x + sg * n[k]);
      }
      const t = calibrate(o, mode ? m : null);
      for (const v of NINE) if (s.index[v] != null) score(o, v, s.residuals[s.index[v]], t);
    }
    console.log(line(label, o, NINE));
  }

  console.log('\n3. WRONG HOLD — calibrate on the speaker\'s token of ANOTHER vowel, score the nine (Hillenbrand)');
  console.log(header(NINE));
  const hbFull = realSpeakers({ vowels: HB_FULL });
  for (const calV of ['e', 'ɪ', 'ɛ', 'ɑ', 'ʌ', 'i']) {
    const o = tally();
    for (const s of hbFull) {
      if (s.index[calV] == null) continue;
      const t = calibrate(o, s.residuals[s.index[calV]]);
      for (const v of NINE) if (s.index[v] != null) score(o, v, s.residuals[s.index[v]], t);
    }
    console.log(line(`held /${calV}/ for "aaa"`, o, NINE));
  }
}

// --- live --------------------------------------------------------------------------------------
async function liveEval(pb) {
  const { run, vowelScore, tokenScore } = await import('./real-audio-benchmark.mjs');
  const noise = pb.filter((s) => s[1][A] && s[2][A]).map((s) => [0, 1].map((k) => (s[1][A][k] - s[2][A][k]) / Math.SQRT2));
  const rnd = lcg(11);
  const variants = [
    ['calibrated, shipped templates', { adaptVowels: false }],
    ['calibrated + own /æ/ (in-sample /æ/)', { adaptVowels: true }],
    ['calibrated + own /æ/ + retest noise', {
      adaptVowels: true,
      adaptFrom: (p) => {
        if (!p[A]) return null;
        const n = noise[Math.floor(rnd() * noise.length)], sg = rnd() < 0.5 ? -1 : 1;
        return [p[A][0] + sg * n[0], p[A][1] + sg * n[1]];
      },
    }],
  ];
  console.log('\nLIVE PATH (tools/real-audio-benchmark.mjs, \'calibrated\' condition), per frame, the ten template vowels');
  console.log(`  ${''.padEnd(40)} right abst  ` + HB_SET.map((v) => `/${v}/`.padStart(5)).join(' ') + '   ɛ→æ  æ→ɛ  tokens');
  for (const [label, opts] of variants) {
    let k = 0;
    const results = await run({ condition: 'calibrated', ...opts, onSpeaker: () => { if (++k % 40 === 0) console.error(`  ${label}: ${k}`); } });
    const frames = results.flatMap((r) => r.frames);
    const vs = vowelScore(frames), ts = tokenScore(frames);
    const per = HB_SET.map((v) => { const p = vs.perVowel[v]; return p ? pct(p.correct, p.correct + p.wrong + p.abstain) : '    ·'; });
    const conf = (a, b) => String((vs.confusion[a] || {})[b] || 0).padStart(4);
    const applied = results.filter((r) => r.calibration?.adaptation?.applied).length;
    console.log(`  ${label.padEnd(40)} ${pct(vs.correct, vs.n)} ${pct(vs.abstain, vs.n)}  ${per.join(' ')}   ${conf('ɛ', 'æ')} ${conf('æ', 'ɛ')}  ${pct(ts.correct, ts.n)}` +
      (opts.adaptVowels ? `  (adapted ${applied}/${results.length})` : ''));
  }
}

if (process.argv[1] && process.argv[1].endsWith('vowel-adaptation.mjs')) {
  const pb = pbBySpeaker();
  const hb = realSpeakers({ vowels: HB_SET });
  const d = derive(pb, hb);
  const f = (xs, n = 4) => xs.map((x) => x.toFixed(n)).join(', ');
  console.log('DERIVATION (r′ units, about the shipped /æ/ template; corpora weighted equally)');
  console.log(`  retest variance (P&B, ${d.nPairs} speakers × 2 repetitions):  ${f(d.retest, 5)}   SD ${f(d.retest.map(Math.sqrt))}`);
  console.log(`  speaker variance about the template:                 ${f(d.speaker, 5)}   SD ${f(d.speaker.map(Math.sqrt))}`);
  console.log(`  in across-vowel SDs: retest ${f(d.retest.map((x, k) => Math.sqrt(x) / VOWEL_RESIDUAL_SD[k]), 2)}, speakers ${f(d.speaker.map((x, k) => Math.sqrt(x) / VOWEL_RESIDUAL_SD[k]), 2)}`);
  console.log(`  shrinkage weight w = speaker / (speaker + retest):    ${f(d.weight)}      shipped ${f(VOWEL_ADAPT_WEIGHT)}`);
  console.log(`  population covariance: [[${f(d.cov[0], 6)}], [${f(d.cov[1], 6)}]]   shipped [[${f(VOWEL_ADAPT_POPULATION_COV[0], 6)}], [${f(VOWEL_ADAPT_POPULATION_COV[1], 6)}]]`);
  console.log(`  χ² 99% region keeps ${d.kept}/${d.total} genuine /æ/ tokens (Hillenbrand ${d.nHb}, P&B ${d.total - d.nHb})`);
  console.log('  template distances from the /æ/ population (d², gate ' + VOWEL_ADAPT_MAX_D2.toFixed(2) + '): ' +
    Object.entries(T).filter(([v]) => v !== A).map(([v, t]) => `/${v}/ ${vowelAdaptDistance2(t, T[A], d.cov).toFixed(1)}`).join('  '));
  if (process.argv.includes('--check')) {
    const close = (a, b, tol) => Math.abs(a - b) <= tol;
    const ok = d.weight.every((w, k) => close(w, VOWEL_ADAPT_WEIGHT[k], 5e-5))
      && d.cov.every((r, i) => r.every((x, j) => close(x, VOWEL_ADAPT_POPULATION_COV[i][j], 5e-6)));
    console.log(ok ? 'CHECK OK: shipped constants match the corpora' : 'CHECK FAILED: shipped constants drifted from the corpora');
    if (!ok) process.exit(1);
  }
  staticEval(pb, hb);
  if (process.argv.includes('--live')) await liveEval(pb);
}
