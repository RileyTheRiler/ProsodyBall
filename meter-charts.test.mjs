import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSegments, pitchAxis, sampleHistory } from './meter-charts.js';

const a = {
  lastPitch: 100, pitchConfidence: 0.8, isSpeechFrame: true, metrics: { bounce: 0 },
  resonancePresent: true, resonanceControl: 0, resonanceEpoch: 1, onsetMeasurement: 0,
  spectralTiltConfidence: 0.7, spectralTiltRawDb: -13, hasBandBalance: true, harmonicDifferenceDb: 0,
};

test('pitch covers the analysis range, with equal width for every octave', () => {
  assert.equal(pitchAxis(50), 0);
  assert.equal(pitchAxis(600), 1);
  assert.ok(Math.abs(pitchAxis(200) - 2 * pitchAxis(100)) < 1e-8);
});

test('track gaps, held resonance, lost audio and changes of scale never become lines or zeroes', () => {
  const h = [];
  sampleHistory(h, a, 0);
  sampleHistory(h, { ...a, resonanceHeld: true }, 0.016);
  sampleHistory(h, a, 0.032);
  sampleHistory(h, { ...a, inputClipped: true }, 0.048);
  sampleHistory(h, a, 0.064);
  sampleHistory(h, a, 0.2);
  sampleHistory(h, { ...a, resonanceEpoch: 2 }, 0.216);
  assert.deepEqual(chartSegments(h, 'pitch', 0.23).map(s => s.length), [3, 1, 1, 1]);
  assert.deepEqual(chartSegments(h, 'resonance', 0.23).map(s => s.length), [1, 1, 1, 1, 1]);
  assert.equal(h[0].resonance, 0);
  assert.equal(h[1].resonance, null);
  assert.equal(h[0].attack, 0);
  assert.equal(h[0].h1h2, 0);
  assert.equal(h[0].tilt, -13);
  assert.equal(h[3].pitch, null);
  assert.equal(h[3].h1h2, null);
  assert.equal(chartSegments(h, 'pitch', 10.25).length, 0);
});

test('history is bounded even while hidden, and spectrogram bins are stable across audio sample rates', () => {
  const history = [];
  for (let i = 0; i < 1500; i++) sampleHistory(history, a, i / 60);
  assert.ok(history.length <= 601);
  for (const sampleRate of [16000, 44100, 48000, 96000]) {
    const data = new Float32Array(2048).fill(-Infinity);
    data[Math.round(2000 * 4096 / sampleRate)] = -18;
    for (const inputClipped of [false, true]) {
      sampleHistory(history, { ...a, audioCtx: { sampleRate }, frequencyData: data, inputClipped }, 25.5);
      const slice = history.at(-1).spectrum;
      if (inputClipped) assert.equal(slice, null);
      else assert.ok(Math.abs(slice.findIndex(v => v > 180) - 128 * 2 / 5) <= 1);
    }
  }
});
