// The live-rhotic stimuli (tools/rhotic-stimuli.mjs) take their F4 from data, not from a rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PB_MALE, HILLENBRAND_MALE_F4, stimulusFormants } from './tools/rhotic-stimuli.mjs';

const HB = JSON.parse(fs.readFileSync(new URL('./fixtures/hillenbrand-1995.json', import.meta.url), 'utf8'));

test('HILLENBRAND_MALE_F4 is the men\'s mean F4 over tokens with F1–F4 measured', () => {
  const acc = {};
  for (const s of HB.speakers) {
    if (s.group !== 'men') continue;
    for (const [v, t] of Object.entries(s.tokens)) {
      if (!(t.f1 > 0 && t.f2 > 0 && t.f3 > 0 && t.f4 > 0)) continue;
      (acc[v] = acc[v] || []).push(t.f4);
    }
  }
  for (const v of Object.keys(PB_MALE)) {
    const a = acc[v];
    assert.ok(a && a.length >= 30, `/${v}/ has ${a?.length ?? 0} men's tokens with F4`);
    const mean = Math.round(a.reduce((x, y) => x + y, 0) / a.length);
    assert.equal(HILLENBRAND_MALE_F4[v], mean, `/${v}/`);
  }
});

test('every live stimulus has F4 above F3, and /ɝ/ keeps the wide F3–F4 gap real speakers have', () => {
  for (const v of Object.keys(PB_MALE)) {
    const [, , f3, f4] = stimulusFormants(v);
    assert.ok(f4 > f3 + 200, `/${v}/ F3 ${f3} F4 ${f4}`);
  }
  // Real men's /ɝ/: F4/F3 = 3347/1709 ≈ 1.96. The old 3.5·ΔF rule gave 2457/1690 ≈ 1.45, a
  // resonator 890 Hz below where the vowel actually has one.
  const [, , f3, f4] = stimulusFormants('ɝ');
  assert.ok(f4 / f3 > 1.8, `/ɝ/ F4/F3 ${(f4 / f3).toFixed(2)}`);
  const [, , , oldF4] = stimulusFormants('ɝ', 'own');
  assert.ok(oldF4 < 2600, `the pre-fix rule placed /ɝ/ F4 at ${Math.round(oldF4)} Hz`);
});
