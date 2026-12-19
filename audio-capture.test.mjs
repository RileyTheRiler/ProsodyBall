import assert from 'node:assert/strict';
import test from 'node:test';
import { Spectrum } from './audio-spectrum.js';
import { captureSuffix, clippedWindow } from './audio-capture.js';
import { estimatePitchYin } from './pitch-estimator.js';
import { colorPosition } from './voice-color.js';
import { alertValue } from './live-feedback.js';

globalThis.document = { getElementById: () => null };
globalThis.window = {};
const { VoiceAnalyzer } = await import('./app.js');

let Processor;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = {}; } };
globalThis.registerProcessor = (_, ctor) => { Processor = ctor; };
await import('./capture-worklet.js');

for (const rate of [44100, 48000]) {
  test('overlapping windows reconstruct every PCM sample at ' + rate, () => {
    globalThis.sampleRate = rate;
    const processor = new Processor();
    let last = 0, count = 0;
    processor.port.postMessage = ({ samples, index, end }) => {
      assert.equal(index, count++);
      assert.equal(end, 4096 + Math.round(index * rate / 60));
      const suffix = captureSuffix(samples.subarray(0, 4096), last, end);
      for (let i = 0; i < suffix.length; i++) assert.equal(suffix[i], last + i);
      for (let i = 0; i < 1024; i++) assert.equal(samples[4096 + i], -(end - 1024 + i));
      last = end;
      processor.port.onmessage({ data: samples });
    };
    for (let start = 0; start < rate + 4096; start += 128) {
      globalThis.currentFrame = start;
      const raw = Float32Array.from({ length: 128 }, (_, i) => start + i);
      processor.process([[raw], [raw.map(x => -x)]]);
    }
    assert.equal(count, 61);
    assert.equal(last, 4096 + rate);
  });

  test('sub-sample pitch accuracy across 137 tones at ' + rate, () => {
    const a = new VoiceAnalyzer();
    a.audioCtx = { sampleRate: rate };
    for (let hz = 80; hz <= 420; hz += 2.5) {
      const x = Float32Array.from({ length: 4096 }, (_, i) => Math.sin(2 * Math.PI * hz * i / rate));
      a.timeDomainData = x;
      const standalone = estimatePitchYin(x, { sampleRate: rate }).hz;
      for (const result of [standalone, a.detectPitch()]) {
        assert.ok(Math.abs(1200 * Math.log2(result / hz)) < 0.5, hz + ' measured as ' + result);
      }
    }
  });
}

test('stalled consumer has three buffers and a visible sequence gap', () => {
  globalThis.sampleRate = 48000;
  const p = new Processor();
  const messages = [];
  p.port.postMessage = message => messages.push(message);
  const x = new Float32Array(4096);
  for (let n = 0; n < 3; n++) {
    globalThis.currentFrame = n * 4096;
    p.process([[x], [x]]);
  }
  assert.deepEqual(messages.map(m => m.index), [0, 1, 2]);
  p.port.onmessage({ data: messages[0].samples });
  globalThis.currentFrame = 12288;
  p.process([[x], [x]]);
  assert.ok(messages[3].index > 3);
  assert.equal(captureSuffix(x, messages[2].end, messages[3].end), null);
});

for (const rate of [44100, 48000, 96000]) {
  test('a WAV reserve recovers a quarter-second stall exactly at ' + rate, () => {
    globalThis.sampleRate = rate;
    const p = new Processor();
    const reserve = new Float32Array(4096 + Math.ceil(rate / 2));
    p.port.onmessage({ data: { token: 42, reserve } });
    const packets = [];
    p.port.postMessage = (message, transfer) => packets.push(structuredClone(message, { transfer }));
    let start = 0;
    const advance = () => {
      globalThis.currentFrame = start;
      const raw = Float32Array.from({ length: 128 }, (_, i) => start + i);
      p.process([[raw], [raw]]);
      start += raw.length;
    };
    while (start < 4096 + rate / 4) advance();
    assert.equal(packets.length, 3);
    const recycle = packets[0].samples;
    packets[0].samples = recycle.slice(); // The transfer detaches the original.
    p.port.onmessage({ data: recycle });
    while (packets.length < 4 && start < rate) advance();
    assert.equal(packets.length, 4);
    const last = packets.at(-1);
    assert.equal(last.token, 42);
    assert.ok(last.index > 3);
    assert.equal(reserve.byteLength, 0);
    assert.equal(p.reserve, null);
    let end = 513; // Start recording partway through the first packet.
    for (const packet of packets) {
      const window = packet.reserve?.subarray(0, packet.used) ?? packet.samples.subarray(0, 4096);
      const data = captureSuffix(window, end, packet.end);
      assert.ok(data?.length);
      for (const value of data) assert.equal(value, end++);
      assert.equal(end, packet.end);
    }
    assert.deepEqual(last.reserve.subarray(last.used - 4096, last.used), last.samples.subarray(0, 4096));
  });
}

