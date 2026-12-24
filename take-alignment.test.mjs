import test from 'node:test';
import assert from 'node:assert/strict';
import { synthVowel } from './tools/synth-vowel.mjs';
import { analyzeRecording, analyzeSection, REVIEW_SAMPLE_RATE as sr } from './recording-analysis.js';
import { ALIGN_DIM, alignTakes, alignedSpacing } from './take-alignment.js';
import { compareTakes, referenceFor } from './recording-review.js';

// A short "phrase": vowels with different formants, separated by quiet
// gaps, so a whole-take median depends on which vowels give readings.
const VOWELS = [[300, 2300, 3000, 3700], [700, 1200, 2600, 3600], [500, 1700, 2500, 3500], [350, 900, 2400, 3400]];
function phrase({ scale = 1, f0 = 140, stretch = [1, 1, 1, 1], lead = 0.15 } = {}) {
  const parts = [new Float32Array(Math.round(lead * sr))];
  VOWELS.forEach((formants, k) => {
    parts.push(synthVowel({ f0, formants: formants.map(hz => hz * scale), seconds: 0.35 * stretch[k], sampleRate: sr }).map(x => 0.3 * x));
    parts.push(new Float32Array(Math.round(0.12 * sr)));
  });
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

test('alignment follows a take spoken at a different pace', async () => {
  const a = await analyzeRecording(phrase());
  const b = await analyzeRecording(phrase({ stretch: [1.5, 0.8, 1.2, 0.7], lead: 0.3 }));
  const frames = x => x.features.length / ALIGN_DIM;
  const match = alignTakes(a.features, frames(a), b.features, frames(b));
  assert.ok(match);
  // The middle of each vowel in b must map into the same vowel in a.
  const centres = (lead, stretch) => {
    let t = lead;
    return stretch.map(s => { const c = t + 0.175 * s; t += 0.35 * s + 0.12; return c; });
  };
  const ca = centres(0.15, [1, 1, 1, 1]), cb = centres(0.3, [1.5, 0.8, 1.2, 0.7]);
  for (let k = 0; k < 4; k++) {
    const j = Math.round((cb[k] - b.startSec) / b.stepSec);
    const t = a.startSec + a.stepSec * (match.matchFirst[j] + match.matchLast[j]) / 2;
    assert.ok(Math.abs(t - ca[k]) < 0.1, `vowel ${k}: ${t.toFixed(2)} vs ${ca[k].toFixed(2)}`);
  }
});

test('matched moments recover a known spacing change, and no change for a repeat', async () => {
  const a = await analyzeRecording(phrase());
  for (const scale of [1, 1.08, 1.16]) {
    const b = await analyzeRecording(phrase({ scale, stretch: [1.2, 0.9, 1.1, 0.8] }));
    const aligned = alignedSpacing(a, b);
    assert.ok(aligned, `scale ${scale}`);
    assert.ok(Math.abs(Math.log(aligned.ratio / scale)) < 0.03, `scale ${scale}: ${aligned.ratio.toFixed(3)}`);
  }
});

test('a pitch rise alone does not read as a resonance change at matched moments', async () => {
  const a = await analyzeRecording(phrase({ f0: 140 }));
  const b = await analyzeRecording(phrase({ f0: 176 }));  // +4 semitones
  const aligned = alignedSpacing(a, b);
  assert.ok(aligned);
  assert.ok(Math.abs(aligned.ratio - 1) < 0.03, aligned.ratio.toFixed(3));
  const message = compareTakes(referenceFor(a, 'a', null), b, null);
  assert.match(message, /Pitch rose 4 semitones/);
  assert.match(message, /about the same|Formant spacing [+-]\d+%/);
});

test('sections and references carry the per-frame evidence; long or empty takes fall back', async () => {
  const a = await analyzeRecording(phrase());
  const section = analyzeSection(a, 0.5, 1.5);
  assert.equal(section.features.length, section.spacingTrack.length * ALIGN_DIM);
  const ref = referenceFor(a, 'a', null);
  assert.equal(ref.features.length, a.features.length);
  assert.notEqual(ref.features.buffer, a.features.buffer);
  assert.equal(alignedSpacing({ ...ref, features: null }, a), null);
  assert.equal(alignedSpacing(ref, { ...a, spacingTrack: new Float32Array(a.spacingTrack.length) }), null);
  const long = { spacingTrack: new Float32Array(1501), features: new Float32Array(1501 * ALIGN_DIM) };
  assert.equal(alignedSpacing(long, long), null);
  const r = referenceFor({ ...a, spacingTrack: new Float32Array(1501) }, 'b', null);
  assert.equal(r.features, undefined);
});
