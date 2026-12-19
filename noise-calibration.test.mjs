import test from 'node:test';
import assert from 'node:assert/strict';

// app.js reaches for the DOM at module scope (it constructs the game when #app exists).
// Stub just enough for the import; VoiceAnalyzer's own constructor is DOM-free.
global.document = { getElementById: () => null };
global.window = { AudioContext: class {}, webkitAudioContext: class {}, navigator: { mediaDevices: {} } };
Object.defineProperty(global, 'navigator', { value: global.window.navigator, writable: true, configurable: true });

const { VoiceAnalyzer } = await import('./app.js');

// Stand in for the accumulation update() does during the room check: noiseSpectralProfile
// holds a running SUM of each frame's per-bin magnitude, awaiting the divide-by-N that
// finalizeNoiseCalibration() performs.
function analyzerWithPartialCalibration(frames, perFrameMag = 0.02) {
  const a = new VoiceAnalyzer();
  a.noiseSpectralProfile = new Float32Array(16).fill(perFrameMag * frames);
  a.noiseCalibrationSamples = Array.from({ length: frames }, () => 0.004);
  a.hfCalibrationSamples = Array.from({ length: frames }, () => 0.001);
  a.micCalibrationTiltSamples = Array.from({ length: frames }, () => -20);
  return a;
}

test('finalizeNoiseCalibration averages the accumulated per-bin noise profile', () => {
  const frames = 12;
  const a = analyzerWithPartialCalibration(frames);

  a.finalizeNoiseCalibration();

  assert.equal(a.isCalibrated, true);
  assert.ok(a.noiseSpectralProfile, 'a well-sampled profile is kept');
  // The stored value must be the per-frame mean, not the raw sum.
  assert.ok(Math.abs(a.noiseSpectralProfile[0] - 0.02) < 1e-6,
    `expected the mean 0.02, got ${a.noiseSpectralProfile[0]}`);
});

test('finalizeNoiseCalibration drops a profile built from too few frames', () => {
  const a = analyzerWithPartialCalibration(3);

  a.finalizeNoiseCalibration();

  assert.equal(a.isCalibrated, true, 'the session still starts');
  assert.equal(a.noiseSpectralProfile, null,
    'an under-sampled profile is discarded in favour of the scalar fallback');
});

// The regression this guards: the wizard's skip/cancel/timeout paths used to set
// isCalibrated = true directly, leaving noiseSpectralProfile holding the raw SUM. A profile
// N frames too loud pinned SNR to the red tier and made spectral subtraction floor the whole
// spectrum, so the ball stayed grey for the entire session.
test('a cancelled room check never leaves an un-averaged noise profile in place', () => {
  for (const frames of [1, 3, 7, 8, 12, 40]) {
    const a = analyzerWithPartialCalibration(frames);
    const rawSum = a.noiseSpectralProfile[0];

    a.finalizeNoiseCalibration();

    assert.equal(a.isCalibrated, true);
    if (a.noiseSpectralProfile) {
      assert.ok(a.noiseSpectralProfile[0] < rawSum || frames === 1,
        `profile at ${frames} frames was never divided by N`);
      assert.ok(Math.abs(a.noiseSpectralProfile[0] - 0.02) < 1e-6,
        `profile at ${frames} frames is not the per-frame mean`);
    }
  }
});

test('finalizeNoiseCalibration is a no-op once calibration has completed', () => {
  const a = analyzerWithPartialCalibration(12);
  a.finalizeNoiseCalibration();
  const averaged = a.noiseSpectralProfile[0];

  a.finalizeNoiseCalibration(); // e.g. the skip-path guard firing after a real calibration

  assert.ok(Math.abs(a.noiseSpectralProfile[0] - averaged) < 1e-9,
    'a second call must not divide the profile again');
});

