import assert from 'node:assert/strict';
import test from 'node:test';
import './tools/run-eval-harness.mjs';
import { VoiceAnalyzer } from './app.js';
import { createCaptureReplay } from './tools/capture-replay.mjs';
import { epsilonPoles, voiceFixture } from './tools/voice-fixture.mjs';
import { analyzeRecording } from './recording-analysis.js';
import { computeSpectralCentroid, spectralBrightness, fitFormantScale, computeCepstrum, frameValidity } from './dsp-utils.js';
import { realCepstrum } from './audio-spectrum.js';

const truth = fitFormantScale(epsilonPoles.slice(0,4)).deltaF;

test('real FFT reconstructs the even log spectrum cepstrum', () => {
  const magnitude = Float64Array.from({ length:128 }, (_,i) => (1+i%7)/128);
  const db = [...magnitude, magnitude.at(-1)].map(x => 20*Math.log10(x));
  const expected = computeCepstrum(db);
  realCepstrum(magnitude).forEach((x,i) => assert.ok(Math.abs(x - expected[i]) < 1e-11));
});

test('broad upper poles are screened proportionally to frequency', () => {
  const v = frameValidity([550, 1500, 2550, 3600], {bandwidths: [70,110,520,540]});
  assert.deepEqual(v.accepted.slice(2), [2550,3600]);
  const bad = frameValidity([550, 1500, 2550, 3600], {bandwidths: [70,110,900,1200]});
  assert.deepEqual(bad.accepted.slice(2), [0,0]);
});

test('airy held vowel, jitter, and mains hum retain pitch and spacing', async () => {
  for (const p of [
    ...[9248,1,2,3,4,5].map(seed => ({oq:.85, aspiration:.12, seed})),
    {jitter:.03, shimmer:.08}, {hz:185, humSnr:12, pause:.4}
  ]) {
    const r = await analyzeRecording(voiceFixture(p));
    assert.ok(Math.abs(1200*Math.log2(r.pitch?.medianHz/(p.hz ?? 180))) <= 25);
    assert.ok(Math.abs(r.resonance?.spacingHz/truth - 1) < .03);
    assert.ok(r.coverage >= (p.jitter ? .60 : .70));
    assert.ok(r.supportedSec >= (p.aspiration ? 1.12 : .75), 'include missed voicing in the denominator');
  }
});

test('live quiet-room -36 dBFS vowel supports spacing and linear-magnitude centroid', async () => {
  const a = new VoiceAnalyzer();
  await a.start(null, {deviceId:'mock'});
  a.noiseCalibrationSamples = Array(50).fill(.0002);
  a.finalizeNoiseCalibration();
  const rate = a.audioCtx.sampleRate;
  const x = voiceFixture({rate, level:-36});
  const push = createCaptureReplay(a);
  let total = 0, accurate = 0;
  for (let i = 0; i + 4096 <= x.length; i += Math.round(rate/60)) {
    push(x,i,1/60);
    total++;
    if (a.resonancePresent && Math.abs(a.formantScaleHz/truth - 1) < .03) accurate++;
  }
  assert.ok(accurate/total >= .8, JSON.stringify({accurate,total}));
  const expected = spectralBrightness(computeSpectralCentroid(a._rawSpectrumMag, rate/4096, 120, 5000));
  assert.ok(expected > 0);
  assert.equal(a.spectralBrightness, expected);
  a.stop();
});

test('a captured steady vowel can drive the comparison and the LPC chart together', async () => {
  const { VowelDrill, drawEnvelope } = await import('./vowel-drill.js');
  const { synthVowel } = await import('./tools/synth-vowel.mjs');
  const a = new VoiceAnalyzer();
  await a.start(null, {deviceId:'mock'});
  a.isCalibrated = true;
  a.noiseFloor = 0.005;
  a.hfNoiseFloor = 0.001;
  const sampleRate = a.audioCtx.sampleRate;
  const pcm = synthVowel({ f0: 155, formants: [570,1710,2850,3990], sampleRate, seconds: 3.1 });
  const push = createCaptureReplay(a);
  const drill = new VowelDrill();
  drill.start(a);
  a.onMeasurement = dt => drill.sample(a,dt);
  for (let i = 0; i + 4096 <= pcm.length; i += Math.round(sampleRate/60)) push(pcm, i, 1/60);
  assert.ok(drill.reference, drill.describe(a));
  assert.match(drill.describe(a), /Spacing .* Hz · F2 .* Hz/);
  let lines = 0;
  const ctx = { clearRect() {}, moveTo() {}, beginPath() {}, stroke() {}, lineTo(x,y) {
    lines++;
    assert.ok(Number.isFinite(x) && Number.isFinite(y));
  } };
  const canvas = { width: 800, height: 200, getContext: () => ctx };
  assert.match(drawEnvelope(canvas, a), /F0 155 Hz/);
  assert.ok(lines > 241);
  a.feedbackPaused = true;
  assert.match(drawEnvelope(canvas, a), /Waiting/);
  a.stop();
});