test('overflow, a clock jump and cancel all discard incomplete WAV history', () => {
  for (const reason of ['overflow', 'jump', 'cancel']) {
    globalThis.sampleRate = 48000;
    const p = new Processor();
    const packets = [];
    p.port.onmessage({ data: { token: 1, reserve: new Float32Array(4096 + 24000) } });
    p.port.postMessage = message => packets.push(message);
    const x = new Float32Array(4096);
    for (let block = 0; block < 3; block++) {
      globalThis.currentFrame = block * 4096;
      p.process([[x], [x]]);
    }
    assert.ok(p.used > 0);
    if (reason === 'cancel') p.port.onmessage({ data: { token: null, reserve: null } });
    const blocks = reason === 'overflow' ? 10 : 4;
    for (let block = 3; block < blocks; block++) {
      globalThis.currentFrame = block * 4096 + (reason === 'jump' ? 512 : 0);
      if (block === blocks - 1) p.port.onmessage({ data: packets[0].samples });
      p.process([[x], [x]]);
    }
    assert.equal(packets[3].reserve, undefined);
    assert.equal(p.reserve, null);
    assert.equal(captureSuffix(x, packets[2].end, packets[3].end), null);
  }
});

test('Blackman FFT amplitude, two independent smoothing histories and silence', () => {
  const spectrum = new Spectrum(4096);
  const x = Float32Array.from({ length: 4096 }, (_, i) => Math.sin(2 * Math.PI * 20 * i / 4096));
  const a = new Float32Array(2048), b = a.slice();
  const main = spectrum.view(0.8, a), formants = spectrum.view(0.5, b);
  spectrum.transform(x);
  main(); formants();
  assert.ok(Math.abs(a[20] - 20 * Math.log10(0.21 * 0.2)) < 0.001);
  assert.ok(Math.abs(b[20] - 20 * Math.log10(0.21 * 0.5)) < 0.001);
  spectrum.transform(x.fill(0));
  main();
  assert.ok(Math.abs(a[20] - 20 * Math.log10(0.21 * 0.2 * 0.8)) < 0.001);
});

test('a room transient cannot bury speech or poison the stored spectrum', () => {
  const quiet = Array(12).fill(0.003);
  const noisy = [...quiet, 0.1];
  const baseline = new VoiceAnalyzer();
  baseline.noiseCalibrationSamples = quiet;
  baseline.finalizeNoiseCalibration();
  const a = new VoiceAnalyzer();
  a.noiseCalibrationSamples = noisy;
  a.noiseSpectralProfile = new Float32Array(2048).fill(1);
  a.finalizeNoiseCalibration();
  assert.equal(a.noiseFloor, baseline.noiseFloor);
  assert.ok(Math.abs(a.pitchRoomFloor - baseline.pitchRoomFloor) < 1e-8);
  assert.equal(a.roomContaminated, true);
  assert.equal(a.noiseSpectralProfile, null);
});

test('clipping clears current feedback and cannot count as room silence', () => {
  const a = new VoiceAnalyzer();
  a.lastPitch = 180;
  a.frameConfidence = a.pitchConfidence = 1;
  a.timeDomainData = new Float32Array(4096).fill(1);
  a._analyzeFrame(1 / 60, 1);
  assert.equal(a.lastPitch, 0);
  assert.equal(a.frameConfidence, 0);
  assert.equal(a.pitchConfidence, 0);
  assert.equal(a.resonanceControl, null);
  assert.equal(a.noiseCalibrationSamples.length, 0);
  assert.equal(clippedWindow([0.975, 0.97501, 0.975]), true);
  assert.equal(clippedWindow(Float32Array.from({length:4096}, (_,i) => Math.max(-.99, Math.min(.99, 2 * Math.sin(i))))), true);
  assert.equal(clippedWindow([0.5, 1, 0.5]), false);
});

