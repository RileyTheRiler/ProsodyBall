# Voice Analyzer Internal API Contract

This document defines the stable interface between the DSP analyzer and UI/game modes.

## Analyzer output contract

`VoiceAnalyzer.metrics` emits normalized values in `[0, 1]`:

- `bounce`: pitch-variance expressiveness.
- `tempo`: not computed (always `0`); kept for compatibility.
- `vowel`: sustained voiced-vowel continuity.
- `articulation`: high-frequency consonant clarity (noise-floor normalized).
- `syllable`: onset impulse for separated syllables.
- `pitch`: user-adaptive pitch position.
- `energy`: adaptive energy position (P50/P90 normalized).
- `resonance`: smoothed resonance/formant-derived signal.
- `snrDb`: smoothed per-frame a-posteriori SNR over the voice band (300–3500 Hz), in dB.
- `snrTier`: coarse noise-trust tier — `'green'` (≥20 dB), `'yellow'` (10–20 dB), `'red'` (<10 dB).
- `snrConfidence`: `[0,1]` trust derived from SNR; drives reliability and (later) UI vividness / haptic gating.

## Confidence contract

Consumers should treat the following analyzer fields as quality indicators:

- `pitchConfidence`
- `formantConfidence`
- `spectralTiltConfidence`
- `snrConfidence` (noise-relative trust; folds into the frame reliability gate)

Frame reliability is computed with `computeFrameReliability()` in `dsp-utils.js`, which now
accepts an optional `snrConfidence` (defaults to `1` = no-op for callers without an SNR
estimate). See `docs/DSP_CONTRACT.md` for the canonical feature-packet definition.

## Pitch fields and the update rate

- `currentPitch`: this frame's pitch in Hz, `0` when the frame has none. Use it for "is the
  voice pitched right now" and for anything recorded or averaged (clip review, phrase takes,
  session statistics).
- `lastPitch`: the most recent detected pitch, **held** through unvoiced frames. Only for
  analysis that needs a recent F0 when the current frame has none (tilt band placement).
- `smoothPitchHz`: an EMA for display, also held. Not for statistics.
- `pitchConfidence` is `0` on every frame without pitch; it no longer carries the last voiced
  frame's value into the silence after it.
- The YIN search band is fixed (55–600 Hz). The learned `pitchProfile` range scales the pitch
  display only; it never limits what can be measured.
- `update(dt)` is meant to be called at 60 Hz with `dt = 1/60`. The app drives it from
  `AnalysisClock` (`analysis-clock.js`) rather than once per display frame: every per-frame
  rate, decay and frame-count window in the analyzer is tuned at 60 updates per second.

## Room check (noise calibration)

- The first ~1 s of `update()` calls after `resetCalibration()` measure the room; then
  `isCalibrated` turns on and `noiseFloor` is set from those frames (loud outliers such as a
  cough are dropped first).
- `noiseCalibrationSpeechSuspected` is `true` when that second looked like someone talking
  (enough pitched frames and a level that moves; see `roomCheckLooksLikeSpeech` in
  `dsp-utils.js`). A voice measured as the room becomes the noise floor and hides quieter
  speech for the whole session, so the wizard offers to listen again and the app says so in
  its calibration message and on an empty session summary. `resetCalibration()` clears it.

## UI integration rules

- UI/game logic should read metrics only through `analyzer.metrics`.
- Do not re-normalize metrics in mode-specific renderers.
- Feature additions that need raw DSP values should be introduced via explicit analyzer fields and documented here.

## Recording ownership boundary

- `VoiceAnalyzer` owns the input `MediaStream`, `AudioContext`, source, and analyser nodes for the
  session. `VoiceAnalyzer.stop()` stops tracks, disconnects the source, closes the context, and
  clears the dedicated recording analyser reference.
- The recorder borrows `analyzer.stream` and samples `analyzer.analyserRec`; it does not own or
  stop the session stream. Stopping a take therefore leaves live analysis running.
- The recording lifecycle owns recorder chunks, PCM fallback windows, metric snapshots, saved
  Blobs, playback elements, object URLs, recorder timers, and playback listeners. See
  [`RECORDING_LIFECYCLE.md`](./RECORDING_LIFECYCLE.md) for limits and release events.

## Module boundary (phase 1)

`voice-analyzer-core.js` now owns shared normalization/reliability math.
Future extractions should continue this split:

1. `voice-analyzer-core.js`: pure math + gating helpers.
2. `voice-analyzer-engine.js`: WebAudio capture + frame extraction.
3. `voice-analyzer-state.js`: profile learning and state transitions.
4. UI/game modes consume only the stable contract above.
