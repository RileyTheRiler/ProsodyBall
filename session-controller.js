import { PitchDistribution } from './session-summary.js';
import { sampleHistory } from './meter-charts.js';
import { measuredPitch } from './live-feedback.js';
import { computeProsodyScore, clamp01 } from './dsp-utils.js';
import { RESONANCE_METRIC_VERSION, RESONANCE_SCALE_ABSOLUTE, RESONANCE_SCALE_CONTROL } from './resonance-metric.js';

// Analysis-clock statistics and history for one practice session.
export class SessionController {
  constructor() {
    // ====== SESSION STATS ======
    this.session = {
      startTime: 0,
      duration: 0,
      pitchSum: 0,
      pitchCount: 0,
      pitches: new PitchDistribution(),
      spacingSum: 0,
      spacingWeight: 0,
      pitchMin: Infinity,
      pitchMax: 0,
      // `resonanceSum` is CONTROL — the scale the ring showed, and the one the summary card
      // displays. `absoluteSum` is the same frames on the absolute axis: the statistic that
      // would survive a recalibration, tagged with the metric version that produced it, kept
      // for the cross-session comparison this app does not yet persist.
      resonanceSum: 0,
      resonanceWeight: 0,
      resonanceCount: 0,
      absoluteSum: 0,
      absoluteCount: 0,
      resonanceMetricVersion: RESONANCE_METRIC_VERSION,
      resonanceScale: RESONANCE_SCALE_CONTROL,
      resonanceSpanId: null,
      resonanceSuppressedCount: 0,
      prosodyIntegral: 0,
      prosodySeconds: 0,
      prosodyHistory: [],  // sampled every ~0.5s for sparkline
      prosodySampleTimer: 0,
      scrollAtStart: 0,
    };
  }

  _syncSessionSpan() {
    const sess = this.session;
    const a = this.analyzer;
    if (sess.resonanceSpanId !== a.resonanceSpanId) {
      // Control values on either side of recalibration use different scales.
      sess.resonanceSum = sess.resonanceWeight = sess.resonanceCount = 0;
      sess.spanChanged = true;
      sess.spacingSum = sess.spacingWeight = sess.resonanceSuppressedCount = 0;
      sess.resonanceSpanId = a.resonanceSpanId;
      this._avgBuffers.resonance.length = 0;
      this._voiceMapPoints.length = 0;
      this._voiceMapStats = null;
      if (this._metricHistory) for (const point of this._metricHistory) point.resonance = null;
      this._avgLastRefresh = -Infinity;
    }
  }

