// Replay the sample-clock path with the same temporal smoothing and
// Blackman windows as audio-capture.js. No wall clock, permissions or UI.
import { Spectrum } from '../audio-spectrum.js';

// Approximate the Web Audio 2 kHz high-pass for the consonant branch only.
// Pitch, formant spectrum and LPC always get the original full-band audio.
function highPass2k(samples, sampleRate) {
  const omega = 2 * Math.PI * 2000 / sampleRate;
  const alpha = Math.sin(omega) / (2 * 10 ** (1 / 20));
  const b = (1 + Math.cos(omega)) / 2;
  const a = -2 * Math.cos(omega);
  const filtered = new Float32Array(samples.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = (b * (x - 2 * x1 + x2) - a * y1 - (1 - alpha) * y2) / (1 + alpha);
    filtered[i] = y;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
  }
  return filtered;
}

export function createCaptureReplay(analyzer) {
  const main = new Spectrum(4096), high = new Spectrum(1024);
  const energy = main.view(analyzer.analyser.smoothingTimeConstant, analyzer.frequencyData);
  const formants = main.view(analyzer.analyserFormant.smoothingTimeConstant, analyzer.formantFreqData);
  const consonants = high.view(analyzer.analyserHF.smoothingTimeConstant, analyzer.hfFrequencyData);
  const sampleRate = analyzer.audioCtx.sampleRate;
  let input, filtered, elapsed = 0;
  analyzer.capture = { close() {} };
  return (signal, start, dt) => {
    if (signal !== input) {
      input = signal;
      filtered = highPass2k(input, sampleRate);
    }
    analyzer.timeDomainData.set(signal.subarray(start, start + 4096));
    main.transform(signal, start);
    high.transform(filtered, start + 3072);
    energy();
    formants();
    consonants();
    elapsed += dt;
    analyzer._analyzeFrame(dt, elapsed, main.magnitude);
  };
}
