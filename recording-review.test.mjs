import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTakes, comparisonScope, recordingGuidance, referenceFor, valueAt } from './recording-review.js';

const result = {
  pitch: { medianHz: 190 }, resonance: { spacingHz: 1120, fourFormantSec: 1.5, pairedPitchHz: 182 },
  duration: 4.0, stepSec: 0.02, startSec: 0.04, metricVersion: 2, ceilingHz: 5512.5,
  supportedSec: 2, coverage: 0.7, reason: 'ok', spacingTrack: Float32Array.of(1120, 0, 1040),
};
const ref = referenceFor(result, 'take', 'hello');

test('references can compare distinct sections of one take and exclude overlaps in either direction', () => {
  const section = { ...result, fromSec: 1, toSec: 2 };
  const pinned = referenceFor(section, 'take', 'hello');
  assert.equal(comparisonScope(ref, result, 'take'), 'same');
  assert.equal(comparisonScope(pinned, section, 'take'), 'same');
  assert.equal(comparisonScope(pinned, section, 'other'), 'separate');
  assert.equal(comparisonScope(pinned, result, 'take'), 'overlap');
  assert.equal(comparisonScope(ref, section, 'take'), 'overlap');
  for (const [fromSec, toSec, expected] of [
    [0, 1, 'separate'], [2, 3, 'separate'], [0, 1.001, 'overlap'], [1.99, 2.5, 'overlap'],
    [1.25, 1.75, 'overlap'], [0, 4, 'overlap'],
  ]) assert.equal(comparisonScope(pinned, { fromSec, toSec }, 'take'), expected);
});

test('reference contains only measurements and prompt, with no retained audio', () => {
  // Scalars, plus (for a take with an envelope, up to 30 s) the spacing
  // track and the coarse envelope used to match moments. Never audio.
  assert.ok(Object.values(ref).every(item => typeof item !== 'object'));
  const withEnvelope = referenceFor({ ...result, features: new Float32Array(result.spacingTrack.length * 12) }, 'a', 'hello');
  for (const [key, item] of Object.entries(withEnvelope)) {
    if (typeof item === 'object') assert.ok(['spacingTrack', 'features'].includes(key) && item instanceof Float32Array, key);
  }
  const changed = { ...result, pitch: { medianHz: 185 }, resonance: { ...result.resonance, spacingHz: 1141 } };
  const comparable = compareTakes(ref, changed, 'hello');
  assert.match(comparable, /pitch -5 Hz/);
  assert.match(comparable, /spacing \+21 Hz/);
});

test('spacing deltas are withheld for different prompts, pitch, settings or formant quality', () => {
  const changed = { ...result, resonance: { ...result.resonance, spacingHz: 1141 } };
  for (const x of [{ ...ref, phrase: 'other' }, { ...ref, pairedPitch: 135 },
    { ...ref, ceilingHz: 5000 }, { ...ref, fullFit: false }, { ...ref, version: 1 },
    { ...ref, spacing: null }]) {
    assert.doesNotMatch(compareTakes(x, changed, 'hello'), /21 Hz/);
  }
  assert.match(recordingGuidance({ ...result, coverage: 0.2 }), /Limited/);
});

test('review cursor reports evidence only within one half-hop of an actual reading', () => {
  const at = t => valueAt(result, result.spacingTrack, t);
  assert.equal(at(0), null);
  assert.equal(at(0.041), 1120);
  assert.equal(at(0.06), null);
  assert.equal(at(0.077), 1040);
  assert.equal(at(1), null);
  assert.equal(at(NaN), null);
});

test('sparse, clipped or missing paired evidence cannot yield a spacing comparison', () => {
  for (const r of [
    { ...result, coverage: 0.15 },
    { ...result, clippedSec: 0.4 },
    { ...result, resonance: { ...result.resonance, pairedPitchHz: undefined } },
    { ...result, resonance: { ...result.resonance, pairedPitchHz: NaN } },
  ]) {
    for (const answer of [compareTakes(ref, r, 'hello'), compareTakes(referenceFor(r, 'other', 'hello'), result, 'hello')]) {
      assert.match(answer, /Median pitch/);
      assert.doesNotMatch(answer, /Formant spacing|NaN/);
    }
  }
});

test('higher pitches get a consistency prompt without directing the speaker to lower their pitch', () => {
  const r = { ...result, resonance: { ...result.resonance, pairedPitchHz: 280 } };
  assert.match(recordingGuidance(r), /Keep your comfortable pitch/);
  assert.match(compareTakes(referenceFor(r, 'other', 'hello'), r, 'hello'), /higher pitches/);
});
