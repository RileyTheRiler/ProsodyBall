import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { analyzerFor, gaussianNoise } from './tools/frame-validity.mjs';
import { synthVowel } from './tools/synth-vowel.mjs';
import { mainsNoise } from './tools/mains-fixture.mjs';
import { measuredResonance } from './live-feedback.js';

// Installs the Web Audio mock (serves the real spectrum of the current audio chunk).
await import('./tools/run-eval-harness.mjs');
const { VoiceAnalyzer } = await import('./app.js');
const { roomCheckLooksLikeSpeech } = await import('./dsp-utils.js');
const wav = createRequire(import.meta.url)('node-wav');

const fixture = wav.decode(fs.readFileSync(new URL('./fixtures/audio-eval/rainbow_passage.wav', import.meta.url)));
const SPEECH = fixture.channelData[0];
const SR = fixture.sampleRate;

for (const level of [0, 0.002]) {
  test(`a louder word cannot teach the room the voice during a pause (noise RMS ${level})`, async () => {
    const calibration = level ? gaussianNoise(44100, level, 233) : null;
    const { a, advance, window, hop, sampleRate } = await analyzerFor(calibration, { capture: true });
    const source = synthVowel({ f0: 185, sampleRate, seconds: 1, formants: [570, 1710, 2850, 3990] });
    const audio = gaussianNoise(3 * sampleRate, level, 157);
    for (let i = 0; i < source.length; i++) {
      audio[i + sampleRate / 5] += source[i];
      audio[i + 1.6 * sampleRate] += 0.3 * source[i];
    }
    const roomPower = () => a.noiseSpectralProfile?.reduce((sum, x) => sum + x * x, 0) ?? a.voiceBandNoisePow;
    let before, quiet, good = 0;
    for (let i = 0; i + window <= audio.length; i += hop) {
      advance(audio, i, hop / sampleRate);
      const now = (i + window) / sampleRate;
      if (now < 1.1) before = roomPower();
      if (now < 1.58) quiet = roomPower();
      if (now > 2 && now < 2.5 && measuredResonance(a, a.lastAnalysisAt) != null
          && Math.abs(a.formantScaleHz / 1140 - 1) <= .05) good++;
    }
    assert.ok(before > 0 && quiet < before * 1.25, `room power jumped from ${before} to ${quiet}`);
    assert.ok(good >= 25, `only ${good} reliable updates on the quieter word`);
    assert.ok(a.snrDbSmoothed < 10, 'room level should recover during final silence');
    assert.equal(a._roomFft, null, 'capture already supplied the instantaneous spectrum');
  });
}

for (const capture of [true, false]) {
  test(`rechecking a silent room immediately after speech excludes old energy (capture ${capture})`, async () => {
    const { a, advance, window, hop, sampleRate } = await analyzerFor(null, { capture });
    const play = audio => {
      for (let i = 0; i + window <= audio.length; i += hop) advance(audio, i, hop / sampleRate);
    };
    play(synthVowel({ f0: 215, sampleRate, seconds: .4 }));
    assert.ok(a.lastPitch > 0);
    a.resetCalibration();
    a.noiseCalibrationDuration = .4;
    play(new Float32Array(sampleRate * .6));
    assert.ok(a.isCalibrated);
    assert.ok(a.noiseSpectralProfile?.every(x => x === 0));
    assert.equal(!!a._roomFft, !capture);
  });
}

// Seeded so the test is deterministic: a fan-like mix of white and low-passed noise.
function fanNoise(seconds, level, seed = 1) {
  let state = seed >>> 0;
  const rand = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32 * 2 - 1; };
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  let low = 0;
  for (let i = 0; i < n; i++) {
    low = 0.98 * low + 0.02 * rand();
    out[i] = rand() * level * 0.5 + low * level * 4;
  }
  return out;
}

function hum(seconds, amp = 0.01) {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin(2 * Math.PI * 60 * i / SR) + amp * 0.4 * Math.sin(2 * Math.PI * 120 * i / SR);
  return out;
}

// Run the analyzer's real room check (update() before isCalibrated) over `audio` at 60 frames/s.
async function roomCheck(audio) {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SR;
  a.resetCalibration();
  const hop = Math.round(SR / 60);
  for (let i = 0; i + 4096 <= audio.length && !a.isCalibrated; i += hop) {
    a.audioCtx._currentChunk = audio.subarray(i, i + 4096);
    a.update(hop / SR);
  }
  return a;
}

