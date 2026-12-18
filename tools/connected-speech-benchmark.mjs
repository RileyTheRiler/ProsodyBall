#!/usr/bin/env node
// The live vowel classifier on CONNECTED SPEECH, against phone-aligned labels.
//
// tools/real-audio-benchmark.mjs scores the live path on Hillenbrand's isolated /hVd/ vowels.
// Connected speech had no ground truth: the Rainbow Passage fixture is unlabelled. This tool runs
// LibriSpeech dev-clean (read audiobook speech, 40 speakers, 20 F / 20 M, 2703 utterances, 5.4 h)
// through VoiceAnalyzer.update(), unmodified, and scores each frame and each vowel against the
// phone alignment.
//
// DATA. Audio: LibriSpeech (Panayotov et al. 2015), CC BY 4.0. Alignments: Montreal Forced
// Aligner phones and words, as packaged in the Hugging Face dataset gilkeyio/librispeech-alignments
// (CC BY 4.0). `--fetch` downloads both through the Hugging Face dataset viewer API into
// .cache/librispeech-dev-clean (git-ignored) and converts the FLAC to 16 kHz PCM16 WAV with ffmpeg,
// which must be on PATH for the fetch only. Nothing fetched is committed.
//
// TRUTH. A token is a vowel phone with PRIMARY stress (ARPAbet …1), named by its dictionary vowel.
// The boundaries are forced alignments in 10 ms steps, not hand labels, and the labels are
// dictionary forms: a reduced "and" is still /æ/. 'Content words' drops a stoplist of function
// words to limit that. Read these numbers as a regression baseline and for relative comparisons,
// not as an absolute accuracy.
//
// HOW A SPEAKER IS RUN. One fresh analyzer per speaker, configured as the Hillenbrand benchmark
// configures it, at 44.1 kHz and 60 frames/s. The speaker's utterances play back to back in id
// order, after one warm-up utterance that is not scored. A frame belongs to a vowel when its
// 93 ms window is centred inside the vowel. A token's label is the majority of its voiced frames'
// labels (ties and all-abstain give no label).
//
// THIS MEASURES. It changes no threshold, template or weight.
//
// Usage:
//   node tools/connected-speech-benchmark.mjs --fetch       # download (once, ~600 MB, a few minutes)
//   node tools/connected-speech-benchmark.mjs               # the report (~15 min the first time on 4 cores, then seconds)
//   node tools/connected-speech-benchmark.mjs --rebuild     # re-run the live path (after a code change)
//   node tools/connected-speech-benchmark.mjs --speakers=8  # a quick run on the first N speakers
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.join(path.dirname(__filename), '..');
const arg = (name, dflt) => {
  const hit = process.argv.find((x) => x.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
export const DATASET = 'gilkeyio/librispeech-alignments';
export const DATA_DIR = path.resolve(arg('dir', process.env.LIBRISPEECH_DIR || path.join(ROOT, '.cache', 'librispeech-dev-clean')));
const SR = 44100, W = 4096, HOP = Math.round(SR / 60), DT = HOP / SR;

// ARPAbet → the IPA the classifier uses. Diphthongs are kept so they can be counted, not scored.
export const ARPA = { IY: 'i', IH: 'ɪ', EY: 'e', EH: 'ɛ', AE: 'æ', AA: 'ɑ', AO: 'ɔ', OW: 'o', UH: 'ʊ', UW: 'u', AH: 'ʌ', ER: 'ɝ', AY: 'aɪ', AW: 'aʊ', OY: 'ɔɪ' };
export const FUNCTION_WORDS = new Set(('a an the and or but if of to in on at by for from with as into onto upon than then that this these those there their ' +
  'they them he him his she her it its we us our you your i me my mine is was were are be been being am do does did done have has had can ' +
  'could would should will shall may might must not no so all what who whom which when where why how up out over off down just very too also only').split(' '));
const PAIRS = [['i', 'ɪ'], ['u', 'ʊ'], ['æ', 'ɛ']];

// --- fetching ------------------------------------------------------------------------------
async function get(url, as = 'buffer') {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`${r.status} ${url.split('?')[0]}`);
      return as === 'json' ? await r.json() : Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (attempt >= 4) throw e;
      await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
    }
  }
}
async function fetchAll() {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { throw new Error('--fetch needs ffmpeg on PATH (to turn the FLAC into WAV)'); }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const api = `https://datasets-server.huggingface.co/rows?dataset=${DATASET}&config=default&split=dev_clean`;
  const total = (await get(`${api}&offset=0&length=1`, 'json')).num_rows_total;
  const meta = [];
  for (let off = 0; off < total; off += 100) {
    const page = await get(`${api}&offset=${off}&length=100`, 'json');
    const todo = page.rows.map(({ row }) => row);
    const worker = async () => {
      while (todo.length) {
        const r = todo.pop();
        meta.push({ id: r.id, sp: r.id.split('-')[0], sex: r.sex, words: r.words, phones: r.phonemes });
        const wav = path.join(DATA_DIR, `${r.id}.wav`);
        if (fs.existsSync(wav)) continue;
        const flac = await get(r.audio[0].src);
        execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', wav], { input: flac });
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    console.log(`  ${Math.min(off + 100, total)} / ${total}`);
  }
  meta.sort((a, b) => a.id.localeCompare(b.id));
  fs.writeFileSync(path.join(DATA_DIR, 'alignments.jsonl'), meta.map((m) => JSON.stringify(m)).join('\n') + '\n');
  console.log(`${meta.length} utterances, ${new Set(meta.map((m) => m.sp)).size} speakers in ${DATA_DIR}`);
}
export function loadAlignments() {
  const p = path.join(DATA_DIR, 'alignments.jsonl');
  if (!fs.existsSync(p)) throw new Error(`no data in ${DATA_DIR}: run node tools/connected-speech-benchmark.mjs --fetch first`);
  return fs.readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
}

// --- the live path, one worker per share of speakers ------------------------------------------
async function runSpeakers(speakers, bySp) {
  await import('./run-eval-harness.mjs');
  const { readPcm16, resample } = await import('./real-audio-benchmark.mjs');
  const { VoiceAnalyzer } = await import('../app.js');
  const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
  const out = [];
  for (const sp of speakers) {
    const utts = bySp[sp];
    const a = new VoiceAnalyzer();
    await a.start(null, { deviceId: 'mock' });
    a.audioCtx.sampleRate = SR;
    a.isCalibrated = true; a.noiseFloor = 0.005; a.hfNoiseFloor = 0.001; a.micTiltBaselineDb = 0;
    a.resonanceMethod = 'lpc';
    for (const [ui, id] of [[-1, utts[0]], ...utts.map((u, i) => [i, u])]) {
      const { sampleRate, data } = readPcm16(fs.readFileSync(path.join(DATA_DIR, `${id}.wav`)));
      const x = resample(data, sampleRate, SR);
      const frames = [];
      for (let i = 0; i + W <= x.length; i += HOP) {
        a.audioCtx._currentChunk = x.subarray(i, i + W);
        a.update(DT);
        if (ui < 0) continue;
        const rn = a.formantPatternNormalized || [];
        // [window centre s, voiced, r′1, r′2, r′3, vowelId, abstain reason, rhotic, homogeneous window]
        frames.push([+((i + W / 2) / SR).toFixed(4), a.lastPitch > 0 && a.pitchConfidence > 0.4 && a.vowelLikelihood > 0.25 ? 1 : 0,
          r4(rn[0]), r4(rn[1]), r4(rn[2]), a.vowelId || null, a.vowelAbstainReason || null, a.rhoticFrame ? 1 : 0, a.windowIsHomogeneous ? 1 : 0]);
      }
      if (ui >= 0) out.push({ id, sp, frames });
    }
  }
  return out;
}
if (!isMainThread && workerData?.connectedSpeech) {
  parentPort.postMessage(await runSpeakers(workerData.speakers, workerData.bySp));
}

export async function liveDump(meta, { rebuild = false, speakers = Infinity } = {}) {
  const cache = path.join(path.dirname(DATA_DIR), `connected-speech-live${Number.isFinite(speakers) ? `-${speakers}` : ''}.json`);
  if (fs.existsSync(cache) && !rebuild) return JSON.parse(fs.readFileSync(cache, 'utf8'));
  const bySp = {};
  for (const m of meta) (bySp[m.sp] ||= []).push(m.id);
  const sps = Object.keys(bySp).sort().slice(0, speakers);
  const n = Math.max(1, Math.min(sps.length, os.availableParallelism() - 1));
  console.log(`running the live path: ${sps.length} speakers on ${n} workers`);
  const shares = await Promise.all(Array.from({ length: n }, (_, k) => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { connectedSpeech: true, speakers: sps.filter((_, i) => i % n === k), bySp } });
    w.once('message', resolve); w.once('error', reject);
  })));
  const out = shares.flat().sort((a, b) => a.id.localeCompare(b.id));
  fs.writeFileSync(cache, JSON.stringify(out));
  return out;
}

