// Electrical line plus a reproducible pink background. All levels are
// relative to the amplitude (peak, not RMS) of the sinusoid.
import { gaussianNoise } from './frame-validity.mjs';

export function mainsNoise(length, rate, hz, seed, {
  gain = 1, level = 0.3, second = 0.12, third = 0.08, drift = 0.002,
} = {}) {
  const x = gaussianNoise(length, gain * level, seed, 'pink');
  let phase = 0.1 * seed;
  for (let i = 0; i < length; i++) {
    phase += 2 * Math.PI * hz * (1 + drift * Math.sin(i * 2 * Math.PI / rate)) / rate;
    x[i] += gain * (Math.sin(phase) + second * Math.sin(2 * phase) + third * Math.cos(3 * phase));
  }
  return x;
}

export function mixMains(signal, rate, hz, seed, snrDb) {
  const meanPower = samples => samples.reduce((sum, v) => sum + v * v, 0) / samples.length;
  const noise = mainsNoise(signal.length, rate, hz, seed);
  const gain = Math.sqrt(meanPower(signal) / meanPower(noise)) / (10 ** (snrDb / 20));
  return {
    signal: signal.map((v, i) => v + gain * noise[i]),
    calibrationNoise: mainsNoise(signal.length, rate, hz, seed + 1009, { gain }),
  };
}
