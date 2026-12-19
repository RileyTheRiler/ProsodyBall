/**
 * Delayed Auditory Feedback (DAF) — native Web Audio delay line.
 *
 * Graph:  source → input → DelayNode → highpass → limiter → gain → destination
 *
 * Why a DelayNode and not a JS buffer loop
 * ----------------------------------------
 * The original implementation polled an AnalyserNode on a `setInterval` and
 * re-scheduled each 512-sample window as its own AudioBufferSourceNode. That
 * crackled by construction, for three independent reasons:
 *
 *  1. `getFloatTimeDomainData()` returns the most recent `fftSize` samples *at
 *     the moment of the call*. `setInterval` has no sample-accurate timing, so
 *     consecutive reads overlapped (repeating audio) or skipped (dropping it).
 *     Every seam was a step discontinuity in the waveform — an audible click,
 *     ~90 times a second at 512 samples / 48 kHz.
 *  2. The poll period was `Math.round(1000 * 512 / 48000)` = 11 ms, but a
 *     512-sample chunk only holds 10.67 ms of audio. The loop consumed audio
 *     ~3% slower than it arrived, so it shed samples regardless of timer jitter.
 *  3. Playback time advanced by exact chunk duration while chunks arrived on
 *     the slower wall clock, so the scheduler ran dry, tripped the
 *     `nextPlayTime < currentTime` guard, and hard-reset — a gap plus a phase
 *     jump, continuously.
 *
 * It also mixed two unrelated clocks (`performance.now()` for capture,
 * `audioCtx.currentTime` for playback), which drift apart over a session.
 *
 * A DelayNode has none of these failure modes: it is sample-continuous by
 * definition, runs on the audio rendering thread, and cannot be starved by
 * main-thread jank (GC pauses, layout, the render loop).
 */

export const DAF_MAX_DELAY_SEC = 0.5;      // DelayNode capacity; UI tops out at 200 ms, headroom to spare
export const DAF_OUTPUT_GAIN = 0.3;        // Playback level of the delayed voice
export const DAF_FADE_SEC = 0.02;          // Gain fade in/out so enable/disable doesn't click
export const DAF_DELAY_GLIDE_SEC = 0.08;   // Glide when the delay slider moves (brief pitch bend, not a click)
export const DAF_FILTER_ON_HZ = 150;       // Highpass corner when "cut bass" is on
export const DAF_FILTER_OFF_HZ = 20;       // Transparent for voice, still blocks DC/rumble that would eat headroom
export const DAF_FILTER_GLIDE_SEC = 0.03;  // Glide when toggling the bass cut

// A soft limiter sits before the output gain. autoGainControl defaults off in
// this app, so a hot mic plus 0.9 playback gain can drive the destination past
// full scale — and that hard clip is itself heard as crackle, entirely
// separately from any buffering problem.
export const DAF_LIMIT_THRESHOLD_DB = -6;
export const DAF_LIMIT_KNEE_DB = 4;
export const DAF_LIMIT_RATIO = 12;
export const DAF_LIMIT_ATTACK_SEC = 0.003;
export const DAF_LIMIT_RELEASE_SEC = 0.12;

// The browser estimates the output portion of the route. Input latency,
// Web Audio processing (including the limiter) and acoustic travel remain
// unknown. Output latency alone cannot identify a Bluetooth connection.
export const DAF_WIRELESS_LATENCY_MS = 40; // legacy flag for a relatively slow output
// Reference levels used in the timing examples, not treatment targets.
export const DAF_EFFECTIVE_MIN_MS = 50;
export const DAF_EFFECTIVE_MAX_MS = 200;

export function outputLatencyMs(audioCtx) {
  const secs = audioCtx?.outputLatency;
  if (typeof secs !== 'number' || !Number.isFinite(secs) || secs < 0) return null;
  return Math.round(secs * 1000);
}

export function describeEffectiveDelay(delayMs, measuredOutputMs) {
  const set = Number.isFinite(Number(delayMs)) ? Math.max(0, Math.round(Number(delayMs))) : 0;
  if (!Number.isFinite(measuredOutputMs) || measuredOutputMs < 0) {
    return {
      total: null, wireless: false, status: 'unknown',
      text: 'Set to ' + set + ' ms. This browser won’t report output latency. The actual delay may be longer, especially with Bluetooth.',
    };
  }

  const out = Math.round(measuredOutputMs);
  const total = set + out;
  const wireless = out >= DAF_WIRELESS_LATENCY_MS;
  const lead = set + ' ms set + about ' + out + ' ms reported output = ' + total
    + ' ms. Mic and processing delays are extra.';
  if (total > DAF_EFFECTIVE_MAX_MS) {
    const available = 5 * Math.floor((DAF_EFFECTIVE_MAX_MS - out) / 5);
    const suggestion = available <= 0
      ? ' Wired or USB-C headphones may reduce output delay.'
      : ' For a combined estimate up to ' + DAF_EFFECTIVE_MAX_MS + ' ms, choose ' + available + ' ms or less.';
    return { total, wireless, status: 'long', text: lead + suggestion };
  }
  if (total < DAF_EFFECTIVE_MIN_MS) {
    const setting = 5 * Math.ceil((DAF_EFFECTIVE_MIN_MS - out) / 5);
    return { total, wireless, status: 'short',
      text: lead + ' To try a combined estimate of at least 50 ms, choose ' + setting + ' ms or more.' };
  }
  return { total, wireless, status: 'good', text: lead };
}