test('a live mains correction belongs to the current room and keeps measured low notes', async () => {
  const rate = 44100;
  const settings = { gain: 0.0075, level: 0.1 };
  const room = mainsNoise(rate, rate, 60, 4923, settings);
  const { a, advance, sampleRate, hop, window } = await analyzerFor(room, { capture: true });
  assert.equal(sampleRate, rate);
  const snapshot = a.exportRoomCalibration();
  assert.ok(snapshot);
  assert.equal(a.roomHasLowTone, true);
  assert.ok(!Object.values(snapshot).some(value => typeof value === 'function'));
  a.resetCalibration();
  assert.equal(a.roomHasLowTone, false);
  assert.ok(a.restoreRoomCalibration(snapshot));
  assert.equal(a.roomHasLowTone, true);
  for (const f0 of [57, 60, 125, 150, 240]) {
    const x = mainsNoise(2 * rate, rate, 60, 137 + f0, settings);
    const v = synthVowel({ f0, sampleRate, seconds: 1, formants: [570, 1710, 2850, 3990] });
    for (let i = 0; i < v.length; i++) x[rate / 2 + i] += 0.18 * v[i];
    let accurate = 0;
    for (let i = 0; i + window <= x.length; i += hop) {
      advance(x, i, hop / rate);
      const t = (i + window / 2) / rate;
      if (t < 0.35 || t > 1.65) assert.equal(a.currentPitch, 0);
      if (t > 0.65 && t < 1.45 && Math.abs(a.currentPitch / f0 - 1) <= 0.05) accurate++;
    }
    assert.ok(accurate >= 45, String(f0) + ' Hz, ' + accurate + ' accurate frames');
  }
  a.stop();
  assert.equal(a.roomHasLowTone, false);
});

test('roomCheckLooksLikeSpeech: needs pitched frames AND a moving level', () => {
  const rms = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const moving = rms(60, (i) => 0.05 + 0.03 * Math.sin(i / 3));
  const steady = rms(60, () => 0.05);
  const someVoiced = rms(60, (i) => i % 3 === 0);
  const noneVoiced = rms(60, () => false);
  const allVoiced = rms(60, () => true);
  assert.equal(roomCheckLooksLikeSpeech(moving, someVoiced), true, 'talking');
  assert.equal(roomCheckLooksLikeSpeech(moving, noneVoiced), false, 'unpitched, changing noise (traffic, typing)');
  assert.equal(roomCheckLooksLikeSpeech(steady, allVoiced), false, 'steady pitched hum');
  assert.equal(roomCheckLooksLikeSpeech(moving.map((v) => v / 50), someVoiced), false, 'talking too faint to matter');
  assert.equal(roomCheckLooksLikeSpeech(moving.slice(0, 5), someVoiced.slice(0, 5)), false, 'too few frames to judge');
});

test('the room check flags someone reading aloud, at several mic levels', async () => {
  for (const gain of [1, 0.3]) {
    for (const startSec of [0, 3, 6]) {
      const start = Math.round(startSec * SR);
      const a = await roomCheck(SPEECH.subarray(start, start + 2 * SR).map((v) => v * gain));
      assert.equal(a.isCalibrated, true);
      assert.equal(a.noiseCalibrationSpeechSuspected, true, `speech at gain ${gain}, ${startSec}s was accepted as room noise`);
    }
  }
});

test('the room check does not flag fan noise or mains hum', async () => {
  for (const level of [0.003, 0.03, 0.08]) {
    const a = await roomCheck(fanNoise(2, level));
    assert.equal(a.noiseCalibrationSpeechSuspected, false, `fan noise at ${level} was called talking`);
  }
  const h = await roomCheck(hum(2));
  assert.equal(h.noiseCalibrationSpeechSuspected, false, 'mains hum was called talking');
});

test('resetCalibration clears the flag so a retry is judged on its own audio', async () => {
  const a = await roomCheck(SPEECH.subarray(0, 2 * SR));
  assert.equal(a.noiseCalibrationSpeechSuspected, true);
  a.resetCalibration();
  assert.equal(a.noiseCalibrationSpeechSuspected, false);
  const quiet = fanNoise(2, 0.003);
  const hop = Math.round(SR / 60);
  for (let i = 0; i + 4096 <= quiet.length && !a.isCalibrated; i += hop) {
    a.audioCtx._currentChunk = quiet.subarray(i, i + 4096);
    a.update(hop / SR);
  }
  assert.equal(a.isCalibrated, true);
  assert.equal(a.noiseCalibrationSpeechSuspected, false);
  assert.ok(a.noiseFloor < 0.02, `retry in a quiet room should set a low floor, got ${a.noiseFloor}`);
});

