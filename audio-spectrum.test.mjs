import test from 'node:test';
import assert from 'node:assert/strict';
import { Spectrum } from './audio-spectrum.js';

test('recording noise reduction preserves phase and the original spectral evidence', () => {
  // Each bin-centered component occupies a disjoint set of five
  // frequencies after the periodic Blackman taper.
  const n = 2048, spectrum = new Spectrum(n);
  const a = i => 0.073 * Math.sin(2 * Math.PI * i * 24 / n + 0.43);
  const b = i => 0.031 * Math.cos(2 * Math.PI * i * 155 / n + 1.2);
  const x = Float64Array.from({ length: n }, (_, i) => a(i) + b(i));
  const saved = x.slice();
  spectrum.transform(x);
  const original = spectrum.magnitude.slice();
  const noise = original.map((value, i) => value * (i < 50 ? 0.5 : 1.2));
  const room = noise.slice();
  const y = spectrum.attenuateBackground(noise);
  assert.deepEqual(x, saved);
  assert.deepEqual(spectrum.magnitude, original);
  assert.deepEqual(noise, room);
  for (let i = 0; i < n; i++) {
    const expected = (0.75 * a(i) + 0.1 * b(i)) * spectrum.window[i];
    assert.ok(Math.abs(y[i] - expected) < 1e-12);
  }
  spectrum.transform(x);
  assert.deepEqual(spectrum.magnitude, original);
  spectrum.transform(new Float32Array(n));
  assert.ok(spectrum.attenuateBackground(noise).every(v => v === 0));
});
