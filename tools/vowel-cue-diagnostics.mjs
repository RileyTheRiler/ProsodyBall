#!/usr/bin/env node
// PHASE 5 follow-up — what duration and formant movement could add to the vowel classifier.
//
// MEASUREMENT ONLY. It changes no threshold, template, gate or estimator. Every classifier here
// except the shipped one is an ORACLE: a Gaussian classifier with pooled covariance (LDA), trained
// and tested 5-fold held out by speaker, used to measure how much a feature set carries, not
// proposed for shipping.
//
// Inputs:
//   - the corpus's own 10 ms F1–F3 tracks and published durations (Hillenbrand et al. 1995),
//   - the live path's per-frame output on the same recordings, made the way
//     tools/real-audio-benchmark.mjs makes it (fresh analyzer per speaker, 44.1 kHz, tokens in a
//     fixed order with 150 ms gaps, two passes, the second scored).
// The audio is James Hillenbrand's and carries no redistribution licence. It is read from the
// git-ignored cache that `node tools/real-audio-benchmark.mjs --fetch` fills, and the per-frame
// dump this tool derives from it is cached next to it (.cache/), never in the repo.
//
// Usage:
//   node tools/real-audio-benchmark.mjs --fetch      # once
//   node tools/vowel-cue-diagnostics.mjs             # ~3 min the first time (live dump), then seconds
//   node tools/vowel-cue-diagnostics.mjs --rebuild   # re-run the live dump (after a code change)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockAudioContext } from './run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { readPcm16, resample, AUDIO_DIR } from './real-audio-benchmark.mjs';
import { realTemplates, realSpeakers, HB_SET, buildTemplates, blendTemplates, pbSpeaker, FULL_SET } from './resonance-benchmark.mjs';
import { classifyVowel, formantPatternResiduals, normalizeResidualScale, VOWEL_TEMPLATES } from '../dsp-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const HB = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'hillenbrand-1995.json'), 'utf8'));
const CODE = Object.fromEntries(Object.entries(HB.vowelMap).map(([c, v]) => [v.ipa, c]));
const ALL = ['i', 'ɪ', 'e', 'ɛ', 'æ', 'ɑ', 'ɔ', 'o', 'ʊ', 'u', 'ʌ', 'ɝ'];
const TEN = HB_SET;                                   // the ten named (template) vowels
const PAIRS = [['i', 'ɪ'], ['u', 'ʊ'], ['æ', 'ɛ']];
const SR = 44100, W = 4096, HOP = Math.round(SR / 60), DT = HOP / SR, GAP_S = 0.15;
const LIVE_CACHE = path.join(path.dirname(AUDIO_DIR), 'vowel-cue-live.json');

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs) => { const s = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b); return s.length ? s[(s.length - 1) >> 1] : null; };
const pct = (x) => `${(100 * x).toFixed(1)}%`;
const rn = (f) => normalizeResidualScale(formantPatternResiduals([f[0], f[1], f[2]], 1000), undefined, 3).residuals;
// Folds as speakerHeldOutEval assigns them: sorted ids, round robin, seed 1.
const foldOf = new Map(HB.speakers.map((s) => s.id).sort((a, b) => a.localeCompare(b)).map((id, i) => [id, (i + 1) % 5]));

