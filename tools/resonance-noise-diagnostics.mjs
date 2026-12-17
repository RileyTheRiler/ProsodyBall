#!/usr/bin/env node
// Per-frame stage diagnostics for live resonance in noise (docs/PROGRAM_REVIEW.md §1, step 1).
//
// Test runs only. Runs the frame-validity corpus (5 vowels x 3 tract scales x 4 F0s) clean and
// with additive white noise, pairs each noisy frame with the clean frame at the same input time,
// and logs every stage: reference F0/formants, the LPC pole list, the slot assignment, gate
// verdict, Kalman/scale inputs, the pooled ΔF, the suppression decision and the displayed
// value. The summary reports the first stage at which a clean-correct frame goes wrong in noise.
//
// Usage: node tools/resonance-noise-diagnostics.mjs [--snr 20,12] [--jsonl out.jsonl]
// Env: NOISE_COLOR=pink swaps the white noise for −3 dB/octave noise (closer to room/HVAC noise);
//      DIAG_APP=<path> analyses with a patched copy of app.js (experiments only).
import fs from 'node:fs';
import { MockAudioContext } from './run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { synthVowel } from './synth-vowel.mjs';
import { fitFormantScale } from '../dsp-utils.js';

const SAMPLE_RATE = 44100;
const WINDOW = 4096;
const HOP = Math.round(SAMPLE_RATE / 60);
const DT = HOP / SAMPLE_RATE;
const TOL = 0.05;
const NOISE_COLOR = process.env.NOISE_COLOR || 'white';

export const VOWEL_FORMANTS = {
  i: [270, 2290, 3010],
  'ɛ': [530, 1840, 2480],
  'ɑ': [730, 1090, 2440],
  u: [300, 870, 2240],
  'ʌ': [640, 1190, 2390],
};
export const SCALES = [0.90, 1.00, 1.12];
export const F0S = [100, 150, 200, 260];

function gaussianNoise(length, rms, seed) {
  let st = seed >>> 0;
  const uni = () => ((st = (st * 1664525 + 1013904223) >>> 0) + 1) / 4294967297;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) out[i] = Math.sqrt(-2 * Math.log(uni())) * Math.cos(2 * Math.PI * uni());
  if (NOISE_COLOR === 'pink') {
    // Paul Kellet's pink filter (−3 dB/octave), the usual stand-in for room/HVAC noise.
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < length; i++) {
      const w = out[i];
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856; b4 = 0.55000 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.0168980;
      out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926;
    }
  }
  // White noise is scaled exactly as tools/frame-validity.mjs scales it, so its frames are the
  // same frames; coloured noise is normalised to the requested RMS after filtering.
  let g = rms;
  if (NOISE_COLOR !== 'white') {
    let p = 0; for (let i = 0; i < length; i++) p += out[i] * out[i];
    g = rms / Math.sqrt(p / length);
  }
  for (let i = 0; i < length; i++) out[i] *= g;
  return out;
}

// Identical to tools/frame-validity.mjs addNoise, so the frames are the same frames.
export function addNoise(sig, snrDb, seed = 3) {
  if (!Number.isFinite(snrDb)) return { signal: sig, calibrationNoise: null };
  let p = 0;
  for (let i = 0; i < sig.length; i++) p += sig[i] * sig[i];
  const noiseRms = Math.sqrt(p / sig.length) / Math.pow(10, snrDb / 20);
  const noise = gaussianNoise(sig.length, noiseRms, seed);
  const signal = new Float32Array(sig.length);
  for (let i = 0; i < sig.length; i++) signal[i] = sig[i] + noise[i];
  return { signal, calibrationNoise: gaussianNoise(sig.length, noiseRms, seed + 1009) };
}

export async function analyzerFor(calibrationNoise, { mutate } = {}) {
  const { VoiceAnalyzer } = await import(process.env.DIAG_APP || '../app.js');
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SAMPLE_RATE;
  if (mutate) mutate(a, 'pre-calibration');
  if (calibrationNoise) {
    a.noiseCalibrationDuration = 0.5;
    const log = console.log; console.log = () => {};
    try {
      for (let i = 0; i + WINDOW <= calibrationNoise.length && !a.isCalibrated; i += HOP) {
        a.audioCtx._currentChunk = calibrationNoise.subarray(i, i + WINDOW);
        a.update(DT);
      }
      if (!a.isCalibrated) a.finalizeNoiseCalibration();
    } finally { console.log = log; }
  } else {
    a.isCalibrated = true; a.noiseFloor = 0.005; a.hfNoiseFloor = 0.001; a.micTiltBaselineDb = 0;
  }
  a.resonanceMethod = 'lpc';
  if (mutate) mutate(a, 'post-calibration');
  return a;
}

