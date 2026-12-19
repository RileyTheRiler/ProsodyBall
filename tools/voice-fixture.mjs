// A deterministic source–filter stress test. Parameters are engineering
// perturbations, not models of particular speakers or clinical diagnoses.
import { klattResonator } from './synth-vowel.mjs';

export const epsilonPoles = [530, 1840, 2480, 3520, 4500];
export function voiceFixture({
  rate = 22050, seconds = 1.6, hz = 180, oq = 0.65, aspiration = 0,
  jitter = 0, shimmer = 0, humSnr = Infinity, pause = 0, level = -24, seed = 9248,
} = {}) {
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648) - 1;
  const count = Math.round(rate * seconds);
  let phase = 0, step = hz / rate, gain = 1, previous = 0;
  let voice = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const t = phase / oq;
    const flow = gain * (t < 2/3 ? (1 - Math.cos(1.5 * Math.PI * t)) / 2
      : t < 1 ? Math.cos(1.5 * Math.PI * (t - 2/3)) : 0);
    // Rosenberg pulse, radiation and additive airflow noise during opening.
    voice[i] = flow - previous + aspiration * flow * random();
    previous = flow;
    if ((phase += step) >= 1) {
      phase -= 1;
      gain = 1 + shimmer * random();
      step = hz / (rate * (1 + jitter * random()));
    }
  }
  epsilonPoles.forEach((pole, i) => {
    voice = klattResonator(voice, pole, [70, 100, 130, 160, 200][i], rate);
  });
  const rms = x => Math.sqrt(x.reduce((s, y) => s + y*y, 0) / x.length);
  const amp = 10 ** (level / 20);
  const leading = Math.round(pause * rate);
  let fan = 0;
  const mix = Float32Array.from({ length: count + leading }, (_, i) => {
    fan += (random() - fan) * 0.025;
    const t = 120 * Math.PI * i / rate;
    return Math.sin(t) + 0.3 * Math.sin(2*t) + 0.12 * Math.sin(3*t) + 2 * fan;
  });
  const voiceGain = amp / rms(voice), noiseGain = amp * 10 ** (-humSnr/20) / rms(mix);
  return mix.map((v, i) => v * noiseGain + (i < leading ? 0 : voice[i - leading] * voiceGain));
}
