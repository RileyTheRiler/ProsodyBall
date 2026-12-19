import test from 'node:test';
import assert from 'node:assert/strict';
import { VowelBaseline, vowelReferencedReading, makeResonanceProfile, serializeResonanceProfile, parseResonanceProfile } from './resonance-metric.js';
import { VowelDrill, envelopeDb } from './vowel-drill.js';
import { readFileSync } from 'node:fs';

const ref = [400, 1500, 2700, 3700];

test('a uniform 6% shift reads 101 cents from each H95 adult’s own vowel, including missing F4', () => {
  const { speakers } = JSON.parse(readFileSync(new URL('./fixtures/hillenbrand-1995.json', import.meta.url)));
  let n = 0;
  for (const speaker of speakers.filter(s => s.adult)) {
    const baseline = new VowelBaseline();
    for (const id of ['i','ɛ','ɑ','o','u']) {
      const token = speaker.tokens[id];
      if (!token?.f1 || !token.f2 || !token.f3) continue;
      const row = [token.f1, token.f2, token.f3, token.f4];
      baseline.add(id, [row]);
      const current = row.map(f => f * 1.06);
      assert.ok(Math.abs(vowelReferencedReading(row, id, 1, baseline).cents) < 1e-6);
      assert.ok(Math.abs(vowelReferencedReading(current, id, 1, baseline).cents - 101) < 1);
      current[3] = 0;
      assert.ok(Math.abs(vowelReferencedReading(current, id, 1, baseline).cents - 101) < 1);
      n++;
    }
  }
  assert.ok(n > 400);
});

test('baseline stores per-slot log medians, tolerates missing or damaged optional data and gates uncertainty', () => {
  const b = new VowelBaseline();
  b.add('i', [ref, ref, [800, 2400, 3500, 4200]]);
  const saved = serializeResonanceProfile(makeResonanceProfile({span: {min: 0.35, max: 0.75}, vowelBaseline: b}));
  const {profile} = parseResonanceProfile(saved);
  assert.deepEqual(profile.vowelBaseline, b);
  assert.equal(vowelReferencedReading(ref, 'i', 0.59, b), null);
  assert.equal(vowelReferencedReading(ref, 'u', 1, b), null);
  assert.equal(vowelReferencedReading(ref, 'u', 1, b, 1100).source, 'population');
  assert.equal(vowelReferencedReading(ref, 'ɝ', 1, b, 1100), null);
  assert.equal(vowelReferencedReading([0,0,0,3200], 'i', 1, b), null);
  assert.equal(vowelReferencedReading(ref, 'i', 0.61, b).cents, 0);
  const broken = JSON.parse(saved);
  broken.vowelBaseline.version++;
  assert.equal(parseResonanceProfile(broken).profile.vowelBaseline, null);
});

test('manual vowel holds reject gaps, require fresh evidence and reset on input changes', () => {
  const drill = new VowelDrill();
  const a = {audioCtx: {}, frameValid: true, pitchConfidence: 1, lastPitch: 160, canonicalSteadiness: 1,
    resonanceControl: 0.4, resonancePresent: true, canonicalAccepted: ref};
  drill.start(a);
  for (let i = 0; i < 80; i++) {
    a.resonanceHeld = i >= 30 && i <= 40;
    drill.sample(a, 0.04);
  }
  assert.equal(drill.reference, null);
  for (let i = 0; i < 20; i++) drill.sample(a, 0.04);
  assert.ok(drill.reference);
  a.canonicalAccepted = [424,1590,2862,0];
  assert.match(drill.describe(a), /F2 \+90 Hz · Shift \+101 cents/);
  a.lastPitch = 220;
  assert.match(drill.describe(a), /Pitch has changed/);
  a.lastPitch = 160;
  a.inputClipped = true;
  assert.doesNotMatch(drill.describe(a), /Hz/);
  a.audioCtx = {};
  drill.sample(a, 0.04);
  assert.equal(drill.reference, null);
});

test('LPC response uses prediction coefficient signs and the decimated sample rate', () => {
  assert.ok(Math.abs(envelopeDb([0,0.5], 0, 8000) - 6.0206) < 0.001);
  assert.ok(Math.abs(envelopeDb([0,0.5], 4000, 8000) + 3.5218) < 0.001);
});
