#!/usr/bin/env node
// Does retiring v1 make /ɝ/ reachable? — Phase 4 answering Phase 3's hand-off.
//
// docs/RESONANCE_REDESIGN.md §5's Phase 3 entry closes with: "the binding constraint is not ρ.
// It is that the formant assignment has one policy, shared with v1, that cannot admit a rhotic
// F3 without admitting spurious ones. Fixing it needs an assignment v1 no longer constrains —
// Phase 4, when v1 retires."
//
// v1 has retired. So the question is now a measurement rather than a blocker, and this is it.
// Phase 3's numbers are the baseline and are reproduced here rather than quoted, so the two
// columns are one run of one build:
//
//   standard  — the shipped policy. F3 admitted only above 2000 Hz. P&B's adult-male /ɝ/ has
//               F3 = 1690 Hz, so the extractor structurally cannot resolve one.
//   rhotic    — the widened floor (1500 Hz) AS THE MEASUREMENT, which is what v1 forbade.
//               Same LPC solve, same pole list, second slot assignment: no extra solve.
//
// Reported at F0 110 / 130 / 180 for the rhotic itself and, separately, the false-positive rate
// on /ɔ/ and /ɪ/ — the two vowels Phase 3 measured the widened slot manufacturing rhotics from.
//
// Usage: node tools/rhotic-assignment.mjs [--check]
import { MockAudioContext } from './run-eval-harness.mjs';
import { synthVowel } from './synth-vowel.mjs';
import { PB_MALE, stimulusFormants } from './rhotic-stimuli.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import wav from 'node-wav';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SR = 44100;
const WINDOW = 4096;
const HOP = Math.round(SR / 60);
const DT = HOP / SR;

export const LIVE_F0S = [110, 130, 180];
export const ASSIGNMENTS = ['standard', 'rhotic'];
// The two vowels Phase 3 measured the widened slot turning into rhotics: at F0 180 it read /ɔ/
// as /ɝ/ on 47 frames in 67 and /ɪ/ on 35.
export const FALSE_POSITIVE_VOWELS = ['ɔ', 'ɪ'];

async function analyzer(assignment) {
  const { VoiceAnalyzer } = await import('../app.js');
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SR;
  a.isCalibrated = true;
  a.noiseFloor = 0.005;
  a.hfNoiseFloor = 0.001;
  a.micTiltBaselineDb = 0;
  a.resonanceMethod = 'lpc';
  a.canonicalAssignment = assignment;
  return a;
}

