import { measuredResonance } from './live-feedback.js';
import { fitFormantScale } from './dsp-utils.js';
import { VowelBaseline, vowelReferencedReading } from './resonance-metric.js';
import { holdCaution, showMeasurements, spacingDirection, spacingMessage } from './hold-comparison.js';

const HOLD_SECONDS = 2;
const MAX_PITCH_SHIFT = 2;
const pitchDistance = (x, y) => Math.abs(12 * Math.log2(x / y));

function steady(a) {
  const peaks = a.canonicalAccepted;
  return measuredResonance(a) != null && a.frameValid && !a.rhoticFrame &&
    a.canonicalSteadiness >= 0.5 && Array.isArray(peaks) && peaks.length >= 3 &&
    peaks.slice(0, 3).every((f, i) => Number.isFinite(f) && f >= 90 && f <= 7000 && (!i || f > peaks[i - 1]));
}

function summary(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const at = fraction => {
    const index = fraction * (sorted.length - 1);
    const base = Math.floor(index);
    return sorted[base] + (sorted[Math.ceil(index)] - sorted[base]) * (index - base);
  };
  return { low: at(0.25), median: at(0.5), high: at(0.75) };
}

// Compare like with like. In particular, an occasional F4 cannot change
// the fit used for the entire hold. Retain only summaries after the hold.
function summarizeSlots(rows, count) {
  const baseline = new VowelBaseline();
  const frames = rows.map(row => row.slice(0, count));
  baseline.add('ref', frames);
  const peaks = baseline.entries.ref.logs.map(x => x == null ? 0 : Math.exp(x));
  const spacing = summary(frames.map(row => fitFormantScale(row).deltaF));
  return { peaks, spacing, baseline };
}

function summarizeHold(rows, pitches) {
  const pitch = summary(pitches);
  if (pitchDistance(pitch.high, pitch.low) > MAX_PITCH_SHIFT) return null;
  // Reject a changing sound even if the pitch stayed constant. These are
  // practice checks on the middle half of each hold, not vowel recognition.
  for (const i of [0, 1, 2]) {
    const values = summary(rows.map(row => row[i]));
    if (values.high / values.low > 1.15) return null;
  }
  const full = rows.filter(row => row[3] > row[2] && row[3] <= 7000);
  return {
    pitch: pitch.median,
    three: summarizeSlots(rows, 3),
    four: full.length >= 0.6 * rows.length ? summarizeSlots(full, 4) : null,
  };
}

function comparison(ref, peaks, spacing) {
  const shift = vowelReferencedReading(peaks, 'ref', 1, ref.baseline);
  if (!shift) return null;
  const change = spacing.median - ref.spacing.median;
  const direction = spacingDirection(ref.spacing, spacing);
  return {
    direction, change, count: shift.count,
    f2: peaks[1] - ref.peaks[1], cents: shift.cents,
    from: ref.spacing.median, to: spacing.median,
  };
}

function numbers(result) {
  return 'Spacing ' + signed(result.change) + ' Hz · F2 ' + signed(result.f2) +
    ' Hz · Shift ' + signed(result.cents) + ' cents';
}

function differences(result) {
  return [
    ['Spacing change', signed(result.change) + ' Hz'],
    ['F2 change', signed(result.f2) + ' Hz'],
    ['Shift (F1–F' + result.count + ')', signed(result.cents) + ' cents'],
  ];
}

export class VowelDrill {
  constructor() { this.reset(); }

  reset() {
    this.reference = this.result = this.context = this.ceiling = null;
    this._endHold('');
  }

  get active() { return this.capturing || !!this.reference; }
  get pitch() { return this.reference?.pitch ?? null; }

  _clearFrames() {
    this.frames = [];
    this.pitches = [];
    this.elapsed = this.gap = this.duration = 0;
    this.epoch = null;
  }

  _endHold(message) {
    this._clearFrames();
    this.wait = 0;
    this.capturing = false;
    this.message = message;
    this.hint = '';
    if (!this.reference) this.context = this.ceiling = null;
  }

