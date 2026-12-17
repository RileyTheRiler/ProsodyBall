#!/usr/bin/env node
// Per-frame stage diagnostics for live /ɝ/ (docs/PROGRAM_REVIEW.md §1, step 1; test runs only).
//
// Drives the real VoiceAnalyzer over the stimuli of tools/rho-rhotic.mjs's live check (P&B
// adult-male means, ten vowels in sequence, two passes, the second scored) and logs every stage
// of every scored frame: the LPC pole list, both slot assignments (standard F3 floor 2000 Hz and
// rhotic 1500 Hz), the noise mask, the validity verdict, the Kalman formants and their ages, the
// frame and pooled ΔF, the pattern and ρ, the ρ window (median, distinct vowels), the rhotic
// detector's verdict and the classifier's ranked distances.
//
// The F4 of the stimulus is selectable, because where the fixture puts it decides what lands in
// the F3 slot:
//   own        3.5·ΔF of the vowel's OWN F1–F3 fit (what rho-rhotic.mjs does today)
//   hillenbrand the measured Hillenbrand (1995) adult-male mean F4 for that vowel
//   none       no F4 resonator (what tools/synth-vowel.mjs gives with three formants)
//
// Usage: node tools/rhotic-diagnostics.mjs [--f0 110,130,180] [--f4 own|hillenbrand|none]
//          [--assignment standard|rhotic] [--jsonl out.jsonl] [--frames ɝ,ɑ]
import fs from 'node:fs';
import { MockAudioContext } from './run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { synthVowel } from './synth-vowel.mjs';
import { fitFormantScale, classifyVowel, VOWEL_TEMPLATES } from '../dsp-utils.js';

const SR = 44100, W = 4096, HOP = Math.round(SR / 60), DT = HOP / SR;

export const PB_MALE = {
  i: [270, 2290, 3010], 'ɪ': [390, 1990, 2550], 'ɛ': [530, 1840, 2480], 'æ': [660, 1720, 2410],
  'ɑ': [730, 1090, 2440], 'ɔ': [570, 840, 2410], 'ʊ': [440, 1020, 2240], u: [300, 870, 2240],
  'ʌ': [640, 1190, 2390], 'ɝ': [490, 1350, 1690],
};
// Hillenbrand et al. (1995) adult men, mean F4 per vowel over tokens with a measured F4
// (fixtures/hillenbrand-1995.json).
export const HILLENBRAND_MALE_F4 = {
  i: 3652, 'ɪ': 3628, 'ɛ': 3699, 'æ': 3642, 'ɑ': 3684, 'ɔ': 3520, 'ʊ': 3401, u: 3378, 'ʌ': 3564, 'ɝ': 3347,
};

export function stimulusFormants(v, f4Mode) {
  const base = PB_MALE[v];
  if (f4Mode === 'none') return base.slice();
  if (f4Mode === 'hillenbrand') return [...base, HILLENBRAND_MALE_F4[v]];
  return [...base, 3.5 * fitFormantScale([...base, 0]).deltaF];
}

function poleList(lastSolve) {
  if (!lastSolve?.poles) return [];
  const dsRate = 2 * (lastSolve.ceilingHz || 5512.5);
  const { re, im } = lastSolve.poles;
  const out = [];
  for (let k = 0; k < re.length; k++) {
    if (im[k] <= 0) continue;
    const mag = Math.hypot(re[k], im[k]);
    out.push({ f: Math.round(Math.atan2(im[k], re[k]) * dsRate / (2 * Math.PI)),
      bw: Math.round(-dsRate * Math.log(Math.max(mag, 1e-12)) / Math.PI) });
  }
  return out.sort((x, y) => x.f - y.f);
}

