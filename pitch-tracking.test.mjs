import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

// Installs the Web Audio mock (serves the real spectrum of the current audio chunk).
await import('./tools/run-eval-harness.mjs');
const { VoiceAnalyzer } = await import('./app.js');
const { summarizeClipMetrics, isSearchBandEdgeDip } = await import('./dsp-utils.js');
const wav = createRequire(import.meta.url)('node-wav');

const SR = 44100;

async function makeAnalyzer(sampleRate = SR) {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = sampleRate;
  a.isCalibrated = true;
  a.noiseFloor = 0.01;
  a.hfNoiseFloor = 0.001;
  a.micTiltBaselineDb = 0;
  a.pitchWorker = null; // main-thread YIN, deterministic
  return a;
}

// One update per 1/60 s of audio — the analyzer's operating point (analysis-clock.js).
function drive(a, audio, onFrame = () => {}) {
  const sr = a.audioCtx.sampleRate;
  const hop = Math.round(sr / 60);
  for (let i = 0; i + 4096 <= audio.length; i += hop) {
    a.audioCtx._currentChunk = audio.subarray(i, i + 4096);
    a.update(hop / sr);
    onFrame(i + 4096);
  }
}

// A harmonic voice-like tone (1/h spectrum to 4 kHz) at a fixed F0.
function harmonicTone(f0, seconds, amp = 0.15) {
  const n = Math.round(seconds * SR);
  const x = new Float32Array(n);
  for (let h = 1; h * f0 < 4000; h++) {
    const a = amp / h;
    for (let i = 0; i < n; i++) x[i] += a * Math.sin(2 * Math.PI * h * f0 * i / SR);
  }
  return x;
}

function concat(...parts) {
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---- Finding 1: the learned range no longer limits what can be measured ---------------------
//
// The YIN search band used to be the range learned from the first ~5 s (min×0.85 … max×1.15).
// Learned from a 112–165 Hz start, 250 Hz read as 125, 280 as 141, 320 as 160 — the octave
// below, at full confidence.
test('a pitch above the learned range is measured, not halved', async () => {
  const a = await makeAnalyzer();
  // What 5 s of speech at 112–165 Hz leaves behind.
  a.pitchProfile.min = 112 * 0.85;
  a.pitchProfile.max = 165 * 1.25;
  a.pitchProfile.isLearned = true;
  for (const f0 of [250, 280, 320]) {
    a._pitchMedianBuf = [];
    let last = 0;
    drive(a, harmonicTone(f0, 0.6), () => { if (a.currentPitch > 0) last = a.currentPitch; });
    assert.ok(Math.abs(12 * Math.log2(last / f0)) < 1, `true ${f0} Hz read ${last.toFixed(1)} Hz`);
  }
});

test('a dip at the edge of the search band is not reported as a pitch', () => {
  // CMND still falling into the short-period edge — lower at tau = minPeriod − 1 than at
  // minPeriod — so the true minimum is outside the band.
  const falling = Float32Array.from({ length: 100 }, (_, tau) => 0.01 + tau * 0.001);
  assert.equal(isSearchBandEdgeDip(falling, 36, { minPeriod: 36, maxPeriod: 99 }), true);
  // A genuine minimum sitting on the edge (rising on both sides) is kept.
  const vee = Float32Array.from({ length: 100 }, (_, tau) => Math.abs(tau - 36) * 0.02 + 0.05);
  assert.equal(isSearchBandEdgeDip(vee, 36, { minPeriod: 36, maxPeriod: 99 }), false);
  // The long-period edge cannot be confirmed or interpolated.
  assert.equal(isSearchBandEdgeDip(vee, 99, { minPeriod: 36, maxPeriod: 99 }), true);
  // Interior dips are untouched.
  assert.equal(isSearchBandEdgeDip(vee, 60, { minPeriod: 36, maxPeriod: 99 }), false);
});

// ---- Finding 2: no pitch state survives into the silence after speech ------------------------
//
// pitchConfidence and lastPitch were never reset, so 3 s of room noise after speech read as
// confidence 0.87 and was counted as voiced: clip average pitch fell from 115.7 to 98.7 Hz.
test('silence after speech carries no pitch, no pitch confidence and no voiced frames', async () => {
  const fixture = wav.decode(fs.readFileSync(new URL('./fixtures/audio-eval/rainbow_passage.wav', import.meta.url)));
  const fsr = fixture.sampleRate;
  const speech = fixture.channelData[0].subarray(0, fsr * 3);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const room = Float32Array.from({ length: fsr * 3 }, () => rnd() * 0.005 * Math.sqrt(3)); // ≈ -46 dBFS
  const a = await makeAnalyzer(fsr);
  const samples = [];
  drive(a, concat(speech, room), (endSample) => {
    // What the recorder snapshots for clip review (app.js, the recording interval).
    const t = endSample / fsr;
    const isSpeech = a.pitchConfidence > 0.3; // the recorder ORs this with an RMS test
    samples.push({ t, hz: a.currentPitch, conf: a.pitchConfidence, voiced: isSpeech && a.currentPitch > 0 });
  });

  const tail = samples.filter((s) => s.t > 4.0);
  assert.ok(tail.length > 20);
  assert.equal(tail.filter((s) => s.voiced).length, 0, 'room noise was tagged voiced');
  assert.ok(tail.every((s) => s.conf === 0), 'pitch confidence outlived the voicing');
  assert.ok(a.lastPitch > 0, 'lastPitch still remembers the last detected pitch');
  assert.equal(a.currentPitch, 0);

  // The clip summary over speech + silence matches the speech alone.
  const speechOnly = summarizeClipMetrics(samples.filter((s) => s.t <= 3.0));
  const whole = summarizeClipMetrics(samples);
  assert.ok(Math.abs(whole.pitchAvgHz - speechOnly.pitchAvgHz) < 0.5,
    `silence moved the clip average from ${speechOnly.pitchAvgHz.toFixed(1)} to ${whole.pitchAvgHz.toFixed(1)} Hz`);
});

test('a new phrase does not start on the previous phrase\'s pitch', async () => {
  const a = await makeAnalyzer();
  drive(a, harmonicTone(120, 0.8));
  drive(a, new Float32Array(Math.round(SR * 0.4))); // a pause
  const firstPitches = [];
  drive(a, harmonicTone(220, 0.3), () => { if (a.currentPitch > 0 && firstPitches.length < 4) firstPitches.push(a.currentPitch); });
  assert.ok(firstPitches.length > 0);
  for (const hz of firstPitches) {
    assert.ok(Math.abs(12 * Math.log2(hz / 220)) < 1, `onset of the 220 Hz phrase read ${hz.toFixed(1)} Hz`);
  }
});