export function supportsOutputSelection(audioCtx) {
  return typeof audioCtx?.setSinkId === 'function';
}

/**
 * Same capability, probed from the constructor prototype so it answers before
 * any context exists. The DAF panel can be opened before a session starts, and
 * asking a null context would report "unsupported" on a browser that supports
 * it perfectly well.
 */
export function browserSupportsOutputSelection(globalObj = globalThis) {
  const Ctor = globalObj?.AudioContext || globalObj?.webkitAudioContext;
  return typeof Ctor?.prototype?.setSinkId === 'function';
}

// Offer checks the user can try without guessing the active audio route.
export function diagnoseSilentOutput({
  canSelectSink = false,
  outputDeviceCount = 0,
  echoCancellation = false,
} = {}) {
  if (echoCancellation) {
    return {
      cause: 'echo-cancellation',
      canFix: true,
      text: 'Echo cancellation is on. Some devices may use call mode. Check your headphone output if the sound is missing.',
    };
  }

  if (canSelectSink && outputDeviceCount > 0) {
    return {
      cause: 'sink-selectable',
      canFix: true,
      text: 'Choose your headphones as the output before enabling monitoring.',
    };
  }

  if (canSelectSink) {
    return {
      cause: 'no-devices-listed',
      canFix: false,
      text: 'This browser can choose an output device, but the system is listing none. '
        + 'Reconnect the headphones, then reopen this panel.',
    };
  }

  return {
    cause: 'no-sink-control',
    canFix: false,
    text: 'Use your device settings to select headphones. Wired or USB-C headphones are another option if Bluetooth audio is missing.',
  };
}

/** setTargetAtTime reaches ~95% of target after 3 time constants. */
const timeConstant = (seconds) => seconds / 3;

export function clampDelaySeconds(delayMs) {
  const secs = (Number(delayMs) || 0) / 1000;
  if (!Number.isFinite(secs)) return 0;
  return Math.min(DAF_MAX_DELAY_SEC, Math.max(0, secs));
}

// Conservative feedback trip. Ordinary voiced sounds can exceed the
// median by 20 dB, so also require one *stationary*, dominant narrow line.
export class FeedbackGuard {
  since = null;
  peak = 0;
  observe(db, now) {
    let peak = 0, power = 0;
    for (let i = 0; i < db.length; ++i) {
      if (db[i] > db[peak]) peak = i;
      power += 10 ** (db[i] / 10);
    }
    let line = 0;
    for (let i = Math.max(0, peak - 2); i <= Math.min(db.length - 1, peak + 2); ++i)
      line += 10 ** (db[i] / 10);
    if (!(db[peak] > -48 && line > 0.85 * power && db[peak] > db.slice().sort()[db.length >> 1] + 20)) {
      this.since = null;
      return false;
    }
    if (this.since == null || Math.abs(peak - this.peak) > 1) {
      this.since = now;
      this.peak = peak;
    }
    return now - this.since >= .3;
  }
}

export class DafEngine {
  level = DAF_OUTPUT_GAIN;

  setLevel(value) {
    if (!Number.isFinite(value)) return;
    this.level = Math.max(0, Math.min(1, value));
    this.gain?.gain.setTargetAtTime(this.level, this.ctx.currentTime, timeConstant(DAF_FADE_SEC));
  }

  constructor({ delayMs = 75, bassFilter = false } = {}) {
    this.delayMs = delayMs;
    this.bassFilter = bassFilter;
    this.ctx = null;
    this.input = null;
    this.delay = null;
    this.filter = null;
    this.limiter = null;
    this.gain = null;
  }

  /** True while the delay line is live in the audio graph. */
  get active() {
    return !!this.delay;
  }