// --- tokens ----------------------------------------------------------------------------------
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[(s.length - 1) >> 1] : null; };
const quantile = (xs, q) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s[Math.floor(q * (s.length - 1))]; };
const corr = (a, b) => { const ma = mean(a), mb = mean(b); let s = 0, sa = 0, sb = 0; for (let i = 0; i < a.length; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return s / Math.sqrt(sa * sb); };
const pct = (x) => `${(100 * x).toFixed(1)}%`;
export function majority(ids) {
  const c = {}; for (const id of ids) if (id) c[id] = (c[id] || 0) + 1;
  const r = Object.entries(c).sort((a, b) => b[1] - a[1]);
  return !r.length || (r[1] && r[1][1] === r[0][1]) ? null : r[0][0];
}
export const frameOf = (a) => ({ t: a[0], voiced: !!a[1], rn: [a[2], a[3], a[4]], id: a[5], why: a[6], rh: !!a[7], hom: !!a[8] });

// Segments the app itself could find, for the boundary check: voiced runs, and label nuclei
// (contiguous voiced frames named within one pair, or with one label outside the pairs; a
// one-frame gap is bridged).
function segments(fr) {
  const runs = [], nuc = [];
  let cur = null;
  fr.forEach((f, k) => { if (f.voiced) { if (!cur) cur = { s: k, e: k }; cur.e = k; } else if (cur) { runs.push(cur); cur = null; } });
  if (cur) runs.push(cur);
  const grp = (id) => (id ? (PAIRS.find((p) => p.includes(id)) || [id]).join('') : null);
  let n = null;
  fr.forEach((f, k) => {
    const g = f.voiced ? grp(f.id) : null;
    if (g && n && n.g === g && k - n.e <= 2) n.e = k;
    else if (g) { if (n) nuc.push(n); n = { s: k, e: k, g }; }
  });
  if (n) nuc.push(n);
  return { runs, nuc: nuc.filter((x) => x.e - x.s >= 1) };
}

export function tokens(meta, dump) {
  const al = new Map(meta.map((m) => [m.id, m]));
  const out = [];
  for (const u of dump) {
    const m = al.get(u.id), fr = u.frames.map(frameOf), seg = segments(fr);
    m.phones.forEach((p, j) => {
      const x = /^([A-Z]+)([012])$/.exec(p.phoneme);
      if (!x || !ARPA[x[1]]) return;
      const mid = (p.start + p.end) / 2;
      const word = m.words.find((w) => w.start <= mid && w.end >= mid)?.word || '';
      const ks = fr.map((f, k) => k).filter((k) => fr[k].t >= p.start && fr[k].t <= p.end);
      if (!ks.length) return;
      const kMid = ks[ks.length >> 1];
      const next = m.phones[j + 1];
      const lenOf = (s) => (s ? (s.e - s.s + 1) * DT : null);
      out.push({ id: u.id, sp: u.sp, y: ARPA[x[1]], stress: +x[2], start: p.start, end: p.end, dur: p.end - p.start, word, func: FUNCTION_WORDS.has(word),
        prev: m.phones[j - 1]?.phoneme || '', next: next?.phoneme || '', final: !next || ['', 'sil', 'sp', 'spn'].includes(next.phoneme) || next.start - p.end > 0.05,
        frames: ks.map((k) => fr[k]), label: majority(ks.filter((k) => fr[k].voiced).map((k) => fr[k].id)),
        run: lenOf(seg.runs.find((s) => s.s <= kMid && s.e >= kMid)), nucleus: lenOf(seg.nuc.find((s) => s.s <= kMid && s.e >= kMid)) });
    });
  }
  return out;
}

// --- the report --------------------------------------------------------------------------------
export async function report() {
  const { HB_SET } = await import('./resonance-benchmark.mjs');
  const TEN = HB_SET;
  const meta = loadAlignments();
  const speakers = Number(arg('speakers', Infinity));
  const dump = await liveDump(meta, { rebuild: process.argv.includes('--rebuild'), speakers });
  const T = tokens(meta, dump).filter((t) => t.stress === 1 && TEN.includes(t.y));
  const CW = T.filter((t) => !t.func);
  console.log('CONNECTED SPEECH: LibriSpeech dev-clean through the live path, scored against forced phone alignments');
  console.log(`  ${dump.length} utterances, ${new Set(dump.map((u) => u.sp)).size} speakers; ${T.length} primary-stressed vowels of the ten named, ${CW.length} in content words`);
  console.log(`  aligned vowel length: median ${(1000 * median(T.map((t) => t.dur))).toFixed(0)} ms (p10 ${(1000 * quantile(T.map((t) => t.dur), 0.1)).toFixed(0)}, p90 ${(1000 * quantile(T.map((t) => t.dur), 0.9)).toFixed(0)}); the analysis window is ${(1000 * W / SR).toFixed(0)} ms`);

  for (const [title, xs] of [['CONTENT WORDS', CW], ['ALL WORDS', T]]) {
    const fr = xs.flatMap((t) => t.frames.filter((f) => f.voiced).map((f) => ({ ...f, y: t.y })));
    const why = {}; for (const f of fr) if (!f.id) why[f.why || '?'] = (why[f.why || '?'] || 0) + 1;
    console.log(`\n${title}, primary stress (${xs.length} vowels, ${fr.length} voiced frames)`);
    console.log(`  per vowel (majority): ${pct(xs.filter((t) => t.label === t.y).length / xs.length)} correct, ${pct(xs.filter((t) => t.label && t.label !== t.y).length / xs.length)} wrong, ${pct(xs.filter((t) => !t.label).length / xs.length)} no label`);
    console.log(`  per voiced frame:     ${pct(fr.filter((f) => f.id === f.y).length / fr.length)} correct, ${pct(fr.filter((f) => f.id && f.id !== f.y).length / fr.length)} wrong, ${pct(fr.filter((f) => !f.id).length / fr.length)} abstain ` +
      `(${Object.entries(why).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${k} ${pct(n / fr.length)}`).join(', ')})`);
    if (xs !== CW) continue;
    for (const v of TEN) {
      const ys = xs.filter((t) => t.y === v), c = {};
      for (const t of ys) c[t.label || '—'] = (c[t.label || '—'] || 0) + 1;
      console.log(`  /${v}/ n=${String(ys.length).padStart(4)}  correct ${pct((c[v] || 0) / ys.length).padStart(6)}   ` +
        Object.entries(c).filter(([k]) => k !== v).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${k === '—' ? 'no label' : `/${k}/`} ${pct(n / ys.length)}`).join(', '));
    }
    const P = xs.filter((t) => PAIRS.flat().includes(t.y));
    const land = { right: 0, partner: 0, other: 0, none: 0 };
    for (const t of P) land[!t.label ? 'none' : t.label === t.y ? 'right' : PAIRS.find((p) => p.includes(t.y)).includes(t.label) ? 'partner' : 'other']++;
    console.log(`  the three pairs (${P.length} vowels): ${Object.entries(land).map(([k, n]) => `${k} ${pct(n / P.length)}`).join(', ')}  (partner = named as the other member)`);
  }

  console.log('\nVOWEL BOUNDARIES: the segment the app can find around the vowel\'s midpoint, against the aligned vowel');
  for (const [name, key] of [['voiced run', 'run'], ['label nucleus', 'nucleus']]) {
    const xs = T.filter((t) => t[key]);
    console.log(`  ${name.padEnd(13)} found for ${pct(xs.length / T.length)}; length ÷ vowel length median ${median(xs.map((t) => t[key] / t.dur)).toFixed(2)} ` +
      `(p10 ${quantile(xs.map((t) => t[key] / t.dur), 0.1).toFixed(2)}, p90 ${quantile(xs.map((t) => t[key] / t.dur), 0.9).toFixed(2)}); r(log length, log vowel length) = ${corr(xs.map((t) => Math.log(t[key])), xs.map((t) => Math.log(t.dur))).toFixed(2)}`);
  }
  console.log('  (A duration cue needs the vowel\'s own length. On Hillenbrand\'s isolated vowels the voiced span correlates 0.68 with it.)');
}

if (isMainThread && process.argv[1] && process.argv[1].endsWith('connected-speech-benchmark.mjs')) {
  if (process.argv.includes('--fetch')) await fetchAll();
  else await report();
}