export async function livePath({ f0, assignment, seconds = 1.2 } = {}) {
  const a = await analyzer(assignment);
  const order = Object.keys(PB_MALE);
  // F1–F3 P&B, F4 the measured Hillenbrand adult-male mean (tools/rhotic-stimuli.mjs, the
  // table tools/rho-rhotic.mjs drives its live path from, so the two reports describe the same
  // stimuli).
  const clips = order.map((v) => (
    { v, sig: synthVowel({ f0, formants: stimulusFormants(v), seconds, sampleRate: SR }) }));
  const perVowel = {};
  // Two passes: the first fills the ~1.7 s pooling window, the second is scored. Scoring the
  // first would be scoring the warm-up. Same protocol as tools/rho-rhotic.mjs.
  for (const pass of [0, 1]) {
    for (const { v, sig } of clips) {
      perVowel[v] = perVowel[v] || { correct: 0, wrong: 0, abstain: 0, readAsRhotic: 0, got: {} };
      for (let i = 0; i + WINDOW <= sig.length; i += HOP) {
        a.audioCtx._currentChunk = sig.subarray(i, i + WINDOW);
        a.update(DT);
        if (pass === 0) continue;
        if (!(a.lastPitch > 0 && a.pitchConfidence > 0.4 && a.vowelLikelihood > 0.25)) continue;
        const got = a.vowelId;
        const bucket = got == null ? 'abstain' : got === v ? 'correct' : 'wrong';
        perVowel[v][bucket]++;
        perVowel[v].got[got || '—'] = (perVowel[v].got[got || '—'] || 0) + 1;
        if (got === 'ɝ') perVowel[v].readAsRhotic++;
      }
    }
  }
  const tot = (m) => m.correct + m.wrong + m.abstain || 1;
  const rhotic = perVowel['ɝ'];
  const out = {
    f0, assignment,
    rhoticCorrectPct: +(100 * rhotic.correct / tot(rhotic)).toFixed(1),
    rhoticReadAs: rhotic.got,
    falsePositives: {},
    overallCorrectPct: 0,
    perVowel,
  };
  let ok = 0, n = 0;
  for (const [v, m] of Object.entries(perVowel)) {
    ok += m.correct; n += tot(m);
    if (FALSE_POSITIVE_VOWELS.includes(v)) {
      out.falsePositives[v] = { pct: +(100 * m.readAsRhotic / tot(m)).toFixed(1), frames: m.readAsRhotic, of: tot(m) };
    }
  }
  // Every non-rhotic vowel, pooled — a per-vowel rate can look fine while the rhotic is being
  // manufactured from a vowel nobody happened to list.
  let fpAll = 0, fpN = 0;
  for (const [v, m] of Object.entries(perVowel)) {
    if (v === 'ɝ') continue;
    fpAll += m.readAsRhotic; fpN += tot(m);
  }
  out.falsePositiveAllPct = +(100 * fpAll / Math.max(1, fpN)).toFixed(1);
  out.overallCorrectPct = +(100 * ok / n).toFixed(1);
  return out;
}

// Acceptance, restated from tools/rho-rhotic.mjs's RHOTIC_LIVE_ACCEPTANCE so the two reports
// cannot drift: at least 50% /ɝ/ recall at EVERY tested F0, at most 5% false positives, and no
// loss of overall correctness against the shipped policy.
export const ASSIGNMENT_ACCEPTANCE = {
  minRhoticCorrect: 50,
  maxFalsePositivePct: 5,
  maxOverallCorrectLossPts: 1,
};

export function assignmentFailures(rows) {
  const byF0 = new Map();
  for (const r of rows) {
    if (!byF0.has(r.f0)) byF0.set(r.f0, {});
    byF0.get(r.f0)[r.assignment] = r;
  }
  const reasons = [];
  for (const [f0, pair] of byF0) {
    const cand = pair.rhotic, base = pair.standard;
    if (!cand || !base) continue;
    if (cand.rhoticCorrectPct < ASSIGNMENT_ACCEPTANCE.minRhoticCorrect) {
      reasons.push(`F0 ${f0}: /ɝ/ correct ${cand.rhoticCorrectPct}% < ${ASSIGNMENT_ACCEPTANCE.minRhoticCorrect}%`);
    }
    for (const [v, fp] of Object.entries(cand.falsePositives)) {
      if (fp.pct > ASSIGNMENT_ACCEPTANCE.maxFalsePositivePct) {
        reasons.push(`F0 ${f0}: /${v}/ read as /ɝ/ on ${fp.pct}% of frames (${fp.frames}/${fp.of})`);
      }
    }
    if (cand.falsePositiveAllPct > ASSIGNMENT_ACCEPTANCE.maxFalsePositivePct) {
      reasons.push(`F0 ${f0}: rhotics manufactured on ${cand.falsePositiveAllPct}% of all non-rhotic frames`);
    }
    if (base.overallCorrectPct - cand.overallCorrectPct > ASSIGNMENT_ACCEPTANCE.maxOverallCorrectLossPts) {
      reasons.push(`F0 ${f0}: overall correctness fell ${(base.overallCorrectPct - cand.overallCorrectPct).toFixed(1)} pts`);
    }
  }
  return reasons;
}

