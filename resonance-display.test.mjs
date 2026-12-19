import assert from 'node:assert/strict';
import test from 'node:test';
import { meterRange, positionWord, recordedNumbers } from './resonance-display.js';
import { clipReadout, clipSummary } from './clips.js';

test('the three parts of a meter are based on the unrounded position', () => {
  for (const value of [null, undefined, NaN, -1, Infinity, 1.01]) assert.equal(positionWord(value), '—');
  for (const value of [0, .33]) assert.equal(positionWord(value), 'Lower');
  for (const value of [1 / 3, .5, .666]) assert.equal(positionWord(value), 'Middle');
  for (const value of [2 / 3, 1]) assert.equal(positionWord(value), 'Upper');
});

test('saved clip labels and exact readings use the take’s meter, including a valid zero', () => {
  const span = { source: 'calibrated' };
  const result = { span, pitch: { medianHz: 165 }, coverage: 0.83,
    resonance: { control: 0, spacingHz: 853, lowHz: 840, highHz: 862 } };
  const reviewed = clipSummary(result);
  assert.equal(meterRange(span), 'Personal range');
  assert.match(recordedNumbers(result), /853 Hz.*840–862 Hz.*Personal range.*0%/);
  assert.equal(recordedNumbers({}), '');
  span.source = 'population';
  assert.equal(meterRange(span), 'Default range');
  const text = clipReadout({ reviewed });
  assert.match(text, /165 Hz.*Lower.*Personal range.*83% coverage/);
  assert.doesNotMatch(text, /853|0%/);
  assert.match(clipReadout({ reviewSettings: { span }, metrics: {
    pitchAvgHz: 165, resonanceSamples: 60, resonanceAvg: 0.6, voicedRatio: 1, sampleCount: 100,
  } }), /Middle.*Default range/);
});
