#!/usr/bin/env node
// PHASE 5 (Tier 2) — the live resonance path on REAL AUDIO, against hand-checked formants.
//
// Tier 1 (tools/real-speaker-benchmark.mjs) ran the classifier on Hillenbrand et al.'s (1995)
// MEASURED formants. That tests the templates and the gates; it cannot test the extractor,
// because it never touches audio. This tool feeds the same 139 speakers' recordings through
// VoiceAnalyzer.update() — the live path, unmodified — and scores every frame against the
// corpus's own formant tracks.
//
// AUDIO. The recordings are James Hillenbrand's and carry no redistribution licence (see the
// provenance note in tools/fetch-hillenbrand.mjs). They are NOT committed and must never be:
// `--fetch` downloads them into a local cache (default .cache/hillenbrand-audio, gitignored),
// and everything this tool writes is a measurement. The copy fetched is the Hugging Face
// dataset MLSpeech/hillenbrand_vowels: 1668 vowel-only clips at 16 kHz with 10 ms F1–F4
// tracks. Its tracks pass through the published steady-state values (fixtures/
// hillenbrand-1995.json) to a median 0.3% (F1, F2) and 0.14% (F3), and every clip's length
// matches the published vowel duration to ±0.4 ms, so the clips and tracks are the corpus's
// own. The author's site no longer serves the audio directly.
//
// HOW A SPEAKER IS RUN. One fresh analyzer per speaker, configured as tools/rho-rhotic.mjs
// configures it. The speaker's twelve tokens are upsampled to 44.1 kHz (a browser never runs
// the analyzer at 16 kHz) and played in a fixed order with 150 ms of silence between them,
// twice: the first pass fills the scale pool, the second is scored. Each scored frame's
// reference is the corpus track averaged over the same 93 ms Hamming window the LPC saw.
//
// TWO CONDITIONS. 'default': the 5512.5 Hz LPC ceiling every user starts with. 'calibrated':
// the ceiling chosen by calibrateLpcCeiling() over the speaker's own /ʌ/ /i/ /u/ /æ/ /ɑ/ —
// the five vowels the calibration wizard asks for — which is what a user who has calibrated
// runs at. These tokens are ~300 ms, not the wizard's multi-second holds, so a segment that
// falls short of the wizard's 12-window minimum is dropped exactly as the wizard drops it.
//
// THIS MEASURES. It changes no threshold, template or weight.
//
// Usage:
//   node tools/real-audio-benchmark.mjs --fetch            # download the clips (once)
//   node tools/real-audio-benchmark.mjs                    # the report, both conditions
//   node tools/real-audio-benchmark.mjs --speakers=m01,w05 --condition=default
//   node tools/real-audio-benchmark.mjs --json=out.json    # per-frame rows as well
//   HB_AUDIO_DIR=/path node tools/real-audio-benchmark.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockAudioContext } from './run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { realSpeaker, HB_SET, speakerHeldOutEval } from './resonance-benchmark.mjs';
import { adaptVowelTemplates } from '../dsp-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const HB = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'hillenbrand-1995.json'), 'utf8'));
const CODE_TO_IPA = Object.fromEntries(Object.entries(HB.vowelMap).map(([c, v]) => [c, v.ipa]));
const IPA_TO_CODE = Object.fromEntries(Object.entries(CODE_TO_IPA).map(([c, v]) => [v, c]));

