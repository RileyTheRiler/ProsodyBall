import { measuredResonance } from './live-feedback.js';
import { fitFormantScale } from './dsp-utils.js';
import { VowelBaseline, vowelReferencedReading } from './resonance-metric.js';

function steady(a) {
  return measuredResonance(a) != null && a.frameValid && !a.rhoticFrame &&
    a.canonicalSteadiness >= 0.5 && a.canonicalAccepted.slice(0, 3).every(f => f > 0);
}

export class VowelDrill {
  constructor() { this.reset(); }

  reset() {
    this.active = false;
    this.reference = this.context = null;
    this.frames = [];
    this.pitches = [];
    this.pitch = null;
    this.elapsed = this.gap = this.wait = 0;
    this.message = '';
  }

  start(a) {
    this.reset();
    this.context = a.audioCtx;
    this.ceiling = a.lpcCeilingHz;
    this.active = true;
  }

  sample(a, dt) {
    if (!this.active) return;
    if (this.context !== a.audioCtx || this.ceiling !== a.lpcCeilingHz) return this.reset();
    if (this.reference) return;
    this.wait += dt;
    if (this.wait > 12) {
      this.reset();
      this.message = 'No clear hold yet. Rest and try again when ready.';
      return;
    }
    if (!steady(a)) {
      this.gap += dt;
      if (this.gap > 0.15) {
        this.elapsed = 0;
        this.frames.length = this.pitches.length = 0;
      }
      return;
    }
    this.gap = 0;
    this.frames.push(a.canonicalAccepted.slice());
    this.pitches.push(a.lastPitch);
    this.elapsed += Math.min(0.05, dt);
    if (this.elapsed < 2) return;
    const baseline = new VowelBaseline();
    baseline.add('ref', this.frames);
    this.pitch = this.pitches.sort((a,b) => a-b)[this.pitches.length >> 1];
    this.frames.length = this.pitches.length = 0;
    this.reference = baseline;
  }

  describe(a) {
    if (!this.active) {
      if (this.message) return this.message;
      if (a.resonanceVowelCents == null) return 'Choose any vowel in any language.';
      return 'Estimated /' + a.resonanceVowelId + '/ vs setup · ' + signed(a.resonanceVowelCents) + ' cents';
    }
    if (!this.reference) return 'Hold one comfortable vowel · ' + (2 - this.elapsed).toFixed(1) + ' s left';
    if (!steady(a)) return 'Baseline ready. Repeat the same vowel at a similar pitch.';
    if (Math.abs(12 * Math.log2(a.lastPitch / this.pitch)) > 2) {
      return 'Pitch has changed. Repeat at a similar pitch or set a new comfortable baseline.';
    }
    const current = a.canonicalAccepted;
    const match = vowelReferencedReading(current, 'ref', 1, this.reference);
    if (!match) return 'Waiting for a clear reading';
    // Fit the same slots on both sides, even if F4 appears or disappears.
    const ref = this.reference.entries.ref.logs.map((x, i) => x != null && current[i] > 0 ? Math.exp(x) : 0);
    const diff = fitFormantScale(current.map((x, i) => ref[i] ? x : 0)).deltaF - fitFormantScale(ref).deltaF;
    return 'Spacing ' + signed(diff) + ' Hz · F2 ' + signed(current[1] - ref[1]) + ' Hz · Shift ' + signed(match.cents) + ' cents';
  }
}

function signed(n) { return (Math.round(n) > 0 ? '+' : '') + Math.round(n); }

// Levinson-Durbin here uses A(z) = 1 − Σ a[k] z^(−k).
export function envelopeDb(coefficients, frequency, sampleRate) {
  const omega = 2 * Math.PI * frequency / sampleRate;
  let re = 1, im = 0;
  for (let k = 1; k < coefficients.length; k++) {
    re -= coefficients[k] * Math.cos(omega * k);
    im += coefficients[k] * Math.sin(omega * k);
  }
  return -10 * Math.log10(Math.max(1e-12, re * re + im * im));
}

export function drawEnvelope(canvas, a) {
  const width = canvas.width, height = canvas.height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  const model = a._lpcCache;
  const usable = measuredResonance(a) != null && a._lpcCacheFrame === a._resFrameSeq &&
    model?.converged && model.coefficients && a.frequencyData?.length;
  if (!usable) return 'Waiting for a clear vowel';
  const maxHz = Math.min(model.ceilingHz, model.modelRate / 2, 5000);
  const step = a.audioCtx.sampleRate / (2 * a.frequencyData.length);
  const envelope = Array.from({length: 241}, (_, i) => envelopeDb(model.coefficients, maxHz * i / 240, model.modelRate));
  const top = Math.max(...envelope);
  const lines = [];
  for (let hz = a.lastPitch; hz < maxHz; hz += a.lastPitch) {
    const db = a.frequencyData[Math.round(hz / step)];
    if (Number.isFinite(db)) lines.push({ hz, db });
  }
  const peak = Math.max(...lines.map(p => p.db));
  ctx.strokeStyle = '#f8ca80';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (const p of lines) {
    const x = width * p.hz / maxHz;
    ctx.moveTo(x, height);
    ctx.lineTo(x, 4 + (height - 4) * (peak - p.db) / 60);
  }
  ctx.stroke();
  ctx.strokeStyle = '#79ecd4';
  ctx.lineWidth = 4;
  ctx.beginPath();
  envelope.forEach((db, i) => ctx.lineTo(width * i / 240, 4 + (height - 4) * (top - db) / 60));
  ctx.stroke();
  return '0–' + maxHz + ' Hz · F0 ' + Math.round(a.lastPitch) + ' Hz · ' +
    a.canonicalAccepted.map((f, i) => f > 0 ? 'F' + (i + 1) + ' ' + Math.round(f) + ' Hz' : '').filter(Boolean).join(' · ');
}
