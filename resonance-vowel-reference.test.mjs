import test from 'node:test';
import assert from 'node:assert/strict';
import { VowelBaseline, vowelReferencedReading, makeResonanceProfile, serializeResonanceProfile, parseResonanceProfile } from './resonance-metric.js';
import { VowelDrill, envelopeDb } from './vowel-drill.js';
import { spacingDirection } from './hold-comparison.js';
import { readFileSync } from 'node:fs';

const ref = [400, 1500, 2700, 3700];

test('separate but close ranges do not imply a directional change in either order', () => {
  const base = { low: 998, median: 1000, high: 1002 };
  for (const median of [1003, 1010, 1030]) {
    const repeat = { low: median, median, high: median + 1 };
    assert.equal(spacingDirection(base, repeat), 'close');
    assert.equal(spacingDirection(repeat, base), 'close');
  }
  const wider = { low: 1002, median: 1050, high: 1060 };
  assert.equal(spacingDirection(base, wider), 'overlap');
  const higher = { ...wider, low: 1040 };
  assert.equal(spacingDirection(base, higher), 'higher');
  assert.equal(spacingDirection(higher, base), 'lower');
});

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

function manualHold() {
  const a = { audioCtx: {}, resonanceEpoch: 1, frameValid: true, pitchConfidence: 1, lastPitch: 160,
    canonicalSteadiness: 1, resonanceControl: 0.5, resonancePresent: true, canonicalAccepted: ref };
  const drill = new VowelDrill();
  const feed = (n, update = () => {}) => {
    for (let i = 0; i < n; i++) {
      update(i);
      drill.sample(a, 0.04);
    }
  };
  drill.start(a);
  return { a, drill, feed };
}

test('a completed comparison keeps the two medians for silent review and releases the frame sequences', () => {
  const { a, drill, feed } = manualHold();
  feed(50);
  assert.ok(drill.reference);
  assert.equal(drill.result, null);
  drill.compare(a);
  a.canonicalAccepted = ref.map(f => f * 1.06);
  feed(50);
  assert.equal(drill.result.direction, 'higher');
  assert.equal(drill.result.count, 4);
  assert.ok(Math.abs(drill.result.cents - 101) < 0.2);
  assert.ok(Math.abs(drill.result.f2 - 90) < 0.1);
  assert.equal(drill.frames.length + drill.pitches.length, 0);
  a.resonancePresent = false;
  feed(400);
  assert.match(drill.describe(a), /Shift \+101 cents/);
  a.lpcCeilingHz = 6000;
  feed(1);
  assert.equal(drill.result, null);
  assert.equal(drill.reference, null);
  assert.equal(drill.context, null);
});

test('a sporadic fourth peak never decides a whole hold, in either order', () => {
  for (const partialFirst of [true, false]) {
    const { a, drill, feed } = manualHold();
    const full = [400, 1500, 2700, 4300];
    const partial = i => { a.canonicalAccepted = i < 12 ? ref : [...ref.slice(0, 3), 0]; };
    const complete = () => { a.canonicalAccepted = full; };
    feed(50, partialFirst ? partial : complete);
    drill.compare(a);
    feed(50, partialFirst ? complete : partial);
    assert.equal(drill.result.count, 3);
    assert.equal(drill.result.direction, 'overlap');
    assert.ok(Math.abs(drill.result.change) < 1e-6);
    assert.ok(Math.abs(drill.result.cents) < 1e-6);
  }
});

test('a mismatch, an interruption and a timeout cannot finish or replace a comparison', () => {
  const { a, drill, feed } = manualHold();
  feed(50);
  drill.compare(a);
  feed(42);
  a.lastPitch = 245;
  feed(1);
  assert.match(drill.describe(a), /Pitch has changed/);
  a.lastPitch = 160;
  feed(32);
  a.resonanceEpoch++;
  feed(27);
  assert.equal(drill.result, null);
  a.inputClipped = true;
  feed(1);
  a.inputClipped = false;
  feed(30);
  assert.equal(drill.result, null);
  drill.cancel();
  assert.ok(drill.reference);
  assert.equal(drill.frames.length, 0);
  drill.compare(a);
  a.canonicalAccepted = ref.map(f => f * 0.94);
  feed(50);
  const last = drill.result;
  assert.equal(last.direction, 'lower');
  drill.compare(a);
  a.resonanceHeld = true;
  feed(305);
  assert.equal(drill.capturing, false);
  assert.equal(drill.result, last);
  assert.match(drill.message, /No clear hold/);
  drill.reset();
  assert.equal(drill.active, false);
  assert.equal(drill.result, null);
  assert.equal(drill.pitch, null);
});

test('a changing vowel or pitch within a single hold cannot create a reference', () => {
  for (const change of ['vowel', 'pitch']) {
    const { a, drill, feed } = manualHold();
    feed(25);
    if (change === 'pitch') a.lastPitch = 235;
    else a.canonicalAccepted = [500, 2100, 2800, 3700];
    feed(25);
    assert.equal(drill.active, false);
    assert.match(drill.message, /varied/);
    assert.equal(drill.frames.length, 0);
  }
});