export const DATASET = 'MLSpeech/hillenbrand_vowels';
const BASE_URL = `https://huggingface.co/datasets/${DATASET}/resolve/main`;
const arg = (name, dflt) => {
  const hit = process.argv.find((x) => x.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
export const AUDIO_DIR = path.resolve(arg('dir', process.env.HB_AUDIO_DIR || path.join(ROOT, '.cache', 'hillenbrand-audio')));

const SR = 44100, W = 4096, HOP = Math.round(SR / 60), DT = HOP / SR;
const GAP_S = 0.15;
// Fixed playing order: the twelve vowels as the corpus lists them.
const ORDER = ['i', 'ɪ', 'e', 'ɛ', 'æ', 'ɑ', 'ɔ', 'o', 'ʊ', 'u', 'ʌ', 'ɝ'];
// The calibration wizard's five vowels (calibration-wizard.js VOWEL_SET_PROMPTS); its "uh" is /ʌ/ here.
const CALIBRATION_VOWELS = ['ʌ', 'i', 'u', 'æ', 'ɑ'];
const CALIBRATION_MIN_WINDOWS = 12;

// --- fetching ------------------------------------------------------------------------------
async function fetchAll() {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  const metaPath = path.join(AUDIO_DIR, 'metadata.jsonl');
  const get = async (url) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`${r.status} ${url}`);
        return Buffer.from(await r.arrayBuffer());
      } catch (e) {
        if (attempt >= 3) throw e;
        await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
      }
    }
  };
  if (!fs.existsSync(metaPath)) fs.writeFileSync(metaPath, await get(`${BASE_URL}/metadata.jsonl`));
  const names = fs.readFileSync(metaPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l).file_name);
  const todo = names.filter((n) => !fs.existsSync(path.join(AUDIO_DIR, n)));
  let done = 0;
  const worker = async () => {
    while (todo.length) {
      const n = todo.pop();
      fs.writeFileSync(path.join(AUDIO_DIR, n), await get(`${BASE_URL}/${n}`));
      if (++done % 200 === 0) console.log(`  ${done} fetched`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  console.log(`${names.length} clips in ${AUDIO_DIR}`);
}

// --- audio ---------------------------------------------------------------------------------
// node-wav refuses at least one of these clips (m31oo.wav) despite a valid header, so read
// PCM16 directly.
export function readPcm16(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not RIFF/WAVE');
  let off = 12, fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4), size = buf.readUInt32LE(off + 4), body = off + 8;
    if (id === 'fmt ') {
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    }
    if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16 || fmt.channels !== 1) throw new Error(`want PCM16 mono, got ${JSON.stringify(fmt)}`);
      const n = Math.floor(Math.min(size, buf.length - body) / 2);
      const data = new Float32Array(n);
      for (let i = 0; i < n; i++) data[i] = buf.readInt16LE(body + 2 * i) / 32768;
      return { sampleRate: fmt.sampleRate, data };
    }
    off = body + size + (size & 1);
  }
  throw new Error('no data chunk');
}

// Band-limited resampling: Hann-windowed sinc, cutoff 0.95 × the lower Nyquist.
export function resample(x, from, to, halfTaps = 24) {
  const ratio = to / from, n = Math.floor(x.length * ratio), y = new Float32Array(n);
  const fc = 0.95 * Math.min(1, ratio) / 2;          // cycles per INPUT sample
  for (let j = 0; j < n; j++) {
    const p = j / ratio, k0 = Math.floor(p);
    let s = 0;
    for (let k = k0 - halfTaps + 1; k <= k0 + halfTaps; k++) {
      if (k < 0 || k >= x.length) continue;
      const t = p - k;
      const sinc = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
      const w = 0.5 + 0.5 * Math.cos(Math.PI * t / halfTaps);
      s += x[k] * sinc * w;
    }
    y[j] = s;
  }
  return y;
}

let META = null;
function meta() {
  if (META) return META;
  const p = path.join(AUDIO_DIR, 'metadata.jsonl');
  if (!fs.existsSync(p)) throw new Error(`no audio in ${AUDIO_DIR}: run with --fetch first`);
  META = new Map(fs.readFileSync(p, 'utf8').trim().split('\n').map((l) => {
    const m = JSON.parse(l);
    return [m.file_name, m];
  }));
  return META;
}

function loadToken(speakerId, vowel) {
  const file = `${speakerId}${IPA_TO_CODE[vowel]}.wav`;
  const m = meta().get(file);
  if (!m) return null;
  const { sampleRate, data } = readPcm16(fs.readFileSync(path.join(AUDIO_DIR, file)));
  return {
    vowel, file,
    audio: resample(data, sampleRate, SR),
    tracks: [m.formant_1, m.formant_2, m.formant_3, m.formant_4],
  };
}

