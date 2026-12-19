import test from 'node:test';
import assert from 'node:assert/strict';
import { liveSummary, PitchDistribution } from './session-summary.js';

test('the low-tone hint belongs to a live room check and retains resonance coverage', () => {
  const sess = { ...session(), roomHasLowTone: true };
  assert.match(liveSummary(sess).note, /% of pitched frames.*low tone/);
  assert.match(liveSummary({ ...sess, pitchCount: 0 }).note, /Check room sound/);
  assert.doesNotMatch(liveSummary({ ...sess, fromFile: true }).note, /low tone/);
});

function session() {
  const pitches = new PitchDistribution();
  for (let i = 0; i < 99; i++) pitches.add(160 + (i % 3));
  pitches.add(324);
  return { pitches, pitchCount: 100, prosodySeconds: 1.67, resonanceWeight: 30,
    resonanceSum: 0, resonanceCount: 60, resonanceSuppressedCount: 40, spacingWeight: 30, spacingSum: 33000 };
}

test('summary keeps a valid zero resonance, mean spacing and the middle of the pitch distribution', () => {
  const view = liveSummary(session());
  assert.deepEqual(view.stats.map(s => s.value), ['161 Hz', '160–162 Hz', '0%', (1100).toLocaleString() + ' Hz']);
  assert.match(view.note, /60%/);
  assert.equal(view.groups.reduce((sum, g) => sum + g.count, 0), 100);
});

test('sparse resonance remains absent, including when most pitch precedes a range change', () => {
  const sess = session();
  sess.resonanceSuppressedCount = 99;
  sess.resonanceCount = 7;
  sess.spanChanged = true;
  const view = liveSummary(sess);
  assert.deepEqual(view.stats.slice(2).map(s => s.value), ['—', '—']);
  assert.match(view.note, /since the range changed/);
  sess.resonanceCount = 8;
  assert.equal(liveSummary(sess).stats[2].value, '—');
  sess.resonanceSuppressedCount = 12;
  assert.equal(liveSummary(sess).stats[2].value, '0%');
});

test('silent and fleeting sounds show an input-specific note', () => {
  const sess = session();
  sess.prosodySeconds = 0.12;
  assert.equal(liveSummary(sess).stats.length, 0);
  assert.match(liveSummary(sess).note, /microphone/);
  assert.match(liveSummary({ ...sess, fromFile: true }).note, /file/);
  assert.match(liveSummary({ ...sess, roomSpeechSuspected: true }).note, /heard talking/);
});

test('fixed-size counts cover the full pitch axis and retain every accepted measurement', () => {
  const p = new PitchDistribution();
  assert.equal(p.quantile(0.5), null);
  assert.deepEqual(p.groups(), []);
  for (const bad of [0, -3, 49.9, 600.7, NaN, Infinity, null]) p.add(bad);
  assert.equal(p.total, 0);
  for (let i = 0; i < 10; i++) for (let hz = 50; hz <= 600; hz++) p.add(hz);
  assert.equal(p.counts.length, 601);
  assert.equal(p.total, 5510);
  assert.equal(p.quantile(0.5), 325);
  assert.equal(p.quantile(0), 50);
  assert.equal(p.quantile(1), 600);
  const groups = p.groups();
  assert.ok(groups.length < 28);
  assert.equal(groups.at(-1).high, 600);
  assert.equal(groups.reduce((sum, g) => sum + g.count, 0), p.total);
  assert.ok(Math.abs(groups.reduce((sum, g) => sum + g.fraction, 0) - 1) < 1e-8);
});