export async function runSequence({ f0 = 130, f4Mode = 'own', assignment = 'standard', seconds = 1.2,
  order = Object.keys(PB_MALE), mutate } = {}) {
  const { VoiceAnalyzer } = await import(process.env.DIAG_APP || '../app.js');
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SR;
  a.isCalibrated = true; a.noiseFloor = 0.005; a.hfNoiseFloor = 0.001; a.micTiltBaselineDb = 0;
  a.resonanceMethod = 'lpc';
  a.canonicalAssignment = assignment;
  if (mutate) mutate(a);
  let poles = null; let lastSolve = null;
  const origRoots = a._findLPCRoots.bind(a);
  a._findLPCRoots = (coef, ord) => {
    const r = origRoots(coef, ord);
    poles = { re: Array.from(r.rootsRe.subarray(0, ord)), im: Array.from(r.rootsIm.subarray(0, ord)) };
    return r;
  };
  const origLPC = a._resonanceLPC.bind(a);
  a._resonanceLPC = (opts) => {
    poles = null; const r = origLPC(opts); lastSolve = { r, poles, ceilingHz: opts?.ceilingHz }; return r;
  };
  const clips = order.map((v) => {
    const formants = stimulusFormants(v, f4Mode);
    return { v, formants, sig: synthVowel({ f0, formants, seconds, sampleRate: SR }) };
  });
  const rows = [];
  const log = console.log; console.log = () => {};
  try {
    for (const pass of [0, 1]) {
      for (const { v, formants, sig } of clips) {
        let frame = 0;
        for (let i = 0; i + W <= sig.length; i += HOP, frame++) {
          lastSolve = null;
          a.audioCtx._currentChunk = sig.subarray(i, i + W);
          a.update(DT);
          if (pass === 0) continue;
          const ran = a.lastPitch > 0 && a.pitchConfidence > 0.4 && a.vowelLikelihood > 0.25;
          if (!ran) continue;
          const solve = lastSolve?.r || a._lpcCache;
          const rw = a._rhoWindow || [];
          const rhos = rw.map((e) => e.rho).sort((x, y) => x - y);
          const norm = a.formantPatternNormalized || [];
          const ranked = norm.length
            ? Object.entries(VOWEL_TEMPLATES).map(([tv, t]) => {
              let s = 0, n = 0;
              for (let k = 0; k < 2; k++) if (norm[k] > 0) { const d = (norm[k] - t[k]) / [0.3325, 0.3092][k]; s += d * d; n++; }
              return [tv, n ? +Math.sqrt(s / n).toFixed(3) : null];
            }).sort((x, y) => x[1] - y[1]).slice(0, 3)
            : [];
          rows.push({
            f0, f4Mode, assignment, vowel: v, frame,
            ref: formants.map(Math.round),
            poles: poleList(lastSolve),
            std: (solve?.measured || []).map(Math.round),
            rho: (solve?.measuredRhotic || []).map(Math.round),
            bw: (solve?.bandwidths || []).map(Math.round),
            raw: a.canonicalRaw.map(Math.round),
            valid: a.frameValid, reasons: a.frameInvalidReasons.slice(),
            accepted: a.canonicalAccepted.map(Math.round),
            kalman: [a.canonicalF1, a.canonicalF2, a.canonicalF3, a.canonicalF4].map(Math.round),
            ages: [a._canF1Age, a._canF2Age, a._canF3Age, a._canF4Age],
            frameDF: +(a.formantScaleFrameHz || 0).toFixed(0),
            pooledDF: +(a.formantScaleHz || 0).toFixed(0),
            pattern: (a.formantPattern || []).map((x) => (x == null ? null : +x.toFixed(3))),
            norm: norm.map((x) => (x == null ? null : +x.toFixed(3))),
            rhoFrame: +(a.formantPatternScaleFactor || 0).toFixed(3),
            rhoMedian: rhos.length ? +rhos[Math.floor(rhos.length / 2)].toFixed(3) : 0,
            rhoWindowN: rw.length,
            rhoWindowVowels: [...new Set(rw.map((e) => e.vowel))].join(''),
            rhoRel: +(a.rhoRelative || 0).toFixed(3), rhoReason: a.rhoReason,
            rhotic: a.rhoticDetected, homCv: +(a.windowHomogeneityCv || 0).toFixed(3),
            vowelId: a.vowelId, abstain: a.vowelAbstainReason,
            dist: +(a.vowelDistance || 0).toFixed(3), post: +(a.vowelPosterior || 0).toFixed(2),
            ranked,
            suppressed: a.resonanceSuppressed, suppressReason: a.resonanceSuppressReason,
          });
        }
      }
    }
  } finally { console.log = log; }
  return rows;
}

const pct = (n, d) => (d ? +(100 * n / d).toFixed(1) : 0);
const mode = (xs) => {
  const c = {}; for (const x of xs) c[x] = (c[x] || 0) + 1;
  return Object.entries(c).sort((p, q) => q[1] - p[1]);
};

