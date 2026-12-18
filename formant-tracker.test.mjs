// The canonical formant tracker must not carry a vowel change past the new vowel.
//
// The canonical path smooths each formant with a constant-velocity Kalman filter. On a step —
// one vowel to the next — that model builds velocity and overshoots the new value by 14–18% of
// the step, for about ten frames, at any measurement noise. Live, it put a held /ʌ/ after /u/ at
// F1 696 Hz against a true 649 Hz and read it as /ɑ/ for six frames. These pin the fix: the
// overshoot goes, and nothing the filter is FOR (rise time, glide tracking, noise) gets worse.

import test from 'node:test';
import assert from 'node:assert/strict';

import { MockAudioContext } from './tools/run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { synthVowel } from './tools/synth-vowel.mjs';
import { stimulusFormants } from './tools/rhotic-stimuli.mjs';

const { VoiceAnalyzer } = await import('./app.js');

const a = new VoiceAnalyzer();
const plain = () => ({ x: [0, 0], P: [[10000, 0], [0, 1000]], Q: [[100, 0], [0, 10]], initialized: false });
// A fresh filter of the kind the canonical path uses, whatever that is today.
const canonical = () => {
  const f = structuredClone(new VoiceAnalyzer()._kalmanCanF1);
  f.x = [0, 0]; f.initialized = false;
  return f;
};

function stepResponse(filter, R, from = 300, to = 650) {
  for (let i = 0; i < 60; i++) a._kalmanUpdate(filter, from, R);
  const out = [];
  for (let i = 0; i < 40; i++) out.push(a._kalmanUpdate(filter, to, R));
  const step = to - from;
  return {
    overshootPct: 100 * (Math.max(...out) - to) / step,
    rise90: out.findIndex((x) => x >= from + 0.9 * step),
  };
}

function glideLag(filter, R) {
  for (let i = 0; i < 60; i++) a._kalmanUpdate(filter, 300, R);
  let lag = 0;
  for (let i = 1; i <= 10; i++) { const z = 300 + 35 * i; lag = Math.max(lag, z - a._kalmanUpdate(filter, z, R)); }
  return lag;
}

// R spans what formantMeasurementNoise produces: 2500 Hz² for a confident, steady frame at low
// F0, an order more for a shaky one or a high F0.
for (const R of [2500, 25000]) {
  test(`a vowel step does not overshoot the new formant (R = ${R} Hz²)`, () => {
    const was = stepResponse(plain(), R);
    const now = stepResponse(canonical(), R);
    assert.ok(was.overshootPct > 10, `the plain constant-velocity filter overshoots ${was.overshootPct.toFixed(1)}%`);
    assert.ok(now.overshootPct < 5, `canonical tracker overshoots a 350 Hz step by ${now.overshootPct.toFixed(1)}% of it`);
    // ...and gets there no later.
    assert.equal(now.rise90, was.rise90);
  });

  test(`a formant glide is tracked exactly as before (R = ${R} Hz²)`, () => {
    // While the measurements keep moving, the estimate trails them and the rule never fires.
    assert.equal(glideLag(canonical(), R), glideLag(plain(), R));
  });
}

test('steady-state noise is not amplified', () => {
  let s = 3;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const noise = Array.from({ length: 3000 }, () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd()) * 25);
  const sdOf = (filter) => {
    const out = noise.map((n) => a._kalmanUpdate(filter, 650 + n, 2500)).slice(100);
    const m = out.reduce((x, y) => x + y) / out.length;
    return Math.sqrt(out.reduce((x, y) => x + (y - m) ** 2, 0) / out.length);
  };
  assert.ok(sdOf(canonical()) <= sdOf(plain()));
});

