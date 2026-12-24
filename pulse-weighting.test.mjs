import test from 'node:test';
import assert from 'node:assert/strict';
import { PulseWeighting } from './pulse-weighting.js';
import { LpcEstimator } from './formant-estimator.js';
import { synthVowel } from './tools/synth-vowel.mjs';

for (const strength of [0.3, 0.75, 1]) {
  test(`prediction solves the weighted equations and reports full-signal error at strength ${strength}`, () => {
    const order = 8, n = 417;
    const x = Float32Array.from({ length: n + 150 }, (_, i) =>
      i >= n ? NaN : (i % 30 === 0 ? 0.6 : 0) + 0.1 * Math.cos(0.23 * i));
    const R = new Float64Array(order + 1);
    for (let j = 0; j <= order; j++) {
      for (let i = j; i < n; i++) R[j] += x[i] * x[i - j];
    }
    const a = new Float64Array(order + 1);
    const solver = new PulseWeighting();
    const error = solver.refit(x, n, order, 30, R, a, strength);
    assert.ok(error > 0);
    assert.ok(solver.weights[210] < .02);
    assert.equal(solver.weights[220], 1);
    // Direct dot products with the zero-extended prediction error check
    // the boundary terms as well as the interior of the frame.
    const sample = i => i < 0 || i >= n ? 0 : x[i];
    const normal = new Float64Array(order + 1);
    let total = 0;
    for (let i = 0; i < n + order; i++) {
      let v = sample(i);
      for (let j = 1; j <= order; j++) v -= a[j] * sample(i - j);
      total += v * v;
      const weight = i < n ? 1 - strength * (1 - solver.weights[i]) : 1;
      for (let j = 1; j <= order; j++) normal[j] += weight * v * sample(i - j);
    }
    assert.ok(normal.every(v => Math.abs(v) < R[0] * 1e-10));
    assert.ok(Math.abs(total - error) < R[0] * 1e-10);
  });
}

test('only a plausible pitch and a nonsingular recording model allow a weighted retry', () => {
  const x = new Float32Array(256), R = new Float64Array(9).fill(1);
  const a = new Float64Array(9);
  for (const period of [0, -85, 2, Infinity, NaN, 200, 42]) {
    assert.equal(new PulseWeighting().refit(x, x.length, 8, period, R, a), null);
  }
  const live = new LpcEstimator();
  assert.equal(live.prepareRecording(x, 22050, 5000), null);
  const recorded = new LpcEstimator({ multiCeiling: true });
  assert.equal(recorded.prepareRecording(x, 22050, 5000), null);
  x[135] = .7;
  const model = recorded.prepareRecording(x, 22050, 5000);
  for (const weightHz of [Infinity, NaN, -120, 1, 9000]) {
    assert.equal(model({ weightHz }), null);
  }
});

test('weighted retries remain independent of a larger preceding ceiling or a different vowel', () => {
  const rate = 22050;
  const first = synthVowel({ f0: 302, formants: [350, 1650, 2760, 3890], seconds: .2, sampleRate: rate });
  const next = synthVowel({ f0: 135, formants: [570, 1710, 2850, 3990], seconds: .2, sampleRate: rate });
  for (const reducedOrder of [false, true]) {
    const create = () => new LpcEstimator({ multiCeiling: true, reducedOrder });
    const used = create();
    const frame = next.subarray(800, 2848);
    const plain = used.measure(frame, rate, 4900);
    const previous = used.prepareRecording(first, rate, 6200);
    previous({ reducedOrder, weightHz: 302 });
    const current = used.prepareRecording(frame, rate, 4900);
    assert.equal(previous(), null);
    const result = current({ reducedOrder, weightHz: 135 });
    assert.ok(result?.converged && result.modelResidual > 0);
    assert.deepEqual(current({ reducedOrder }), plain);
    assert.deepEqual(result, create().prepareRecording(frame, rate, 4900)({ reducedOrder, weightHz: 135 }));
    assert.deepEqual(used.measure(frame, rate, 4900), plain);
    assert.equal(current(), null);
  }
});
