import { clamp01, pitchHzToLogPosition } from './dsp-utils.js';
import { measuredPitch, measuredResonance } from './live-feedback.js';
import { approach } from './voice-scene.js';

export function colorMode(value) {
  if (value === 'gender' || value === 'blend') return 'blend';
  return value === 'resonance' ? value : 'pitch';
}

// Position on the displayed meter is the only input. In particular a
// different practice prompt cannot change the color of the same sound.
export function colorPosition(mode, a, now) {
  const pitch = measuredPitch(a, now);
  if (pitch == null) return null;
  const p = pitchHzToLogPosition(pitch, 50, 600);
  if (mode === 'pitch') return p;
  const res = measuredResonance(a, now);
  if (res == null) return null;
  return mode === 'resonance' ? clamp01(res) : (p + clamp01(res)) / 2;
}

export function meterHue(mode, position, alternate) {
  const t = clamp01(position);
  if (alternate) return t < 0.5 ? 220 - 60 * t : 190 - 270 * (t - 0.5);
  // HSL wraps past red into gold on the resonance ramp.
  return mode === 'resonance' ? 230 + t * 170 : 216 + t * 126;
}

// Easing belongs to the visualization. Silence fades saturation, never
// moves the ball color to a low, middle or high reading.
export function updateBallColor(scene, dt, now) {
  const mode = colorMode(scene.colorMode);
  const target = scene.calibrationWizard?.isWizardLoopActive ? null : colorPosition(mode, scene.analyzer, now);
  if (scene._colorMode !== mode) {
    scene._colorPosition = null;
    scene._colorStrength = 0;
    scene._colorMode = mode;
  }
  const strength = approach(scene._colorStrength || 0, target == null ? 0 : 1, 10, dt);
  scene._colorStrength = strength;
  if (target != null) scene._colorPosition = approach(scene._colorPosition ?? target, target, 13, dt);
  else if (strength < 0.02) scene._colorPosition = null;
  if (scene._colorPosition != null) {
    scene.ballHue = meterHue(mode, scene._colorPosition, scene.colorblindMode);
  }
  scene.ballSat = 9 + strength * (49 + scene.prosodyScore * 42);
  scene.ballLit = scene.colorblindMode
    ? 48 + 14 * scene.prosodyScore + 17 * (scene._colorPosition ?? 0.5)
    : 58 + scene.prosodyScore * 10;
}