const relErr = (est, ref) => (est > 0 && ref > 0 ? Math.abs(est - ref) / ref : null);

// Run one stimulus and return per-frame records.
export async function runStimulus({ vowel, scale, f0, snrDb, mutate }) {
  const formants = VOWEL_FORMANTS[vowel].map((f) => f * scale);
  const trueDeltaF = fitFormantScale([...formants, 0]).deltaF;
  const { signal, calibrationNoise } = addNoise(
    synthVowel({ f0, formants, seconds: 1.2, sampleRate: SAMPLE_RATE }), snrDb);
  const a = await analyzerFor(calibrationNoise, { mutate });
  // Capture the full LPC pole list and the solve's return for the canonical ceiling.
  let poles = null; let lastSolve = null;
  const origRoots = a._findLPCRoots.bind(a);
  a._findLPCRoots = (coef, order) => {
    const r = origRoots(coef, order);
    poles = { re: Array.from(r.rootsRe.subarray(0, order)), im: Array.from(r.rootsIm.subarray(0, order)), order };
    return r;
  };
  const origLPC = a._resonanceLPC.bind(a);
  a._resonanceLPC = (opts) => { poles = null; const r = origLPC(opts); lastSolve = { r, poles, ceilingHz: opts?.ceilingHz }; return r; };
  const rows = [];
  let frame = 0;
  for (let i = 0; i + WINDOW <= signal.length; i += HOP, frame++) {
    lastSolve = null;
    a.audioCtx._currentChunk = signal.subarray(i, i + WINDOW);
    a.update(DT);
    const ran = a.lastPitch > 0 && a.pitchConfidence > 0.4 && a.vowelLikelihood > 0.25;
    let poleList = [];
    if (lastSolve?.poles) {
      const dsRate = 2 * (lastSolve.ceilingHz || 5512.5);
      const { re, im } = lastSolve.poles;
      for (let k = 0; k < re.length; k++) {
        if (im[k] <= 0) continue;
        const mag = Math.hypot(re[k], im[k]);
        poleList.push({ f: Math.round(Math.atan2(im[k], re[k]) * dsRate / (2 * Math.PI)),
          bw: Math.round(-dsRate * Math.log(Math.max(mag, 1e-12)) / Math.PI) });
      }
      poleList.sort((x, y) => x.f - y.f);
    }
    const raw = a.canonicalRaw.slice();
    const rawDeltaF = ran && raw.filter((x) => x > 0).length >= 2 ? fitFormantScale(raw).deltaF : 0;
    const accDeltaF = ran && a.frameValid ? fitFormantScale(a.canonicalAccepted).deltaF : 0;
    const out = !a.resonanceSuppressed ? a.formantScaleHz : 0;
    rows.push({
      vowel, scale, f0, snrDb, frame, t: +(i / SAMPLE_RATE).toFixed(4),
      refF0: f0, refFormants: formants.map(Math.round), trueDeltaF: +trueDeltaF.toFixed(1),
      pitch: +a.lastPitch.toFixed(1), pitchConf: +a.pitchConfidence.toFixed(2), vowelLik: +a.vowelLikelihood.toFixed(2),
      ran,
      poles: ran ? poleList : [],
      raw: raw.map(Math.round),
      slotErr: [0, 1, 2].map((k) => relErr(raw[k], formants[k])),
      spuriousF4: raw[3] > 0,
      residual: lastSolve?.r?.modelResidual != null ? +lastSolve.r.modelResidual.toFixed(3) : null,
      valid: a.frameValid, reasons: a.frameInvalidReasons.slice(),
      accepted: a.canonicalAccepted.map(Math.round),
      rawDeltaF: +rawDeltaF.toFixed(1), rawErr: relErr(rawDeltaF, trueDeltaF),
      accErr: relErr(accDeltaF, trueDeltaF),
      kalman: [a.canonicalF1, a.canonicalF2, a.canonicalF3, a.canonicalF4].map(Math.round),
      frameScale: +(a.formantScaleFrameHz || 0).toFixed(1), frameScaleErr: relErr(a.formantScaleFrameHz, trueDeltaF),
      pool: a._scalePool.length,
      suppressed: a.resonanceSuppressed, suppressReason: a.resonanceSuppressReason,
      terms: { snr: +(a.snrConfidence || 0).toFixed(2), snrDb: +(a.snrDbSmoothed || 0).toFixed(1),
        formant: +(a.canonicalConfidence || 0).toFixed(2), validity: +(a.validityRate || 0).toFixed(2),
        fit: +(a.formantScaleFitQuality || 0).toFixed(2), conf: +(a.resonanceSuppressionConfidence || 0).toFixed(3) },
      output: +out.toFixed(1), outErr: relErr(out, trueDeltaF),
    });
  }
  return rows;
}

