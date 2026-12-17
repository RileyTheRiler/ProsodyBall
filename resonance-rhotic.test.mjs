// Live /ɝ/: the band rule names it, the scale holds through it, and nothing else is named /ɝ/.
//
// The full live check is tools/rho-rhotic.mjs (ten vowels, two passes, three F0s). These are the
// regressions it would take minutes to find, each on the shortest signal that shows it.

import test from 'node:test';
import assert from 'node:assert/strict';

import { MockAudioContext } from './tools/run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { synthVowel } from './tools/synth-vowel.mjs';
import { stimulusFormants } from './tools/rhotic-stimuli.mjs';

const { VoiceAnalyzer } = await import('./app.js');

const SAMPLE_RATE = 44100;
const WINDOW = 4096;
const HOP = Math.round(SAMPLE_RATE / 60);
const DT = HOP / SAMPLE_RATE;

async function newAnalyzer() {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SAMPLE_RATE;
  a.isCalibrated = true;
  a.noiseFloor = 0.005;
  a.hfNoiseFloor = 0.001;
  a.micTiltBaselineDb = 0;
  a.resonanceMethod = 'lpc';
  return a;
}

// Drive `a` over each clip in turn; `onFrame(label, a)` sees every scored frame.
function drive(a, clips, onFrame) {
  for (const { label, signal } of clips) {
    for (let i = 0; i + WINDOW <= signal.length; i += HOP) {
      a.audioCtx._currentChunk = signal.subarray(i, i + WINDOW);
      a.update(DT);
      if (a.lastPitch > 0 && a.pitchConfidence > 0.4 && a.vowelLikelihood > 0.25) onFrame(label, a);
    }
  }
}

const clip = (label, f0, formants, seconds) =>
  ({ label, signal: synthVowel({ f0, formants, seconds, sampleRate: SAMPLE_RATE }) });

test('/ɝ/ after other vowels is named /ɝ/, and the shown scale does not move', async () => {
  // P&B adult-male F1–F3 with the measured Hillenbrand men's F4 (tools/rhotic-stimuli.mjs).
  // Before the band rule: /ɝ/ named on 0 frames (read as /u/ or /ʊ/), and the pooled ΔF climbed
  // from 983 to 1063 Hz over the /ɝ/ at F0 130 (985 → 1298 at F0 180), because /ɝ/'s own fit is
  // not a tract length and it went into the pool.
  for (const f0 of [130, 180]) {
    const a = await newAnalyzer();
    const clips = [
      ...['i', 'ɑ', 'u', 'ʌ'].map((v) => clip(v, f0, stimulusFormants(v), 0.6)),
      clip('ɝ', f0, stimulusFormants('ɝ'), 1.2),
    ];
    let before = 0, n = 0, named = 0, worstDrift = 0;
    drive(a, clips, (label, x) => {
      if (label !== 'ɝ') { if (!x.resonanceSuppressed) before = x.formantScaleHz; return; }
      n++;
      if (x.vowelId === 'ɝ') named++;
      if (!x.resonanceSuppressed && before > 0) {
        worstDrift = Math.max(worstDrift, Math.abs(x.formantScaleHz - before) / before);
      }
    });
    assert.ok(before > 0, `F0 ${f0}: no scale was shown before the /ɝ/`);
    assert.ok(n > 40, `F0 ${f0}: only ${n} scored /ɝ/ frames`);
    assert.ok(named >= 0.9 * n, `F0 ${f0}: /ɝ/ named on ${named} of ${n} frames`);
    assert.ok(worstDrift <= 0.02,
      `F0 ${f0}: the shown ΔF moved ${(100 * worstDrift).toFixed(1)}% over the /ɝ/`);
  }
});

test('a non-rhotic F3 just above 2000 Hz is not read as a rhotic', async () => {
  // Clean /u/ at tract scale 0.9 (tools/frame-validity.mjs's stimulus) has F3 = 2016 Hz, and
  // LPC places it just under the 2000 Hz floor. It is in the rhotic band, but nowhere near /u/'s
  // F2: F3/F2 ≈ 2.5, where no real /ɝ/ exceeds 1.48. RHOTIC_MAX_F3_F2_RATIO is what keeps it /u/.
  for (const f0 of [100, 150, 200, 260]) {
    const a = await newAnalyzer();
    let rhotic = 0, n = 0;
    drive(a, [clip('u', f0, [270, 783, 2016], 1.2)], (_, x) => {
      n++;
      if (x.vowelId === 'ɝ' || x.rhoticFrame) rhotic++;
    });
    assert.ok(n > 0, `F0 ${f0}: no scored frames`);
    assert.equal(rhotic, 0, `/u/ ×0.9 at F0 ${f0}: read as a rhotic on ${rhotic} of ${n} frames`);
  }
});

test('a spurious pole under 2000 Hz beside a real F3 is not read as a rhotic', async () => {
  // Clean /ɛ/ at tract scale 0.9, F0 260 (tools/frame-validity.mjs's stimulus): F3 = 2232 Hz,
  // and on some frames the fit also returns a broad pole near 1969 Hz (bw ~580). F3/F2 of that
  // pole is ~1.2, inside the /ɝ/ range, so the ratio cannot catch it. What catches it is that
  // the standard assignment found an ordinary F3 (2000–3000 Hz) on the same frame; a real /ɝ/
  // leaves the standard pass nothing there but F4. RHOTIC_STANDARD_F3_MIN_HZ is that condition.
  const a = await newAnalyzer();
  let rhotic = 0, n = 0;
  drive(a, [clip('ɛ', 260, [477, 1656, 2232], 1.2)], (_, x) => {
    n++;
    if (x.vowelId === 'ɝ' || x.rhoticFrame) rhotic++;
  });
  assert.ok(n > 0, 'no scored frames');
  assert.equal(rhotic, 0, `/ɛ/ ×0.9 at F0 260: read as a rhotic on ${rhotic} of ${n} frames`);
});
