// The resonance stage judges voicing on the audio its formants describe.
//
// YIN (displayed pitch) reads the newest ~43 ms of the 4096-sample buffer; the LPC reads the whole
// 93 ms window, centred ~25 ms earlier. When the resonance stage was gated on displayed pitch, a
// frame whose formants sat in the middle of a vowel was dropped as soon as the newest audio reached
// the next voiceless consonant, and a frame whose LPC window was still centred on the consonant
// before a vowel was analysed and named. In connected speech that cost 11% of in-vowel frames
// (tools/connected-speech-benchmark.mjs). This is the shortest signal that shows both edges:
// vowels between voiceless fricatives.

import test from 'node:test';
import assert from 'node:assert/strict';

import { MockAudioContext } from './tools/run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { synthVowel } from './tools/synth-vowel.mjs';
import { stimulusFormants } from './tools/rhotic-stimuli.mjs';

const { VoiceAnalyzer } = await import('./app.js');

const SR = 44100, W = 4096, HOP = Math.round(SR / 60), DT = HOP / SR;
const HALF = Math.round(0.0215 * SR);   // half of the ~43 ms YIN reads

// A voiceless fricative: twice-differenced white noise (energy tilted up, like /s/), deterministic.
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

test('voicing for the resonance stage follows the analysis window, not the newest 43 ms', async () => {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SR;
  a.isCalibrated = true; a.noiseFloor = 0.005; a.hfNoiseFloor = 0.001; a.micTiltBaselineDb = 0;
  a.resonanceMethod = 'lpc';
  // Observe the stage itself rather than a flag, so the check reads the same on any version:
  // _updateResonanceV2 is called exactly when the resonance stage runs on a frame.
  let ran = false;
  const stage = a._updateResonanceV2.bind(a);
  a._updateResonanceV2 = (...args) => { ran = true; return stage(...args); };

  // s-V-s-V-…: 200 ms vowels (a stressed vowel in running speech) between 150 ms fricatives.
  const parts = [], kinds = [];
  for (const v of ['ɑ', 'i', 'u', 'ʌ', 'æ', 'ɑ', 'i', 'u', 'ʌ', 'æ']) {
    const vowel = synthVowel({ f0: 130, formants: stimulusFormants(v), seconds: 0.2, sampleRate: SR });
    let e = 0; for (const s of vowel) e += s * s;
    const s = fricative(0.15, 0.5 * Math.sqrt(e / vowel.length));
    parts.push(s, vowel); kinds.push('s', 'v');
  }
  const total = parts.reduce((n, p) => n + p.length, 0), sig = new Float32Array(total), kindAt = new Uint8Array(total);
  let off = 0;
  parts.forEach((p, k) => { sig.set(p, off); kindAt.fill(kinds[k] === 'v' ? 1 : 0, off, off + p.length); off += p.length; });

  // Score only frames whose central 43 ms is all vowel or all fricative; skip the first pair
  // (the scale pool is still filling).
  const start = parts[0].length + parts[1].length;
  let inV = 0, inVVoiced = 0, inS = 0, inSVoiced = 0;
  for (let i = 0; i + W <= sig.length; i += HOP) {
    a.audioCtx._currentChunk = sig.subarray(i, i + W);
    ran = false;
    a.update(DT);
    assert.equal(ran, !!a.resonanceVoiced, 'resonanceVoiced must say whether the stage ran');
    const c = i + (W >> 1);
    if (c - HALF < start) continue;
    let v = 0; for (let k = c - HALF; k < c + HALF; k++) v += kindAt[k];
    if (v === 2 * HALF) { inV++; if (ran) inVVoiced++; }
    if (v === 0) { inS++; if (ran) inSVoiced++; }
  }
  const pct = (x, n) => `${(100 * x / n).toFixed(0)}% of ${n}`;
  assert.ok(inV > 20 && inS > 20, `too few scored frames: ${inV} vowel, ${inS} fricative`);
  // Every frame whose central 43 ms is vowel describes that vowel; 5% slack. Gated on displayed
  // pitch it ran on 72 of 80 (90%): the frames just before each vowel's end.
  assert.ok(inVVoiced / inV >= 0.95, `frames centred inside a vowel that the resonance stage ran on: ${pct(inVVoiced, inV)}`);
  // And moving the check must not let a fricative through.
  assert.ok(inSVoiced / inS <= 0.05, `frames centred inside a fricative that the resonance stage ran on: ${pct(inSVoiced, inS)}`);
});
