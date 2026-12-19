import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzerFor } from './tools/frame-validity.mjs';
import { synthVowel } from './tools/synth-vowel.mjs';
import { measuredResonance } from './live-feedback.js';
import { addScaleFit, fitFormantScale, poolFormantScale, poolLiveScale } from './dsp-utils.js';
import { ambiguousUpperAssignment, liveFilterStartWeight } from './formant-estimator.js';

test('scaling a complete vowel preserves relative fit quality without moving the spacing estimate', () => {
  const reference = [270, 2290, 3010, 3400];
  const higher = reference.map(f => f * 1.17);
  const relative = peaks => fitFormantScale(peaks, { scaleTolerance: true });
  const original = fitFormantScale(higher);
  assert.equal(original.fitQuality, 0);
  assert.ok(relative(higher).fitQuality > 0);
  assert.ok(Math.abs(relative(higher).fitQuality - relative(reference).fitQuality) < 1e-12);
  assert.equal(relative(higher).deltaF, original.deltaF);
  assert.equal(relative(higher).residualHz, original.residualHz);
  for (let i = 0; i < 4; i++) {
    const partial = higher.slice();
    partial[i] = 0;
    assert.deepEqual(relative(partial), fitFormantScale(partial));
  }
});

const peaksAt = hz => [0.5, 1.5, 2.5, 3.5].map(x => hz * x);
function vote(pool, deltaF = 1100, accepted = peaksAt(deltaF), gap = false) {
  addScaleFit(pool, { deltaF, accepted, weight: 1 }, gap);
}

test('a live onset needs four consecutive, resolved and corroborated observations', () => {
  const pool = [];
  for (let i = 1; i <= 4; i++) {
    vote(pool);
    const result = poolLiveScale(pool, i, true);
    assert.equal(result.recentDeltaF, i === 4 ? 1100 : 0);
  }
  assert.equal(poolFormantScale(pool).deltaF, 0);
  assert.equal(poolLiveScale(pool, 3, true).recentDeltaF, 0);
  assert.equal(poolLiveScale(pool, 4, false).recentDeltaF, 0);
  for (const change of [
    { deltaF: 950 }, { patternHz: 980 }, { pattern: null },
    { pattern: [550, 1650, 2750, 0] }, { pattern: [550, 1650, 2300, 3850] },
  ]) {
    const altered = [...pool];
    altered[0] = { ...altered[0], ...change };
    assert.equal(poolLiveScale(altered, 4, true).recentDeltaF, 0);
  }
});

test('a new four-peak observation cannot display a conflicting old vowel after a gap', () => {
  const pool = [];
  for (let i = 0; i < 15; i++) vote(pool, 900);
  vote(pool, 1200, peaksAt(1200), true);
  assert.equal(poolFormantScale(pool, { includeRecent: true }).recentDeltaF, 900);
  assert.equal(poolLiveScale(pool, 0, true).recentDeltaF, 0);
  vote(pool, 1200);
  assert.equal(poolLiveScale(pool, 0, true).recentDeltaF, 1200);
});

test('starting the live filter depends on spectral concentration, independent of input gain and rate', () => {
  for (const rate of [16000, 44100, 48000]) {
    const tone = (hz, level) => Float32Array.from({ length: rate / 10 }, (_, i) =>
      level * Math.sin(2 * Math.PI * i * hz / rate));
    for (const level of [0.001, 0.5]) {
      assert.equal(liveFilterStartWeight(tone(370, level), rate), 1);
      assert.equal(liveFilterStartWeight(tone(900, level), rate), 0);
      const mid = liveFilterStartWeight(tone(525, level), rate);
      assert.ok(mid > 0.45 && mid < 0.55);
    }
    assert.equal(liveFilterStartWeight(tone(370, 0), rate), 0);
  }
});

