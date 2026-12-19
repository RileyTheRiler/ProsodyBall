import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = { getElementById: () => null };
Object.defineProperty(globalThis, 'navigator', {
  value: { mediaDevices: {} },
  configurable: true,
});

let contexts = [];
class MockAudioContext {
  constructor() {
    this.state = 'running';
    this.closed = false;
    contexts.push(this);
  }
  close() {
    this.closed = true;
    this.state = 'closed';
    return Promise.resolve();
  }
  createMediaStreamSource() {
    throw new Error('source creation failed');
  }
}

globalThis.window = { AudioContext: MockAudioContext };

const { VoiceAnalyzer } = await import('./app.js');

test.beforeEach(() => { contexts = []; });

test('ending practice releases live audio and resets readings without modifying the source', () => {
  const a = new VoiceAnalyzer();
  const metrics = a.metrics;
  const initial = { ...metrics };
  assert.equal(metrics.resonance, null);
  const source = Float32Array.from({ length: 4096 }, (_, i) => 0.15 * Math.sin(i / 40));
  const original = source.slice();
  a.timeDomainData = source.subarray(0);
  a.frequencyData = a.formantFreqData = a.hfFrequencyData = source.subarray(0, 512);
  a._rawSpectrumMag = a._currentMagnitude();
  a.lpc.measure(source, 48000);
  a._pitchWorkspace.samples = a._resonanceVoicingWorkspace.samples = source;
  a._cppWorkspace = { re: source };
  a._buffers.harmonicAmps = source;
  a.speechGateEnabled = a.speechGate.isOpen = true;
  a.inputRms = a.frameConfidence = a.confidenceBeforeSpeechGate = 0.8;
  a.pitchBeforeSpeechGate = 180;
  Object.assign(metrics, { resonance: 0.6, snrTier: 'red', resMethod: 'lpc', speechLikelihood: 0.8 });
  a.stop();
  a.stop();
  for (const key of ['timeDomainData', 'frequencyData', 'formantFreqData', 'hfFrequencyData',
    '_rawSpectrumMag', '_roomFft', '_cppWorkspace']) assert.equal(a[key], null, key);
  for (const buffers of [a._buffers, a.lpc._buffers, a._pitchWorkspace, a._resonanceVoicingWorkspace]) {
    assert.deepEqual(buffers, {});
  }
  assert.equal(a.speechGateEnabled, true);
  assert.equal(a.speechGate.isOpen, false);
  assert.equal(a.isSpeechFrame, false);
  for (const key of ['inputRms', 'frameConfidence', 'pitchBeforeSpeechGate', 'confidenceBeforeSpeechGate']) {
    assert.equal(a[key], 0, key);
  }
  assert.equal(a.metrics, metrics);
  assert.deepEqual(metrics, { ...initial, speechLikelihood: 0 });
  assert.deepEqual(source, original);
});

test('VoiceAnalyzer.start closes its AudioContext when microphone access fails', async () => {
  const denied = Object.assign(new Error('permission denied'), { name: 'NotAllowedError' });
  navigator.mediaDevices.getUserMedia = async () => { throw denied; };
  const analyzer = new VoiceAnalyzer();

  const result = await analyzer.start();

  assert.equal(result.ok, false);
  assert.equal(result.error, 'NotAllowedError');
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].closed, true);
  assert.equal(analyzer.audioCtx, null);
});

test('VoiceAnalyzer.start stops acquired tracks when later setup fails', async () => {
  let stopCount = 0;
  const stream = {
    getTracks: () => [{ stop: () => { stopCount++; } }],
  };
  navigator.mediaDevices.getUserMedia = async () => stream;
  const analyzer = new VoiceAnalyzer();

  const result = await analyzer.start();

  assert.equal(result.ok, false);
  assert.equal(stopCount, 1);
  assert.equal(contexts[0].closed, true);
  assert.equal(analyzer.stream, null);
  assert.equal(analyzer.audioCtx, null);
});

test('late permission releases the abandoned tracks without affecting a newer microphone request', async () => {
  const requests = [];
  navigator.mediaDevices.getUserMedia = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  const analyzer = new VoiceAnalyzer();
  const first = analyzer.start();
  analyzer.stop();
  const second = analyzer.start();
  let stops = 0;
  requests[0].resolve({ getTracks: () => [{ stop() { stops++; } }] });
  assert.equal((await first).error, 'AbortError');
  assert.equal(stops, 1);
  assert.equal(contexts[0].closed, true);
  assert.equal(contexts[1].closed, false);
  assert.equal(analyzer.audioCtx, contexts[1]);
  analyzer.stop();
  requests[1].reject(new DOMException('Denied', 'NotAllowedError'));
  assert.equal((await second).error, 'AbortError');
  assert.equal(contexts[1].closed, true);
  assert.equal(analyzer.audioCtx, null);
});