export async function collectAll(snrDb, opts = {}) {
  const rows = [];
  for (const vowel of Object.keys(VOWEL_FORMANTS)) for (const scale of SCALES) for (const f0 of F0S) {
    rows.push(...await runStimulus({ vowel, scale, f0, snrDb, ...opts }));
  }
  return rows;
}

const pct = (n, d) => (d ? +(100 * n / d).toFixed(1) : null);

export function stageSummary(rows) {
  const ran = rows.filter((r) => r.ran);
  const s = {
    frames: rows.length,
    ran: pct(ran.length, rows.length),
    f1Bad: pct(ran.filter((r) => r.slotErr[0] == null || r.slotErr[0] > TOL).length, ran.length),
    f2Bad: pct(ran.filter((r) => r.slotErr[1] == null || r.slotErr[1] > TOL).length, ran.length),
    f3Bad: pct(ran.filter((r) => r.slotErr[2] == null || r.slotErr[2] > TOL).length, ran.length),
    f3Missing: pct(ran.filter((r) => !(r.raw[2] > 0)).length, ran.length),
    spuriousF4: pct(ran.filter((r) => r.spuriousF4).length, ran.length),
    rawBad: pct(ran.filter((r) => r.rawErr == null || r.rawErr > TOL).length, ran.length),
    invalid: pct(ran.filter((r) => !r.valid).length, ran.length),
    frameScaleBad: pct(ran.filter((r) => r.frameScaleErr == null || r.frameScaleErr > TOL).length, ran.length),
  };
  const emitted = rows.filter((r) => r.outErr != null);
  const correct = emitted.filter((r) => r.outErr <= TOL).length;
  s.outPrecision = pct(correct, emitted.length);
  s.outCorrect = pct(correct, rows.length);
  s.outWrong = pct(emitted.length - correct, rows.length);
  s.outNone = pct(rows.length - emitted.length, rows.length);
  const reasons = {};
  for (const r of rows.filter((x) => x.suppressed)) reasons[r.suppressReason] = (reasons[r.suppressReason] || 0) + 1;
  s.suppressReasons = Object.fromEntries(Object.entries(reasons).map(([k, v]) => [k, pct(v, rows.length)]));
  return s;
}

// For each noisy frame whose clean twin's output was correct, name the first stage that differs.
export function firstDivergence(cleanRows, noisyRows) {
  const key = (r) => `${r.vowel}|${r.scale}|${r.f0}|${r.frame}`;
  const clean = new Map(cleanRows.map((r) => [key(r), r]));
  const counts = {};
  let n = 0;
  for (const nr of noisyRows) {
    const cr = clean.get(key(nr));
    if (!cr || cr.outErr == null || cr.outErr > TOL) continue;
    if (nr.outErr != null && nr.outErr <= TOL) continue;
    n++;
    let stage;
    if (!nr.ran) stage = 'pitch/vowel gate did not run';
    else if (nr.slotErr[0] == null || nr.slotErr[0] > TOL) stage = 'raw F1';
    else if (nr.slotErr[1] == null || nr.slotErr[1] > TOL) stage = 'raw F2';
    else if (!(nr.raw[2] > 0)) stage = 'raw F3 missing';
    else if (nr.slotErr[2] > TOL) stage = 'raw F3 wrong';
    else if (nr.spuriousF4) stage = 'spurious F4';
    else if (!nr.valid) stage = 'validity gate rejected good frame';
    else if (nr.frameScaleErr == null || nr.frameScaleErr > TOL) stage = 'Kalman/scale (history)';
    else if (nr.suppressed) stage = `suppressed: ${nr.suppressReason}`;
    else stage = 'pool (history)';
    const tag = `${stage}${nr.outErr == null ? ' → no reading' : ' → wrong'}`;
    counts[tag] = (counts[tag] || 0) + 1;
  }
  return { n, stages: Object.fromEntries(Object.entries(counts).sort((x, y) => y[1] - x[1]).map(([k, v]) => [k, `${v} (${pct(v, n)}%)`])) };
}

if (process.argv[1] && process.argv[1].endsWith('resonance-noise-diagnostics.mjs')) {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
  const snrs = (arg('--snr') || '20,12').split(',').map(Number);
  const jsonl = arg('--jsonl');
  const clean = await collectAll(Infinity);
  const all = [...clean];
  console.log('clean', JSON.stringify(stageSummary(clean)));
  for (const snr of snrs) {
    const noisy = await collectAll(snr);
    all.push(...noisy);
    console.log(`${snr} dB`, JSON.stringify(stageSummary(noisy)));
    console.log(`${snr} dB first divergence (clean correct → noisy not):`, JSON.stringify(firstDivergence(clean, noisy), null, 1));
  }
  if (jsonl) fs.writeFileSync(jsonl, all.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
