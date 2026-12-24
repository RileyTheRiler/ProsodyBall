// The resonance stage keeps creaky vowels.
//
// Irregular (creaky) phonation gives YIN only shallow dips. Displayed pitch is right to reject
// them, but the resonance stage used the same test, so on LibriSpeech dev-clean 12% of frames
// inside stressed vowels never reached the formant stage (up to 39% for some speakers), although
// their formants name vowels as well as any others. The resonance stage now accepts a dip down
// to RESONANCE_VOICING_MAX_CMND. This checks it on synthetic creak (±15% period jitter, 30%
// shimmer) between voiceless fricatives: the old gate ran on 38% of the vowel-centred frames, the
// new one runs on 82%, and neither runs on a fricative.

import test from 'node:test';
import assert from 'node:assert/strict';

import { MockAudioContext } from './tools/run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { synthCreakyVowel } from './tools/synth-vowel.mjs';
import { stimulusFormants } from './tools/rhotic-stimuli.mjs';
import { estimatePitchYin } from './pitch-estimator.js';

const { VoiceAnalyzer } = await import('./app.js');

const SR = 44100, W = 4096, HOP = Math.round(SR / 60), DT = HOP / SR;
const HALF = Math.round(0.0215 * SR);

function fricative(seconds, rms) {
  let seed = 12345;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const n = Math.round(seconds * SR), x = new Float32Array(n);
  let p1 = 0, p2 = 0;
  for (let i = 0; i < n; i++) { const w = rnd(); x[i] = w - 2 * p1 + p2; p2 = p1; p1 = w; }
  let e = 0; for (const v of x) e += v * v;
  const g = rms / Math.sqrt(e / n);
  for (let i = 0; i < n; i++) x[i] *= g;
  return x;
}

test('displayed pitch keeps its defaults: a creaky vowel is mostly not given a confident pitch', () => {
  const x = synthCreakyVowel({ f0: 110, formants: [700, 1200, 2600], seconds: 1, sampleRate: SR });
  let shown = 0, n = 0;
  for (let i = 0; i + 2996 <= x.length; i += HOP) {
    const r = estimatePitchYin(x.subarray(i, i + 2996), { sampleRate: SR, minRms: 0.004 });
    n++; if (r.hz > 0 && r.confidence > 0.4) shown++;
  }
  assert.ok(shown / n < 0.6, `creak given a confident displayed pitch on ${shown} of ${n} frames`);
});

test('the resonance stage runs on creaky vowels and still not on fricatives', async () => {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SR;
  a.isCalibrated = true; a.noiseFloor = 0.005; a.hfNoiseFloor = 0.001; a.micTiltBaselineDb = 0;
  a.resonanceMethod = 'lpc';

  const parts = [], kinds = [];
  let seed = 1;
  for (const v of ['ɑ', 'i', 'u', 'ʌ', 'æ', 'ɑ', 'i', 'u', 'ʌ', 'æ']) {
    const vowel = synthCreakyVowel({ f0: 110, formants: stimulusFormants(v), seconds: 0.25, sampleRate: SR, seed: seed++ });
    let e = 0; for (const s of vowel) e += s * s;
    parts.push(fricative(0.15, 0.5 * Math.sqrt(e / vowel.length)), vowel); kinds.push(0, 1);
  }
  const total = parts.reduce((n, p) => n + p.length, 0), sig = new Float32Array(total), kindAt = new Uint8Array(total);
  let off = 0;
  parts.forEach((p, k) => { sig.set(p, off); kindAt.fill(kinds[k], off, off + p.length); off += p.length; });

  const start = parts[0].length + parts[1].length;   // skip the first pair while the pool fills
  let inV = 0, inVRan = 0, inS = 0, inSRan = 0;
  for (let i = 0; i + W <= sig.length; i += HOP) {
    a.audioCtx._currentChunk = sig.subarray(i, i + W);
    a.update(DT);
    const c = i + (W >> 1);
    if (c - HALF < start) continue;
    let v = 0; for (let k = c - HALF; k < c + HALF; k++) v += kindAt[k];
    if (v === 2 * HALF) { inV++; if (a.resonanceVoiced) inVRan++; }
    if (v === 0) { inS++; if (a.resonanceVoiced) inSRan++; }
  }
  const pct = (x, n) => `${(100 * x / n).toFixed(0)}% of ${n}`;
  assert.ok(inV > 50 && inS > 30, `too few scored frames: ${inV} vowel, ${inS} fricative`);
  assert.ok(inVRan / inV >= 0.7, `creaky vowel frames the resonance stage ran on: ${pct(inVRan, inV)} (was 38%)`);
  assert.ok(inSRan / inS <= 0.05, `fricative frames the resonance stage ran on: ${pct(inSRan, inS)}`);
});
