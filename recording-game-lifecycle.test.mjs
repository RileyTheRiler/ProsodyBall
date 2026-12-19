import test from 'node:test';
import assert from 'node:assert/strict';
import { RecordingObjectUrlPool } from './recording-lifecycle.js';

globalThis.document = { getElementById: () => null };
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
globalThis.window = {};

const { VoxBallGame } = await import('./app.js');

class MockMediaRecorder {
  static isTypeSupported(type) { return type.includes('webm'); }
  constructor(_stream, options = {}) {
    this.mimeType = options.mimeType || 'audio/webm';
    this.state = 'inactive';
    this.ondataavailable = null;
    this.onstop = null;
    this.onerror = null;
  }
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(1024)], { type: this.mimeType }) });
      this.onstop?.();
    });
  }
}

function makeGame() {
  const game = Object.create(VoxBallGame.prototype);
  game.analyzer = {
    audioCtx: { sampleRate: 48000 },
    stream: { getTracks: () => [{ readyState: 'live' }] },
    isCalibrated: true,
    noiseFloor: 0.001,
    smoothPitchHz: 180,
    pitchConfidence: 0.9,
    lastPitch: 180,
    smoothResonance: 0.5,
    syllableImpulse: 0,
  };
  Object.assign(game, {
    isRecording: false,
    _recInterval: null,
    _recDurationTimer: null,
    _recStopTimer: null,
    _recSampleRate: 48000,
    _mediaRecorder: null,
    _recordingGeneration: 0,
    _recordingAttempt: null,
    _recordingFinalizePromise: null,
    _recordingLimitStopRequested: false,
    _recordingUrls: new RecordingObjectUrlPool({
      createObjectURL: () => 'blob:test',
      revokeObjectURL: () => {},
    }),
    _playbackGeneration: 0,
    _recordingListenerCount: 0,
    recordings: [],
    currentPlayback: null,
    currentSpeech: null,
    prosodyScore: 0.5,
    goalMode: 'feminization',
    practice: { active: false },
  });
  game.updateRecordingsUI = () => {};
  game._updateVoiceRecBtn = () => {};
  return game;
}

test.beforeEach(() => { globalThis.MediaRecorder = MockMediaRecorder; });

test('100 record/stop/delete cycles release all take-owned resources', async () => {
  const game = makeGame();
  for (let i = 0; i < 100; i++) {
    assert.equal(game.startRecording(), true);
    await game.stopRecording();
    assert.equal(game.recordings.length, 1);
    assert.equal(game.recordings[0].blob.size, 1024);
    assert.equal('dataUrl' in game.recordings[0], false);
    game.deleteRecording(0);
  }
  const snapshot = game.getRecordingResourceSnapshot();
  assert.equal(snapshot.retainedAudioBytes, 0);
  assert.equal(snapshot.activeChunks, 0);
  assert.equal(snapshot.activeMetricSamples, 0);
  assert.equal(snapshot.recordingTimers, 0);
  assert.equal(game._mediaRecorder, null);
});

test('cancel invalidates queued recorder callbacks so no clip can reappear', async () => {
  const game = makeGame();
  assert.equal(game.startRecording(), true);
  const recorder = game._mediaRecorder;
  game.cancelRecording('test');
  await Promise.resolve();
  recorder.ondataavailable?.({ data: new Blob(['late']) });
  recorder.onstop?.();
  assert.equal(game.recordings.length, 0);
  assert.equal(game.getRecordingResourceSnapshot().recordingTimers, 0);
});

test('cancelling during the stop flush settles all waiters and cannot cancel the next take', async () => {
  const game = makeGame();
  assert.equal(game.startRecording(), true);
  const first = game.stopRecording();
  const second = game.stopRecording();
  const staleStop = game._mediaRecorder.onstop;
  game.cancelRecording('pagehide');
  assert.equal(game.startRecording(), true);
  staleStop();
  assert.deepEqual(await Promise.all([first, second]), [null, null]);
  assert.equal(game.isRecording, true);
  const clip = await game.stopRecording();
  assert.equal(clip.blob.size, 1024);
  assert.equal(game.recordings.length, 1);
  assert.equal(game._abortRecordingFinalize, null);
  assert.equal(game.getRecordingResourceSnapshot().recordingTimers, 0);
});