// --- the oracle: LDA, pooled covariance, equal priors --------------------------------------
function invert(M) {
  const n = M.length, A = M.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c]; for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c]; for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j]; }
  }
  return A.map((r) => r.slice(n));
}
export function ldaFit(rows, classes) {
  const k = rows[0].x.length, mu = {};
  for (const c of classes) { const xs = rows.filter((r) => r.y === c).map((r) => r.x); if (xs.length) mu[c] = Array.from({ length: k }, (_, i) => mean(xs.map((x) => x[i]))); }
  const S = Array.from({ length: k }, () => Array(k).fill(0)); let n = 0;
  for (const r of rows) { const m = mu[r.y]; if (!m) continue; n++; for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) S[i][j] += (r.x[i] - m[i]) * (r.x[j] - m[j]); }
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) S[i][j] = S[i][j] / Math.max(1, n - classes.length) + (i === j ? 1e-9 : 0);
  return { mu, P: invert(S), classes: Object.keys(mu) };
}
export function ldaPredict(m, x) {
  let best = null, bestS = -Infinity;
  for (const c of m.classes) {
    const d = x.map((v, i) => v - m.mu[c][i]); let s = 0;
    for (let i = 0; i < d.length; i++) for (let j = 0; j < d.length; j++) s += d[i] * m.P[i][j] * d[j];
    if (-s > bestS) { bestS = -s; best = c; }
  }
  return best;
}
function heldOut(rows, classes, feat) {
  const pred = new Array(rows.length);
  for (let k = 0; k < 5; k++) {
    const m = ldaFit(rows.filter((r) => foldOf.get(r.sp) !== k && classes.includes(r.y)).map((r) => ({ x: feat(r), y: r.y })), classes);
    rows.forEach((r, i) => { if (foldOf.get(r.sp) === k) pred[i] = ldaPredict(m, feat(r)); });
  }
  return pred;
}
const accuracy = (rows, pred, vowels) => {
  const rs = rows.map((r, i) => [r, pred[i]]).filter(([r]) => vowels.includes(r.y));
  return rs.filter(([r, p]) => p === r.y).length / rs.length;
};
const pairConfusions = (rows, pred) => PAIRS.map(([a, b]) => {
  const of = (v) => rows.map((r, i) => [r, pred[i]]).filter(([r]) => r.y === v);
  const A = of(a), B = of(b);
  return `${a}→${b} ${(100 * A.filter(([, p]) => p === b).length / A.length).toFixed(0)}% ${b}→${a} ${(100 * B.filter(([, p]) => p === a).length / B.length).toFixed(0)}%`;
}).join('  ');
const confusionOf = (rows, pred, v) => {
  const c = {}; let n = 0;
  rows.forEach((r, i) => { if (r.y === v) { n++; c[pred[i] || '—'] = (c[pred[i] || '—'] || 0) + 1; } });
  return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, m]) => `/${k}/ ${(100 * m / n).toFixed(0)}%`).join(', ');
};
// One decision per token: the label on most of its full-window voiced frames (ties abstain).
function majority(ids) {
  const c = {}; for (const id of ids) if (id) c[id] = (c[id] || 0) + 1;
  const r = Object.entries(c).sort((a, b) => b[1] - a[1]);
  return !r.length || (r[1] && r[1][1] === r[0][1]) ? null : r[0][0];
}

// --- corpus tracks -------------------------------------------------------------------------
let META = null;
function meta() {
  if (!META) {
    const p = path.join(AUDIO_DIR, 'metadata.jsonl');
    if (!fs.existsSync(p)) throw new Error(`no audio in ${AUDIO_DIR}: run node tools/real-audio-benchmark.mjs --fetch first`);
    META = new Map(fs.readFileSync(p, 'utf8').trim().split('\n').map((l) => { const m = JSON.parse(l); return [m.file_name, m]; }));
  }
  return META;
}
export function corpusRows() {
  const rows = [];
  for (const sp of HB.speakers) {
    const spMean = Math.exp(mean(ALL.map((v) => sp.tokens[v]?.durationMs).filter((x) => x > 0).map(Math.log)));
    for (const v of ALL) {
      const tok = sp.tokens[v], m = meta().get(`${sp.id}${CODE[v]}.wav`);
      if (!tok || !m || !(tok.f1 > 0 && tok.f2 > 0 && tok.f3 > 0)) continue;
      const tr = m.formant_1.map((_, k) => [m.formant_1[k], m.formant_2[k], m.formant_3[k]]);
      const idx = tr.map((f, k) => (f.every((x) => x > 0) ? k : -1)).filter((k) => k >= 0);
      if (idx.length < 5) continue;
      const lo = idx[0], hi = idx.at(-1);
      const at = (p) => {
        const c = lo + p * (hi - lo);
        const rs = idx.filter((k) => Math.abs(k - c) <= Math.max(1, 0.05 * (hi - lo))).map((k) => rn(tr[k]));
        return [0, 1].map((i) => mean(rs.map((r) => r[i])));
      };
      const pub3 = rn([tok.f1, tok.f2, tok.f3]);
      rows.push({ sp: sp.id, y: v, pub3, pub: pub3.slice(0, 2), r20: at(0.2), r50: at(0.5), r60: at(0.6), r80: at(0.8),
        durMs: tok.durationMs, relDur: Math.log(tok.durationMs / spMean) });
    }
  }
  return rows;
}

