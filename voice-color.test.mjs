import test from 'node:test';
import assert from 'node:assert/strict';
import { colorMode, colorPosition, meterGradient, meterHue, meterRGB, updateBallColor } from './voice-color.js';
import { pitchAxis } from './meter-charts.js';

const clean = { lastPitch: 150, pitchConfidence: 0.9, resonancePresent: true, resonanceControl: 0.8 };
const scene = extra => ({ analyzer: { ...clean }, prosodyScore: 0.6, ...extra });

test('saved color choices are understood, including the former multi-cue preference', () => {
  assert.equal(colorMode('gender'), 'blend');
  for (const mode of ['pitch', 'blend', 'resonance']) assert.equal(colorMode(mode), mode);
  for (const mode of [null, undefined, 'wrong']) assert.equal(colorMode(mode), 'pitch');
});

test('color uses measured marker positions including zero', () => {
  const pitch = pitchAxis(clean.lastPitch);
  assert.equal(colorPosition('pitch', clean), pitch);
  assert.equal(colorPosition('resonance', clean), 0.8);
  assert.equal(colorPosition('blend', clean), (pitch + 0.8) / 2);
  assert.equal(colorPosition('resonance', { ...clean, resonanceControl: 0 }), 0);
  for (const mode of ['resonance', 'blend']) {
    assert.equal(colorPosition(mode, { ...clean, resonanceHeld: true }), null);
    assert.equal(colorPosition(mode, { ...clean, resonancePresent: false }), null);
  }
  assert.equal(colorPosition('pitch', { ...clean, resonanceHeld: true }), pitch);
});

test('calibration, pauses and stale or clipped frames cannot drive a color', () => {
  for (const mode of ['pitch', 'resonance', 'blend']) {
    const g = scene({ colorMode: mode });
    updateBallColor(g, 1, 1000);
    const hue = g.ballHue;
    assert.ok(g.ballSat > 70);
    for (const changes of [{ lastPitch: 0 }, { lastAnalysisAt: 0 }, { isSpeechFrame: false },
      { inputClipped: true }, { feedbackPaused: true }, { waitingForRoomCheck: true }]) {
      assert.equal(colorPosition(mode, { ...clean, ...changes }, 1000), null);
    }
    g.calibrationWizard = { isWizardLoopActive: true };
    updateBallColor(g, 1, 2000);
    assert.equal(g.ballHue, hue);
    assert.ok(g.ballSat < 10);
    assert.equal(g._colorPosition, null);
  }
});

test('changing exercise or frame rate cannot change the mix', () => {
  for (const goalMode of ['feminization', 'masculinization', 'explore']) {
    for (const fps of [24, 60, 144]) {
      const g = scene({ goalMode, colorMode: 'blend' });
      for (let i = 0; i < fps; i++) updateBallColor(g, 1 / fps, 1000);
      assert.ok(Math.abs(g.ballHue - meterHue('blend', (pitchAxis(150) + 0.8) / 2)) < 1e-6);
      assert.ok(Math.abs(g._colorStrength - (1 - Math.exp(-10))) < 1e-6);
    }
  }
});

test('both meter bars use the ball colors at each interpolation stop', () => {
  for (const alt of [false, true]) {
    const css = meterGradient(alt);
    for (const t of alt ? [0, 0.5, 0.6, 1] : [0, 0.5, 1]) {
      assert.ok(css.includes('rgb(' + meterRGB(t, alt).join(',') + ') ' + (100 * t) + '%'));
    }
  }
});

test('sRGB ramps are continuous and the alternate has no green segment', () => {
  for (const alt of [true, false]) {
    let prior = meterRGB(0, alt);
    for (let i = 1; i <= 1000; i++) {
      const rgb = meterRGB(i/1000, alt);
      assert.ok(rgb.every((x,j) => Math.abs(x - prior[j]) < 0.45));
      if (alt) assert.ok(rgb[1] <= Math.max(rgb[0],rgb[2]));
      prior = rgb;
    }
  }
  assert.deepEqual(meterRGB(0, true), [59,120,216]);
  assert.deepEqual(meterRGB(1, true), [242,204,75]);
});
