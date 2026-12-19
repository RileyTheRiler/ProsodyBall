import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = { getElementById: () => null };
globalThis.window = {};
const { VoiceAnalyzer, VoxBallGame } = await import('./app.js');

function session(seconds = 0) {
  const a = new VoiceAnalyzer();
  Object.assign(a, {
    isSpeechFrame: true, frameConfidence: 1, lastPitch: 180, pitchConfidence: 1,
    resonancePresent: true, resonanceControl: 0.8, resonanceAbsolute: 0.6,
    resonanceConfidenceV2: 1, formantScaleFitQuality: 1, spectralTiltConfidence: 1,
  });
  a.onsetMeasurement = a.metrics.attack = 0.5;
  return Object.assign(Object.create(VoxBallGame.prototype), {
    analyzer: a, isRunning: true, prosodyScore: 0, pitchDisplayMode: 'hz',
    _avgFrame: 0, _avgWindowSecs: seconds, _avgWindowMaxSecs: 10, _avgRefreshSecs: 0,
    _avgLastRefresh: 0, _avgCache: {}, _voiceMapPoints: [], _voiceMapLastPush: Infinity,
    _avgBuffers: { pitch: [], resonance: [], attack: [], weight: [] },
    session: {
      duration: 5, pitchCount: 0, pitchSum: 0, pitchMin: Infinity, pitchMax: 0,
      resonanceSpanId: a.resonanceSpanId, resonanceSum: 0, resonanceWeight: 0,
      resonanceCount: 0, resonanceSuppressedCount: 0, absoluteSum: 0, absoluteCount: 0,
      prosodyIntegral: 0, prosodySeconds: 0, prosodyHistory: [], prosodySampleTimer: 0,
    },
  });
}

test('Live readouts drop missing measurements and recover even within a paint frame', () => {
  const game = session();
  const a = game.analyzer;
  game._accumulateMeasurement(1 / 60);
  assert.equal(game._pitchReadout(), '180 Hz');
  assert.equal(game._resonanceReadout(), '80%');
  for (const key of Object.keys(game._avgBuffers)) assert.ok(game._avgSummary(key));
  Object.assign(a, { lastPitch: 0, pitchConfidence: 0, resonancePresent: false, spectralTiltConfidence: 0 });
  a.onsetMeasurement = null;
  a.metrics.attack = 0;
  game._accumulateMeasurement(1 / 60);
  assert.equal(game._pitchReadout(), '— Hz');
  assert.equal(game._pitchReadout(true), '— Hz');
  for (const key of Object.keys(game._avgBuffers)) assert.equal(game._avgSummary(key), null, key);
  Object.assign(a, { lastPitch: 220, pitchConfidence: 1 });
  game._accumulateMeasurement(1 / 60);
  assert.equal(game._pitchReadout(), '220 Hz');
  a._invalidateInput('gap');
  assert.equal(game._pitchReadout(), '— Hz');
});

test('Live expires a stalled measurement without waiting for a new audio callback', () => {
  const game = session();
  game._accumulateMeasurement(1 / 60);
  game._avgBuffers.pitch.at(-1).t -= 1;
  assert.equal(game._pitchReadout(), '— Hz');
});

test('gated frames blank Live but retain valid samples for timed averages', () => {
  const game = session();
  for (let i = 0; i < 6; i++) game._accumulateMeasurement(1 / 60);
  game.analyzer.isSpeechFrame = false;
  game._accumulateMeasurement(1 / 60);
  assert.equal(game._pitchReadout(), '— Hz');
  game._avgWindowSecs = 3;
  assert.equal(game._pitchReadout(), '180 Hz');
  game._recomputeAvgCache(performance.now() / 1000 + 4);
  assert.equal(game._avgCache.pitch, null);
});

