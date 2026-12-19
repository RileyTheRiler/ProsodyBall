import test from 'node:test';
import assert from 'node:assert/strict';
import { PRACTICE_PHRASES, practiceGoal, practicePrompt, practiceTipForGoal, pitchEnding, phraseFeedback } from './phrase-coach.js';
import { analyzeRecording, REVIEW_SAMPLE_RATE as rate } from './recording-analysis.js';

const voice = (count, hz) => Array(count).fill(hz);
const track = (...parts) => ({
  stepSec: 0.02, pitchTrack: Float32Array.from(parts.flat()),
  pitch: { medianHz: 180, lowHz: 160, highHz: 200 }, reason: 'uncertain',
});
const def = focus => PRACTICE_PHRASES.find(p => p.focus === focus);

test('the speaker can start anywhere without choosing a binary training goal', () => {
  for (const goal of ['explore', '', null, undefined, 'unknown']) {
    assert.equal(practiceGoal(goal), 'explore');
    assert.equal(practiceTipForGoal(def('resonance'), goal), def('resonance').tip);
  }
  for (const [index, p] of PRACTICE_PHRASES.entries()) {
    assert.ok(p.focus && p.tip && p.text && p.label);
    assert.equal(practicePrompt({ index }), p);
  }
  assert.equal(practicePrompt({ index: -1 }), PRACTICE_PHRASES[0]);
  assert.match(def('vowel').tip, /comfortable/);
});

test('saved resonance directions affect a listening prompt independently of acoustic measurements', () => {
  const p = def('resonance');
  assert.match(practiceTipForGoal(p, 'masculinization'), /darker/);
  assert.match(practiceTipForGoal(p, 'feminization'), /brighter/);
  for (const other of PRACTICE_PHRASES.filter(x => x !== p)) {
    assert.equal(practiceTipForGoal(other, 'feminization'), practiceTipForGoal(other, 'masculinization'));
  }
});

test('custom prompts retain the actual words and language without inferring a transcript', () => {
  const custom = 'صباح الخير! こんにちは。';
  assert.equal(practicePrompt({ index: 0, custom }).text, custom);
  assert.equal(practicePrompt({ index: 1, custom }).focus, 'custom');
  const feedback = phraseFeedback(track(voice(64, 210)), practicePrompt({ custom }));
  assert.doesNotMatch(feedback.takeaway, /word|score|grade|brighter|darker/i);
});

for (const [name, end] of [['rising', 230], ['falling', 155], ['flat', 182]]) {
  test('measured pitch ending is ' + name + ' with enough continuous evidence', () => {
    const result = track(voice(80, 360), voice(35, 180), voice(20, end), voice(50, 0));
    assert.equal(pitchEnding(result), name);
    const fb = phraseFeedback(result, def('intonation'));
    assert.equal(fb.ending, name);
    assert.ok(fb.takeaway.includes(fb.endingText));
    assert.ok(Math.abs(fb.movement - 12 * Math.log2(200 / 160)) < 1e-6);
  });
}

test('a long pause, a short ending and invalid readings do not become a level ending', () => {
  for (const result of [
    {}, track(), track(voice(80, 0)), track(voice(80, NaN)), track(voice(30, Infinity)),
    track(voice(18, 180)), track(voice(45, 180), voice(18, 0), voice(18, 255)),
  ]) {
    assert.equal(pitchEnding(result), null);
  }
  assert.match(phraseFeedback(track(voice(18, 180)), def('intonation')).takeaway, /too little/i);
});

test('pitch ending ignores single bad pitch points and tolerates a brief dropout', () => {
  const r = track(voice(40, 190), voice(4, 0), voice(15, 201), 380, 192);
  assert.equal(pitchEnding(r), 'flat');
  assert.equal(phraseFeedback(r, def('vowel')).ending, null);
});

test('a pure-tone recording never becomes a high or low resonance grade', async () => {
  const audio = Float32Array.from({ length: rate }, (_, i) => 0.1 * Math.sin(i * 180 * 2 * Math.PI / rate));
  const r = await analyzeRecording(audio);
  assert.ok(r.pitch && !r.resonance);
  const feedback = phraseFeedback(r, def('resonance'));
  assert.match(feedback.takeaway, /too little clear vowel/);
  assert.equal('score' in feedback || 'words' in feedback, false);
});

test('silent audio and clipped input get recording guidance for every prompt', async () => {
  const silence = await analyzeRecording(new Float32Array(rate));
  const overloaded = { ...track(voice(62, 210)), reason: 'clipped', clippedSec: 0.8 };
  for (const p of PRACTICE_PHRASES) {
    assert.match(phraseFeedback(silence, p).takeaway, /no steady pitch/i);
    assert.match(phraseFeedback(overloaded, p).takeaway, /overload/i);
    assert.equal(phraseFeedback(overloaded, p).ending, undefined);
  }
});

test('comparable resonance takes can become a reference and uncertainty takes priority', () => {
  const r = { ...track(voice(60, 180)), coverage: 0.85, supportedSec: 1,
    resonance: { spacingHz: 1100, pairedPitchHz: 180, fourFormantSec: 0.9 } };
  assert.match(phraseFeedback(r, def('resonance')).takeaway, /reference/);
  assert.match(phraseFeedback({ ...r, coverage: 0.2 }, def('resonance')).takeaway, /limited/i);
  r.resonance.pairedPitchHz = 290;
  assert.match(phraseFeedback(r, def('resonance')).takeaway, /less reliable/);
});

test('rhythm and consonant prompts are listening tasks, independent of pitch direction', () => {
  const r = track(voice(60, 170));
  assert.match(phraseFeedback(r, def('articulation')).takeaway, /listen/i);
  assert.match(phraseFeedback(r, def('elongation')).takeaway, /rhythm/i);
});
