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
- `lastPitch` is the legacy alias of `currentPitch`, including zero during silence.
- `lastVoicedHz` is held through unvoiced frames. Only for
  analysis that needs a recent F0 when the current frame has none (tilt band placement).
- `smoothPitchHz`: an EMA for display, also held. Not for statistics.
- `pitchConfidence` is `0` on every frame without pitch; it no longer carries the last voiced
  frame's value into the silence after it.
- The YIN search band is fixed (50–600 Hz). The learned `pitchProfile` range scales the pitch
  display only; it never limits what can be measured.
- Worklet packets drive analysis at 60 windows per second. The legacy polling
  fallback uses AnalysisClock to limit the update rate without repeating a snapshot.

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

## Native Wear boundary

The Wear OS v2 application does not instantiate `VoiceAnalyzer` or borrow the web
session stream. Its `MicEngine` exclusively owns one native `AudioRecord`, capture
thread, PCM buffers, and estimator state per generation. `WearMicSession` owns the
permission attempt and activity-lifecycle cancellation guard. See
[`WEAR_MIC_LIFECYCLE.md`](./WEAR_MIC_LIFECYCLE.md).

## Module boundary (phase 1)

`voice-analyzer-core.js` now owns shared normalization/reliability math.
Future extractions should continue this split:

1. `voice-analyzer-core.js`: pure math + gating helpers.
2. `voice-analyzer-engine.js`: WebAudio capture + frame extraction.
3. `voice-analyzer-state.js`: profile learning and state transitions.
4. UI/game modes consume only the stable contract above.

## Sample clock and input health

On supported browsers the capture processor emits a 4,096-sample mono window and the aligned final 1,024 samples from the 2 kHz high-pass branch. Both end at the same exclusive AudioContext sample index. Hop n ends at 4096 + round(n × sampleRate / 60) relative to capture start. The first full window takes about 93 ms at 44.1 kHz or 85 ms at 48 kHz. The hop is about 16.7 ms, which differs from end-to-end latency.

The audio thread owns the rolling buffers and a pool of three transferable packets. The main thread computes the spectra and synchronous YIN from the same packet. The two main spectra share a transform and have independent linear-magnitude smoothing histories. VoiceAnalyzer.update is a no-op in this mode. Without AudioWorklet, update reads native AnalyserNodes on the caller's clock. That compatibility path has timing limitations.

VoiceAnalyzer.captureStats describes the last input. The mode is sample-clock or polling. Input and context sample rates can differ. Missing track settings stay unknown. The counters measure windows, so several clipped windows can represent one overloaded interval. A plateau at a digital rail or an over-range value suppresses current confidence. This check cannot detect every form of analog clipping. Three in-flight packets bound the queue. A skipped sequence increments dropped, and a packet over 100 ms late is discarded. The analyzer clears current evidence on suspension. The browser can suspend the audio context independently of rendering.

VoiceAnalyzer.onMeasurement(dt) runs once per completed analysis. Session pitch uses the current pitch when confidence exceeds 0.35. The display animation can interpolate independently. Pitch confidence returns to zero on an unvoiced window. Session prosody integrates eligible voiced time separately from the rolling sparkline. Guided calibration is excluded from these totals. A change of display span resets the control-scale aggregate.