// What switching the assignment would cost the DISPLAYED metric on ordinary read speech. The
// widened slot only differs from the standard one on frames where the solve produced a pole
// below 2000 Hz, so on connected non-rhotic speech the two should be nearly identical — "nearly"
// is not a measurement, so here it is.
export async function passageCost() {
  const decoded = wav.decode(fs.readFileSync(
    path.join(__dirname, '..', 'fixtures', 'audio-eval', 'rainbow_passage.wav')));
  const audio = decoded.channelData[0];
  const HOP_FIX = 735;
  const out = {};
  for (const assignment of ASSIGNMENTS) {
    const a = await analyzer(assignment);
    a.audioCtx.sampleRate = decoded.sampleRate;
    a.noiseFloor = 0.01;
    const dt = HOP_FIX / decoded.sampleRate;
    const vals = [];
    let speech = 0, vowels = 0, rhoticFrames = 0;
    for (let i = 0; i + WINDOW <= audio.length; i += HOP_FIX) {
      a.audioCtx._currentChunk = audio.subarray(i, i + WINDOW);
      a.update(dt);
      if (!(a.lastPitch > 0 && a.pitchConfidence > 0.4 && a.vowelLikelihood > 0.25)) continue;
      speech++;
      if (a.vowelId) vowels++;
      if (a.vowelId === 'ɝ') rhoticFrames++;
      if (a.resonanceAbsolute != null) vals.push(a.resonanceAbsolute);
    }
    const m = vals.reduce((x, y) => x + y, 0) / Math.max(1, vals.length);
    out[assignment] = {
      speech,
      displayedYieldPct: +(100 * vals.length / Math.max(1, speech)).toFixed(1),
      vowelYieldPct: +(100 * vowels / Math.max(1, speech)).toFixed(1),
      namedRhotic: rhoticFrames,
      meanAbsolute: +m.toFixed(4),
    };
  }
  return out;
}