export function summarise(rows) {
  const out = {};
  for (const v of Object.keys(PB_MALE)) {
    const r = rows.filter((x) => x.vowel === v);
    if (!r.length) continue;
    const ref = r[0].ref;
    const within = (est, tru) => est > 0 && Math.abs(est - tru) / tru <= 0.05;
    out[v] = {
      n: r.length,
      correct: pct(r.filter((x) => x.vowelId === v).length, r.length),
      got: Object.fromEntries(mode(r.map((x) => x.vowelId || `—${x.abstain}`))),
      rhotic: r.filter((x) => x.rhotic).length,
      rhoReasons: Object.fromEntries(mode(r.map((x) => x.rhoReason))),
      stdF3ok: pct(r.filter((x) => within(x.std[2], ref[2])).length, r.length),
      rhoF3ok: pct(r.filter((x) => within(x.rho[2], ref[2])).length, r.length),
      stdSlots: mode(r.map((x) => x.std.map((f) => Math.round(f / 50) * 50).join('/'))).slice(0, 2),
      rhoSlots: mode(r.map((x) => x.rho.map((f) => Math.round(f / 50) * 50).join('/'))).slice(0, 2),
      medianNorm: [0, 1, 2].map((k) => {
        const xs = r.map((x) => x.norm[k]).filter((y) => y > 0).sort((p, q) => p - q);
        return xs.length ? xs[Math.floor(xs.length / 2)] : null;
      }),
      medianRho: (() => { const xs = r.map((x) => x.rhoFrame).filter((y) => y > 0).sort((p, q) => p - q); return xs.length ? xs[Math.floor(xs.length / 2)] : 0; })(),
      medianRhoRel: (() => { const xs = r.map((x) => x.rhoRel).filter((y) => y > 0).sort((p, q) => p - q); return xs.length ? xs[Math.floor(xs.length / 2)] : 0; })(),
      windowVowels: mode(r.map((x) => x.rhoWindowVowels.length)).slice(0, 3),
    };
  }
  return out;
}

if (process.argv[1] && process.argv[1].endsWith('rhotic-diagnostics.mjs')) {
  const arg = (name, dflt) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : dflt;
  };
  const f0s = arg('--f0', '110,130,180').split(',').map(Number);
  const f4Mode = arg('--f4', 'own');
  const assignment = arg('--assignment', 'standard');
  const jsonl = arg('--jsonl', null);
  const frameVowels = arg('--frames', '').split(',').filter(Boolean);
  const all = [];
  for (const f0 of f0s) {
    const rows = await runSequence({ f0, f4Mode, assignment });
    all.push(...rows);
    console.log(`\n=== F0 ${f0} Hz, F4 ${f4Mode}, assignment ${assignment} ===`);
    for (const [v, s] of Object.entries(summarise(rows))) {
      console.log(`/${v}/ ref ${rows.find((x) => x.vowel === v).ref.join('/')}  correct ${s.correct}%  got ${JSON.stringify(s.got)}`);
      console.log(`    std F3 within 5% ${s.stdF3ok}%  slots ${JSON.stringify(s.stdSlots)}`);
      console.log(`    rho F3 within 5% ${s.rhoF3ok}%  slots ${JSON.stringify(s.rhoSlots)}`);
      console.log(`    r′ median ${JSON.stringify(s.medianNorm)}  ρ ${s.medianRho}  ρrel ${s.medianRhoRel}  rhotic ${s.rhotic}/${s.n} ${JSON.stringify(s.rhoReasons)}  window vowels ${JSON.stringify(s.windowVowels)}`);
    }
    for (const v of frameVowels) {
      for (const r of rows.filter((x) => x.vowel === v).filter((_, k) => k % 8 === 0)) {
        console.log(`  /${v}/ fr${String(r.frame).padStart(2)} poles ${r.poles.map((p) => `${p.f}(${p.bw})`).join(' ')}`);
        console.log(`        std ${r.std.join('/')} rho ${r.rho.join('/')} acc ${r.accepted.join('/')} ${r.valid ? 'valid' : r.reasons.join(',')} kal ${r.kalman.join('/')} age ${r.ages.join('/')}`);
        console.log(`        ΔF frame ${r.frameDF} pooled ${r.pooledDF}  r′ ${r.norm.join('/')}  ρ ${r.rhoFrame} med ${r.rhoMedian} rel ${r.rhoRel} [${r.rhoWindowVowels}] ${r.rhoReason}  → ${r.vowelId || '—' + r.abstain} ${JSON.stringify(r.ranked)}`);
      }
    }
  }
  if (jsonl) fs.writeFileSync(jsonl, all.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
