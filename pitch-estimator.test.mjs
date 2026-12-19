import test from 'node:test';
import assert from 'node:assert/strict';
import { estimatePitchYin, hannTonePower } from './pitch-estimator.js';

function sine(frequency, sampleRate = 48000, length = 4096) {
  return Float32Array.from({ length }, (_, index) => Math.sin(2 * Math.PI * frequency * index / sampleRate));
}

test('low-note harmonic powers match direct sums as the workspace changes rate and length', () => {
  const workspace = { samples: new Float32Array(1200) };
  for (const [rate, n] of [[24000, 1033], [22050, 950], [16000, 689], [24000, 1033]]) {
    const { samples } = workspace;
    for (let i = 0; i < samples.length; i++) {
      const t = 2 * Math.PI * i / rate;
      samples[i] = i < n ? 0.3 * Math.sin(49.9 * t) + 0.2 * Math.cos(180 * t) + 0.1 * Math.sin(540 * t) : 10;
    }
    const before = samples.slice();
    let window;
    for (const hz of [49.9, 60, 110, 180, 241.3, 540]) {
      let re = 0, im = 0;
      for (let i = 0; i < n; i++) {
        const value = samples[i] * (1 - Math.cos(2 * Math.PI * i / n));
        const phase = 2 * Math.PI * hz * i / rate;
        re += value * Math.cos(phase);
        im += value * Math.sin(phase);
      }
      const expected = re * re + im * im;
      const actual = hannTonePower(workspace, n, hz, rate);
      assert.ok(Math.abs(actual - expected) <= 1e-10 * Math.max(1, expected), `${rate} Hz at ${hz} Hz`);
      window ??= workspace.hann;
      assert.equal(window.length, n);
      assert.equal(workspace.hann, window);
    }
    assert.deepEqual(samples, before);
  }
});

test('batched YIN differences equal the scalar sums through the last fractional-period neighbor', () => {
  const workspace = {};
  const tails = new Set();
  for (const sampleRate of [48000, 44100, 22050, 16000, 96000]) {
    for (const minHz of [50, 51, 52, 53]) {
      const rate = sampleRate / Math.max(1, Math.floor(sampleRate / 20000));
      const size = Math.round(0.020 * rate);
      const last = Math.ceil(rate / minHz) + 1;
      const frame = sine(157, sampleRate, Math.round(0.085 * sampleRate));
      const result = estimatePitchYin(frame, { sampleRate, workspace, minHz });
      assert.ok(result.hz > 0);
      tails.add(last % 4);
      const { samples, diff } = workspace;
      for (let lag = 1; lag <= last; lag++) {
        let sum = 0;
        for (let i = 0; i < size; i++) {
          const d = samples[i] - samples[i + lag];
          sum += d * d;
        }
        assert.equal(diff[lag], sum);
      }
    }
  }
  assert.equal(tails.size, 4);
});

for (const frequency of [90, 160, 260, 420]) {
  test(`estimates a ${frequency} Hz tone`, () => {
    const result = estimatePitchYin(sine(frequency), { sampleRate: 48000, minHz: 40, maxHz: 600 });
    assert.ok(Math.abs(result.hz - frequency) < 3, `${result.hz} should be near ${frequency}`);
    assert.ok(result.confidence > 0.8);
  });
}

test('rejects invalid input', () => {
  assert.deepEqual(estimatePitchYin(null, { sampleRate: 48000 }), { hz: 0, confidence: 0 });
});

test('rejects silence, offsets, invalid samples and energy outside the F0 range', () => {
  for (const rate of [22050, 44100, 48000]) {
    for (const x of [new Float32Array(4096), new Float32Array(4096).fill(.3),
      new Float32Array(4096).fill(NaN), sine(30, rate), sine(900, rate), sine(2000, rate)]) {
      assert.deepEqual(estimatePitchYin(x, { sampleRate: rate }), { hz: 0, confidence: 0 });
    }
  }
});

