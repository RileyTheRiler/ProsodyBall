import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPhraseSpeechSummary, localFeedbackVoice } from './speech-feedback.js';

test('speech reads only supported measurements and the visible feedback', () => {
  const result = { pitch: { medianHz: 181.4 }, resonance: { spacingHz: 1111.9 } };
  const feedback = { endingText: 'Pitch rose near the end.', takeaway: 'Listen back first.' };
  assert.equal(buildPhraseSpeechSummary({ result, feedback, name: 'Private', phrase: 'Secret' }),
    'Median pitch was 181 hertz. Estimated formant spacing was 1112 hertz. Pitch rose near the end. Listen back first.');
});

test('no synthetic score, missing resonance or repeated ending in speech', () => {
  const result = { pitch: { medianHz: 190 }, resonance: null };
  const feedback = { endingText: 'Pitch fell.', takeaway: 'Pitch fell. Play the take again.' };
  assert.equal(buildPhraseSpeechSummary({ result, feedback }),
    'Median pitch was 190 hertz. Pitch fell. Play the take again.');
});

test('silent recordings can get a retry cue without invented numbers', () => {
  assert.equal(buildPhraseSpeechSummary(), '');
  assert.equal(buildPhraseSpeechSummary({ result: { pitch: null }, feedback: { takeaway: 'Try again.' } }), 'Try again.');
});

test('feedback requires a browser-reported local English voice', () => {
  const local = { lang: 'en-AU', localService: true };
  const voices = [{ lang: 'en', localService: false }, { lang: 'en-US' }, { lang: 'de', localService: true }];
  assert.equal(localFeedbackVoice({ getVoices: () => voices }), null);
  assert.equal(localFeedbackVoice({ getVoices: () => [...voices, local] }), local);
  assert.equal(localFeedbackVoice({ getVoices: () => { throw new Error(); } }), null);
  assert.equal(localFeedbackVoice(), null);
});