// --- live per-frame dump -------------------------------------------------------------------
async function liveDump() {
  if (fs.existsSync(LIVE_CACHE) && !process.argv.includes('--rebuild')) return JSON.parse(fs.readFileSync(LIVE_CACHE, 'utf8'));
  const { VoiceAnalyzer } = await import('../app.js');
  const r4 = (x) => (x == null ? null : Math.round(x * 1e4) / 1e4);
  const out = [];
  for (const sp of HB.speakers) {
    const toks = [];
    for (const v of ALL) {
      const file = `${sp.id}${CODE[v]}.wav`;
      if (!meta().get(file)) continue;
      const { sampleRate, data } = readPcm16(fs.readFileSync(path.join(AUDIO_DIR, file)));
      toks.push({ v, audio: resample(data, sampleRate, SR), durS: data.length / sampleRate });
    }
    const a = new VoiceAnalyzer();
    await a.start(null, { deviceId: 'mock' });
    a.audioCtx.sampleRate = SR;
    a.isCalibrated = true; a.noiseFloor = 0.005; a.hfNoiseFloor = 0.001; a.micTiltBaselineDb = 0;
    a.resonanceMethod = 'lpc';
    const gap = new Float32Array(Math.round(GAP_S * SR));
    for (const pass of [0, 1]) {
      for (const t of toks) {
        const sig = new Float32Array(gap.length * 2 + t.audio.length);
        sig.set(t.audio, gap.length);
        const frames = [];
        for (let i = 0; i + W <= sig.length; i += HOP) {
          a.audioCtx._currentChunk = sig.subarray(i, i + W);
          a.update(DT);
          if (pass === 0) continue;
          frames.push({
            t: +((i - gap.length) / SR).toFixed(4),
            voiced: a.lastPitch > 0 && a.pitchConfidence > 0.4 && a.vowelLikelihood > 0.25,
            inside: +(Math.max(0, Math.min(i + W, gap.length + t.audio.length) - Math.max(i, gap.length)) / W).toFixed(3),
            rn: (a.formantPatternNormalized || []).slice(0, 3).map(r4),
            id: a.vowelId, why: a.vowelAbstainReason, rh: a.rhoticFrame,
          });
        }
        if (pass === 1) out.push({ sp: sp.id, g: sp.group, v: t.v, durS: t.durS, frames });
      }
    }
  }
  fs.mkdirSync(path.dirname(LIVE_CACHE), { recursive: true });
  fs.writeFileSync(LIVE_CACHE, JSON.stringify(out));
  return out;
}
const hasR = (f) => f.voiced && f.rn.length >= 2 && f.rn[0] != null && f.rn[1] != null;
const avg2 = (fr) => [0, 1].map((i) => mean(fr.map((f) => f.rn[i])));

export function liveRows(toks) {
  const bySp = {};
  for (const t of toks) {
    const vf = t.frames.filter((f) => f.voiced && f.inside > 0);
    t.span = vf.length ? vf.at(-1).t - vf[0].t + DT : 0;
    t.onset = vf.length ? vf[0].t : null;
    (bySp[t.sp] ||= []).push(t);
  }
  for (const ts of Object.values(bySp)) {
    const m = Math.exp(mean(ts.filter((t) => t.span > 0).map((t) => Math.log(t.span))));
    const md = Math.exp(mean(ts.map((t) => Math.log(t.durS))));
    for (const t of ts) { t.relSpan = t.span > 0 ? Math.log(t.span / m) : 0; t.relDur = Math.log(t.durS / md); }
  }
  return toks.map((t) => {
    const any = t.frames.filter((f) => hasR(f) && f.inside > 0);
    const full = t.frames.filter((f) => hasR(f) && f.inside >= 1);
    const src = full.length >= 2 ? full : any;
    const row = { sp: t.sp, y: t.v, maj: majority(t.frames.filter((f) => f.voiced && f.inside >= 1).map((f) => f.id)), ok: src.length >= 2, t };
    if (!row.ok) return row;
    const k = Math.max(1, Math.floor(any.length / 3));
    const e = avg2(any.slice(0, k)), l = avg2(any.slice(-k));
    return { ...row, st: [0, 1].map((i) => median(src.map((f) => f.rn[i]))), mv: [l[0] - e[0], l[1] - e[1]],
      relSpan: t.relSpan, relDur: t.relDur, span: t.span, dur: t.durS };
  });
}