test('weak and missing fundamentals do not become the loudest harmonic', () => {
  for (const rate of [22050, 44100, 48000]) {
    for (const f0 of [90, 110, 155, 218, 270]) {
      for (const partials of [[.1, 1], [0, 1, .55, .25], [1, .5, .25]]) {
        const x = Float32Array.from({ length: 4096 }, (_, i) => partials.reduce(
          (sum, amp, j) => sum + .3 * amp * Math.sin(2 * Math.PI * (j + 1) * f0 * i / rate), 0));
        const { hz } = estimatePitchYin(x, { sampleRate: rate });
        assert.ok(Math.abs(hz - f0) < 1, JSON.stringify({ rate, f0, partials, hz }));
      }
    }
  }
});

test('a dominant third, fourth or fifth harmonic does not replace a weaker fundamental', () => {
  for (const sampleRate of [16000, 22050, 44100, 48000, 96000]) {
    for (const f0 of [86, 110, 142, 178]) {
      for (const n of [3, 4, 5]) {
        if (n * f0 > 600) continue;
        const x = Float32Array.from({ length: 4096 }, (_, i) => {
          const t = 2 * Math.PI * f0 * i / sampleRate;
          return 0.5 * (Math.sin(n * t) + 0.15 * Math.sin(t) + 0.08 * Math.sin((n + 1) * t));
        });
        const { hz } = estimatePitchYin(x, { sampleRate });
        assert.ok(Math.abs(hz - f0) < 1, JSON.stringify({ sampleRate, f0, n, hz }));
        const tone = estimatePitchYin(sine(n * f0, sampleRate), { sampleRate });
        assert.ok(Math.abs(tone.hz - n * f0) < 1, 'a real high note should stay high');
      }
    }
  }
});

test('old samples cannot keep silence voiced or override a new note', () => {
  const sampleRate = 22050;
  const x = sine(130, sampleRate);
  x.fill(0, 3000);
  assert.equal(estimatePitchYin(x, { sampleRate }).hz, 0);
  x.set(sine(310, sampleRate, 1096), 3000);
  assert.ok(Math.abs(estimatePitchYin(x, { sampleRate }).hz - 310) < .5);
});

test('a narrower search range cannot force an upper harmonic into a lower octave', () => {
  assert.equal(estimatePitchYin(sine(330), { sampleRate: 48000, maxHz: 250 }).hz, 0);
});

test('an out-of-band third harmonic does not make a 260 Hz vowel appear an octave lower', async () => {
  const { synthVowel } = await import('./tools/synth-vowel.mjs');
  for (const sampleRate of [22050, 44100, 48000]) {
    for (const [f0, scale] of [[260, 1.06], [260 * 2 ** (-1 / 12), 1]]) {
      const pcm = synthVowel({ sampleRate, f0, seconds: 0.4,
        formants: [730, 1090, 2440, 3400, 4500].map(f => f * scale) });
      for (let i = 0; i + 4096 <= pcm.length; i += Math.round(0.02 * sampleRate)) {
        for (const live of [true, false]) {
          const { hz } = estimatePitchYin(pcm.subarray(i, i + 4096), { sampleRate, live });
          assert.ok(Math.abs(hz - f0) < 1, JSON.stringify({ sampleRate, f0, hz, i, live }));
        }
      }
    }
  }
});

test('a coherent lower note survives the fractional harmonic check', () => {
  for (const sampleRate of [16000, 22050, 44100, 48000, 96000]) {
    for (const f0 of [220, 245, 260, 310]) {
      for (const harmonic of [3, 5]) {
        for (const low of [false, true]) {
          const samples = Float32Array.from({ length: 4096 }, (_, i) => {
            const t = 2 * Math.PI * f0 * i / sampleRate;
            return .48 * (Math.sin(harmonic * t) + .2 * (Math.sin(t) + Math.cos((harmonic + 1) * t))
              + (low ? .15 * Math.sin(t / 2) : 0));
          });
          const { hz } = estimatePitchYin(samples, { sampleRate });
          assert.ok(Math.abs(hz - (low ? f0 / 2 : f0)) < 2, JSON.stringify({ sampleRate, f0, harmonic, low, hz }));
        }
      }
    }
  }
});