  start(a) {
    this.reset();
    if (a.feedbackPaused) return this._endHold('Finish playback before starting a hold.');
    this.context = a.audioCtx;
    this.ceiling = a.lpcCeilingHz;
    this.capturing = true;
  }

  compare(a) {
    if (!this.reference || this.capturing) return;
    if (!this._sameInput(a)) return this.reset();
    if (a.feedbackPaused) return this._endHold('Finish playback before starting a hold.');
    this._endHold('');
    this.capturing = true;
  }

  cancel() {
    if (this.capturing) this._endHold(this.reference ? 'Comparison canceled. Your baseline is ready.' : 'Hold canceled.');
  }

  _sameInput(a) {
    return this.context === a.audioCtx && this.ceiling === a.lpcCeilingHz;
  }

  sample(a, dt) {
    if (!this.active) return;
    if (!this._sameInput(a)) return this.reset();
    if (a.feedbackPaused) return this.cancel();
    if (!this.capturing || !(dt > 0 && Number.isFinite(dt))) return;
    this.wait += dt;
    if (this.wait > 12) return this._endHold('No clear hold yet. Rest and try again when ready.');
    if (this.epoch !== a.resonanceEpoch || dt > 0.15 || a.inputClipped) this._clearFrames();
    this.epoch = a.resonanceEpoch;
    if (this.elapsed) this.duration += dt;
    const ready = steady(a);
    const changed = ready && this.reference && pitchDistance(a.lastPitch, this.pitch) > MAX_PITCH_SHIFT;
    if (!ready || changed) {
      this.hint = changed ? 'Pitch has changed. Try the baseline pitch if comfortable.' :
        a.inputClipped ? 'Move a little farther from the microphone.' : 'Waiting for a steady sound.';
      this.gap += dt;
      if (this.gap > 0.15 || changed) this._clearFrames();
      return;
    }
    this.hint = '';
    this.gap = 0;
    if (!this.elapsed) this.duration = dt;
    this.frames.push(a.canonicalAccepted.slice(0, 4));
    this.pitches.push(a.lastPitch);
    this.elapsed += Math.min(0.05, dt);
    if (this.elapsed + 1e-9 < HOLD_SECONDS) return;
    const hold = this.elapsed >= 0.75 * this.duration ? summarizeHold(this.frames, this.pitches) : null;
    if (!hold) return this._endHold('The sound varied during that hold. Rest, then try one steady vowel.');
    if (!this.reference) {
      this.reference = hold;
      this._endHold('Baseline ready. Repeat the same vowel at a similar pitch.');
      return;
    }
    const slots = this.reference.four && hold.four ? 'four' : 'three';
    const next = comparison(this.reference[slots], hold[slots].peaks, hold[slots].spacing);
    if (!next) return this._endHold('Too few matching formants. Rest and try again when ready.');
    this.result = { ...next, pitch: hold.pitch };
    this._endHold('');
  }

  live(a) {
    if (!this.reference || !steady(a) || !this._sameInput(a)) return null;
    if (pitchDistance(a.lastPitch, this.pitch) > MAX_PITCH_SHIFT) return null;
    const peaks = a.canonicalAccepted;
    const full = this.reference.four && peaks[3] > peaks[2] && peaks[3] <= 7000;
    const ref = full ? this.reference.four : this.reference.three;
    const current = peaks.slice(0, full ? 4 : 3);
    const hz = fitFormantScale(current).deltaF;
    return comparison(ref, current, { low: hz, high: hz, median: hz });
  }

  describe(a) {
    if (this.capturing) return this.hint || 'Hold one comfortable vowel · ' +
      Math.max(0, HOLD_SECONDS - this.elapsed).toFixed(1) + ' s left';
    if (this.result) return numbers(this.result);
    if (!this.reference) {
      if (this.message) return this.message;
      if (a.resonanceVowelCents == null) return 'Choose any vowel in any language.';
      return 'Estimated /' + a.resonanceVowelId + '/ vs setup · ' + signed(a.resonanceVowelCents) + ' cents';
    }
    const result = this.live(a);
    if (result) return numbers(result);
    if (steady(a)) return 'Pitch has changed. Repeat at a similar pitch or set a new comfortable baseline.';
    return 'Baseline ready. Repeat the same vowel at a similar pitch.';
  }
}