test('silent browser quanta clear the previous voiced window', () => {
  globalThis.sampleRate = 48000;
  const p = new Processor();
  let latest;
  p.port.postMessage = ({ samples }) => {
    latest = samples;
    p.port.onmessage({ data: samples });
  };
  const input = new Float32Array(128).fill(0.25);
  for (let i = 0; i < 80; i++) {
    globalThis.currentFrame = i * 128;
    p.process(i < 32 ? [[input], [input]] : [[], []]);
  }
  assert.ok(latest.every(x => x === 0));
});

test('session totals count audio once and outlive the two-minute chart', async () => {
  const { VoxBallGame } = await import('./app.js');
  const game = Object.create(VoxBallGame.prototype);
  const a = game.analyzer = new VoiceAnalyzer();
  game._pushAvgSamples = () => {};
  game.isRunning = true;
  game.calibrationWizard = { isWizardLoopActive: false };
  const s = game.session = {
    pitchCount: 0, pitchSum: 0, pitchMin: Infinity, pitchMax: 0,
    resonanceSpanId: a.resonanceSpanId, resonanceSuppressedCount: 0,
    prosodyIntegral: 0, prosodySeconds: 0, prosodyHistory: [], prosodySampleTimer: 0,
  };
  Object.assign(a, { lastPitch: 180, pitchConfidence: 1, frameConfidence: 1, isSpeechFrame: true });
  a.metrics.energy = 1;
  for (const score of [1, 0]) {
    game.prosodyScore = score;
    Object.assign(a.metrics, { bounce: score, vowel: score, articulation: score });
    for (let i = 0; i < 7200; i++) game._accumulateMeasurement(1 / 60);
  }
  assert.equal(s.pitchCount, 14400);
  assert.ok(Math.abs(s.prosodyIntegral / s.prosodySeconds - 0.5) < 1e-8);
  assert.equal(s.prosodyHistory.length, 240);
  game.calibrationWizard.isWizardLoopActive = true;
  game._accumulateMeasurement(1 / 60);
  assert.equal(s.pitchCount, 14400);
  game.calibrationWizard.isWizardLoopActive = false;
  game._avgBuffers = { resonance: [1] };
  game._voiceMapPoints = [1];
  s.resonanceSum = 8;
  s.resonanceCount = 10;
  a.resonanceSpanId = 'new';
  game._accumulateMeasurement(1 / 60);
  assert.equal(s.resonanceCount, 0);
  assert.equal(s.resonanceSum, 0);
  assert.equal(s.pitchCount, 14401);
});

test('the same captured speech produces identical events at 30, 60 and 120 Hz paint rates', async () => {
  const { attachCapture } = await import('./audio-capture.js');
  const { MockAudioContext } = await import('./tools/run-eval-harness.mjs');
  const original = globalThis.AudioWorkletNode;
  let port;
  globalThis.AudioWorkletNode = class {
    constructor() { this.port = port = { close() {}, postMessage() {} }; }
  };
  async function replay(fps) {
    const a = new VoiceAnalyzer();
    const ctx = new MockAudioContext();
    Object.assign(ctx, {
      currentTime: 0, sampleRate: 48000, audioWorklet: { async addModule() {} },
      addEventListener() {}, removeEventListener() {},
    });
    a.audioCtx = ctx;
    a.analyser = ctx.createAnalyser();
    a.analyserFormant = ctx.createAnalyser();
    a.analyserHF = ctx.createAnalyser();
    a.analyserHF.fftSize = 1024;
    a.source = { connect() {}, disconnect() {} };
    a.timeDomainData = new Float32Array(4096);
    a.frequencyData = new Float32Array(2048);
    a.formantFreqData = new Float32Array(2048);
    a.hfFrequencyData = new Uint8Array(512);
    a.captureStats = { frames: 0, dropped: 0 };
    a.isActive = a.isCalibrated = true;
    a.capture = await attachCapture(a, a.source);
    const events = [];
    a.onMeasurement = () => events.push([a.lastPitch, a.pitchConfidence, a.metrics.energy]);
    let nextPaint = 0;
    for (let index = 0; index < 60; index++) {
      const end = 4096 + index * 800;
      ctx.currentTime = end / 48000;
      while (nextPaint < ctx.currentTime) {
        a.update(1 / fps);
        nextPaint += 1 / fps;
      }
      const samples = new Float32Array(5120);
      for (let i = 0; i < 4096; i++) {
        const t = (end - 4096 + i) / 48000;
        samples[i] = t < 0.8 ? 0.2 * Math.sin(2 * Math.PI * (160 * t + 25 * t * t)) : 0;
      }
      port.onmessage({ data: { index, samples, end } });
    }
    assert.equal(events.length, 60);
    assert.ok(events[10][0] > 150);
    assert.deepEqual(events.at(-1).slice(0, 2), [0, 0]);
    ctx.currentTime += 0.3;
    port.onmessage({ data: { index: 60, samples: new Float32Array(5120), end: 52096 } });
    assert.equal(a.captureStats.dropped, 1);
    assert.equal(events.length, 60);
    a.capture.close();
    return events;
  }
  try {
    const baseline = await replay(60);
    assert.deepEqual(await replay(30), baseline);
    assert.deepEqual(await replay(120), baseline);
  } finally {
    globalThis.AudioWorkletNode = original;
  }
});