test('summary and window weight identical frames equally and reset control on span changes', t => {
  const game = session(3);
  const a = game.analyzer;
  for (let i = 0; i < 10; i++) {
    a.resonanceControl = i < 5 ? 0.2 : 0.8;
    a.resonanceConfidenceV2 = i < 5 ? 0.25 : 1;
    a.formantScaleFitQuality = i < 5 ? 0 : 1;
    game._accumulateMeasurement(1 / 60);
  }
  const element = () => ({ style: {}, children: [], append(...nodes) { this.children.push(...nodes); },
    classList: { add() {} } });
  const grid = element(), numbers = element(), details = element();
  const elements = { summaryGrid: grid, summaryMeasurements: numbers, summaryNumbers: details };
  t.mock.method(document, 'getElementById', id => elements[id] || element());
  document.createDocumentFragment = document.createElement = element;
  game._showSessionSummary();
  const mean = game._avgSummary('resonance').meanRes;
  assert.ok(Math.abs(mean - 0.82 / 1.1) < 1e-9);
  assert.equal(grid.children[0].children[2].children[1].textContent, 'Upper');
  assert.equal(game._metricValue('resonance'), 'Upper');
  assert.equal(details.hidden, false);
  assert.equal(details.open, false);
  assert.ok(numbers.textContent.includes(Math.round(mean * 100) + '% along the meter'));
  a.pitchConfidence = 0.2;
  game._accumulateMeasurement(1 / 60);
  a.pitchConfidence = 1;
  a.resonancePresent = false;
  game._accumulateMeasurement(1 / 60);
  assert.equal(game._avgSummary('resonance').n, 10);
  assert.equal(game.session.resonanceCount, 10);
  a.resonanceSpanId = 'new';
  game._accumulateMeasurement(1 / 60);
  assert.equal(game.session.resonanceWeight, 0);
  assert.equal(game._avgSummary('resonance'), null);
  assert.equal(game.session.absoluteCount, 10);
  assert.equal(game._metricValue('resonance'), '—');
  game._showSessionSummary();
  assert.equal(details.hidden, true);
  assert.equal(numbers.textContent, '');
});

test('alerts use measured pitch even at adapted zero energy, then clear immediately on gaps', () => {
  const game = session();
  const buzzes = [];
  game._triggerVibration = metric => buzzes.push(metric);
  const rule = { metric: 'pitch', direction: 'above', threshold: 170, enabled: true, cooldownTimer: 0 };
  game.vibration = { enabled: true, flashAlpha: 0, globalCooldown: 0, rules: [rule] };
  game.analyzer.metrics.energy = 0;
  game.analyzer.smoothPitchHz = 120;
  game.checkVibrationAlerts(1);
  assert.equal(rule.tripped, true);
  game.analyzer.metrics.energy = 0.8;
  game.analyzer.inputClipped = true;
  game.checkVibrationAlerts(1);
  assert.equal(rule.tripped, false);
  game.analyzer.inputClipped = false;
  game.analyzer.smoothPitchHz = 200;
  game.analyzer.lastPitch = 0;
  game.checkVibrationAlerts(1);
  game.analyzer.lastPitch = 190;
  game.analyzer.feedbackPaused = true;
  game.checkVibrationAlerts(1);
  game.analyzer.feedbackPaused = false;
  game.calibrationWizard = { isWizardLoopActive: true };
  game.checkVibrationAlerts(1);
  assert.deepEqual(buzzes, ['Pitch']);
  assert.equal(rule.tripped, false);
});

test('the resonance ring fades during gaps rather than renewing a held reading', () => {
  const game = session();
  game._resPresence = 0;
  game._updateResonanceDisplay(0.1);
  assert.equal(game._resDisplayValue, 0.8);
  const present = game._resPresence;
  game.analyzer.resonanceHeld = true;
  game._updateResonanceDisplay(0.05);
  assert.ok(game._resPresence < present);
  for (let i = 0; i < 12; i++) game._updateResonanceDisplay(0.1);
  assert.equal(game._resDisplayValue, null);
});

