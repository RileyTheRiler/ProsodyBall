// The ball eases between frames for readability. Use the latest accepted
// measurement for indicators and alerts so easing never invents a value.
const FRAME_TTL_MS = 150;

export function inputIsCurrent(a, now = performance.now()) {
  return !!a && !a.feedbackPaused && !a.inputClipped && !a.waitingForRoomCheck &&
    a.isSpeechFrame !== false && (!a.audioCtx?.state || a.audioCtx.state === 'running') &&
    (a.lastAnalysisAt == null || now - a.lastAnalysisAt <= FRAME_TTL_MS);
}

export function measuredPitch(a, now) {
  if (!inputIsCurrent(a, now) || !(a.pitchConfidence > 0.35)) return null;
  return Number.isFinite(a.lastPitch) && a.lastPitch > 0 ? a.lastPitch : null;
}

export function measuredResonance(a, now) {
  if (measuredPitch(a, now) == null || !a.resonancePresent || a.resonanceHeld) return null;
  return Number.isFinite(a.resonanceControl) ? a.resonanceControl : null;
}

// These values are in the same units as the stored thresholds. In particular,
// a zero energy reading can be valid on a sustained vowel as the level adapts.
export function alertValue(a, metric, now = performance.now()) {
  const pitch = measuredPitch(a, now);
  if (metric === 'pitch') return pitch;
  if (metric === 'resonance') {
    const value = measuredResonance(a, now);
    return value == null ? null : value * 100;
  }
  // A consonant may be unvoiced. Require recent voicing in that case to
  // avoid buzzing at room noise or at stale samples during a pause.
  if (pitch == null && !(metric === 'articulation' && inputIsCurrent(a, now) &&
      now - a.lastVoicedAt <= 180 && a.metrics.energy > 0.05)) return null;
  if (!['energy', 'vowel', 'bounce', 'articulation'].includes(metric)) return null;
  const value = a.metrics[metric];
  return Number.isFinite(value) ? value * 100 : null;
}

export function roomCheckMessage(result, analyzer) {
  if (analyzer.roomContaminated || analyzer.noiseCalibrationSpeechSuspected) {
    return 'Try the room check again in quiet';
  }
  switch (result?.outcome) {
    case 'completed': return 'Room check complete';
    case 'incomplete': return 'Room check incomplete · retry in Settings';
    case 'cancelled': return 'Room check cancelled';
    case 'partial': return 'Room checked · try a steady vowel';
    case 'skipped': return 'Room check skipped · retry in Settings';
    default: return '';
  }
}

// Keep the guidance steady during natural gaps. These short timers only
// affect the text, never the numbers, alerts, or any saved measurements.
export class LiveGuidance {
  constructor() {
    this.lastVoice = this.lastResonance = this.lastClip = -Infinity;
    this.message = '';
    this.messageUntil = 0;
    this.pitchOnlySince = null;
  }

  note(message, now = performance.now()) {
    this.message = message;
    this.messageUntil = now + 2800;
  }

  read(a, { now = performance.now(), lowTrust = false, delay = false } = {}) {
    const file = !!a.audioElement;
    const source = file ? 'File' : a.isPhoneMic ? 'Phone' : 'Mic';
    if (a.feedbackPaused) {
      this.lastVoice = this.lastResonance = this.lastClip = -Infinity;
      this.pitchOnlySince = null;
      return { source, state: 'paused', text: 'Playback · live feedback paused' };
    }
    if (a.audioCtx?.state && a.audioCtx.state !== 'running') {
      return { source, state: 'paused', text: 'Audio paused', resume: true };
    }
    if (a.waitingForRoomCheck || !a.isCalibrated) {
      return { source, state: 'listening', text: 'Checking room sound' };
    }
    if (a.lastAnalysisAt != null && now - a.lastAnalysisAt > 900) {
      return { source, state: 'warning', text: file ? 'Audio interrupted' : 'Input interrupted · check mic' };
    }
    if (a.inputClipped) this.lastClip = now;
    if (measuredPitch(a, now) != null) this.lastVoice = now;
    if (measuredResonance(a, now) != null) this.lastResonance = now;
    const voiced = now - this.lastVoice < 720;
    const hasRecentEstimate = now - this.lastResonance < 550;
    if (!voiced || hasRecentEstimate) this.pitchOnlySince = null;
    else this.pitchOnlySince ??= now;

    if (now - this.lastClip < 1500) {
      return { source, state: 'warning', text: file ? 'Clipping in this file' : 'Clipping · move back a little' };
    }
    if (lowTrust && voiced) {
      const text = file ? 'Noise may affect readings' :
        delay ? 'Try headphones for audio delay' : 'Noisy input · try a closer mic';
      return { source, state: 'warning', text };
    }
    if (this.message && now < this.messageUntil) {
      return { source, state: 'note', text: this.message };
    }
    if (!voiced) {
      return { source, state: 'listening', text: file ? 'Waiting for voice' : 'Listening · try a comfortable “eh”' };
    }
    if (this.pitchOnlySince != null && now - this.pitchOnlySince > 1100) {
      const text = file ? 'Pitch only · no clear resonance' : now - this.pitchOnlySince > 6000
        ? 'Pitch only · record a take to review' : 'Pitch only · try a steady “eh”';
      return { source, state: 'pitch', text };
    }
    return { source, state: 'voice', text: file ? 'Following the recording' : 'Following your voice' };
  }
}