export async function report() {
  console.log('THE FORMANT ASSIGNMENT, NOW THAT v1 NO LONGER CONSTRAINS IT\n');
  console.log('   Phase 3 could not widen the F3 slot because the assignment was shared with the');
  console.log('   displayed metric. Phase 4 retires that metric, so this is a measurement.\n');
  const rows = [];
  for (const f0 of LIVE_F0S) {
    for (const assignment of ASSIGNMENTS) rows.push(await livePath({ f0, assignment }));
  }
  console.log('   F0    assignment   /ɝ/ correct   /ɔ/→/ɝ/   /ɪ/→/ɝ/   all non-rhotic→/ɝ/   overall correct');
  for (const r of rows) {
    console.log(`   ${String(r.f0).padStart(3)}   ${r.assignment.padEnd(11)}`
      + `${String(r.rhoticCorrectPct + '%').padStart(12)}`
      + `${String(r.falsePositives['ɔ'].pct + '%').padStart(10)}`
      + `${String(r.falsePositives['ɪ'].pct + '%').padStart(10)}`
      + `${String(r.falsePositiveAllPct + '%').padStart(21)}`
      + `${String(r.overallCorrectPct + '%').padStart(18)}`);
  }
  console.log('');
  for (const r of rows.filter((x) => x.assignment === 'rhotic')) {
    console.log(`   F0 ${r.f0}: a synthesized /ɝ/ was read as ${JSON.stringify(r.rhoticReadAs)}`);
  }
  console.log('');
  for (const r of rows.filter((x) => x.assignment === 'standard')) {
    console.log(`   F0 ${r.f0} (standard): a synthesized /ɝ/ was read as ${JSON.stringify(r.rhoticReadAs)}`);
  }

  console.log('\n   WHAT SWITCHING WOULD COST THE DISPLAYED METRIC, on the Rainbow Passage:');
  const cost = await passageCost();
  for (const [k, v] of Object.entries(cost)) {
    console.log(`     ${k.padEnd(9)} displayed-value yield ${v.displayedYieldPct}%  vowel yield ${v.vowelYieldPct}%  `
      + `mean resonanceAbsolute ${v.meanAbsolute}  frames named /ɝ/ ${v.namedRhotic}`);
  }

  const reasons = assignmentFailures(rows);
  console.log('');
  if (reasons.length) {
    console.log('   VERDICT: the widened assignment does NOT clear the criteria. It stays OFF.');
    for (const r of reasons) console.log(`     - ${r}`);
  } else {
    console.log('   VERDICT: the widened assignment clears every criterion at every tested F0.');
  }
  const yieldCost = cost.standard.vowelYieldPct - cost.rhotic.vowelYieldPct;
  const metricShift = Math.abs(cost.standard.meanAbsolute - cost.rhotic.meanAbsolute);
  console.log('');
  console.log('   READING THIS (December 2026).');
  console.log('   Both assignments now name /ɝ/, through the band rule (app.js _rhoticBandFrame): when');
  console.log('   the rhotic-capable pass puts F3 in [1500, 2000) Hz close above F2 and the standard');
  console.log('   pass found no ordinary F3, the frame is /ɝ/, its F3 is kept out of the scale fit and');
  console.log('   the shown scale holds. The rule runs whichever assignment is selected, which is why');
  console.log('   the /ɝ/ columns match.');
  console.log('');
  console.log('   What \'rhotic\' still changes is every OTHER frame with a pole under 2000 Hz: it hands');
  console.log('   that pole to the scale fit and the classifier as F3. On the stimuli above that buys');
  console.log('   nothing. On the Rainbow Passage it moves the mean displayed value by');
  console.log(`   ${(100 * metricShift).toFixed(1)} points (${cost.standard.meanAbsolute} → ${cost.rhotic.meanAbsolute}) and vowel yield by ` +
    `${(-yieldCost).toFixed(1)} points (${cost.standard.vowelYieldPct}% → ${cost.rhotic.vowelYieldPct}%),`);
  console.log('   for no measured gain in naming. A displayed shift with nothing to show for it, so it stays');
  console.log('   off. (Since the December 2026 template blend the yield difference favours \'rhotic\' by');
  console.log('   three frames of 129; under the P&B-only templates it favoured \'standard\' by the same.)');
  console.log('');
  console.log('   Not yet established: every /ɝ/ above is a Klatt cascade. The band rule\'s two');
  console.log('   numbers come from Hillenbrand\'s measured tokens (no non-rhotic F3 in [1500, 2000) Hz;');
  console.log('   /ɝ/ F3/F2 at most 1.48), but its live accuracy on recorded rhotics is still a Phase 5');
  console.log('   measurement.');
  return { rows, reasons, cost, yieldCost, metricShift };
}

if (process.argv[1] && process.argv[1].endsWith('rhotic-assignment.mjs')) {
  const { reasons } = await report();
  if (process.argv.includes('--check')) {
    // This check asserts the SHIPPED STATE, not the candidate's success. What must hold is that
    // the app is not shipping an assignment that manufactures rhotics — so a failing candidate
    // is a PASS here as long as it is switched off, and a candidate that starts passing does not
    // silently turn itself on either. Turning it on is a code change plus this report.
    const { VoiceAnalyzer } = await import('../app.js');
    const shipped = new VoiceAnalyzer().canonicalAssignment;
    let failed = false;
    if (reasons.length && shipped !== 'standard') {
      console.error(`FAIL: the widened assignment fails its criteria but ships as '${shipped}'`);
      failed = true;
    }
    if (!reasons.length && shipped === 'standard') {
      console.warn('NOTE: the widened assignment clears the stimulus criteria. The band rule already names');
      console.warn('      /ɝ/ under \'standard\'; switching would change only the other sub-2000 Hz frames,');
      console.warn('      at the Rainbow Passage cost above. That is a code change plus this report.');
    }
    process.exit(failed ? 1 : 0);
  }
}