test('readout shows physical spacing from the admitted frames only, and labels the full semitone span', () => {
  const game = session(3);
  Object.assign(game.analyzer, { formantScaleHz: 1000, lastPitch: 100 });
  for (let i = 0; i < 5; i++) game._accumulateMeasurement(1 / 60);
  Object.assign(game.analyzer, { formantScaleHz: 1100, lastPitch: 200 });
  for (let i = 0; i < 5; i++) game._accumulateMeasurement(1 / 60);
  Object.assign(game.analyzer, { formantScaleHz: 2000, resonanceHeld: true });
  game._accumulateMeasurement(1 / 60);
  assert.equal(game._avgSummary('resonance').n, 10);
  assert.equal(game._resonanceReadout(true), '80% · ≈1050 Hz spacing');
  assert.match(game._pitchReadout(true), /12\.0 st span/);
  game._avgWindowSecs = 0;
  assert.equal(game._resonanceReadout(true), '—');
  assert.doesNotMatch(game._pitchReadout(true), /st span/);
});

test('onset is one event even while the animation decays, and missing harmonics produce no dB value', () => {
  const game = session(3);
  game.weightMode = 'h1h2';
  game._accumulateMeasurement(1 / 60);
  game.analyzer.onsetMeasurement = null;
  for (let i = 0; i < 8; i++) {
    game.analyzer.metrics.attack *= 0.9;
    game._accumulateMeasurement(1 / 60);
  }
  assert.equal(game._avgBuffers.attack.length, 1);
  assert.equal(game._avgSummary('attack').mean, 0.5);
  assert.equal(game._weightReadout(), 'H1–H2 · — dB');
  game.analyzer.onsetMeasurement = 0;
  game._accumulateMeasurement(1 / 60);
  assert.equal(game._avgSummary('attack').mean, 0.25);
  game._avgWindowSecs = 0;
  assert.equal(game._attackReadout(), 'Last 0% · Gradual');
  game._avgBuffers.attack.at(-1).t -= 3;
  assert.equal(game._attackReadout(), '—');
});

test('rest and warm-up reminders take priority over optional readings and never replace an error', t => {
  const game = session();
  const messages = [];
  let shown = false;
  let role = 'status';
  const banner = { classList: { contains: () => shown }, getAttribute: () => role };
  const status = { textContent: '' };
  const nodes = { errorBanner: banner, statusLiveRegion: status, warmUpGuide: {}, warmUp: {} };
  t.mock.method(document, 'getElementById', id => nodes[id]);
  game._showRecordingStatus = text => { messages.push(text); shown = true; };
  game._avgSummary = metric => metric === 'pitch' ? { medianHz: 180 } : { meanRes: 0 };
  game.spokenSummary = true;
  game._practiceCues(9, 10);
  assert.match(status.textContent, /Live\. Pitch 180 hertz\. Resonance in the lower/);
  status.textContent = '';
  game._practiceCues(899, 900);
  assert.equal(status.textContent, '');
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Rest/);
  shown = false;
  game._practiceCues(1799, 1801);
  game._practiceCues(1801, 1802);
  assert.equal(messages.length, 2, 'a missed second should still trigger one reminder');
  role = 'alert';
  game._practiceCues(2699, 2700);
  assert.equal(messages.length, 2);
  assert.equal(status.textContent, '');
  shown = false;
  game.warmStart = 0;
  game.session.duration = 30;
  game._practiceCues(29, 30);
  assert.equal(nodes.warmUpGuide.textContent, messages[2]);
  assert.match(messages[2], /gentle hum/);
  assert.equal(status.textContent, '');
  shown = false;
  game.warmStart = null;
  game.analyzer.feedbackPaused = true;
  game._practiceCues(39, 40);
  assert.equal(status.textContent, '');
  game.analyzer.feedbackPaused = false;
  game.session.fromFile = true;
  game._practiceCues(899, 900);
  assert.equal(messages.length, 3);
  assert.match(status.textContent, /180 hertz/);
});