test('finalizeNoiseCalibration survives a skip with no samples at all', () => {
  const a = new VoiceAnalyzer(); // user hit Skip on the welcome step; update() never ran

  a.finalizeNoiseCalibration();

  assert.equal(a.isCalibrated, true);
  assert.equal(a.noiseSpectralProfile, null);
  assert.ok(a.noiseFloor >= 0.008 && Number.isFinite(a.noiseFloor),
    `noiseFloor must stay finite without samples, got ${a.noiseFloor}`);
  assert.ok(Number.isFinite(a.hfNoiseFloor), 'hfNoiseFloor must not become NaN');
});

test('a real calibration can lower thresholds set by an earlier noisier room', () => {
  const a = analyzerWithPartialCalibration(12, 0.02);
  a.syllableThreshold = 0.5; // stale values from a previous, much louder room
  a.sustainedThreshold = 0.6;

  a.finalizeNoiseCalibration();

  assert.ok(a.syllableThreshold < 0.5, 'recalibration must replace, not max(), the thresholds');
  assert.ok(Math.abs(a.syllableThreshold - a.noiseFloor * 1.2) < 1e-9);
  assert.ok(Math.abs(a.sustainedThreshold - a.noiseFloor * 1.5) < 1e-9);
});

// ---- Accuracy review, finding 5: one loud event during the room check ----------------------
//
// A mean + 4·std floor over the one-second room check is dominated by a single word or cough:
// 10 frames at 0.1 RMS among 50 at 0.003 put the floor at ~0.16, pitch detection then needed
// ~0.32 RMS, and adaptation took ~19 s to recover.
function analyzerWithCough({ quiet = 50, loud = 10, quietRms = 0.003, loudRms = 0.1, bins = 16 } = {}) {
  const a = new VoiceAnalyzer();
  const rms = [];
  const mags = [];
  for (let i = 0; i < quiet + loud; i++) {
    const isLoud = i >= 20 && i < 20 + loud; // the cough lands mid-check
    rms.push(isLoud ? loudRms : quietRms);
    a.hfCalibrationSamples.push(isLoud ? 0.2 : 0.001);
    mags.push(new Float32Array(bins).fill(isLoud ? 0.5 : 0.02));
  }
  a.noiseCalibrationSamples = rms;
  a.noiseCalibrationMags = mags;
  a.noiseSpectralProfile = new Float32Array(bins);
  for (const m of mags) for (let i = 0; i < bins; i++) a.noiseSpectralProfile[i] += m[i];
  a.micCalibrationTiltSamples = rms.map(() => -20);
  return a;
}

test('a cough during the room check does not set the noise floor', () => {
  const a = analyzerWithCough();
  a.finalizeNoiseCalibration();
  assert.ok(a.noiseFloor <= 0.0101, `floor ${a.noiseFloor.toFixed(4)} was set by the cough`);
  assert.equal(a.noiseCalibrationRejectedFrames, 10);
  assert.ok(a.hfNoiseFloor < 0.01, `HF floor ${a.hfNoiseFloor.toFixed(4)} was set by the cough`);
  assert.ok(Math.abs(a.noiseSpectralProfile[0] - 0.02) < 1e-6,
    `the per-bin profile kept the cough: ${a.noiseSpectralProfile[0]}`);
});

test('a quiet room keeps every frame and the same mean + 4·std floor as before', () => {
  const a = new VoiceAnalyzer();
  // A fluctuating fan: ±20% around 0.02 RMS.
  const rms = Array.from({ length: 60 }, (_, i) => 0.02 * (1 + 0.2 * Math.sin(i)));
  a.noiseCalibrationSamples = rms;
  a.hfCalibrationSamples = rms.map(() => 0.001);
  a.micCalibrationTiltSamples = rms.map(() => -20);
  a.finalizeNoiseCalibration();
  const mean = rms.reduce((x, y) => x + y, 0) / rms.length;
  const std = Math.sqrt(rms.reduce((x, y) => x + (y - mean) ** 2, 0) / rms.length);
  assert.equal(a.noiseCalibrationRejectedFrames, 0);
  assert.ok(Math.abs(a.noiseFloor - Math.max(0.001, mean + 4 * std)) < 1e-9);
});
