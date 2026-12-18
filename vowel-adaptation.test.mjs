// Per-user /æ/: the calibration's own /æ/ hold moves the user's /æ/ template.
//
// THE REGRESSION. A speaker whose /æ/ is raised (Hillenbrand's southern-Michigan talkers: men's
// mean /æ/ F1 591 Hz against /ɛ/ 588) had their /æ/ named /ɛ/ on every frame of a held /æ/, and
// calibrating changed nothing, although the wizard had just recorded that very vowel. Pinned
// here end to end through the live path: calibrate on the five wizard vowels, then hold /æ/.
//
// What adaptation must NOT do is pinned next to it: move any other template, move the norm
// f2Position divides by, survive a reset, or move at all on a hold that is not plausibly /æ/.
// The accuracy it buys and costs, held out, is tools/vowel-adaptation.mjs's report.

import test from 'node:test';
import assert from 'node:assert/strict';

import { MockAudioContext } from './tools/run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { synthVowel } from './tools/synth-vowel.mjs';
import {
  VOWEL_TEMPLATES, adaptVowelTemplates, residualScaleFactor, f2PositionFromResidual,
  VOWEL_ADAPT_WEIGHT,
} from './dsp-utils.js';
import { serializeResonanceProfile, parseResonanceProfile } from './resonance-metric.js';

const { VoiceAnalyzer } = await import('./app.js');

const SR = 44100;
const WINDOW = 4096;
const HOP = Math.round(SR / 60);
const DT = HOP / SR;

// Hillenbrand et al. (1995), men's mean F1–F4 (fixtures/hillenbrand-1995.json), Hz.
const MICHIGAN_MAN = {
  'ʌ': [621, 1181, 2548, 3564], i: [343, 2323, 3001, 3658], u: [380, 992, 2355, 3378],
  'æ': [591, 1930, 2595, 3642], 'ɑ': [756, 1309, 2535, 3684], 'ɛ': [588, 1803, 2604, 3699],
  'ɪ': [429, 2034, 2687, 3628],
};
const WIZARD_VOWELS = ['ʌ', 'i', 'u', 'æ', 'ɑ'];

async function newAnalyzer() {
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SR;
  a.isCalibrated = true;
  a.noiseFloor = 0.005;
  a.hfNoiseFloor = 0.001;
  a.micTiltBaselineDb = 0;
  a.resonanceMethod = 'lpc';
  return a;
}

const segment = (formants, seconds = 1.6) => {
  const sig = synthVowel({ f0: 120, formants, seconds, sampleRate: SR });
  const frames = [];
  for (let i = 0; i + WINDOW <= sig.length; i += HOP) frames.push(sig.subarray(i, i + WINDOW));
  return frames;
};

// Hold a vowel through update(); count what each frame was named.
function hold(a, formants) {
  const named = {};
  for (const frame of segment(formants, 1.2)) {
    a.audioCtx._currentChunk = frame;
    a.update(DT);
    const k = a.vowelId || '—';
    named[k] = (named[k] || 0) + 1;
  }
  return named;
}
const share = (named, v) => (named[v] || 0) / Object.values(named).reduce((p, q) => p + q, 0);

async function calibrated(speaker) {
  const a = await newAnalyzer();
  const segments = WIZARD_VOWELS.map((v) => segment(speaker[v]));
  a.calibrateLpcCeiling(segments);
  const vowelPatterns = a.measureVowelSetPatterns(segments, WIZARD_VOWELS);
  const sample = (x) => new Array(10).fill(x);
  const applied = a.applyVowelSetCalibration({
    postures: { darker: sample(0.4), brighter: sample(0.6), habitual: sample(0.5) },
    vowelPatterns,
  });
  assert.ok(applied.ok, `calibration failed: ${applied.reason}`);
  return { a, vowelPatterns, profile: applied.profile };
}