// The reference for a window starting `startS` into the token: each track, Hamming-weighted over
// the same 93 ms the LPC saw, over the track frames inside the token that carry a value. Also how
// far that formant moves inside the window, so a diphthongal stretch can be told from a steady one.
const TRACK_STEP_S = 0.01;
function referenceFor(tracks, startS) {
  const winS = W / SR, out = [], move = [];
  for (const tr of tracks) {
    let sw = 0, s = 0, lo = Infinity, hi = -Infinity;
    for (let k = 0; k < tr.length; k++) {
      const t = (k + 0.5) * TRACK_STEP_S - startS;
      if (t < 0 || t > winS || !(tr[k] > 0)) continue;
      const w = 0.54 - 0.46 * Math.cos(2 * Math.PI * t / winS);
      s += w * tr[k]; sw += w; lo = Math.min(lo, tr[k]); hi = Math.max(hi, tr[k]);
    }
    out.push(sw > 0 ? s / sw : 0);
    move.push(sw > 0 ? (hi - lo) / (s / sw) : 0);
  }
  return { ref: out, move };
}

async function newAnalyzer() {
  const { VoiceAnalyzer } = await import('../app.js');
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SR;
  a.isCalibrated = true; a.noiseFloor = 0.005; a.hfNoiseFloor = 0.001; a.micTiltBaselineDb = 0;
  a.resonanceMethod = 'lpc';
  return a;
}

const voiced = (a) => a.lastPitch > 0 && a.pitchConfidence > 0.4 && a.vowelLikelihood > 0.25;

// --- one speaker ---------------------------------------------------------------------------
export async function runSpeaker(speaker, { condition = 'default', adaptVowels = true, adaptFrom = null } = {}) {
  const tokens = ORDER.map((v) => loadToken(speaker.id, v)).filter(Boolean);
  const a = await newAnalyzer();
  let calibration = null;
  if (condition === 'calibrated') {
    // The wizard's segments are the raw 4096-sample windows of each production.
    const segments = [], heldVowels = [], heldSegments = [];
    for (const v of CALIBRATION_VOWELS) {
      const t = tokens.find((x) => x.vowel === v);
      if (!t) continue;
      const seg = [];
      for (let i = 0; i + W <= t.audio.length; i += HOP) seg.push(Array.from(t.audio.subarray(i, i + W)));
      if (seg.length >= CALIBRATION_MIN_WINDOWS) segments.push(seg);
      heldSegments.push(seg); heldVowels.push(v);
    }
    calibration = segments.length >= 3
      ? a.calibrateLpcCeiling(segments)
      : { selected: false, reason: 'insufficient-vowels', segments: segments.length };
    calibration.segments = segments.length;
    // The wizard's other use of the same holds: the user's own /æ/ moves their /æ/ template
    // (adaptVowelTemplates). Measured on every token, not only those long enough for the
    // ceiling search: half these speakers' /hVd/ tokens are shorter than the wizard's 12-window
    // minimum, which a real multi-second hold never is, and measureVowelSetPatterns keeps its
    // own 6-frame floor. NOTE the /æ/ here is the same recording the /æ/ frames below are
    // scored on, so this condition's /æ/ row is in-sample; tools/vowel-adaptation.mjs has the
    // held-out measurement.
    if (adaptVowels) {
      const patterns = a.measureVowelSetPatterns(heldSegments, heldVowels);
      const measured = adaptFrom ? adaptFrom(patterns) : patterns['æ'];
      const adapted = adaptVowelTemplates(measured);
      a.vowelTemplates = adapted.templates;
      calibration.vowelPatterns = patterns;
      calibration.adaptation = { applied: adapted.applied, reason: adapted.reason, d2: adapted.d2 };
    }
  }
  const gap = new Float32Array(Math.round(GAP_S * SR));
  const frames = [], scaleAtTokenEnd = [];
  for (const pass of [0, 1]) {
    for (const t of tokens) {
      // A run of [gap][token][gap]; windows are taken over it so the edges are seen as the
      // live path would see a word onset.
      const sig = new Float32Array(gap.length * 2 + t.audio.length);
      sig.set(t.audio, gap.length);
      for (let i = 0; i + W <= sig.length; i += HOP) {
        a.audioCtx._currentChunk = sig.subarray(i, i + W);
        a.update(DT);
        if (pass === 0 || !voiced(a)) continue;
        const startS = (i - gap.length) / SR;
        const inside = Math.max(0, Math.min(i + W, gap.length + t.audio.length) - Math.max(i, gap.length)) / W;
        if (inside <= 0) continue;
        const { ref, move } = referenceFor(t.tracks, startS);
        frames.push({
          speaker: speaker.id, group: speaker.group, vowel: t.vowel, inside: +inside.toFixed(3),
          ref: ref.map(Math.round), move: move.map((x) => +x.toFixed(3)),
          raw: a.canonicalRaw.map(Math.round),
          accepted: a.canonicalAccepted.map(Math.round),
          tracked: [a.canonicalF1, a.canonicalF2, a.canonicalF3, a.canonicalF4].map(Math.round),
          valid: a.frameValid, reasons: a.frameInvalidReasons,
          vowelId: a.vowelId, abstain: a.vowelAbstainReason,
          scaleHz: Math.round(a.formantScaleHz), frameScaleHz: Math.round(a.formantScaleFrameHz),
          pitch: Math.round(a.lastPitch), ceilingHz: a.lpcCeilingHz || 5512.5,
        });
      }
      if (pass === 1 && a.formantScaleHz > 0) scaleAtTokenEnd.push(a.formantScaleHz);
    }
  }
  return { frames, scaleAtTokenEnd, calibration, ceilingHz: a.lpcCeilingHz || 5512.5 };
}