test('live: a held /ʌ/ straight after /u/ is read as /ʌ/, not /ɑ/', async () => {
  // The case that found it, on the shortest signal that shows it: the rho-rhotic stimuli
  // (P&B men's F1–F3, Hillenbrand F4), /u/ then /ʌ/ at F0 110.
  const SR = 44100, W = 4096, HOP = Math.round(SR / 60);
  const v = new VoiceAnalyzer();
  await v.start(null, { deviceId: 'mock' });
  v.audioCtx.sampleRate = SR;
  v.isCalibrated = true; v.noiseFloor = 0.005; v.hfNoiseFloor = 0.001; v.micTiltBaselineDb = 0;
  v.resonanceMethod = 'lpc';
  const got = {};
  let f1Peak = 0;
  for (const vowel of ['u', 'ʌ']) {
    const sig = synthVowel({ f0: 110, formants: stimulusFormants(vowel), seconds: 1.2, sampleRate: SR });
    for (let i = 0; i + W <= sig.length; i += HOP) {
      v.audioCtx._currentChunk = sig.subarray(i, i + W);
      v.update(HOP / SR);
      if (vowel !== 'ʌ' || !(v.lastPitch > 0 && v.pitchConfidence > 0.4 && v.vowelLikelihood > 0.25)) continue;
      got[v.vowelId || '—'] = (got[v.vowelId || '—'] || 0) + 1;
      f1Peak = Math.max(f1Peak, v.canonicalF1);
    }
  }
  const n = Object.values(got).reduce((x, y) => x + y, 0);
  assert.ok(f1Peak < 649 * 1.04, `tracked F1 peaked at ${f1Peak.toFixed(0)} Hz against a true 649`);
  assert.ok(!(got['ɑ'] > 0), `/ʌ/ read as /ɑ/ on ${got['ɑ']} of ${n} frames: ${JSON.stringify(got)}`);
  assert.ok((got['ʌ'] || 0) / n >= 0.9, JSON.stringify(got));
});

// A vowel after a pause starts from that vowel, not from the one before the pause.
//
// The canonical filters used to keep their state through any gap shorter than the 12-frame stale
// bound (~0.2 s), and kept full confidence in it while nothing was measured, so the next vowel
// was read for several frames as the previous one. On the Hillenbrand recordings (139 speakers,
// tools/real-audio-benchmark.mjs) that cut tracked F2 within 10% of the corpus tracks to 68.7%
// against 87.4% for the accepted measurements it was fed, and per-frame vowel identity from
// 49.7% (raw) to 45.5%. "Settled" below is the tracker's own reading late in the vowel, so the
// check is the tracker's carry-over alone, not any bias in the LPC estimate underneath it.
test('live: a vowel after a 150 ms pause is tracked from its own first frames', async () => {
  const SR = 44100, W = 4096, HOP = Math.round(SR / 60);
  const fails = [];
  for (const [before, after] of [['i', 'ɑ'], ['u', 'æ'], ['ɑ', 'i'], ['æ', 'u']]) {
    for (const f0 of [110, 180]) {
      const v = new VoiceAnalyzer();
      await v.start(null, { deviceId: 'mock' });
      v.audioCtx.sampleRate = SR;
      v.isCalibrated = true; v.noiseFloor = 0.005; v.hfNoiseFloor = 0.001; v.micTiltBaselineDb = 0;
      v.resonanceMethod = 'lpc';
      const a = synthVowel({ f0, formants: stimulusFormants(before), seconds: 1.0, sampleRate: SR });
      const b = synthVowel({ f0, formants: stimulusFormants(after), seconds: 1.0, sampleRate: SR });
      const onset = a.length + Math.round(0.15 * SR);
      const sig = new Float32Array(onset + b.length);
      sig.set(a); sig.set(b, onset);
      const tracked = [];
      for (let i = 0; i + W <= sig.length; i += HOP) {
        v.audioCtx._currentChunk = sig.subarray(i, i + W);
        v.update(HOP / SR);
        if (i >= onset && v._canF1Age === 0 && v._canF2Age === 0) tracked.push([v.canonicalF1, v.canonicalF2]);
      }
      assert.ok(tracked.length >= 20, `/${after}/ at F0 ${f0}: only ${tracked.length} measured frames`);
      const settled = [0, 1].map((k) => tracked.slice(-10).map((t) => t[k]).sort((x, y) => x - y)[5]);
      // The third measured frame: two updates to let go of the old vowel, no more.
      const third = tracked[2];
      [0, 1].forEach((k) => {
        const off = third[k] / settled[k] - 1;
        if (Math.abs(off) > 0.1) fails.push(`/${before}/→/${after}/ F0 ${f0}: F${k + 1} ${(100 * off).toFixed(0)}% off its settled ${settled[k].toFixed(0)} Hz`);
      });
    }
  }
  assert.deepEqual(fails, []);
});
