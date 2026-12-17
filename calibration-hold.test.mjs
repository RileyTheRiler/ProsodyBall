import test from 'node:test';
import assert from 'node:assert/strict';

// Installs the Web Audio mock (serves the real spectrum of the current audio chunk).
await import('./tools/run-eval-harness.mjs');
const { VoiceAnalyzer } = await import('./app.js');
const { synthVowel } = await import('./tools/synth-vowel.mjs');
const { voiceHeard, inputLevel } = await import('./calibration-wizard.js');

// The calibration wizard asks for a steady held vowel. Through the real analyzer, a steady held
// vowel must read as heard for the whole hold, and must pass the vowel check the way the wizard
// accumulates it (vowel > 0.28 while heard, 1.2 s stable). Gated on the relative energy metric,
// the check failed on two of these three vowels and resonance setup kept 48–63% of the frames.
const R = 44100;
const VOWELS = [[110, [730, 1090, 2440], '/a/ 110 Hz'], [200, [300, 2200, 3000], '/i/ 200 Hz'], [160, [640, 1190, 2390], '/ʌ/ 160 Hz']];

async function hold(f0, formants) {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = R;
  a.isCalibrated = true;
  a.noiseFloor = 0.01;
  a.hfNoiseFloor = 0.001;
  let seed = 3;
  const noise = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 2;
  const v = synthVowel({ f0, formants, seconds: 4.5, sampleRate: R });
  let rms = 0;
  for (const s of v) rms += s * s;
  rms = Math.sqrt(rms / v.length);
  // 3 s of quiet room, then the hold at an ordinary speaking level.
  const x = new Float32Array(R * 3 + v.length);
  for (let i = 0; i < x.length; i++) x[i] = noise() * 0.002;
  for (let i = 0; i < v.length; i++) x[R * 3 + i] += v[i] * (0.1 / rms);
  const frames = [];
  for (let k = 0; ; k++) {
    const end = 4096 + Math.round(k * R / 60);
    if (end > x.length) break;
    a.audioCtx._currentChunk = x.subarray(end - 4096, end);
    a.update(1 / 60);
    frames.push({ t: end / R, heard: voiceHeard(a), vowel: a.metrics.vowel, level: inputLevel(a) });
  }
  return frames;
}

for (const [f0, formants, label] of VOWELS) {
  test(`a steady held ${label} is heard throughout and passes the vowel check`, async () => {
    const frames = await hold(f0, formants);
    const room = frames.filter((f) => f.t < 2.9);
    const held = frames.filter((f) => f.t > 3.2); // once the window is fully inside the hold
    assert.equal(room.filter((f) => f.heard).length, 0, 'quiet room is never heard as a voice');
    assert.ok(held.filter((f) => f.heard).length / held.length > 0.95, 'heard for the whole hold');

    let stable = 0, passed = false;
    for (const f of frames.filter((f) => f.t >= 3)) {
      if (f.vowel > 0.28 && f.heard) { stable += 1 / 60; if (stable > 1.2) passed = true; }
      else stable = Math.max(0, stable - 0.5 / 60);
    }
    assert.ok(passed, 'vowel check passes');

    // The level bar holds steady through the note instead of draining to empty.
    const levels = held.map((f) => f.level);
    assert.ok(Math.min(...levels) > 0.5, `level stays up (min ${Math.min(...levels).toFixed(2)})`);
    assert.ok(Math.max(...room.map((f) => f.level)) < 0.3, 'room reads low');
  });
}
