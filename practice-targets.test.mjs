import test from 'node:test';
import assert from 'node:assert/strict';
import { RESONANCE_METRIC_VERSION } from './resonance-metric.js';
import { parseVibrationPreferences } from './vibration-preferences.js';
import { onCurrentScale, targetConflicts, sampledTarget, rangeIssue, sustainedAlert, resetAlert } from './practice-targets.js';

const above = { metric: 'pitch', threshold: 180, direction: 'above', enabled: true };
const below = { metric: 'pitch', threshold: 130, direction: 'below', enabled: true };
const res = { ...above, metric: 'resonance', metricVersion: RESONANCE_METRIC_VERSION, threshold: 50, spanId: 'test' };

test('a visual target needs a current, enabled limit and the matching calibration', () => {
  assert.ok(onCurrentScale(above, 'test'));
  assert.ok(onCurrentScale(res, 'test'));
  assert.ok(!onCurrentScale(res, 'other'));
  assert.ok(!onCurrentScale({ ...res, suspended: true }, 'test'));
  assert.ok(!onCurrentScale({ ...res, metricVersion: 1 }, 'test'));
  assert.ok(!onCurrentScale({ ...above, enabled: false }, 'test'));
  assert.ok(!onCurrentScale({ ...above, metric: 'tempo' }, 'test'));
});

test('a contradictory or zero-width range pauses that metric only', () => {
  const rules = [above, below, res];
  assert.equal(targetConflicts(rules, 'test').size, 0);
  const impossible = { ...below, threshold: 180 };
  assert.deepEqual([...targetConflicts([...rules, impossible], 'test')], ['pitch']);
  assert.equal(targetConflicts([...rules, { ...impossible, enabled: false }], 'test').size, 0);
  const other = { ...res, direction: 'below', spanId: 'other' };
  assert.equal(targetConflicts([...rules, other], 'test').size, 0);
});

test('range form refuses duplicates, invalid limits and additions over the storage cap', () => {
  const check = (rules, low, high) => rangeIssue({ rules }, 'test', 'pitch', low, high);
  assert.equal(check([res], 50, 600), '');
  assert.ok(check([above], 90, 200).includes('already'));
  assert.ok(check(Array(19).fill(res), 150, 290));
  for (const [low, high] of [[25, 100], [100, 601], [NaN, 50], [100, NaN], [140, 140], [200, 150]]) {
    assert.ok(check([], low, high));
  }
  assert.equal(rangeIssue({ rules: [] }, 'test', 'resonance', 0, 100), '');
  assert.ok(rangeIssue({ rules: [] }, 'test', 'resonance', -1, 50));
});

test('recent limits use the middle 80% of valid samples in the previous ten seconds only', () => {
  const samples = Array.from({ length: 101 }, (_, i) => ({ t: 12 + i / 60, v: 100 + i, res: i / 100 }));
  const extended = [...samples, ...Array(100).fill({ t: 2, v: 400, res: 0.8 }), { t: 13, v: null, res: null }];
  assert.deepEqual(sampledTarget(extended, 'pitch', 14), { low: 110, high: 190 });
  assert.deepEqual(sampledTarget(extended, 'resonance', 14), { low: 10, high: 90 });
  assert.equal(sampledTarget(samples, 'resonance', 12.3), null);
  assert.equal(sampledTarget(samples, 'pitch', 25), null);
  assert.deepEqual(sampledTarget(samples.map(s => ({ ...s, v: 101.2 })), 'pitch', 14), { low: 101, high: 101 });
});

test('isolated excursions and gaps never combine into a sustained alert', () => {
  for (const fps of [24, 30, 60, 90, 120, 144]) {
    const rule = { ...above };
    const short = Math.floor(0.14 * fps);
    for (const value of [null, 180, 170]) {
      for (let i = 0; i < short; ++i) assert.equal(sustainedAlert(rule, 200, 1 / fps), false);
      assert.equal(sustainedAlert(rule, value, 1 / fps), false);
    }
    let n = 1;
    while (n < fps && !sustainedAlert(rule, 200, 1 / fps)) n++;
    assert.ok(n / fps >= 0.16 && n / fps <= 0.16 + 1 / fps);
    resetAlert(rule);
    assert.equal(rule.tripped, false);
    assert.equal(rule.triggerSeconds, 0);
  }
});

test('corrupt saved values cannot create a zero alert or duplicate rule identifiers', () => {
  const saved = parseVibrationPreferences({ rules: [
    ...['', null, true, [], undefined, ' ', 'x'].map(threshold => ({ ...above, threshold })),
    { ...above, id: 2, threshold: '565' }, { ...res, id: 2, threshold: 0 }, { ...below, id: Number.MAX_SAFE_INTEGER },
  ] });
  assert.equal(saved.rules.length, 3);
  assert.equal(new Set(saved.rules.map(r => r.id)).size, 3);
  assert.equal(saved.rules[0].threshold, 565);
  assert.equal(saved.rules[1].threshold, 0);
  assert.equal(saved.nextId, 4);
});