test('THE REGRESSION: after calibrating, a raised /æ/ is named /æ/, and /ɛ/ stays /ɛ/', async () => {
  const { a, vowelPatterns } = await calibrated(MICHIGAN_MAN);
  assert.ok(vowelPatterns['æ'], 'the /æ/ hold must yield a pattern');
  assert.equal(a.vowelAdaptation.applied, true, `adaptation not applied: ${a.vowelAdaptation.reason}`);
  // Before: /ɛ/ on 59 of 67 frames, /æ/ on none.
  const ae = hold(a, MICHIGAN_MAN['æ']);
  assert.ok(share(ae, 'æ') > 0.8, `held /æ/ named ${JSON.stringify(ae)}`);
  // The pair partner the user did NOT calibrate keeps its name.
  const eh = hold(a, MICHIGAN_MAN['ɛ']);
  assert.ok(share(eh, 'ɛ') > 0.8, `held /ɛ/ named ${JSON.stringify(eh)}`);
  // And the neighbours that were already right stay right.
  for (const v of ['ɪ', 'ɑ', 'ʌ']) {
    const n = hold(a, MICHIGAN_MAN[v]);
    assert.ok(share(n, v) > 0.8, `held /${v}/ named ${JSON.stringify(n)}`);
  }
});

test('the adaptation travels with the saved profile and is gone after a reset', async () => {
  const { a, profile } = await calibrated(MICHIGAN_MAN);
  const restored = parseResonanceProfile(serializeResonanceProfile(profile));
  assert.equal(restored.reason, 'ok');
  const b = await newAnalyzer();
  assert.equal(b.vowelTemplates, VOWEL_TEMPLATES, 'an uncalibrated analyzer runs the shipped inventory');
  assert.ok(b.applyResonanceProfile(restored.profile));
  assert.deepEqual(b.vowelTemplates['æ'], a.vowelTemplates['æ'], 'a reload must give the same /æ/');
  b.clearResonanceProfile();
  assert.equal(b.vowelTemplates, VOWEL_TEMPLATES, 'a reset must restore the shipped inventory');
  assert.equal(b.vowelAdaptation, null);
});

test('a damaged stored pattern degrades to the shipped template, never to a template from garbage', () => {
  const bad = parseResonanceProfile(JSON.stringify({
    metricVersion: 2, span: { min: 0.3, max: 0.7 },
    vowelPatterns: { 'æ': [1.1, 'x', 0.98], i: [0.6, 1.36] },
  }));
  assert.equal(bad.reason, 'ok', 'the span is still usable');
  assert.equal(bad.profile.vowelPatterns, null);
});

test('adaptVowelTemplates moves /æ/ by the derived weight, and nothing else', () => {
  const t = VOWEL_TEMPLATES['æ'];
  const measured = [t[0] - 0.10, t[1] + 0.03];
  const r = adaptVowelTemplates(measured);
  assert.equal(r.applied, true);
  assert.ok(Math.abs(r.templates['æ'][0] - (t[0] - VOWEL_ADAPT_WEIGHT[0] * 0.10)) < 1e-12);
  assert.ok(Math.abs(r.templates['æ'][1] - (t[1] + VOWEL_ADAPT_WEIGHT[1] * 0.03)) < 1e-12);
  // r′₃ comes from the constraint, so the adapted template is on the surface frames live on.
  assert.ok(Math.abs(residualScaleFactor(r.templates['æ']) - 1) < 1e-12);
  for (const v of Object.keys(VOWEL_TEMPLATES)) {
    if (v !== 'æ') assert.equal(r.templates[v], VOWEL_TEMPLATES[v], `/${v}/ must not move`);
  }
  assert.deepEqual(VOWEL_TEMPLATES['æ'], t, 'the shipped constants must not be mutated');
  // f2Position stays relative to the POPULATION norm: it is read off VOWEL_TEMPLATES, so the
  // same residual gives the same reading whether or not the user calibrated.
  const rn = [1.1, 1.25, 0.98];
  assert.equal(f2PositionFromResidual(rn, 'æ'), rn[1] / t[1]);
});

test('a hold that is not plausibly /æ/ moves nothing ("ahh" for "aaa"), and no hold moves nothing', () => {
  for (const v of ['ɑ', 'ʌ', 'u', 'ɔ']) {
    const r = adaptVowelTemplates(VOWEL_TEMPLATES[v]);
    assert.equal(r.applied, false, `a /${v}/ hold must not move /æ/ (d² ${r.d2})`);
    assert.equal(r.reason, 'implausible');
    assert.equal(r.templates, VOWEL_TEMPLATES);
  }
  for (const m of [null, undefined, [], [0, 1.2]]) {
    const r = adaptVowelTemplates(m);
    assert.equal(r.applied, false);
    assert.equal(r.templates, VOWEL_TEMPLATES);
  }
});
