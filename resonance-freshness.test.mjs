import test from 'node:test';
import assert from 'node:assert/strict';
import './tools/run-eval-harness.mjs';
import { createCaptureReplay } from './tools/capture-replay.mjs';
import { synthVowel } from './tools/synth-vowel.mjs';
import { measuredResonance } from './live-feedback.js';
import { addScaleFit, fitFormantScale, poolFormantScale } from './dsp-utils.js';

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

test('a single strong outlier cannot move the live median after a gap', () => {
  const pool = Array.from({ length: 7 }, () => ({ deltaF: 1050, weight: 1, recentWeight: 0.01 }));
  const read = () => poolFormantScale(pool, { includeRecent: true });
  assert.equal(read().recentDeltaF, 0);
  pool.push({ deltaF: 1400, weight: 1, recentWeight: 1 });
  assert.equal(read().recentDeltaF, 1050);
  pool.push({ deltaF: 1400, weight: 1, recentWeight: 1 });
  assert.equal(read().recentDeltaF, 1400);
  assert.equal(read().deltaF, 1050, 'vowel comparisons keep their longer reference');
  assert.equal(pool[7].recentWeight, 1, 'capping never modifies the next vote');
});

test('new evidence needs a pause or multiple consistent shifts to take priority', () => {
  const initial = [500, 1500, 2500, 3500];
  const originalHz = fitFormantScale(initial).deltaF;
  const shifted = initial.map(x => x * 1.1);
  const update = (pattern, gap) => {
    const pool = [];
    const add = (accepted, afterGap = false) => addScaleFit(pool, {
      deltaF: fitFormantScale(accepted).deltaF, weight: .7, accepted,
    }, afterGap);
    for (let i = 0; i < 60; i++) add(initial);
    const result = () => poolFormantScale(pool, { includeRecent: true });
    for (let i = 0; i < 4; i++) {
      add(pattern, gap && i === 0);
      if (!gap && i < 3) assert.equal(result().recentDeltaF, originalHz);
    }
    assert.equal(result().deltaF, originalHz, 'the context for the vowel classifier stays intact');
    return result().recentDeltaF;
  };
  assert.equal(update(shifted, false), fitFormantScale(shifted).deltaF);
  assert.equal(update([500, 1500, 2500, 4200], false), originalHz, 'one pole moved');
  const otherVowel = [260, 2190, 3050, 3800];
  assert.equal(update(otherVowel, false), originalHz, 'the vowel shape changed');
  assert.equal(update(otherVowel, true), fitFormantScale(otherVowel).deltaF);
});

for (const [f0, fps] of [[130, 60], [180, 60], [260, 60], [260, 30]]) {
  test(`live spacing follows a change in either direction at ${f0} Hz and ${fps} fps`, async () => {
    const a = await makeAnalyzer();
    const advance = createCaptureReplay(a);
    const seconds = 1.6;
    const length = sampleRate * seconds;
    const reference = [570, 1710, 2850, 3990];
    const baseHz = fitFormantScale(reference).deltaF;
    const scales = [1, 0.92, 1.08, 0.92];
    const signal = new Float32Array(length * scales.length);
    for (const [index, scale] of scales.entries()) {
      const formants = reference.map(f => f * scale);
      signal.set(synthVowel({ f0, formants, seconds, sampleRate }), index * length);
    }
    const count = Array(scales.length).fill(0);
    for (let i = 0; i + frame <= signal.length; i += sampleRate / fps) {
      advance(signal, i, 1 / fps);
      const latest = i + frame - 1;
      const index = Math.floor(latest / length);
      if (!index || (latest % length) / sampleRate < (fps === 60 ? .30 : .40)) continue;
      if (measuredResonance(a, a.lastAnalysisAt) == null) continue;
      const target = baseHz * scales[index];
      assert.ok(Math.abs(a.formantScaleHz / target - 1) < .03,
        `still at ${a.formantScaleHz} Hz when the new spacing is ${target} Hz`);
      count[index]++;
    }
    for (const n of count.slice(1)) assert.ok(n >= fps, 'at least one full second of fresh estimates');
  });
}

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