  /**
   * Build and connect the delay line. No-op if already running, or if the
   * caller has no context/source to tap.
   */
  start(audioCtx, sourceNode) {
    if (this.active || !audioCtx || !sourceNode) return false;

    const ctx = audioCtx;
    this.ctx = ctx;

    this.input = ctx.createGain();
    this.input.gain.value = 1;

    this.delay = ctx.createDelay(DAF_MAX_DELAY_SEC);
    this.delay.delayTime.value = clampDelaySeconds(this.delayMs);

    // The filter is always in the chain so toggling the bass cut is a parameter
    // glide rather than a graph teardown (which would drop audio mid-utterance).
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'highpass';
    this.filter.frequency.value = this.bassFilter ? DAF_FILTER_ON_HZ : DAF_FILTER_OFF_HZ;

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = DAF_LIMIT_THRESHOLD_DB;
    this.limiter.knee.value = DAF_LIMIT_KNEE_DB;
    this.limiter.ratio.value = DAF_LIMIT_RATIO;
    this.limiter.attack.value = DAF_LIMIT_ATTACK_SEC;
    this.limiter.release.value = DAF_LIMIT_RELEASE_SEC;

    this.gain = ctx.createGain();
    // Start silent and fade up — snapping to full gain is itself a click.
    this.gain.gain.value = 0;
    this.gain.gain.setTargetAtTime(this.level, ctx.currentTime, timeConstant(DAF_FADE_SEC));

    this.source = sourceNode;
    sourceNode.connect(this.input);
    this.input.connect(this.delay);
    this.delay.connect(this.filter);
    this.filter.connect(this.limiter);
    this.limiter.connect(this.gain);
    this.gain.connect(ctx.destination);
    if (ctx.createAnalyser) {
      const meter = this.input.connect(ctx.createAnalyser());
      meter.fftSize = 2048;
      meter.smoothingTimeConstant = 0;
      const db = new Float32Array(meter.frequencyBinCount);
      const guard = new FeedbackGuard();
      this.guardTimer = setInterval(() => {
        meter.getFloatFrequencyData(db);
        if (!guard.observe(db, ctx.currentTime)) return;
        this.stop();
        this.onFeedback?.();
      }, 40);
    }
    return true;
  }

  /** Fade out, then disconnect. Safe to call when already stopped. */
  stop() {
    clearInterval(this.guardTimer);
    const ctx = this.ctx;
    const source = this.source;
    this.source = null;
    const nodes = [this.input, this.delay, this.filter, this.limiter, this.gain];
    const gain = this.gain;
    this.input = null;
    this.delay = null;
    this.filter = null;
    this.limiter = null;
    this.gain = null;
    this.ctx = null;

    const teardown = () => {
      // Remove only this branch. The analyzer shares the microphone.
      if (source && nodes[0]) {
        try { source.disconnect(nodes[0]); } catch { /* source already disconnected */ }
      }
      for (const n of nodes) {
        if (n) { try { n.disconnect(); } catch (e) { /* context already closed */ } }
      }
    };

    if (!ctx || ctx.state === 'closed' || !gain) {
      teardown();
      return;
    }
    try {
      gain.gain.cancelScheduledValues(ctx.currentTime);
      gain.gain.setTargetAtTime(0, ctx.currentTime, timeConstant(DAF_FADE_SEC));
    } catch (e) {
      teardown();
      return;
    }
    setTimeout(teardown, DAF_FADE_SEC * 1000 * 2);
  }

  /**
   * Move playback to a specific output device. Resolves false when the browser
   * has no setSinkId, so the caller can say so rather than silently no-op.
   */
  async setOutputDevice(deviceId, context = this.ctx) {
    if (!supportsOutputSelection(context)) return false;
    try {
      // '' is the spec's "system default"; a real id selects that device.
      await context.setSinkId(deviceId || '');
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Play a short tone through the live DAF chain.
   *
   * This is the one test that separates the two failure modes: it feeds the
   * exact same graph the voice takes, so a tone you can hear means the output
   * path reaches your ears and the problem is upstream at the mic, while
   * silence means the output is not arriving at the headphones at all.
   */
  playTestTone({ freq = 440, durationSec = 0.35, level = 0.25 } = {}) {
    if (!this.active || !this.ctx) return false;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;

    // Envelope the tone — a bare oscillator start/stop is a click at both ends,
    // which is exactly what the rest of this file exists to avoid.
    const env = ctx.createGain();
    env.gain.value = 0;
    env.gain.setTargetAtTime(level, now, timeConstant(0.02));
    env.gain.setTargetAtTime(0, now + durationSec, timeConstant(0.03));

    osc.connect(env);
    env.connect(this.input);
    osc.start(now);
    osc.stop(now + durationSec + 0.2);
    osc.onended = () => {
      try { osc.disconnect(); env.disconnect(); } catch (e) { /* context gone */ }
    };
    return true;
  }

  /** Glide to a new delay time — a step change in delayTime clicks. */
  setDelayMs(delayMs) {
    this.delayMs = delayMs;
    if (!this.delay || !this.ctx) return;
    this.delay.delayTime.setTargetAtTime(
      clampDelaySeconds(delayMs), this.ctx.currentTime, timeConstant(DAF_DELAY_GLIDE_SEC));
  }

  /** Glide the highpass corner instead of rebuilding the graph. */
  setBassFilter(on) {
    this.bassFilter = !!on;
    if (!this.filter || !this.ctx) return;
    this.filter.frequency.setTargetAtTime(
      this.bassFilter ? DAF_FILTER_ON_HZ : DAF_FILTER_OFF_HZ,
      this.ctx.currentTime,
      timeConstant(DAF_FILTER_GLIDE_SEC));
  }
}