test('a clip keeps its original resonance reference when settings change', async () => {
  const game = makeGame();
  Object.assign(game.analyzer, {
    resonanceSpan: { min: 0.42, max: 0.55, source: 'calibrated' },
    resonanceSpanId: 'personal-a', lpcCeilingHz: 5000,
  });
  game.startRecording();
  game.analyzer.resonanceSpan.min = 0.46;
  game.analyzer.resonanceSpanId = 'personal-b';
  game.analyzer.lpcCeilingHz = 6000;
  const clip = await game.stopRecording();
  assert.deepEqual(clip.reviewSettings, {
    ceilingHz: 5000,
    span: { min: 0.42, max: 0.55, source: 'calibrated', spanId: 'personal-a' },
  });
});

test('MediaRecorder start failure clears intervals, timeouts, callbacks and buffers', () => {
  class FailingMediaRecorder extends MockMediaRecorder {
    start() { throw new Error('start failed'); }
  }
  globalThis.MediaRecorder = FailingMediaRecorder;
  const game = makeGame();
  game._notifyRecording = () => {};
  assert.equal(game.startRecording(), false);
  const snapshot = game.getRecordingResourceSnapshot();
  assert.equal(snapshot.activeChunks, 0);
  assert.equal(snapshot.activeMetricSamples, 0);
  assert.equal(snapshot.recordingTimers, 0);
  assert.equal(game._mediaRecorder, null);
});

test('a rejected bitrate or type retries the native encoder with browser defaults', async () => {
  let attempts = 0;
  globalThis.MediaRecorder = class extends MockMediaRecorder {
    constructor(stream, options) {
      attempts++;
      if (options) throw new Error('unsupported options');
      super(stream);
      this.mimeType = 'audio/mp4';
    }
  };
  const game = makeGame();
  assert.equal(game.startRecording(), true);
  assert.equal(attempts, 2);
  const clip = await game.stopRecording();
  assert.equal(clip.mimeType, 'audio/mp4');
  assert.equal(clip.blob.type, 'audio/mp4');
});

function liveEncoder() {
  const game = makeGame();
  const capture = game.analyzer.capture = {};
  const track = { readyState: 'live', enabled: true, muted: false };
  game.analyzer.stream = { active: true, getTracks: () => [track], getAudioTracks: () => [track] };
  Object.assign(game.analyzer.audioCtx, { currentTime: 0, state: 'running' });
  const notices = [];
  game._notifyRecording = message => notices.push(message);
  assert.equal(game.startRecording(), true);
  assert.equal(game._mediaRecorder.state, 'recording');
  return { game, capture, track, notices };
}

test('a missing live window keeps a separate microphone encoder running without filling the gap', async () => {
  const { game, capture, notices } = liveEncoder();
  const samples = new Float32Array(4096);
  const receive = capture.onFrame;
  for (const end of [2400, 4800, 19200, 21600, 24000]) receive(samples, end);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(game.isRecording, true);
  assert.equal(game._recordingAttempt.metricSamples.length, 5);
  assert.equal(game._recordingAttempt.pcmChunks.length, 0);
  assert.deepEqual(notices, []);
  const first = await game.stopRecording();
  assert.ok(first.blob.size > 0);
  assert.equal(first.liveAnalysisGap, true);
  assert.equal(first.interrupted, false);
  assert.equal(first.metrics.sampleCount, 5);
  assert.equal(capture.onFrame, null);
  assert.equal(game.startRecording(), true);
  receive(samples, 48000);
  assert.equal(game._recordingAttempt.metricSamples.length, 0);
  const next = await game.stopRecording();
  assert.equal(next.liveAnalysisGap, false);
});

test('a suspended input, lost microphone or explicit interruption still stops encoded audio', async () => {
  for (const reason of ['suspended', 'inactive', 'ended', 'disabled', 'muted', 'encoder', 'interrupted']) {
    const { game, capture, track, notices } = liveEncoder();
    if (reason === 'suspended') game.analyzer.audioCtx.state = 'suspended';
    if (reason === 'inactive') game.analyzer.stream.active = false;
    if (reason === 'ended') track.readyState = 'ended';
    if (reason === 'disabled') track.enabled = false;
    if (reason === 'muted') track.muted = true;
    if (reason === 'encoder') game._mediaRecorder.state = 'paused';
    if (reason === 'interrupted') capture.onGap();
    else capture.onFrame(new Float32Array(4096), 9600);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(game.isRecording, false, reason);
    assert.equal(capture.onFrame, null, reason);
    assert.equal(game.recordings.length, 1, reason);
    assert.equal(game.recordings[0].interrupted, true, reason);
    assert.match(notices[0], /interrupted/i);
  }
});