// --- scoring -------------------------------------------------------------------------------
const median = (xs) => { const s = [...xs].sort((p, q) => p - q); return s.length ? s[(s.length - 1) >> 1] : NaN; };
const pctile = (xs, f) => { const s = [...xs].sort((p, q) => p - q); return s.length ? s[Math.floor(f * (s.length - 1))] : NaN; };
const pct = (x) => `${(100 * x).toFixed(1)}%`;

export function formantError(frames, key, i, { full = true } = {}) {
  const rows = frames.filter((f) => f.ref[i] > 0 && (!full || f.inside >= 1));
  const have = rows.filter((f) => f[key][i] > 0);
  const err = have.map((f) => (f[key][i] - f.ref[i]) / f.ref[i]);
  const abs = err.map(Math.abs);
  return {
    n: rows.length, present: rows.length ? have.length / rows.length : 0,
    medianAbs: median(abs), p90Abs: pctile(abs, 0.9), bias: median(err),
    within5: abs.length ? abs.filter((x) => x <= 0.05).length / abs.length : 0,
    within10: abs.length ? abs.filter((x) => x <= 0.10).length / abs.length : 0,
  };
}

export function vowelScore(frames, { full = true, vowels = HB_SET } = {}) {
  const rows = frames.filter((f) => vowels.includes(f.vowel) && (!full || f.inside >= 1));
  const out = { n: rows.length, correct: 0, wrong: 0, abstain: 0, perVowel: {}, confusion: {} };
  for (const f of rows) {
    const b = f.vowelId == null ? 'abstain' : f.vowelId === f.vowel ? 'correct' : 'wrong';
    out[b]++;
    const pv = out.perVowel[f.vowel] ||= { correct: 0, wrong: 0, abstain: 0 };
    pv[b]++;
    const c = out.confusion[f.vowel] ||= {};
    c[f.vowelId || '—'] = (c[f.vowelId || '—'] || 0) + 1;
  }
  return out;
}

// One decision per TOKEN: the vowel named on most of its full-window frames (ties and an
// all-abstain token count as abstaining). Closer to what a nucleus-level statistic sees.
export function tokenScore(frames, { vowels = HB_SET } = {}) {
  const byTok = new Map();
  for (const f of frames) {
    if (!vowels.includes(f.vowel) || f.inside < 1) continue;
    const k = `${f.speaker}|${f.vowel}`;
    (byTok.get(k) || byTok.set(k, []).get(k)).push(f.vowelId);
  }
  const out = { n: 0, correct: 0, wrong: 0, abstain: 0, noFullWindow: 0 };
  for (const [k, ids] of byTok) {
    const counts = {};
    for (const id of ids) if (id) counts[id] = (counts[id] || 0) + 1;
    const ranked = Object.entries(counts).sort((p, q) => q[1] - p[1]);
    const truth = k.split('|')[1];
    out.n++;
    if (!ranked.length || (ranked[1] && ranked[1][1] === ranked[0][1])) out.abstain++;
    else if (ranked[0][0] === truth) out.correct++;
    else out.wrong++;
  }
  return out;
}