  // Called once per completed analysis window, independently of paint frequency.
  _accumulateMeasurement(dt, end) {
    const a = this.analyzer;
    if (a.feedbackPaused) return;
    if (this._avgBuffers && this._readoutEpoch !== a.resonanceEpoch) {
      this._readoutEpoch = a.resonanceEpoch;
      this._avgBuffers.resonance.length = 0;
      this._avgLastRefresh = -Infinity;
    }
    if (!this.isRunning || this.calibrationWizard?.isWizardLoopActive) return;
    // Anchor sample-clock timestamps to the same clock used for drawing.
    // Multiple callbacks after a short stall keep their relative times.
    const now = performance.now() / 1000;
    const lag = a.capture && Number.isFinite(end) ? Math.max(0, a.audioCtx.currentTime - end) : 0;
    const t = Math.max(this._metricHistory?.at(-1)?.t ?? 0, now - lag);
    this.drill?.sample(a, dt);
    if (this._metricHistory) sampleHistory(this._metricHistory, a, t);
    if (!a.isSpeechFrame || a.inputClipped) {
      this.prosodyScore *= Math.exp(-dt * 3);
      return;
    }
    const sess = this.session;
    this._syncSessionSpan();
    const alpha = 1 - Math.pow(1 - 0.12 * a.frameConfidence, dt * 60);
    this.prosodyScore = computeProsodyScore(this.prosodyScore, a.metrics, alpha);
    let resonanceWeight = 0;
    // Sample pitch and resonance when speaking
    // A steady vowel can sit at the adaptive energy median. Its normalized
    // energy then reaches zero despite strong periodicity and sufficient RMS.
    const sessHz = a.lastPitch;
    if (sessHz > 0 && a.pitchConfidence > 0.35) {
      sess.prosodyIntegral += this.prosodyScore * dt;
      sess.prosodySeconds += dt;
      sess.pitchSum += sessHz;
      sess.pitchCount++;
      (sess.pitches ??= new PitchDistribution()).add(sessHz);
      if (sessHz < sess.pitchMin) sess.pitchMin = sessHz;
      if (sessHz > sess.pitchMax) sess.pitchMax = sessHz;
      // TWO ACCUMULATORS, AND THE SPLIT BETWEEN THEM IS §4 AND §6 PULLING IN DIFFERENT
      // DIRECTIONS — resolved by what each number is FOR.
      //
      // §4 puts "cross-session progress" on the absolute axis, and it is right: control moves
      // whenever the span does, so a user who recalibrates between Tuesday and Friday would
      // otherwise see "progress" that is entirely the new span. So the STATISTIC is absolute,
      // versioned, and tagged with its scale.
      //
      // §6 says the user sees one ring. The end-of-session card is the same surface as the ring,
      // and there is no cross-session history in this app to compare against — nothing persists
      // one. Showing a number on an axis the user has never seen, with no second reading to
      // compare it to, would be the decomposition leaking into the interface for no benefit. So
      // the DISPLAYED average is control: the same scale the ring showed while they were
      // speaking.
      //
      // Frames with no reading are counted as neither. They are not zeroes.
      const sessControl = this.analyzer.currentResonanceReading(RESONANCE_SCALE_CONTROL);
      const sessAbsolute = this.analyzer.currentResonanceReading(RESONANCE_SCALE_ABSOLUTE);
      if (a.resonancePresent && !a.resonanceHeld && sessControl && sessAbsolute) {
        // The window and the session share admission and confidence weighting.
        resonanceWeight = Math.max(1e-6, clamp01(a.resonanceConfidenceV2) *
          (0.4 + 0.6 * clamp01(a.formantScaleFitQuality)));
        sess.resonanceSum += sessControl.value * resonanceWeight;
        sess.resonanceWeight += resonanceWeight;
        sess.resonanceCount++;
        if (Number.isFinite(a.formantScaleHz) && a.formantScaleHz > 0) {
          sess.spacingSum = (sess.spacingSum ?? 0) + a.formantScaleHz * resonanceWeight;
          sess.spacingWeight = (sess.spacingWeight ?? 0) + resonanceWeight;
        }
        sess.resonanceScale = sessControl.scale;
        sess.resonanceSpanId = sessControl.spanId;
        sess.absoluteSum += sessAbsolute.value;
        sess.absoluteCount++;
        sess.resonanceMetricVersion = sessAbsolute.metricVersion;
      } else {
        sess.resonanceSuppressedCount++;
      }
    }

    this._pushAvgSamples(resonanceWeight, t);

    // Sample prosody score every 0.5s for sparkline
    sess.prosodySampleTimer += dt;
    if (sess.prosodySampleTimer >= 0.5) {
      sess.prosodySampleTimer %= 0.5;
      sess.prosodyHistory.push(this.prosodyScore);
      // Cap at 240 samples (2 minutes)
      if (sess.prosodyHistory.length > 240) sess.prosodyHistory.shift();
    }
  }

