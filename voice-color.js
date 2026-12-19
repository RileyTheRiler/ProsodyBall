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

const neutral = [[145,127,255], [64,217,207], [255,187,76]];
const accessible = [[59,120,216], [214,236,255], [242,204,75]];

// Interpolate directly in sRGB. Passing through gray between pale blue
// and yellow avoids the green intermediate produced by rotating hue.
export function meterRGB(position, alternate) {
  const t = clamp01(position);
  const stops = alternate ? accessible : neutral;
  if (alternate && t > .5 && t < .6) {
    const u = (t-.5)*10;
    return stops[1].map(v => v + (234 - v)*u);
  }
  const index = t < .5 ? 0 : 1;
  const u = alternate && index ? Math.max(0, (t-.6)/.4) : 2*t-index;
  return stops[index+1].map((v,i) => {
    const start = alternate && index && t >= .6 ? 234 : stops[index][i];
    return start + (v-start)*u;
  });
}

// CSS and canvas share the same stops, including the neutral transition
// in the blue and yellow palette.
export function meterGradient(alternate) {
  const positions = alternate ? [0, 0.5, 0.6, 1] : [0, 0.5, 1];
  const stops = positions.map(t => 'rgb(' + meterRGB(t, alternate).join(',') + ') ' + (100 * t) + '%');
  return 'linear-gradient(90deg, ' + stops.join(', ') + ')';
}

export function meterColor(position, alternate, alpha = 1, strength = 1, shade = 0) {
  const rgb = meterRGB(position, alternate).map(v => {
    const channel = 159 + strength*(v - 159);
    return Math.round(channel + Math.abs(shade) * ((shade > 0 ? 255 : 0) - channel));
  });
  return 'rgba(' + rgb.join(',') + ',' + alpha + ')';
}

// Translate to the hue channel for hardware that only accepts HSL.
export function meterHue(mode, position, alternate) {
  const [r,g,b] = meterRGB(position, alternate);
  const max = Math.max(r,g,b), d = max - Math.min(r,g,b);
  if (d < 1e-5) return 48;
  const h = max === r ? (g-b)/d : max === g ? 2+(b-r)/d : 4+(r-g)/d;
  return (h*60+360)%360;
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
  const express = scene.stageMode === 'bounce' && !scene.colorblindMode;
  scene.ballSat = 9 + strength * (express ? 49 + scene.prosodyScore * 42 : 80);
  scene.ballLit = express ? 58 + scene.prosodyScore * 10 : 63;
}