test('an ambiguous upper assignment requires a close pair and respects a separate ordinary third peak', () => {
  const check = (measuredRhotic, measured = measuredRhotic) => ambiguousUpperAssignment({ measuredRhotic, measured });
  assert.ok(check([550, 1730, 2170, 3900]));
  assert.ok(check([550, 1730, 2050, 0]));
  assert.ok(check([460, 1350, 1710, 3750], [460, 1350, 2850, 3750]));
  assert.equal(check([300, 800, 2005, 3550]), false);
  assert.equal(check([480, 1650, 1950, 3600], [480, 1650, 2230, 3600]), false);
  assert.equal(check([270, 2290, 3010, 3400]), false);
  assert.equal(ambiguousUpperAssignment(null), false);
});

async function capture(formants, f0 = 150, seconds = 0.5) {
  const { a, advance, sampleRate, window, hop } = await analyzerFor(null, { capture: true });
  const pcm = synthVowel({ formants, f0, seconds, sampleRate });
  const frames = [];
  for (let i = 0; i + window <= pcm.length; i += hop) {
    advance(pcm, i, hop / sampleRate);
    frames.push({ value: measuredResonance(a, a.lastAnalysisAt), count: a._scalePool.length,
      name: a.vowelId, reasons: a.frameInvalidReasons, suppressed: a.resonanceSuppressReason });
  }
  a.stop();
  return frames;
}

test('short holds can start before eight fits and a high scaled /i/ remains measurable', async () => {
  for (const peaks of [peaksAt(1140), [270, 2290, 3010, 3400, 4500].map(f => f * 1.17)]) {
    const frames = await capture(peaks);
    const first = frames.find(f => f.value != null);
    assert.ok(first && first.count >= 4 && first.count < 8);
    assert.ok(frames.slice(-10).every(f => f.value != null));
  }
});

test('a regular three-peak /u/ keeps a supported second peak across window phases', async () => {
  const frames = await capture([300, 870, 2240].map(f => f * 1.12));
  assert.ok(frames.slice(-10).every(f => f.value != null));
  assert.ok(frames.every(f => !f.reasons.includes('F2:bandwidth')));
});

test('a close upper pair can withhold live feedback without guessing a vowel', async () => {
  const frames = await capture([530, 1800, 2110, 3860]);
  assert.ok(frames.slice(-10).every(f => f.suppressed === 'ambiguous-formants'));
  assert.ok(frames.every(f => f.value == null && f.name == null));
});

test('alternating F4 dropouts on a close pair do not flash a new reading', async () => {
  const frames = await capture([530, 1600, 2120, 3800]);
  assert.ok(frames.slice(-10).every(f => f.suppressed === 'ambiguous-formants'));
  assert.ok(frames.every(f => f.value == null));
});

test('a changed vowel, a resolved F4 or a gap lifts the close-pair guard promptly', async () => {
  const { a } = await analyzerFor();
  const check = (peaks, dt = 1 / 60) =>
    a._uncertainUpperFrame({ measured: peaks, measuredRhotic: peaks }, dt);
  const close = [530, 1600, 2120, 3800];
  const missing = [530, 1600, 2120, 0];
  assert.equal(check(close), true);
  assert.equal(check(missing), true);
  assert.equal(check([530, 1840, 2480, 0]), false);
  assert.equal(check(close), true);
  assert.equal(check([530, 1600, 2120, 3100]), false);
  assert.equal(check(close), true);
  assert.equal(check(missing, 0.061), false);
  assert.equal(check(close), true);
  a.resetResonanceEvidence();
  assert.equal(check(missing), false);
  assert.equal(check([520, 1570, 2080, 0]), true);
  assert.equal(check(missing), false, 'three peaks cannot establish a fourth-peak dropout');
  a._noiseMaskedFormants = () => [false, false, false, true];
  assert.equal(check(close), true);
  assert.equal(check(missing), false, 'a masked fourth peak cannot establish a dropout');
  a.stop();
});