  // Display-timed analysis, used only when the capture worklet is unavailable (no AudioWorklet,
  // or the processor failed). The analyzer is tuned at a fixed 60 Hz step (analysis-clock.js), so
  // this runs whole 1/60 s steps from wall time. One update per display frame with the frame's own
  // duration would make every per-frame rate depend on the refresh rate again: on a 120 Hz screen
  // each update was told 8.3 ms had passed and every timer ran at half speed.
  // While the calibration wizard is active it drives analyzer.update() from its own loops, and the
  // worklet drives it when present; then this does nothing, so time is never counted twice.
  _stepFallbackAnalysis(elapsedSec) {
    if (this.calibrationWizard?.isWizardLoopActive || this.analyzer.capture) {
      this.analysisClock.reset();
      return 0;
    }
    return this.analysisClock.run(elapsedSec, (stepSec) => this.analyzer.update(stepSec));
  }

  // ============================================================
  // WINDOWED-AVERAGE READOUTS (pitch / resonance / attack / weight)
  // ============================================================

  // Collect one time-stamped sample per metric every frame (voicing/confidence-gated so the
  // averages reflect actual phonation, not silence). Called unconditionally from the render
  // loop — independent of whether the expanded panel is open — so the always-visible HUD
  // readouts have history to average.
  _pushAvgSamples(resonanceWeight, t = performance.now() / 1000) {
    const a = this.analyzer;
    const B = this._avgBuffers;
    const frame = ++this._avgFrame;

    if (a.lastPitch > 0 && a.pitchConfidence > 0.35) {
      B.pitch.push({ frame, t, v: a.lastPitch });
    }
    if (resonanceWeight > 0) {
      B.resonance.push({
        frame, t, spacing: a.formantScaleHz,
        res: a.resonanceControl, w: resonanceWeight,
      });
    }
    if (a.onsetMeasurement != null && measuredPitch(a) != null) {
      B.attack.push({ frame, t, v: a.onsetMeasurement, rise: a.attackRiseHardness, abrupt: a.attackAbruptness });
    }
    if (a.spectralTiltConfidence > 0.2 && measuredPitch(a) != null) {
      B.weight.push({ frame, t, tilt: a.hasBandBalance ? a.spectralTiltRawDb : null, h1h2: a.harmonicDifferenceDb });
    }

    if (t - this._voiceMapLastPush >= 0.1 && resonanceWeight > 0 && a.resonanceConfidenceV2 > 0.2) {
      this._voiceMapPoints.push({ t, hz: a.lastPitch, res: clamp01(a.resonanceControl), w: clamp01(a.frameConfidence) });
      if (this._voiceMapPoints.length > this._voiceMapMax) this._voiceMapPoints.shift();
      this._voiceMapLastPush = t;
    }

    if (this._vowelPlotPoints && measuredPitch(a) != null && a.frameValid &&
        a._canF1Age === 0 && a._canF2Age === 0 && t - (this._vowelPlotPoints.at(-1)?.t ?? -1) >= 0.04) {
      this._vowelPlotPoints.push({ x: a.canonicalF2, y: a.canonicalF1, t });
      if (this._vowelPlotPoints.length > this._vowelPlotMax) this._vowelPlotPoints.shift();
    }

    // Evict samples older than the retained max so buffers stay bounded; the active window
    // (which may be shorter, or 0 for "Live") is applied at read time in _recomputeAvgCache().
    const cutoff = t - this._avgWindowMaxSecs;
    for (const k in B) {
      const buf = B[k];
      while (buf.length > 640 || (buf.length && buf[0].t < cutoff)) buf.shift();
    }
  }