test('when both encoder attempts fail, the worklet saves contiguous audio up to the first gap', async () => {
  globalThis.MediaRecorder = class extends MockMediaRecorder {
    start() { throw new Error('rejected'); }
  };
  const game = makeGame();
  const messages = [];
  game._notifyRecording = msg => messages.push(msg);
  const capture = game.analyzer.capture = {};
  game.analyzer.audioCtx.currentTime = 1;
  assert.equal(game.startRecording(), true);
  assert.equal(game._recInterval, null);
  assert.equal(game._mediaRecorder, null);
  capture.onFrame(new Float32Array(4096), 48000 + 500);
  capture.onFrame(new Float32Array(4096), 48000 + 5500);
  await new Promise(resolve => setImmediate(resolve));
  const clip = game.recordings[0];
  assert.equal(game.recordings.length, 1);
  assert.equal(clip.mimeType, 'audio/wav');
  assert.equal(clip.blob.size, 44 + 500 * 2);
  assert.equal(clip.duration, 500 / 48000);
  assert.equal(clip.interrupted, true);
  assert.match(messages[0], /interrupted/i);
  assert.equal(capture.onFrame, null);
  assert.equal(game.getRecordingResourceSnapshot().recordingTimers, 0);
});

test('a delayed WAV window adds audio once without generating a live measurement', async () => {
  const game = makeGame();
  const tokens = [];
  const a = game.analyzer;
  a.stream = null;
  a.audioCtx.currentTime = 0;
  const capture = a.capture = { setPcmRecording: token => tokens.push(token) };
  assert.equal(game.startRecording(), true);
  const token = game._recordingAttempt.id;
  assert.deepEqual(tokens, [token]);
  const samples = Float32Array.from({ length: 19200 }, (_, i) => Math.sin(i / 42) * 0.15);
  capture.onFrame(samples.subarray(0, 4096), 4096, false);
  assert.equal(game._recordingAttempt.metricSamples.length, 0);
  capture.onFrame(samples.subarray(800), samples.length);
  assert.equal(game._recordingAttempt.metricSamples.length, 1);
  const clip = await game.stopRecording();
  assert.deepEqual(tokens, [token, null]);
  assert.equal(clip.liveAnalysisGap, true);
  assert.equal(clip.interrupted, false);
  assert.equal(clip.duration, 0.4);
  const pcm = new Int16Array(await clip.blob.arrayBuffer(), 44);
  assert.deepEqual(pcm, Int16Array.from(samples, x => x * (x < 0 ? 32768 : 32767)));
  assert.equal(game.startRecording(), true);
  assert.notEqual(game._recordingAttempt.id, token);
  game.cancelRecording();
  assert.equal(tokens.length, 4);
  assert.equal(tokens.at(-1), null);
});

test('without a recorder or worklet, recording declines instead of stitching timer windows', () => {
  globalThis.MediaRecorder = undefined;
  const game = makeGame();
  let message;
  game._notifyRecording = msg => { message = msg; };
  assert.equal(game.startRecording(), false);
  assert.match(message, /review a file/i);
  assert.equal(game.getRecordingResourceSnapshot().recordingTimers, 0);
  assert.equal(game.isRecording, false);
  assert.equal(game._recordingAttempt, null);
});

test('recording a file without a worklet uses an isolated encoder branch', async () => {
  for (const cancel of [true, false]) {
    const game = makeGame();
    let stops = 0;
    const tracks = [{ stop() { stops++; } }];
    const dest = { stream: { getTracks: () => tracks } };
    let connected;
    game.analyzer.stream = null;
    game.analyzer.audioElement = {};
    game.analyzer.audioCtx.createMediaStreamDestination = () => dest;
    game.analyzer.source = {
      connect(node) { connected = node; },
      disconnect(node) { assert.equal(node, dest); connected = null; },
    };
    assert.equal(game.startRecording(), true);
    assert.equal(connected, dest);
    assert.equal(game.getRecordingResourceSnapshot().liveRecordingNodes, 1);
    if (cancel) game.cancelRecording();
    else assert.equal((await game.stopRecording()).blob.size, 1024);
    assert.equal(connected, null);
    assert.equal(stops, 1);
    assert.equal(game.getRecordingResourceSnapshot().liveRecordingNodes, 0);
  }
});

