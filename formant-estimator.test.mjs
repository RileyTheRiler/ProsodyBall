import test from 'node:test';
import assert from 'node:assert/strict';
import {
  averageVoicedCycles, periodicEvidence, supportedFormantBand, LpcEstimator,
} from './formant-estimator.js';
import { gaussianNoise } from './tools/frame-validity.mjs';

test('pitch-assisted LPC is limited to reliably pitched audio with a measured noisy upper band', () => {
  const pitch = { hz: 176, confidence: 0.95 };
  const signal = new Float32Array(1024).fill(1);
  const room = new Float32Array(1024).fill(0.5);
  assert.equal(periodicEvidence(signal, room, 10, pitch), 176);
  assert.equal(periodicEvidence(signal, null, 10, pitch), 0);
  assert.equal(periodicEvidence(signal, room, 10, { ...pitch, confidence: 0.4 }), 0);
  room.fill(0.05, 200, 481);
  assert.equal(periodicEvidence(signal, room, 10, pitch), 0);
});

test('a non-periodic upper band cannot corroborate poles in the noise', () => {
  const band = new Float64Array(1024).fill(1e-5);
  assert.equal(supportedFormantBand(band, 2700, 150, 10), false);
  band[270] = 0.001;
  assert.equal(supportedFormantBand(band, 2700, 150, 10), true);
  assert.equal(supportedFormantBand(band, 3100, 150, 10), false);
  assert.equal(supportedFormantBand(band, 2700, 0, 10), false);
});

test('cycle averaging reduces additive noise, leaves non-repeating input untouched and reuses buffers safely', () => {
  const rate = 11025;
  const scratch = new LpcEstimator();
  for (const f0 of [104.2, 150, 213.75, 275.4]) {
    for (const length of [1024, 834, 1270]) {
      const noise = gaussianNoise(length, 0.05, 74);
      const before = noise.slice();
      assert.equal(averageVoicedCycles(noise, length, rate, f0, scratch), false);
      assert.deepEqual(noise, before);
      const clean = Float32Array.from(noise, (_, i) => 0.35 * Math.sin(2 * Math.PI * i * f0 / rate));
      const x = clean.map((v, i) => v + noise[i]);
      const error = () => x.reduce((s, v, i) => s + (v - clean[i]) ** 2, 0);
      const raw = error();
      assert.equal(averageVoicedCycles(x, length, rate, f0, scratch), true);
      assert.ok(error() < 0.4 * raw);
      assert.equal(averageVoicedCycles(x, length, rate, 0, scratch), false);
    }
  }
});

test('pitch conditioning changes only repeating signals, including when the recent pitch is correct', () => {
  const lpc = new LpcEstimator();
  for (const sampleRate of [44100, 48000]) {
    const f0 = 171;
    const length = 4096;
    const samples = (drift) => Float32Array.from({ length }, (_, i) => {
      const phase = 2 * Math.PI * (f0 * i + drift * i * (i / length - 1)) / sampleRate;
      return 0.2 * Math.sin(phase) + 0.04 * Math.sin(3 * phase) + 0.01 * Math.sin(14 * phase);
    });
    const hold = samples(0), glide = samples(53);
    const saved = hold.slice();
    const first = lpc.measure(hold, sampleRate, 5512.5, f0);
    assert.equal(first.averaged, true);
    assert.deepEqual(hold, saved);
    // The glide is at f0 exactly at the window center, but the waveform
    // changes over four periods. The solve must equal ordinary LPC.
    const plain = lpc.measure(glide, sampleRate, 5512.5);
    const moving = lpc.measure(glide, sampleRate, 5512.5, f0);
    assert.equal(moving.averaged, false);
    assert.deepEqual(moving, plain);
    assert.deepEqual(lpc.measure(hold, sampleRate, 5512.5, f0), first);
  }
});
