import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { AnalysisClock, ANALYSIS_STEP_SEC } from './analysis-clock.js';

// Installs the Web Audio mock (serves the real spectrum of the current audio chunk).
await import('./tools/run-eval-harness.mjs');
const { VoiceAnalyzer, VoxBallGame } = await import('./app.js');
const { computeRawProsody } = await import('./dsp-utils.js');
const wav = createRequire(import.meta.url)('node-wav');

test('the clock turns elapsed time into whole fixed steps and carries the remainder', () => {
  const clock = new AnalysisClock();
  // 120 Hz display: one step every other frame.
  const at120 = Array.from({ length: 12 }, () => clock.advance(1 / 120));
  assert.equal(at120.reduce((a, b) => a + b, 0), 6);
  assert.ok(at120.every((n) => n <= 1));
  // 30 Hz display: two steps per frame.
  clock.reset();
  assert.deepEqual(Array.from({ length: 4 }, () => clock.advance(1 / 30)), [2, 2, 2, 2]);
  // Exactly one 60 Hz frame is exactly one step, not a hair under it.
  clock.reset();
  assert.deepEqual(Array.from({ length: 5 }, () => clock.advance(1 / 60)), [1, 1, 1, 1, 1]);
});

test('a stalled tab does not come back to a burst of catch-up updates', () => {
  const clock = new AnalysisClock({ maxStepsPerAdvance: 6 });
  assert.equal(clock.advance(5), 6);
  assert.equal(clock.advance(0), 0);
  assert.equal(clock.advance(-1), 0);
  assert.equal(clock.advance(NaN), 0);
});

test('run() calls update with the fixed step', () => {
  const clock = new AnalysisClock();
  const seen = [];
  clock.run(3 / 60, (dt) => seen.push(dt));
  assert.deepEqual(seen, [ANALYSIS_STEP_SEC, ANALYSIS_STEP_SEC, ANALYSIS_STEP_SEC]);
});

// Without the capture worklet the game loop drives the analyzer from display frames. Every update
// must still be one fixed 1/60 s step, at any refresh rate, and nothing may run while the worklet
// or the calibration wizard is driving it.
test('the display-timed fallback runs fixed 60 Hz steps at any refresh rate', () => {
  const fallback = (capture = null, wizardActive = false) => {
    const updates = [];
    const game = {
      analysisClock: new AnalysisClock(),
      analyzer: { capture, update: (dt) => updates.push(dt) },
      calibrationWizard: { isWizardLoopActive: wizardActive },
    };
    const step = (elapsed) => VoxBallGame.prototype._stepFallbackAnalysis.call(game, elapsed);
    return { updates, step };
  };
  for (const fps of [30, 60, 120, 144]) {
    const { updates, step } = fallback();
    for (let i = 0; i < fps; i++) step(1 / fps);
    assert.ok(Math.abs(updates.length - 60) <= 1, `${fps} fps gave ${updates.length} updates in 1 s`);
    assert.ok(updates.every((dt) => dt === ANALYSIS_STEP_SEC), `${fps} fps passed a non-fixed dt`);
  }
  const withWorklet = fallback({});
  for (let i = 0; i < 60; i++) withWorklet.step(1 / 60);
  assert.equal(withWorklet.updates.length, 0);
  const inWizard = fallback(null, true);
  for (let i = 0; i < 60; i++) inWizard.step(1 / 60);
  assert.equal(inWizard.updates.length, 0);
});

// The regression this exists for: the analyzer was driven once per display frame, and every
// per-frame time constant in it moved with the refresh rate. On the Rainbow Passage the vowel
// score read 0.283 / 0.191 / 0.077 at 30 / 60 / 120 fps. Driven through the clock, a display
// at any of these rates has to give the 60 Hz reading.
const fixture = wav.decode(fs.readFileSync(new URL('./fixtures/audio-eval/rainbow_passage.wav', import.meta.url)));
const audio = fixture.channelData[0];
const sampleRate = fixture.sampleRate;

async function runAtDisplayRate(fps) {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = sampleRate;
  a.isCalibrated = true;
  a.noiseFloor = 0.01;
  a.hfNoiseFloor = 0.001;
  const clock = new AnalysisClock();
  const frameSec = 1 / fps;
  const sums = { vowel: 0, bounce: 0, prosody: 0 };
  let frames = 0;
  for (let t = 4096 / sampleRate; t <= audio.length / sampleRate; t += frameSec) {
    const end = Math.round(t * sampleRate);
    // What an AnalyserNode holds at this display frame: the latest 4096 samples.
    a.audioCtx._currentChunk = audio.subarray(end - 4096, end);
    clock.run(frameSec, (dt) => a.update(dt));
    sums.vowel += a.metrics.vowel;
    sums.bounce += a.metrics.bounce;
    sums.prosody += computeRawProsody(a.metrics);
    frames++;
  }
  return { vowel: sums.vowel / frames, bounce: sums.bounce / frames, prosody: sums.prosody / frames };
}

test('prosody metrics no longer depend on the display refresh rate', async () => {
  const ref = await runAtDisplayRate(60);
  assert.ok(ref.vowel > 0.05 && ref.prosody > 0.05, `the 60 Hz reference is degenerate: ${JSON.stringify(ref)}`);
  for (const fps of [30, 120, 144]) {
    const r = await runAtDisplayRate(fps);
    for (const key of ['vowel', 'bounce', 'prosody']) {
      const rel = Math.abs(r[key] - ref[key]) / ref[key];
      assert.ok(rel < 0.2,
        `${key} at ${fps} fps is ${r[key].toFixed(3)} against ${ref[key].toFixed(3)} at 60 fps (${(rel * 100).toFixed(0)}% off)`);
    }
  }
});