export async function run({ condition = 'default', speakers = null, onSpeaker, adaptVowels = true, adaptFrom = null } = {}) {
  const list = HB.speakers.filter((s) => !speakers || speakers.includes(s.id));
  const results = [];
  for (const s of list) {
    const r = await runSpeaker(s, { condition, adaptVowels, adaptFrom });
    const reference = realSpeaker(s, { vowels: HB_SET, includeF4: true }).scaleHz;
    results.push({ id: s.id, group: s.group, reference, ...r });
    if (onSpeaker) onSpeaker(results.at(-1));
  }
  return results;
}

function report(condition, results) {
  const frames = results.flatMap((r) => r.frames);
  const groups = ['men', 'women', 'boys', 'girls'];
  console.log(`\n=== CONDITION: ${condition} ===`);
  if (condition === 'calibrated') {
    const ceil = results.map((r) => r.ceilingHz);
    const sel = results.filter((r) => r.calibration?.selected).length;
    console.log(`  ceiling selected for ${sel}/${results.length} speakers; by group: ` + groups.map((g) => {
      const cs = results.filter((r) => r.group === g).map((r) => r.ceilingHz);
      return `${g} median ${median(cs)} Hz`;
    }).join('   ') + `   (all: ${[...new Set(ceil)].sort((p, q) => p - q).join(', ')})`);
    const ad = results.map((r) => r.calibration?.adaptation).filter(Boolean);
    const why = {};
    for (const x of ad) if (!x.applied) why[x.reason] = (why[x.reason] || 0) + 1;
    console.log(`  /æ/ template adapted to the speaker's own /æ/ for ${ad.filter((x) => x.applied).length}/${results.length} speakers` +
      (Object.keys(why).length ? ` (not: ${Object.entries(why).map(([k, n]) => `${k} ${n}`).join(', ')})` : '') +
      '. The /æ/ row below is IN-SAMPLE (calibrated on the same recording); see tools/vowel-adaptation.mjs.');
  }
  console.log(`  ${frames.length} voiced frames scored over ${results.length} speakers ` +
    `(${frames.filter((f) => f.inside >= 1).length} with the whole 93 ms window inside the vowel)`);

  console.log('\n  FORMANTS vs the corpus tracks (full-window frames; error relative to the reference)');
  console.log('    stage        formant  present   median |err|   p90 |err|   bias     ≤5%     ≤10%');
  for (const [label, key] of [['raw LPC', 'raw'], ['after gates', 'accepted'], ['tracked', 'tracked']]) {
    for (let i = 0; i < 4; i++) {
      const e = formantError(frames, key, i);
      if (!e.n) continue;
      console.log(`    ${label.padEnd(12)} F${i + 1}       ${pct(e.present).padStart(6)}   ${pct(e.medianAbs).padStart(10)}   ` +
        `${pct(e.p90Abs).padStart(9)}   ${(e.bias >= 0 ? '+' : '') + pct(e.bias).padStart(6)}  ${pct(e.within5).padStart(6)}  ${pct(e.within10).padStart(6)}`);
    }
  }
  console.log('    tracked, by group (F1 / F2 / F3 within 10%):');
  for (const g of groups) {
    const fr = frames.filter((f) => f.group === g);
    console.log(`      ${g.padEnd(6)} ` + [0, 1, 2].map((i) => pct(formantError(fr, 'tracked', i).within10)).join(' / '));
  }

  console.log('\n  VOWEL IDENTITY (the ten template vowels)');
  const vs = vowelScore(frames), ts = tokenScore(frames);
  console.log(`    per frame: correct ${pct(vs.correct / vs.n)}  wrong ${pct(vs.wrong / vs.n)}  abstain ${pct(vs.abstain / vs.n)}  (n=${vs.n})`);
  console.log(`    per token (majority of its frames): correct ${pct(ts.correct / ts.n)}  wrong ${pct(ts.wrong / ts.n)}  abstain ${pct(ts.abstain / ts.n)}  (n=${ts.n})`);
  console.log('    by group (per frame correct): ' + groups.map((g) => {
    const s = vowelScore(frames.filter((f) => f.group === g));
    return `${g} ${pct(s.correct / s.n)}`;
  }).join('   '));
  console.log('    per vowel (per frame correct): ' + HB_SET.map((v) => {
    const p = vs.perVowel[v];
    return p ? `/${v}/ ${(100 * p.correct / (p.correct + p.wrong + p.abstain)).toFixed(0)}%` : `/${v}/ ·`;
  }).join('  '));
  const cols = [...HB_SET, '—'];
  console.log('    confusion (rows spoken, cols named, % of that vowel\'s frames):');
  console.log('          ' + cols.map((c) => c.padStart(5)).join(''));
  for (const v of HB_SET) {
    const row = vs.confusion[v] || {};
    const tot = Object.values(row).reduce((p, q) => p + q, 0) || 1;
    console.log(`     /${v}/`.padEnd(10) + cols.map((c) => (row[c] ? (100 * row[c] / tot).toFixed(0) : '·').padStart(5)).join(''));
  }
  // /o/ has a decline-only template (VOWEL_REJECT_TEMPLATES), /e/ has none: reported apart.
  for (const v of ['e', 'o']) {
    const oo = vowelScore(frames, { vowels: [v] });
    const named = Object.entries(oo.confusion[v] || {}).filter(([k]) => k !== '—').sort((p, q) => q[1] - p[1])
      .slice(0, 3).map(([k, n]) => `/${k}/ ${pct(n / (oo.n || 1))}`).join(', ');
    console.log(`    /${v}/ (${v === 'o' ? 'decline-only template' : 'no template'}): abstain ${pct(oo.abstain / (oo.n || 1))} of ${oo.n} frames; named as ${named}`);
  }

  console.log('\n  THE SCALE (the displayed quantity) vs the corpus\'s own pooled ΔF for each speaker');
  const errs = results.filter((r) => r.scaleAtTokenEnd.length && r.reference > 0)
    .map((r) => ({ g: r.group, e: median(r.scaleAtTokenEnd) / r.reference - 1 }));
  console.log(`    ${errs.length}/${results.length} speakers produced a scale. Median shown ΔF vs reference: ` +
    `median error ${pct(median(errs.map((x) => x.e)))}, median |error| ${pct(median(errs.map((x) => Math.abs(x.e))))}, ` +
    `p90 |error| ${pct(pctile(errs.map((x) => Math.abs(x.e)), 0.9))}`);
  console.log('    by group (median error): ' + groups.map((g) => `${g} ${pct(median(errs.filter((x) => x.g === g).map((x) => x.e)))}`).join('   '));
  const shown = frames.filter((f) => f.scaleHz > 0).length;
  console.log(`    a scale was shown on ${pct(shown / frames.length)} of voiced frames`);

  console.log('\n  PITCH vs the corpus\'s steady-state F0');
  const cents = [];
  for (const r of results) {
    const sp = HB.speakers.find((s) => s.id === r.id);
    for (const f of r.frames) {
      const f0 = sp.tokens[f.vowel]?.f0;
      if (f0 > 0 && f.pitch > 0 && f.inside >= 1) cents.push(1200 * Math.log2(f.pitch / f0));
    }
  }
  const absC = cents.map(Math.abs);
  console.log(`    median |error| ${median(absC).toFixed(0)} cents, p90 ${pctile(absC, 0.9).toFixed(0)} cents, ` +
    `octave-or-worse errors ${pct(absC.filter((x) => x > 600).length / absC.length)} (n=${cents.length})`);
}

if (process.argv[1] && process.argv[1].endsWith('real-audio-benchmark.mjs')) {
  if (process.argv.includes('--fetch')) {
    await fetchAll();
  } else {
    const speakers = arg('speakers', null)?.split(',') || null;
    const conditions = (arg('condition', 'default,calibrated')).split(',');
    const out = {};
    for (const c of conditions) {
      let k = 0;
      const results = await run({ condition: c, speakers, onSpeaker: () => { if (++k % 20 === 0) console.error(`  ${c}: ${k} speakers`); } });
      out[c] = results;
      report(c, results);
    }
    const shipped = speakerHeldOutEval({ templates: 'shipped' });
    console.log(`\n  For comparison: the same shipped templates on the corpus's own steady-state formants ` +
      `(no extraction) — ${pct(shipped.accuracy)} correct, ${pct(shipped.wrong / shipped.n)} wrong, ${pct(shipped.abstentionRate)} abstain.`);
    const json = arg('json', null);
    if (json) fs.writeFileSync(json, JSON.stringify(out));
  }
}