// --- the report ----------------------------------------------------------------------------
function pairRelabel(rows, base, feat) {
  const out = base.slice();
  for (const pair of PAIRS) {
    const p = heldOut(rows, pair, feat);
    rows.forEach((r, i) => { if (pair.includes(base[i])) out[i] = p[i]; });
  }
  return out;
}

export async function report() {
  const C = corpusRows(), C10 = C.filter((r) => TEN.includes(r.y));
  const st = (r) => r.pub;
  const mv = (r, a = 'r20', b = 'r80') => [r[b][0] - r[a][0], r[b][1] - r[a][1]];
  console.log('VOWEL PAIRS: what duration and formant movement carry (oracle = LDA, 5-fold held out by speaker)');
  console.log(`\n1. CORPUS TRACKS (${C10.length} tokens, ten named vowels)`);
  const shipped = C10.map((r) => classifyVowel(r.pub3, { preNormalized: true }).vowel);
  console.log(`   shipped classifier on published steady states: ${pct(accuracy(C10, shipped, TEN))}   ${pairConfusions(C10, shipped)}`);
  const F = {
    'static r′1,r′2': st,
    '+ raw duration (log ms)': (r) => [...st(r), Math.log(r.durMs)],
    '+ speaker-relative duration': (r) => [...st(r), r.relDur],
    '+ movement r′(80%)−r′(20%)': (r) => [...st(r), ...mv(r)],
    '+ movement r′(60%)−r′(20%)': (r) => [...st(r), ...mv(r, 'r20', 'r60')],
    '+ movement r′(50%)−r′(20%)': (r) => [...st(r), ...mv(r, 'r20', 'r50')],
    '+ relative duration + movement': (r) => [...st(r), r.relDur, ...mv(r)],
  };
  for (const [name, f] of Object.entries(F)) {
    const p = heldOut(C10, TEN, f);
    console.log(`   LDA ${name.padEnd(32)} ${pct(accuracy(C10, p, TEN))}   ${pairConfusions(C10, p)}`);
  }
  for (const [name, f] of [['static', st], ['+ relative duration + movement', F['+ relative duration + movement']]]) {
    const p = pairRelabel(C10, shipped, f);
    console.log(`   shipped, pair re-decided by LDA ${name.padEnd(30)} ${pct(accuracy(C10, p, TEN))}   ${pairConfusions(C10, p)}`);
  }

  console.log('\n2. WHERE THE STATIC LOSS IS: shipped template vs the corpus, per vowel (median r′1, r′2)');
  for (const v of ['i', 'ɪ', 'u', 'ʊ', 'æ', 'ɛ']) {
    const xs = C10.filter((r) => r.y === v);
    console.log(`   /${v}/ template ${VOWEL_TEMPLATES[v].slice(0, 2).map((x) => x.toFixed(3)).join(', ')}   published ${[0, 1].map((i) => median(xs.map((r) => r.pub[i])).toFixed(3)).join(', ')}   shipped correct ${pct(accuracy(xs, shipped.filter((_, i) => C10[i].y === v), [v]))}`);
  }

  const toks = await liveDump();
  const L = liveRows(toks).filter((r) => TEN.includes(r.y)), Lok = L.filter((r) => r.ok);
  const corr = (a, b) => { const ma = mean(a), mb = mean(b); let s = 0, sa = 0, sb = 0; for (let i = 0; i < a.length; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return s / Math.sqrt(sa * sb); };
  console.log(`\n3. LIVE TRACKS (${L.length} tokens; ${Lok.length} with live residuals; the rest count as wrong)`);
  console.log(`   live voiced span vs the clip's duration: r = ${corr(Lok.map((r) => r.span), Lok.map((r) => r.dur)).toFixed(2)} (speaker-relative ${corr(Lok.map((r) => r.relSpan), Lok.map((r) => r.relDur)).toFixed(2)}).` +
    ' These are vowel-only cuts between silences; in connected speech a voiced run is not a vowel.');
  const majP = L.map((r) => r.maj);
  console.log(`   shipped, token majority: ${pct(accuracy(L, majP, TEN))}   ${pairConfusions(L, majP)}`);
  const LF = {
    'static (live median r′1,r′2)': (r) => r.st,
    '+ live relative span': (r) => [...r.st, r.relSpan],
    '+ true relative duration': (r) => [...r.st, r.relDur],
    '+ live movement': (r) => [...r.st, ...r.mv],
    '+ live relative span + movement': (r) => [...r.st, r.relSpan, ...r.mv],
  };
  const widen = (p) => L.map((r) => { const i = Lok.indexOf(r); return i >= 0 ? p[i] : null; });
  for (const [name, f] of Object.entries(LF)) {
    const p = widen(heldOut(Lok, TEN, f));
    console.log(`   LDA ${name.padEnd(34)} ${pct(accuracy(L, p, TEN))}   ${pairConfusions(L, p)}`);
  }
  for (const [name, f] of Object.entries(LF)) {
    const base = Lok.map((r) => r.maj), p = widen(pairRelabel(Lok, base, f));
    const out = L.map((r, i) => (Lok.includes(r) ? p[i] : r.maj));
    console.log(`   shipped, pair re-decided by ${name.padEnd(34)} ${pct(accuracy(L, out, TEN))}   ${pairConfusions(L, out)}`);
  }

  console.log('\n4. CAUSAL: the label τ after voicing onset, from frames up to τ (tokens still voiced at τ; no duration, the vowel has not ended)');
  for (const tau of [50, 100, 150, 200, 250, 300]) {
    const cr = [];
    for (const r of Lok) {
      const fr = r.t.frames.filter((f) => f.voiced && f.inside > 0 && f.t - r.t.onset <= tau / 1000 + 1e-9);
      const rf = fr.filter(hasR);
      if (r.span * 1000 < tau || rf.length < 2) continue;
      const k = Math.max(1, Math.min(3, Math.floor(rf.length / 2)));
      const e = avg2(rf.slice(0, k)), l = avg2(rf.slice(-k));
      cr.push({ sp: r.sp, y: r.y, now: fr.at(-1).id, st: [0, 1].map((i) => median(rf.map((f) => f.rn[i]))), mv: [l[0] - e[0], l[1] - e[1]] });
    }
    const pS = heldOut(cr, TEN, (r) => r.st), pM = heldOut(cr, TEN, (r) => [...r.st, ...r.mv]);
    const pairs = (p) => PAIRS.map((pp) => { const x = cr.map((r, i) => [r, p[i]]).filter(([r]) => pp.includes(r.y)); return `${pp.join('')} ${(100 * x.filter(([r, q]) => q === r.y).length / x.length).toFixed(0)}`; }).join(' ');
    console.log(`   τ=${String(tau).padStart(3)} ms n=${String(cr.length).padStart(4)}  shipped frame ${pct(accuracy(cr, cr.map((r) => r.now), TEN))} [${pairs(cr.map((r) => r.now))}]` +
      `  LDA static so far ${pct(accuracy(cr, pS, TEN))} [${pairs(pS)}]  + movement so far ${pct(accuracy(cr, pM, TEN))} [${pairs(pM)}]`);
  }

  console.log('\n5. A ONE-SECOND STEADY HOLD (each vowel\'s corpus mean, no movement), read by models trained on the corpus');
  const hold = { 'static': [st, (v) => v], '+ relative duration': [(r) => [...st(r), r.relDur], (v) => [...v, Math.log(1000 / 260)]],
    '+ movement': [(r) => [...st(r), ...mv(r)], (v) => [...v, 0, 0]] };
  for (const [name, [f, h]] of Object.entries(hold)) {
    const m = ldaFit(C10.map((r) => ({ x: f(r), y: r.y })), TEN);
    console.log(`   ${name.padEnd(22)} ` + TEN.map((v) => { const mu = [0, 1].map((i) => mean(C10.filter((r) => r.y === v).map((r) => r.pub[i]))); const p = ldaPredict(m, h(mu)); return p === v ? `/${v}/ ok` : `/${v}/→/${p}/`; }).join('  '));
  }

  console.log('\n6. /e/ ON LIVE TRACKS: an 11-vowel oracle (ten named + /e/)');
  const E = liveRows(toks).filter((r) => r.ok && (TEN.includes(r.y) || r.y === 'e')), ELEVEN = [...TEN, 'e'];
  const E10 = E.filter((r) => TEN.includes(r.y));
  for (const [name, f] of [['static', (r) => r.st], ['+ live relative span + movement', (r) => [...r.st, r.relSpan, ...r.mv]]]) {
    const p = heldOut(E, ELEVEN, f), p10 = heldOut(E10, TEN, f);
    console.log(`   ${name.padEnd(32)} named vowels ${pct(accuracy(E10, p10, TEN))} without /e/ → ${pct(accuracy(E, p, TEN))} with; /e/ read as ${confusionOf(E, p, 'e')}; /ɪ/ as ${confusionOf(E, p, 'ɪ')}`);
  }
  console.log(`   shipped: /e/ token majority read as ${confusionOf(E.filter((r) => r.y === 'e'), E.filter((r) => r.y === 'e').map((r) => r.maj), 'e')}`);

  console.log('\n7. TEMPLATE PLACEMENT, offline on the same live frames (shipped SD, scatter and gates)');
  const HBT = realTemplates(realSpeakers({ vowels: HB_SET }), { vowels: HB_SET, dims: 3 });
  const pbNorms = ['male', 'female'].map((s) => pbSpeaker(s));
  // The shipped /i/ is Hillenbrand's mean over all 139 speakers, so on these speakers it is
  // in-sample; the held-out row rebuilds it from the other folds' speakers. 'Blended /i/' is the
  // template before December 18, 2026 (P&B and Hillenbrand averaged), scored with today's SDs.
  const variants = { shipped: () => VOWEL_TEMPLATES,
    'shipped, /i/ held out by speaker': (k) => ({ ...VOWEL_TEMPLATES, i: realTemplates(realSpeakers({ vowels: HB_SET }).filter((s) => foldOf.get(s.id) !== k), { vowels: ['i'], dims: 3 }).i }),
    'blended /i/ (before)': () => ({ ...VOWEL_TEMPLATES, i: blendTemplates(buildTemplates(FULL_SET), HBT, ['i']).i }),
    'Hillenbrand /u/ as well': () => ({ ...VOWEL_TEMPLATES, u: HBT.u }), 'Hillenbrand only': () => HBT, 'P&B only': () => buildTemplates(FULL_SET) };
  for (const [name, mk] of Object.entries(variants)) {
    let n = 0, c = 0; const tokP = [], tokR = [];
    for (const t of toks.filter((x) => TEN.includes(x.v))) {
      const T = mk(foldOf.get(t.sp)), ids = [];
      for (const f of t.frames) {
        if (!(f.voiced && f.inside >= 1)) continue;
        let id = f.id;
        if (!f.rh && f.rn[0] != null && f.rn[1] != null && ['ambiguous', 'not-a-vowel', 'out-of-inventory', 'ok'].includes(f.why)) id = classifyVowel(f.rn, { templates: T, preNormalized: true }).vowel;
        n++; c += id === t.v; ids.push(id);
      }
      tokR.push({ y: t.v }); tokP.push(majority(ids));
    }
    const T0 = mk(0);
    const pbMiss = pbNorms.flatMap((s) => s.residuals.map((r, i) => [FULL_SET[i], classifyVowel(r, { templates: T0, preNormalized: true }).vowel, s.sex])).filter(([v, id]) => TEN.includes(v) && id !== v);
    console.log(`   ${name.padEnd(38)} frames ${pct(c / n)} tokens ${pct(accuracy(tokR, tokP, TEN))}   ${pairConfusions(tokR, tokP)}   P&B norms missed: ${pbMiss.map(([v, id, s]) => `${s[0]}:/${v}/→${id ? '/' + id + '/' : '—'}`).join(' ') || 'none'}`);
  }
}

if (process.argv[1] && process.argv[1].endsWith('vowel-cue-diagnostics.mjs')) await report();