// Keep the live region quiet while a person is speaking. Announce actions
// and completions, with changing numbers and countdowns in separate nodes.
export function bindVowelDrill(panel, analyzer) {
  const drill = new VowelDrill();
  const find = name => panel.querySelector('#vowel' + name);
  const primary = find('Capture'), clear = find('Clear'), status = find('Status');
  const progress = find('Progress'), change = find('Change'), result = find('Result');
  const details = find('Numbers'), values = find('Values'), summary = find('Summary');
  const caution = find('Caution'), title = find('ResultTitle');
  const set = (node, value) => { if (node.textContent !== value) node.textContent = value; };

  function render(showLive = true) {
    if (drill.active && !drill._sameInput(analyzer)) drill.reset();
    const { reference, capturing, result: last } = drill;
    set(primary, capturing ? 'Cancel hold' : last ? 'Compare again' : reference ? 'Compare a second hold' : 'Set baseline');
    clear.hidden = !reference || capturing;
    progress.hidden = !capturing;
    progress.value = Math.min(HOLD_SECONDS, drill.elapsed);
    const action = reference ? 'Repeat your vowel for two seconds.' : 'Hold your vowel for two seconds.';
    const feedback = capturing ? action : drill.message;
    status.classList.toggle('sr-only', !feedback);
    set(status, feedback || (last ? 'Comparison complete. ' + spacingMessage(last.direction) : ''));
    result.hidden = !last;
    set(title, capturing || drill.message ? 'Previous comparison' : 'Your comparison');
    set(summary, last ? spacingMessage(last.direction) : '');
    set(caution, last ? holdCaution(drill.pitch, last.pitch) : '');

    let live = '', rows = [];
    if (capturing) live = drill.describe(analyzer);
    if (last) {
      rows = [
        ['Median spacing', Math.round(last.from) + ' → ' + Math.round(last.to) + ' Hz'],
        ['Pitch', Math.round(drill.pitch) + ' → ' + Math.round(last.pitch) + ' Hz'],
        ...differences(last),
      ];
    } else if (reference) {
      const now = !capturing && showLive && drill.live(analyzer);
      rows = [['Baseline pitch', Math.round(drill.pitch) + ' Hz']];
      if (now) {
        const position = { overlap: 'near', close: 'near', higher: 'above', lower: 'below' };
        live = 'Live spacing is ' + position[now.direction] + ' your baseline.';
        rows.push(...differences(now));
      } else if (!capturing && showLive && steady(analyzer)) live = drill.describe(analyzer);
    } else if (!capturing && showLive && !drill.message && analyzer.resonanceVowelCents != null) {
      rows = [['Estimated /' + analyzer.resonanceVowelId + '/ vs setup', signed(analyzer.resonanceVowelCents) + ' cents']];
    }
    set(change, live);
    change.hidden = !live;
    showMeasurements(values, rows);
    details.hidden = !rows.length;
    if (!rows.length && !capturing) details.open = false;
  }
  const cancel = () => {
    drill.cancel();
    render(false);
  };
  const reset = () => {
    drill.reset();
    render(false);
  };
  primary.addEventListener('click', () => {
    if (drill.capturing) drill.cancel();
    else if (drill.reference) drill.compare(analyzer);
    else drill.start(analyzer);
    render();
  });
  clear.addEventListener('click', () => {
    reset();
    primary.focus({ preventScroll: true });
  });
  panel.addEventListener('toggle', () => {
    if (panel.open) render();
    else cancel();
  });
  return { render, reset, cancel, sample: (a, dt) => drill.sample(a, dt) };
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
