import test from 'node:test';
import assert from 'node:assert/strict';
import {
  averageVoicedCycles, periodicEvidence, supportedFormantBand, LpcEstimator,
} from './formant-estimator.js';
import { gaussianNoise } from './tools/frame-validity.mjs';
import { synthVowel } from './tools/synth-vowel.mjs';
import { fitFormantScale } from './dsp-utils.js';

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
    assert.deepEqual(lpc.measure(glide, sampleRate, 5512.5, 0, f0), plain);
    assert.deepEqual(lpc.measure(hold, sampleRate, 5512.5, f0), first);
  }
});

test('live pitch weighting resolves separated peaks on stable higher-pitched vowels', () => {
  const lpc = new LpcEstimator();
  const f0 = 260;
  for (const sampleRate of [22050, 44100, 48000, 96000]) {
    for (const formants of [[530, 1840, 2480].map(f => f * 1.12), [270, 2290, 3010], [640, 1190, 2390]]) {
      const target = fitFormantScale(formants).deltaF;
      const td = synthVowel({ f0, formants, seconds: .5, sampleRate }).subarray(4000, 8096);
      const original = td.slice();
      const result = lpc.measure(td, sampleRate, 5512.5, 0, f0);
      assert.ok(result.converged);
      assert.equal(result.averaged, false);
      assert.deepEqual(td, original);
      const scale = fitFormantScale(result.measured).deltaF;
      assert.ok(Math.abs(scale / target - 1) < .03, `${sampleRate} Hz, ${formants}: ${scale} vs ${target}`);
      for (const i of [1, 2]) assert.ok(Math.abs(result.measured[i] / formants[i] - 1) < .06);
    }
  }
});

test('lower pitches and an inconsistent pitch hint leave live prediction unchanged', () => {
  const lpc = new LpcEstimator();
  const sampleRate = 48000;
  for (const f0 of [110, 150, 280]) {
    const td = synthVowel({ f0, seconds: .4, sampleRate }).subarray(1200, 5296);
    const plain = lpc.measure(td, sampleRate);
    const hints = [0, null, NaN, Infinity, -f0, 670, 237];
    if (f0 <= 150) hints.push(f0);
    hints.push(2 * f0);
    for (const hint of hints) {
      assert.deepEqual(lpc.measure(td, sampleRate, undefined, 0, hint), plain);
    }
  }
});
