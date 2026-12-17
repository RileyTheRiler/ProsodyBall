// Live resonance in noise (docs/PROGRAM_REVIEW.md §1). Each case runs a synthesized vowel with
// known formants through the real VoiceAnalyzer, frame by frame, the way
// tools/resonance-noise-diagnostics.mjs does, and checks the displayed tract scale (ΔF).
//
// A reading is WRONG when it is more than 5% from the synthesized ΔF: the same tolerance as
// tools/frame-validity.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runStimulus } from './tools/resonance-noise-diagnostics.mjs';

const TOL = 0.05;
const quiet = (fn) => async (...args) => {
  const log = console.log; console.log = () => {};
  try { return await fn(...args); } finally { console.log = log; }
};
const run = quiet(runStimulus);
const tally = (rows) => {
  const emitted = rows.filter((r) => r.outErr != null);
  return {
    n: rows.length,
    emitted: emitted.length,
    correct: emitted.filter((r) => r.outErr <= TOL).length,
    wrong: emitted.filter((r) => r.outErr > TOL).length,
  };
};

// Finding 2: with no F3 and no F4 the weighted fit is F1 and F2 alone, and F1/F2 are set by the
// vowel, not by the tract. At tract scale 0.9 /u/'s F3 is 2016 Hz; LPC places it at ~1950-1980 Hz,
// under the 2000 Hz F3 floor, so it is dropped. Before the fix the app showed ΔF ≈ 557 Hz against
// a true 780 Hz (−29%) on 59 of 67 frames.
test('a tract scale is never shown from F1 and F2 alone (clean /u/, scale 0.9)', async () => {
  for (const f0 of [100, 150]) {
    const t = tally(await run({ vowel: 'u', scale: 0.9, f0, snrDb: Infinity }));
    assert.equal(t.wrong, 0, `F0 ${f0}: ${t.wrong} of ${t.n} frames showed a ΔF more than 5% off`);
  }
});

// Finding 1: at the corpus's nominal 20 dB white-noise SNR the F3 band of these vowels is below the
// noise (/u/ −18 dB, /i/ −4 dB locally), so no estimator can place F3. Before the fix the app kept
// reading: a noise pole took the F3 slot (/u/ read F3 ≈ 2250 Hz against 2509; /i/ ≈ 3100 against
// 2709) and the displayed ΔF was wrong on most frames, with the reason never naming the noise.
test('formants buried in the calibrated room noise give no reading, and say why', async () => {
  for (const [vowel, scale] of [['u', 1.12], ['i', 0.9]]) {
    const rows = await run({ vowel, scale, f0: 150, snrDb: 20 });
    const t = tally(rows);
    assert.equal(t.wrong, 0, `/${vowel}/ ${scale}: ${t.wrong} of ${t.n} frames showed a ΔF more than 5% off`);
    const suppressed = rows.filter((r) => r.suppressed && r.ran);
    const masked = suppressed.filter((r) => r.suppressReason === 'formants-masked-by-noise').length;
    assert.ok(masked >= suppressed.length / 2,
      `/${vowel}/ ${scale}: only ${masked} of ${suppressed.length} suppressed frames name the noise`);
  }
});

// Guards against the gate costing readings it should not: a vowel whose F3 stands above the noise
// keeps its readings at 20 dB, and a quiet calibrated room changes nothing.
test('formants clear of the noise keep their readings', async () => {
  const noisy = tally(await run({ vowel: 'ɛ', scale: 1.0, f0: 150, snrDb: 20 }));
  assert.ok(noisy.correct >= noisy.n / 2, `/ɛ/ at 20 dB: ${noisy.correct} of ${noisy.n} correct`);
  const quietRoom = tally(await run({ vowel: 'u', scale: 1.12, f0: 150, snrDb: 60 }));
  assert.ok(quietRoom.correct >= 0.8 * quietRoom.n, `/u/ in a quiet calibrated room: ${quietRoom.correct} of ${quietRoom.n} correct`);
  assert.equal(quietRoom.wrong, 0);
});

test('formant band SNR compares a band of the unsubtracted spectrum with the room profile', async () => {
  const { formantBandSnrDb, formantMaskedByNoise, frameValidity } = await import('./dsp-utils.js');
  const binHz = 10;
  const noise = new Float32Array(500).fill(1);
  const speech = new Float32Array(500).fill(1);           // the band holds only the room noise
  assert.ok(Math.abs(formantBandSnrDb(speech, noise, 2500, binHz)) < 1e-9);
  assert.equal(formantMaskedByNoise(speech, noise, 2500, binHz), true);
  for (let k = 235; k <= 265; k++) speech[k] = 3;            // a resonance ~19 dB above it
  assert.equal(formantMaskedByNoise(speech, noise, 2500, binHz), false);
  assert.equal(formantBandSnrDb(speech, null, 2500, binHz), Infinity); // no profile: never noise
  // A masked pole is withheld as 'noise' and kept out of the frame-level checks.
  const v = frameValidity([500, 1500, 1520, 0], { masked: [false, false, true, false] });
  assert.equal(v.valid, true);
  assert.deepEqual(v.perFormant[2], ['noise']);
  assert.deepEqual(v.accepted, [500, 1500, 0, 0]);
});
