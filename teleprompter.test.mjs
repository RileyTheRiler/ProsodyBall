import test from 'node:test';
import assert from 'node:assert/strict';
import { promptLines } from './teleprompter.js';

test('passage prompts preserve explicit breaks, trailing fragments and decimal numbers', () => {
  const text = '  At 3.5 on the meter. Try it again!\r\n first \n   \n Last fragment ';
  for (const segmenter of [Intl.Segmenter, null]) {
    assert.deepEqual(promptLines(text, segmenter), ['At 3.5 on the meter.', 'Try it again!', 'first', 'Last fragment']);
    assert.deepEqual(promptLines('\n \t ', segmenter), []);
  }
});

test('multilingual punctuation works with and without a sentence segmenter', () => {
  for (const segmenter of [Intl.Segmenter, null]) {
    assert.deepEqual(promptLines('あした。もう一度！\nكيف حالك؟\nआज।', segmenter),
      ['あした。', 'もう一度！', 'كيف حالك؟', 'आज।']);
  }
  assert.deepEqual(promptLines('Stay here.” Then? Yes!', null), ['Stay here.”', 'Then?', 'Yes!']);
});

test('a long line breaks on words and a dense script needs less text per prompt', () => {
  const words = 'I will keep these words together '.repeat(10).trim();
  const lines = promptLines(words);
  assert.equal(lines.join(' '), words);
  assert.ok(lines.length > 3 && lines.every(line => line.length <= 76));
  const kana = 'こんにちは'.repeat(80);
  const compact = promptLines(kana);
  assert.ok(compact.every(line => line.length <= 38));
  assert.equal(compact.join(''), kana);
});

test('reading lines favor natural pauses over isolated endings', () => {
  const first = 'When the sunlight strikes raindrops in the air,';
  const last = 'they act as a prism and form a rainbow.';
  assert.deepEqual(promptLines(first + ' ' + last), [first, last]);
  const lines = promptLines('This longer sentence is another way of trying a familiar voice at a new pitch.');
  assert.equal(lines.length, 2);
  assert.ok(lines.every(line => line.length > 30));
});

test('splitting a long single word respects graphemes and the fallback keeps code points whole', () => {
  for (const token of ['👩🏾‍🎨', 'a\u0302', '🎙️']) {
    const chunks = promptLines(token.repeat(150));
    assert.ok(chunks.length > 1 && chunks.every(chunk => chunk.length % token.length === 0));
    assert.equal(chunks.join(''), token.repeat(150));
  }
  assert.ok(promptLines('🎙'.repeat(150), null).every(chunk => chunk.length % 2 === 0));
});