test('automatic encoder end before, or during, Stop retains the final chunk exactly once', async () => {
  for (const ended of [true, false]) {
    const game = makeGame();
    game._notifyRecording = () => {};
    game.startRecording();
    const recorder = game._mediaRecorder;
    recorder.stop(); // inactive immediately, data and stop still queued
    if (!ended) await game.stopRecording();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(game.recordings.length, 1);
    assert.equal(game.recordings[0].blob.size, 1024);
    assert.equal(game.getRecordingResourceSnapshot().recordingTimers, 0);
    assert.equal(game.isRecording, false);
  }
});

test('worklet WAV contains each sample once and releases its listener', async () => {
  const game = makeGame();
  const a = game.analyzer;
  a.stream = null;
  a.audioCtx.currentTime = 0;
  const capture = a.capture = {};
  assert.equal(game.startRecording(), true);
  const raw = Float32Array.from({ length: 4896 }, (_, i) => i / 5000);
  capture.onFrame(raw.subarray(0, 4096), 4096);
  capture.onFrame(raw.subarray(800), 4896);
  await game.stopRecording();
  assert.equal(capture.onFrame, null);
  assert.equal(capture.onGap, null);
  const { blob, duration } = game.recordings[0];
  assert.equal(duration, raw.length / 48000);
  const bytes = await blob.arrayBuffer();
  assert.equal(bytes.byteLength, 44 + raw.length * 2);
  const pcm = new Int16Array(bytes, 44);
  for (let i = 0; i < raw.length; i++) assert.equal(pcm[i], Math.trunc(raw[i] * 32767));
});

async function startVoicedTake(game) {
  game.practice = { active: true, stage: 'prompt', index: 0 };
  game._renderPractice = () => {};
  await game._practiceRecordToggle();
  const attempt = game._recordingAttempt;
  for (let i = 0; i < 25; i++) {
    attempt.addMetric(attempt.id, attempt.startedAtMs + i * 40, {
      hz: 180, conf: 0.95, voiced: true, energy: 0.1, syl: 0, res: 0.5, prosody: 0.5,
    });
  }
}

test('session stop preserves the original Practice phrase and goal without inferring a score', async () => {
  const game = makeGame();
  await startVoicedTake(game);
  game.goalMode = 'masculinization';
  await game.stopRecording();
  const clip = game.recordings[0];
  assert.ok(clip.phrase && clip.label.includes(clip.phrase));
  assert.equal(clip.metrics.pitchAvgHz, 180);
  assert.equal(clip.metrics.resonanceAvg, 0.5);
  assert.equal('phraseScore' in clip, false);
  assert.equal(clip.goalMode, 'feminization');
});

test('empty retry cannot substitute the previous take', async () => {
  const game = makeGame();
  await startVoicedTake(game);
  await game._practiceRecordToggle();
  assert.equal(game.practice.stage, 'results');
  game._practiceRetry();
  await game._practiceRecordToggle();
  game._mediaRecorder.ondataavailable = null;
  await game._practiceRecordToggle();
  assert.equal(game.recordings.length, 1);
  assert.equal(game.practice.stage, 'prompt');
  assert.match(game.practice.notice, /save/i);
});

test('Practice keeps the selected clip across earlier deletions and resets on removal', async () => {
  const game = makeGame();
  game.recordings.push({ id: 'earlier' });
  await startVoicedTake(game);
  await game._practiceRecordToggle();
  const selected = game.recordings[1];
  game.deleteRecording(0);
  assert.equal(game.practice.takeId, selected.id);
  assert.equal(game.practice.stage, 'results');
  game.deleteRecording(0);
  assert.equal(game.practice.stage, 'prompt');
  assert.equal(game.practice.takeId, null);
});

test('opening Practice during a regular recording cannot relabel it', async () => {
  const game = makeGame();
  game.startRecording();
  game.practice = { active: true, stage: 'prompt', index: 0 };
  await game.endPractice(false);
  if (game.isRecording) await game.stopRecording();
  assert.equal(game.recordings[0].phrase, null);
});
