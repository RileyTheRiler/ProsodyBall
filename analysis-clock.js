// Fixed-rate clock for the voice analyzer.
//
// The analyzer is tuned and validated at ONE operating point: 60 updates per second (the eval
// harness's LIVE_HOP_SAMPLES, the resonance redesign's frame-yield numbers, every per-frame EMA
// rate, decay and frame-count window in VoiceAnalyzer.update). It used to be driven once per
// requestAnimationFrame, so the operating point was whatever the display refreshed at. On the
// Rainbow Passage the same audio gave a vowel score of 0.283 / 0.191 / 0.077 at 30 / 60 / 120 fps
// and 4 / 7 / 11 syllable onsets; the calibration wizard, which slept 60–80 ms between updates,
// ran it at ~13–16 per second.
//
// This clock turns elapsed wall time into a whole number of fixed 1/60 s steps. Callers run
// `analyzer.update(ANALYSIS_STEP_SEC)` that many times. On a 120 Hz display that is one update
// every other frame; on a slower loop it is several updates per frame over the same audio
// buffer, which keeps every time constant at its tuned value. Accumulated time is capped so a
// stalled tab does not come back to a burst of catch-up updates over stale audio.

export const ANALYSIS_RATE_HZ = 60;
export const ANALYSIS_STEP_SEC = 1 / ANALYSIS_RATE_HZ;

export class AnalysisClock {
  constructor({ stepSec = ANALYSIS_STEP_SEC, maxStepsPerAdvance = 6 } = {}) {
    this.stepSec = stepSec;
    this.maxStepsPerAdvance = maxStepsPerAdvance;
    this.accumulatedSec = 0;
  }

  reset() {
    this.accumulatedSec = 0;
  }

  // Add `elapsedSec` of wall time; returns how many fixed steps are now due.
  advance(elapsedSec) {
    if (!(elapsedSec > 0)) return 0;
    const cap = this.stepSec * this.maxStepsPerAdvance;
    this.accumulatedSec = Math.min(this.accumulatedSec + elapsedSec, cap);
    // The epsilon keeps 1/60 + 1/60 + 1/60 from landing a hair under 3 steps.
    const steps = Math.floor(this.accumulatedSec / this.stepSec + 1e-6);
    this.accumulatedSec = Math.max(0, this.accumulatedSec - steps * this.stepSec);
    return steps;
  }

  // Convenience: advance and run `update(stepSec)` for each due step. Returns the step count.
  run(elapsedSec, update) {
    const steps = this.advance(elapsedSec);
    for (let i = 0; i < steps; i++) update(this.stepSec);
    return steps;
  }
}
