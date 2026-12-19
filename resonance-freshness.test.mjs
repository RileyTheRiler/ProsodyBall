import test from 'node:test';
import assert from 'node:assert/strict';
import './tools/run-eval-harness.mjs';
import { synthVowel } from './tools/synth-vowel.mjs';

const { VoiceAnalyzer } = await import('./app.js');
const sampleRate = 44100;
const hop = sampleRate / 60;
const frame = 4096;

async function makeAnalyzer() {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  Object.assign(a, { isCalibrated: true, noiseFloor: 0.005, hfNoiseFloor: 0.001, resonanceMethod: 'lpc' });
  return a;
}

function speak(a, scale, seconds) {
  const samples = scale ? synthVowel({
    f0: 150, formants: [570, 1710, 2850, 3990].map(f => f * scale), seconds, sampleRate,
  }) : new Float32Array(sampleRate * seconds);
  const readings = [];
  for (let i = 0; i + frame <= samples.length; i += hop) {
    a.audioCtx._currentChunk = samples.subarray(i, i + frame);
    a.update(1 / 60);
    if (a.resonancePresent) readings.push(a.resonanceControl);
  }
  return readings;
}

for (const [before, after] of [[0.93, 1.07], [1.07, 0.93]]) {
  test(`a pause separates two sounds (${before} → ${after}) on the same microphone`, async () => {
    const a = await makeAnalyzer();
    const first = speak(a, before, 2);
    assert.ok(first.length >= 90);
    speak(a, 0, 1);
    assert.equal(a.resonanceControl, null);
    assert.equal(a.metrics.resonance, null);
    const second = speak(a, after, 0.55);
    const fresh = speak(await makeAnalyzer(), after, 0.55);
    assert.ok(second.length >= 8 && fresh.length >= 8);
    assert.ok(Math.abs(first.at(-1) - fresh.at(-1)) > 0.2, 'stimuli should sound different');
    for (const reading of second) {
      assert.ok(Math.abs(reading - fresh.at(-1)) < 0.04,
        `prior sound leaked into a new phrase: ${reading} vs ${fresh.at(-1)}`);
    }
  });
}

test('short consonant gaps bridge the display without creating new evidence', async () => {
  const a = await makeAnalyzer();
  speak(a, 1, 1);
  const count = a._scalePool.length;
  speak(a, 0, 0.17);
  assert.equal(a._scalePool.length, count);
  assert.ok(a.resonanceHeld);
  assert.ok(speak(a, 1, 0.16).length > 0, 'no wait to refill after a short gap');
  assert.equal(a.resonanceHeld, false);
});

test('interruptions expire measurement history immediately and retain the profile', async () => {
  const a = await makeAnalyzer();
  speak(a, 1, 1);
  const span = a.resonanceSpanId;
  assert.ok(a.resonancePresent);
  a._invalidateInput('interrupted');
  assert.equal(a.metrics.resonance, null);
  assert.equal(a.resonanceSpanId, span);
  assert.deepEqual(a._lastValidRef, [0, 0, 0, 0]);
  assert.equal(a._scalePool.length, 0);
  assert.equal(a._rhoWindow.length, 0);
  assert.equal(a._validityHistory.length, 0);
  assert.equal(a.resonanceSuppressReason, 'interrupted');
});

for (const formants of [[480, 1500], [490, 1350, 1690, 3347]]) {
  test(`a pitched sound without a fresh scale expires the prior vowel (${formants.length} poles)`, async () => {
    const a = await makeAnalyzer();
    speak(a, 1.08, 2);
    const signal = synthVowel({ f0: 150, formants, seconds: 1.3, sampleRate });
    for (let i = 0; i + frame <= signal.length; i += hop) {
      a.audioCtx._currentChunk = signal.subarray(i, i + frame);
      a.update(1 / 60);
    }
    assert.ok(a.resonanceVoiced);
    assert.equal(a.resonanceControl, null);
    assert.equal(a._scalePool.length, 0);
    const second = speak(a, 0.94, 0.55);
    const fresh = speak(await makeAnalyzer(), 0.94, 0.55);
    assert.ok(second.length > 8);
    assert.ok(second.every(x => Math.abs(x - fresh.at(-1)) < 0.04));
  });
}