  // Throttled accessor: returns a cached per-metric summary (or null when there aren't enough
  // samples). The whole cache is recomputed at most every _avgRefreshSecs so the displayed
  // numbers read calmly even though samples arrive at 60fps.
  _avgSummary(metric, includeRecentOnset = false) {
    const t = performance.now() / 1000;
    if (this.analyzer.feedbackPaused || this.analyzer.inputClipped || this.calibrationWizard?.isWizardLoopActive ||
        (this.analyzer.audioCtx?.state && this.analyzer.audioCtx.state !== 'running')) return null;
    if (includeRecentOnset && metric === 'attack' && this._avgWindowSecs <= 0) {
      const last = this._avgBuffers.attack.at(-1);
      return last && t - last.t <= 2 ? { mean: last.v, meanRise: last.rise, meanAbrupt: last.abrupt } : null;
    }
    if (this._avgWindowSecs <= 0) {
      // Gaps and clipping invalidate the analyzer without emitting another measurement.
      if (!this.isRunning || !this.analyzer.isSpeechFrame) return null;
      const last = this._avgBuffers[metric].at(-1);
      if (!last || last.frame !== this._avgFrame || t - last.t > 0.1) return null;
      if (this._avgLastFrameId !== this._avgFrame) {
        this._recomputeAvgCache(t);
        this._avgLastFrameId = this._avgFrame;
      }
    } else if (t - this._avgLastRefresh >= this._avgRefreshSecs) {
      this._recomputeAvgCache(t);
      this._avgLastRefresh = t;
    }
    return this._avgCache[metric] || null;
  }

  _recomputeAvgCache(now) {
    const B = this._avgBuffers;
    const live = this._avgWindowSecs <= 0;
    // In Live mode use only the most recent sample; otherwise the trailing time window.
    const within = (buf) => {
      if (!buf.length) return [];
      if (live) return buf.at(-1).frame === this._avgFrame ? buf.slice(-1) : [];
      const cutoff = now - this._avgWindowSecs;
      let i = buf.length;
      while (i > 0 && buf[i - 1].t >= cutoff) i--;
      return buf.slice(i);
    };
    const MIN_N = live ? 1 : 5; // need a few samples for a stable window average

    // Pitch — median and middle 80% to limit the effect of isolated pitch errors.
    {
      const s = within(B.pitch);
      if (s.length >= MIN_N) {
        const values = s.map(p => p.v).sort((a,b) => a - b);
        const mid = Math.floor(values.length / 2);
        const medianHz = (values[mid] + values[(values.length - 1) - mid]) / 2;
        const trim = Math.floor(values.length / 10);
        const min = values[trim], max = values[values.length - 1 - trim];
        const rangeSemitones = (min > 0 && max > 0) ? 12 * Math.log2(max / min) : 0;
        this._avgCache.pitch = { n: s.length, medianHz, minHz: min, maxHz: max, rangeSemitones };
      } else this._avgCache.pitch = null;
    }

    // Both readings use exactly the same admitted samples and weights.
    // Spacing is a physical estimate. The percentage also depends on the
    // selected span and can saturate at either end of that range.
    {
      const s = within(B.resonance);
      if (s.length >= MIN_N) {
        let wSum = 0, wSqSum = 0, spacing = 0, spacingWeight = 0, res = 0;
        for (const p of s) {
          wSum += p.w;
          wSqSum += p.w * p.w;
          res += p.res * p.w;
          if (Number.isFinite(p.spacing) && p.spacing > 0) {
            spacing += p.spacing * p.w;
            spacingWeight += p.w;
          }
        }
        const effectiveN = wSqSum > 0 ? wSum * wSum / wSqSum : 0;
        this._avgCache.resonance = live || effectiveN >= 4 ? {
          n: s.length, effectiveN, meanRes: res / wSum,
          spacing: spacingWeight === wSum ? spacing / wSum : null,
        } : null;
      } else this._avgCache.resonance = null;
    }

    // Each completed onset contributes once, including a score of zero.
    {
      const s = within(B.attack);
      const mean = key => s.reduce((sum, p) => sum + p[key], 0) / s.length;
      this._avgCache.attack = s.length ? { mean: mean('v'), meanRise: mean('rise'), meanAbrupt: mean('abrupt') } : null;
    }
    {
      const s = within(B.weight);
      const mean = key => {
        const valid = s.filter(p => Number.isFinite(p[key]));
        return valid.length >= MIN_N ? valid.reduce((sum, p) => sum + p[key], 0) / valid.length : null;
      };
      this._avgCache.weight = s.length ? { tilt: mean('tilt'), h1h2: mean('h1h2') } : null;
    }
  }
}
