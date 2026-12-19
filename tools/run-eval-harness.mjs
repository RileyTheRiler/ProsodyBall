import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import wav from 'node-wav';

import { fft } from '../audio-spectrum.js';

// Mock Web Audio that serves the *real* magnitude spectrum of the current time-domain
// chunk, so the analyzer's frequency-domain features (centroid, tilt, SNR, the formant
// gate) get real data instead of a flat -100 dB spectrum. Size-aware: each analyser asks
// for fftSize/2 bins, and we FFT the matching number of trailing samples.
export class MockAudioContext {
  async close() { this.state = "closed"; }
  constructor() {
    this.sampleRate = 44100;
    this.state = 'running';
    this.destination = {};
  }
  createMediaStreamSource() { return { connect: () => {} }; }
  createMediaElementSource() { return { connect: () => {} }; }
  createBiquadFilter() { return { type: 'highpass', frequency: { value: 2000 }, connect: () => {} }; }
  _spectrumDb(arr) {
    const N = arr.length * 2; // fftSize
    const chunk = this._currentChunk;
    if (!chunk || chunk.length < N) { return null; }
    const re = new Float64Array(N), im = new Float64Array(N);
    const off = chunk.length - N;
    for (let i = 0; i < N; i++) {
      const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (N - 1));
      re[i] = chunk[off + i] * w;
    }
    fft(re, im);
    const db = new Float64Array(arr.length);
    for (let k = 0; k < arr.length; k++) {
      const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]) / N;
      db[k] = mag > 1e-10 ? 20 * Math.log10(mag) : -200;
    }
    return db;
  }
  createAnalyser() {
    const ctx = this;
    return {
      fftSize: 4096,
      smoothingTimeConstant: 0.8,
      get frequencyBinCount() { return this.fftSize / 2; },
      getFloatTimeDomainData: (arr) => {
        if (ctx._currentChunk) arr.set(ctx._currentChunk.subarray(0, Math.min(arr.length, ctx._currentChunk.length)));
        else arr.fill(0);
      },
      getFloatFrequencyData: (arr) => {
        const db = ctx._spectrumDb(arr);
        if (db) arr.set(db); else arr.fill(-100);
      },
      getByteFrequencyData: (arr) => {
        const db = ctx._spectrumDb(arr);
        if (!db) { arr.fill(0); return; }
        for (let k = 0; k < arr.length; k++) {
          // Map dB[-100,-30] → [0,255], like a default AnalyserNode.
          arr[k] = Math.max(0, Math.min(255, Math.round((db[k] + 100) / 70 * 255)));
        }
      },
    };
  }
}

global.document = { getElementById: () => null };
global.window = {
  AudioContext: MockAudioContext,
  webkitAudioContext: MockAudioContext,
  navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
};
Object.defineProperty(global, 'navigator', { value: global.window.navigator, writable: true, configurable: true });

function mean(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0; }

// The 22,050 Hz fixture uses alternating 367/368-sample hops at 60 Hz.
// Retain the original 4096 and 735 sample passes as historical comparisons.
export async function runEval({ verbose = false, hopSamples = null, live = false, onPitch } = {}) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const wavPath = path.join(__dirname, '..', 'fixtures', 'audio-eval', 'rainbow_passage.wav');
  const result = wav.decode(fs.readFileSync(wavPath));
  const audioData = result.channelData[0];
  const sampleRate = result.sampleRate;

  const { VoiceAnalyzer } = await import('../app.js');
  const analyzer = new VoiceAnalyzer();
  await analyzer.start(null, { deviceId: 'mock' });
  analyzer.audioCtx.sampleRate = sampleRate;

  // Pre-calibrate so the start of the file isn't treated as the noise floor.
  analyzer.isCalibrated = true;
  analyzer.noiseFloor = 0.01;
  analyzer.hfNoiseFloor = 0.001;

  // Pin the estimator. The live default is 'auto' (SNR-driven method selection), which would
  // swap methods as this fixture's SNR drifts around the tier edges and make the golden
  // non-deterministic. The golden ranges below were calibrated against the harmonic envelope,
  // so the regression net tests that one estimator end-to-end; 'auto' selection is covered by
  // selectResonanceMethod's unit tests.
  analyzer.resonanceMethod = 'harmonic';

  // Run the optional speech gate alongside the normal pipeline so its behaviour
  // on real speech is measured, including the frame transitions. Enabling it here
  // is what pins the "does not reject the user's own voice" property.
  analyzer.speechGateEnabled = true;
  analyzer.speechGate.reset();

  const chunkSize = 4096;                          // analysis window
  const hop = live ? sampleRate / 60 : hopSamples || chunkSize;             // how far update() advances per frame
  const dt = hop / sampleRate;
  const voicedPitch = [], f1s = [], f2s = [], snrDbs = [], resonances = [];
  let frames = 0, voicedFrames = 0, formantFrames = 0;
  // Frame-to-frame F1/F2 jitter, accumulated only across *adjacent* formant frames so
  // segment gaps don't count as a jump. This is the steady-state-weighting validation
  // number: lower jitter == the live estimate chasing onsets/glides less.
  let prevF1 = 0, prevF2 = 0, prevWasFormant = false;
  let jitF1Sum = 0, jitF2Sum = 0, jitN = 0;
  let gateOpenFrames = 0, voicedFramesGated = 0;

  for (let i = 0; i + chunkSize <= audioData.length; i = Math.round(frames * hop)) {
    analyzer.audioCtx._currentChunk = audioData.subarray(i, i + chunkSize);
    analyzer.update(dt);
    onPitch?.((i + chunkSize) / sampleRate, analyzer.currentPitch);
    frames++;
    snrDbs.push(analyzer.snrDbSmoothed);
    if (analyzer.isSpeechFrame) gateOpenFrames++;
    else if (analyzer.pitchBeforeSpeechGate > 50 && analyzer.confidenceBeforeSpeechGate > 0.5) voicedFramesGated++;
    if (analyzer.pitchConfidence > 0.5 && analyzer.lastPitch > 50) {
      voicedFrames++;
      voicedPitch.push(analyzer.lastPitch);
      resonances.push(analyzer.smoothResonance);
    }
    const isFormant = analyzer.formantConfidence > 0.4 && analyzer.smoothF1 > 0 && analyzer.smoothF2 > 0;
    if (isFormant) {
      formantFrames++;
      f1s.push(analyzer.smoothF1);
      f2s.push(analyzer.smoothF2);
      if (prevWasFormant) {
        jitF1Sum += Math.abs(analyzer.smoothF1 - prevF1);
        jitF2Sum += Math.abs(analyzer.smoothF2 - prevF2);
        jitN++;
      }
      prevF1 = analyzer.smoothF1; prevF2 = analyzer.smoothF2;
    }
    prevWasFormant = isFormant;
  }

  const stats = {
    frames,
    voicedFrames,
    formantFrames,
    avgPitch: +mean(voicedPitch).toFixed(1),
    avgF1: +mean(f1s).toFixed(1),
    avgF2: +mean(f2s).toFixed(1),
    avgSnrDb: +mean(snrDbs).toFixed(2),
    avgResonance: +mean(resonances).toFixed(3),
    jitterF1: +(jitN ? jitF1Sum / jitN : 0).toFixed(1),
    jitterF2: +(jitN ? jitF2Sum / jitN : 0).toFixed(1),
    gateOpenFrames,
    voicedFramesGated,
  };
  if (verbose) console.log(JSON.stringify(stats, null, 2));
  return stats;
}

