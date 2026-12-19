import test from 'node:test';
import assert from 'node:assert/strict';
import { alertValue, LiveGuidance, measuredPitch, measuredResonance, roomCheckMessage, spokenReadings } from './live-feedback.js';

test('spoken readings distinguish a live frame from a recent window and explain gaps', () => {
  assert.equal(spokenReadings({ seconds: 0, position: '—' }),
    'Live. No clear pitch. No clear resonance reading.');
  const take = { seconds: 3, pitch: { medianHz: 185.1, rangeSemitones: 3.51 }, position: 'Middle' };
  assert.equal(spokenReadings(take), 'Last 3 seconds. Pitch 185 hertz. Resonance in the middle third of the meter.');
  assert.match(spokenReadings({ ...take, mode: 'note', note: 'F#3' }), /Pitch F sharp 3\./);
  assert.match(spokenReadings({ ...take, mode: 'range' }), /Pitch span 3.5 semitones/);
  assert.match(spokenReadings({ ...take, mode: 'range', seconds: 0 }), /Live\. Pitch 185 hertz/);
  assert.match(spokenReadings({ ...take, pitch: null, position: 'Lower' }), /No clear pitch\. Resonance in the lower/);
});

test('the live hum hint preserves room-check errors and cancellations', () => {
  const room = { roomHasLowTone: true };
  assert.match(roomCheckMessage({ outcome: 'completed' }, room), /background hum/);
  assert.match(roomCheckMessage({ outcome: 'cancelled' }, room), /cancelled/);
  assert.match(roomCheckMessage({ outcome: 'completed' }, { ...room, roomContaminated: true }), /quiet/);
});

const frame = changes => ({
  isCalibrated: true, isSpeechFrame: true,
  lastAnalysisAt: 0, lastPitch: 185, smoothPitchHz: 110, pitchConfidence: 0.9,
  resonancePresent: true, resonanceHeld: false, resonanceControl: 0.6,
  metrics: { energy: 0, articulation: 0.8, vowel: 1 },
  ...changes,
});

test('live values use fresh evidence and preserve measured zeros', () => {
  const a = frame();
  assert.equal(alertValue(a, 'pitch', 0), 185);
  assert.equal(alertValue(a, 'resonance', 0), 60);
  assert.equal(alertValue(a, 'energy', 0), 0);
  assert.equal(alertValue(a, 'vowel', 0), 100);
  assert.equal(alertValue(a, 'tempo', 0), null);
  assert.equal(alertValue(a, 'unknown', 0), null);
  a.resonanceControl = 0;
  assert.equal(alertValue(a, 'resonance', 0), 0);
  a.resonanceHeld = true;
  assert.equal(measuredPitch(a, 0), 185);
  assert.equal(measuredResonance(a, 0), null);
  assert.equal(alertValue(a, 'resonance', 0), null);
});

test('no alert from silence, stalls, clipping, calibration, playback, or a suspended context', () => {
  for (const patch of [{ lastPitch: 0 }, { lastPitch: Infinity }, { pitchConfidence: 0.35 },
    { isSpeechFrame: false }, { inputClipped: true }, { feedbackPaused: true }, { waitingForRoomCheck: true },
    { audioCtx: { state: 'suspended' } }, { lastAnalysisAt: -200 }]) {
    const a = frame(patch);
    a.metrics.energy = 1;
    for (const metric of ['pitch', 'energy', 'resonance', 'vowel', 'articulation']) {
      assert.equal(alertValue(a, metric, 0), null, JSON.stringify({ metric, patch }));
    }
  }
});

test('a nearby unvoiced consonant can register without reporting a pitch', () => {
  const a = frame({ lastPitch: 0, lastVoicedAt: -100 });
  a.metrics.energy = 0.3;
  assert.equal(alertValue(a, 'pitch', 0), null);
  assert.equal(alertValue(a, 'articulation', 0), 80);
  assert.equal(alertValue(a, 'articulation', 95), null);
});

test('live guidance separates tracking, sustained pitch-only input, silence and playback', () => {
  const g = new LiveGuidance();
  const read = (now, patch, options) => g.read(frame({ lastAnalysisAt: now, ...patch }), { now, ...options });
  assert.equal(read(0).state, 'voice');
  assert.equal(read(200, { lastPitch: 0 }).state, 'voice');
  assert.equal(read(750, { lastPitch: 0 }, { lowTrust: true }).state, 'listening');
  assert.equal(read(800, { resonanceHeld: true }).state, 'voice');
  assert.match(read(2000, { resonanceHeld: true }).text, /steady/);
  assert.match(read(7000, { resonancePresent: false }).text, /record a take/);
  assert.equal(read(7100).state, 'voice');
  assert.match(read(7200, {}, { lowTrust: true, delay: true }).text, /headphones/);
  assert.equal(read(7300, { feedbackPaused: true }).state, 'paused');
  assert.equal(read(7350, { lastPitch: 0 }).state, 'listening');
  assert.equal(read(7450, { audioCtx: { state: 'interrupted' } }).resume, true);
});

test('clipping and interrupted audio take precedence over brief room setup guidance', () => {
  const g = new LiveGuidance();
  g.note(roomCheckMessage({ outcome: 'skipped' }, {}), 0);
  assert.equal(g.read(frame(), { now: 0 }).state, 'note');
  assert.match(g.read(frame({ inputClipped: true }), { now: 50 }).text, /move back/);
  assert.equal(g.read(frame(), { now: 500 }).state, 'warning');
  assert.match(g.read(frame(), { now: 1200 }).text, /interrupted/);
  const file = frame({ audioElement: {}, lastAnalysisAt: 3000 });
  assert.equal(g.read(file, { now: 3000 }).source, 'File');
  assert.equal(g.read(file, { now: 3000 }).state, 'voice');
  assert.match(roomCheckMessage({ outcome: 'completed' }, { roomContaminated: true }), /quiet/);
});