test('a learned range does not suppress excursions and room noise cannot teach a pitch', () => {
  const a = new VoiceAnalyzer();
  a.audioCtx = { sampleRate: 48000 };
  a.pitchProfile = { isLearned: true, min: 110, max: 170 };
  a.isCalibrated = true;
  a.timeDomainData = Float32Array.from({ length: 4096 }, (_, i) => .3 * Math.sin(2 * Math.PI * 320 * i / 48000));
  assert.ok(Math.abs(a.detectPitch() - 320) < .2);
  a.pitchRoomFloor = .02;
  a.timeDomainData = a.timeDomainData.map(v => v * .1);
  assert.equal(a.detectPitch(), 0);
  assert.equal(a.pitchConfidence, 0);
});

test('speech gate rejection precedes learning, pitch history, color and alerts', async () => {
  const { MockAudioContext } = await import('./tools/run-eval-harness.mjs');
  const a = new VoiceAnalyzer();
  const ctx = new MockAudioContext();
  ctx.sampleRate = 48000;
  a.audioCtx = ctx;
  a.analyser = ctx.createAnalyser();
  a.analyserHF = ctx.createAnalyser();
  a.analyserHF.fftSize = 1024;
  a.analyserFormant = ctx.createAnalyser();
  a.timeDomainData = new Float32Array(4096);
  a.frequencyData = new Float32Array(2048);
  a.formantFreqData = new Float32Array(2048);
  a.hfFrequencyData = new Uint8Array(512);
  a.isActive = a.isCalibrated = a.speechGateEnabled = true;
  ctx._currentChunk = Float32Array.from({length:4096}, (_, i) => .3 * Math.sin(2 * Math.PI * 160 * i / 48000));
  for (const accepted of [false, true, false]) {
    a.speechGate.update = () => ({ isSpeech: accepted, likelihood: +accepted });
    a.update(1 / 60);
    assert.ok(a.pitchBeforeSpeechGate > 150);
    assert.equal(a.lastPitch > 0, accepted);
    assert.equal(a.pitchConfidence > 0, accepted);
    assert.equal(colorPosition('pitch', a, a.lastAnalysisAt) != null, accepted);
    assert.equal(alertValue(a, 'pitch', a.lastAnalysisAt) != null, accepted);
  }
  assert.equal(a.pitchProfile.samples.length, 1);
  assert.equal(a.pitchHistory.length, 1);
  assert.ok(Math.abs(a.pitchHistory[0] - 160) < 1);
});

test('restarting room measurement clears voiced readings immediately', () => {
  const a = new VoiceAnalyzer();
  a.lastPitch = a.pitchBeforeSpeechGate = 165;
  a.pitchConfidence = a.confidenceBeforeSpeechGate = 1;
  a.resetCalibration();
  assert.equal(a.currentPitch, 0);
  assert.equal(a.pitchConfidence, 0);
  assert.equal(a.pitchBeforeSpeechGate, 0);
  assert.equal(a.confidenceBeforeSpeechGate, 0);
});