// Phase 2 reads the newest 20 ms for F0. The prior detector sampled the
// oldest part of the 4096 samples then held seven estimates for a median.
// Replays at all three rates are regression checks, not independent labels.
// tools/pitch-accuracy.mjs separately tests time-aligned pitch and voicing.
const GOLDEN = {
  frames: [54, 54], voicedFrames: [12, 14], formantFrames: [2, 5],
  avgPitch: [90, 98], avgF1: [320, 400], avgF2: [1850, 2100],
  avgSnrDb: [24, 34], avgResonance: [0.52, 0.63],
  gateOpenFrames: [50, 54], voicedFramesGated: [0, 1],
};
const HISTORICAL_30_HZ = {
  frames: [298, 298], voicedFrames: [110, 120], formantFrames: [160, 220],
  avgPitch: [88, 104], avgF1: [440, 570], avgF2: [1620, 1900],
  avgSnrDb: [21, 29], avgResonance: [0.57, 0.67],
  gateOpenFrames: [255, 267], voicedFramesGated: [0, 5],
};
const LIVE_GOLDEN = {
  frames: [596, 596], voicedFrames: [220, 240], formantFrames: [350, 390],
  avgPitch: [89, 96], avgF1: [430, 500], avgF2: [1650, 1850],
  avgSnrDb: [24, 30], avgResonance: [0.45, 0.54],
  gateOpenFrames: [490, 520], voicedFramesGated: [0, 6],
};

export function checkGolden(stats, ranges = GOLDEN) {
  const failures = [];
  for (const [key, [lo, hi]] of Object.entries(ranges)) {
    const v = stats[key];
    if (!(v >= lo && v <= hi)) failures.push(`${key}=${v} expected [${lo}, ${hi}]`);
  }
  return failures;
}

// CLI: run the pipeline at all three operating points and assert each one's golden ranges
// (used by `npm run test:all` / CI).
import { pathToFileURL as entryURL } from 'node:url';
if (process.argv[1] && import.meta.url === entryURL(process.argv[1]).href) {
  (async () => {
    const passes = [
      { name: 'chunked (4096 samples, historical)', opts: {}, ranges: GOLDEN },
      { name: 'historical 30 Hz', opts: { hopSamples: 735 }, ranges: HISTORICAL_30_HZ },
      { name: 'live 60 Hz', opts: { live: true }, ranges: LIVE_GOLDEN },
    ];
    let failed = false;
    for (const pass of passes) {
      const stats = await runEval(pass.opts);
      console.log(`\n--- ${pass.name} ---`);
      console.log(JSON.stringify(stats, null, 2));
      const failures = checkGolden(stats, pass.ranges);
      if (failures.length) {
        console.error(`FAIL (${pass.name}):\n - ${failures.join('\n - ')}`);
        failed = true;
      }
    }
    if (failed) process.exit(1);
    console.log('\nSUCCESS: full-pipeline aggregates within golden ranges at all three frame rates.');
  })().catch((e) => { console.error(e); process.exit(1); });
}
