import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTakes, compareHeldVowels, comparisonScope, otherSection, recordingGuidance, referenceFor, valueAt } from './recording-review.js';

const result = {
  pitch: { medianHz: 190 }, resonance: { spacingHz: 1120, fourFormantSec: 1.5, pairedPitchHz: 182 },
  duration: 4.0, stepSec: 0.02, startSec: 0.04, metricVersion: 2, ceilingHz: 5512.5,
  supportedSec: 2, coverage: 0.7, reason: 'ok', spacingTrack: Float32Array.of(1120, 0, 1040),
};
const ref = referenceFor(result, 'take', 'hello');

test('a detected steady tone explains uncertain pitch without displacing a clipping warning', () => {
  assert.match(recordingGuidance({ ...result, lowTone: true }), /steady low tone/);
  assert.match(recordingGuidance({ reason: 'no-voice', lowTone: true }), /No clear voice pitch/);
  assert.match(recordingGuidance({ reason: 'clipped', lowTone: true }), /overloaded/);
  assert.doesNotMatch(recordingGuidance(result), /steady low tone/);
});

test('another section is editable and disjoint even at fractional sample times', () => {
  const next = (fromSec, toSec, duration = 4) => otherSection({ fromSec, toSec }, duration);
  assert.deepEqual(next(0, 1.001, 4.003), { start: 1.01, end: 4.01 });
  assert.deepEqual(next(3.009, 4), { start: 0, end: 3 });
  assert.deepEqual(next(1, 3), { start: 3, end: 4 });
  assert.deepEqual(next(0, 3.75), { start: 3.75, end: 4 });
  assert.deepEqual(next(0.25, 4), { start: 0, end: 0.25 });
  for (const r of [next(0.24, 3.76), next(2, 1), next(-1, 4), next(1, 4.01), otherSection(ref, 4)]) {
    assert.equal(r, null);
  }
});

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

test('recorded single holds compare only the matching centers and keep scalar summaries', () => {
  const hold = { reason: 'ok', pitchHz: 160, spacingHz: 1000, lowHz: 990, highHz: 1010, useFourth: true, supportedSec: 1.3 };
  const base = referenceFor({ ...result, hold }, 'clip', 'word');
  assert.ok(Object.values(base).every(v => typeof v !== 'object'));
  const compare = (changes = {}, source = base) => compareHeldVowels(source, { ...result, hold: { ...hold, ...changes } }, 'word');
  const up = compare({ spacingHz: 1060, lowHz: 1050, highHz: 1070 });
  assert.match(up.message, /higher/);
  assert.match(up.details, /\+60 Hz/);
  assert.match(compare({ spacingHz: 940, lowHz: 930, highHz: 950 }).message, /lower/);
  assert.match(compare().message, /overlap/);
  const near = compare({ spacingHz: 1020, lowHz: 1015, highHz: 1025 });
  assert.equal(near.direction, 'close');
  assert.match(near.message, /close/);
  assert.doesNotMatch(near.message, /higher|lower/);
  assert.match(near.details, /\+20 Hz/);
  assert.match(compare({ pitchHz: 280 }, { ...base, holdPitch: 275 }).message, /higher pitches/);
  assert.deepEqual(compareHeldVowels(null, null).rows, []);
  for (const change of [{ lowHz: 1100 }, { highHz: 990 }, { useFourth: undefined }]) {
    assert.deepEqual(compare(change).rows, []);
  }
  for (const reason of ['clipped', 'short', 'gap', 'coverage', 'pitch', 'spacing']) {
    assert.equal(compare({ reason }).details, '');
    assert.match(compare({ reason }).message, /Repeat/);
    assert.match(compare({}, { ...base, holdReason: reason }).message, /Reference/);
  }
  for (const change of [{ pitchHz: 211 }, { useFourth: false }, { spacingHz: NaN }]) assert.equal(compare(change).details, '');
  for (const change of [{ version: 4 }, { ceilingHz: 6100 }, { phrase: 'other' }, { comparable: false }]) {
    assert.equal(compare({}, { ...base, ...change }).details, '');
  }
});
