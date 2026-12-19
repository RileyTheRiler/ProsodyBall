import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTakes, recordingGuidance, referenceFor, valueAt } from './recording-review.js';

const result = {
  pitch: { medianHz: 190 }, resonance: { spacingHz: 1120, fourFormantSec: 1.5, pairedPitchHz: 182 },
  duration: 4.0, stepSec: 0.02, startSec: 0.04, metricVersion: 2, ceilingHz: 5512.5,
  supportedSec: 2, coverage: 0.7, reason: 'ok', spacingTrack: Float32Array.of(1120, 0, 1040),
};
const ref = referenceFor(result, 'take', 'hello');

test('reference contains only scalar measurements and prompt, with no retained audio or contours', () => {
  assert.ok(Object.values(ref).every(item => typeof item !== 'object'));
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