// ---- Room calibration carried to the next session on the same input ----------------------------
// stop() resets the analyzer and the wizard runs once per page, so the second session ("Again")
// started with no room calibration at all. The game now exports it at stop and restores it.

test('a measured room calibration exports, and restores into the next session analyzer', async () => {
  const first = await roomCheck(fanNoise(1.4, 0.004, 7));
  assert.ok(first.isCalibrated && first.noiseSpectralProfile, 'the room check measured a profile');
  const snap = first.exportRoomCalibration();
  assert.ok(snap);
  first.noiseSpectralProfile[0] += 1; // later changes to the live profile don't leak into the snapshot

  const next = new VoiceAnalyzer();
  await next.start(null, { deviceId: 'mock', waitForRoomCheck: true });
  next.audioCtx.sampleRate = SR;
  next.isCalibrated = false;
  assert.equal(next.restoreRoomCalibration(snap), true);
  assert.equal(next.isCalibrated, true);
  assert.equal(next.waitingForRoomCheck, false);
  assert.equal(next.noiseFloor, snap.noiseFloor);
  assert.equal(next.hfNoiseFloor, snap.hfNoiseFloor);
  assert.equal(next.pitchRoomFloor, snap.pitchRoomFloor);
  assert.deepEqual(Array.from(next.noiseSpectralProfile), Array.from(snap.noiseSpectralProfile));
  assert.notEqual(next.noiseSpectralProfile, snap.noiseSpectralProfile, 'a copy, not shared state');
});

test('a room calibration is never applied to a different analysis grid, or over a fresh one', async () => {
  const first = await roomCheck(fanNoise(1.4, 0.004, 8));
  const snap = first.exportRoomCalibration();
  const other = new VoiceAnalyzer();
  await other.start(null, { deviceId: 'mock' });
  other.isCalibrated = false;
  other.audioCtx.sampleRate = SR === 48000 ? 44100 : 48000;
  assert.equal(other.restoreRoomCalibration(snap), false, 'other sample rate');
  other.audioCtx.sampleRate = SR;
  other.isCalibrated = true;
  assert.equal(other.restoreRoomCalibration(snap), false, 'already calibrated this session');

  const fallback = new VoiceAnalyzer();
  await fallback.start(null, { deviceId: 'mock' });
  fallback.audioCtx.sampleRate = SR;
  fallback.resetCalibration();
  fallback.finalizeNoiseCalibration(); // nothing measured
  assert.equal(fallback.exportRoomCalibration(), null, 'a fallback floor is not a room measurement');
  const rollback = fallback.exportRoomCalibration({ includeFallback: true });
  fallback.resetCalibration();
  fallback.pitchRoomFloor = .4;
  assert.equal(fallback.restoreRoomCalibration(rollback), false);
  assert.equal(fallback.restoreRoomCalibration(rollback, { includeFallback: true }), true);
  assert.equal(fallback.pitchRoomFloor, rollback.pitchRoomFloor);
  assert.equal(fallback.noiseSpectralProfile, null);
  assert.equal(fallback.exportRoomCalibration(), null);
});

test('the room calibration key names the device and its processing, and is null without one', async () => {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = 48000;
  const track = (settings) => ({ getAudioTracks: () => [{ getSettings: () => settings }] });
  a.stream = track({ deviceId: 'usb-mic', echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  const key = a.roomCalibrationInputKey();
  assert.equal(key, 'usb-mic|0|0|0|48000');
  a.stream = track({ deviceId: 'usb-mic', echoCancellation: false, noiseSuppression: true, autoGainControl: false });
  assert.notEqual(a.roomCalibrationInputKey(), key, 'noise suppression changes what the room sounds like');
  a.stream = track({ deviceId: 'laptop-mic', echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  assert.notEqual(a.roomCalibrationInputKey(), key);
  a.stream = track({}); // e.g. the phone mic over WebRTC
  assert.equal(a.roomCalibrationInputKey(), null);
});
